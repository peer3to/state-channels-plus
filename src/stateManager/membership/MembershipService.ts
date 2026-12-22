import type StateManager from "../StateManager";
import type { BlockNumber } from "@/eventHandlers/EventHandler";
import { Block } from "@/models";
import { Status } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import { Address, ChannelId, ChecksumAddress } from "@/types/types";
import {
    addressesEqual,
    getChecksumAddress,
    Logger,
    union,
    Codec,
    Type
} from "@/utils";
import { ChainReadFailedError, readChain } from "@/utils/chainRead";
import { errorMessage } from "@/utils/errorMessage";
import type {
    MessageBlockStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { id } from "ethers";

export enum SourceEligibility {
    ELIGIBLE,
    SLASHED,
    ABSENT
}

/** The players whose JOIN `block` carries. */
export function getJoiners(block: MessageBlockStruct): ChecksumAddress[] {
    return block.messages
        .filter((message) => message.messageType === id("JOIN_CHANNEL_MESSAGE"))
        .map((message) =>
            getChecksumAddress(
                Codec.decode(message.data, Type.JoinChannel).participant
            )
        );
}

/**
 * The membership domain: the channel's participant union (on-chain current +
 * pending), source eligibility, and whether this signer is in it.
 */
export default class MembershipService {
    private readonly logger: Logger;
    private eligibilityRefresh?: Promise<boolean>;
    private onChainEligibility: Set<ChecksumAddress> = new Set();
    private offChainEligibility: Set<ChecksumAddress> = new Set();
    private readonly knownSlashes: Set<ChecksumAddress> = new Set();
    /**
     * The latest block of an event this peer handled that changes the pending
     * set: InboundMessagesProcessed (adds JOINs), StateSnapshotUpdated
     * (consumes them).
     */
    private lastPendingSetChangeBlock?: BlockNumber;
    // the pin whose failed read was last warned about: one warning per pin
    private lastWarnedPinBlock?: BlockNumber;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "Membership" });
    }

    // Whether I belong to this block's previous/resulting participant union:
    // the set that may sign and relay it. A leaver stays PARTICIPATING until
    // its exit snapshot lands but is outside the union of every later block;
    // signing or relaying those would present it to peers that already
    // applied its exit as a signer or source they no longer admit.
    public isSignerInBlockUnion(block: Block): boolean {
        const union = this.stateManager.storage.getParticipantsUnion(
            block.coordinates,
            block.stateSnapshotHash
        );
        return union.some((participant) =>
            addressesEqual(participant, this.stateManager.signerAddress)
        );
    }

    public getCachedSourceEligibility(source: Address): SourceEligibility {
        const address = getChecksumAddress(source);
        if (this.knownSlashes.has(address)) return SourceEligibility.SLASHED;
        if (
            this.onChainEligibility.has(address) ||
            this.offChainEligibility.has(address)
        )
            return SourceEligibility.ELIGIBLE;
        return SourceEligibility.ABSENT;
    }

    public async resolveSourceEligibility(
        source: Address
    ): Promise<SourceEligibility> {
        const cached = this.getCachedSourceEligibility(source);
        if (cached !== SourceEligibility.ABSENT) return cached;
        await this.refreshOnChainEligibility();
        return this.getCachedSourceEligibility(source);
    }

    public publishOnChainSnapshot(snapshot: StateSnapshotStruct): void {
        this.onChainEligibility = new Set(
            snapshot.snapshotData.participants.map((participant) =>
                getChecksumAddress(String(participant))
            )
        );
        const inbound = this.stateManager.storage.inboundMessages;
        const lowerBlockHash =
            snapshot.snapshotData.latestInboundMessageBlockHash;
        const head = inbound.headNotBehind(
            lowerBlockHash,
            Number(snapshot.snapshotData.latestInboundMessageBlockHeight)
        );
        const pending = inbound.tryGetMessageBlocksInRange({
            upperBlockHash: head.hash,
            lowerBlockHash
        });
        for (const block of pending.blocks)
            this.observeInboundMembership(block);
    }

    public observeInboundMembership(block: MessageBlockStruct): void {
        for (const joiner of getJoiners(block)) {
            this.onChainEligibility.add(joiner);
            // this signer's own join is observed by ChannelJoinService: it
            // subscribes to the inbound and snapshot events and reads the
            // chain's pending set
        }
    }

    /** The handler ran for an event of `blockNumber` that changes the pending set. */
    public observePendingSetChangedAt(blockNumber: BlockNumber): void {
        this.lastPendingSetChangeBlock = Math.max(
            this.lastPendingSetChangeBlock ?? blockNumber,
            blockNumber
        );
    }

    public publishOffChainEligibility(participants: readonly Address[]): void {
        this.offChainEligibility = new Set(
            participants.map(getChecksumAddress)
        );
    }

    public observeOnChainSlash(participant: Address): void {
        this.knownSlashes.add(getChecksumAddress(participant));
    }

    /** The chain dropped the slash: the participant joined after it. */
    public forgetOnChainSlash(participant: Address): void {
        this.knownSlashes.delete(getChecksumAddress(participant));
    }

    /** The chain cleared the channel's storage. Every known slash stays, a leaver's too, until that player joins again. */
    public clearParticipantEligibility(): void {
        this.onChainEligibility.clear();
        this.offChainEligibility.clear();
    }

    public resetEligibility(): void {
        this.clearParticipantEligibility();
        this.knownSlashes.clear();
    }

    public async refreshOnChainEligibility(): Promise<boolean> {
        if (this.eligibilityRefresh) return this.eligibilityRefresh;
        this.eligibilityRefresh = (async () => {
            const sm = this.stateManager;
            const membership =
                await sm.eventSyncService.readPinnedChainMembership(
                    sm.channelId
                );
            for (const participant of sm.eventSyncService.getStandingSlashes(
                sm.channelId,
                membership
            ))
                this.observeOnChainSlash(participant);
            const synchronized =
                await sm.eventSyncService.synchronizeChainMembership(
                    sm.channelId,
                    membership
                );
            // the chain did not return a log the run needs
            if (!synchronized)
                this.logger.warn(
                    "Source eligibility refresh unavailable: chain logs missing after recovery"
                );
            return synchronized;
        })();
        try {
            return await this.eligibilityRefresh;
        } finally {
            this.eligibilityRefresh = undefined;
        }
    }

    public async getOnChainParticipantUnion(
        channelId: ChannelId = this.stateManager.channelId
    ): Promise<Address[]> {
        const sm = this.stateManager;
        const [participants, pendingParticipants] = await Promise.all([
            sm.stateChannelManagerContract.getParticipants(channelId),
            sm.stateChannelManagerContract.getPendingParticipants(channelId)
        ]);
        return [
            ...union(new Set(participants), new Set(pendingParticipants))
        ].map(String) as Address[];
    }

    public includesSigner(participants: readonly Address[]): boolean {
        return participants.some((participant) =>
            addressesEqual(participant, this.stateManager.signerAddress)
        );
    }

    /**
     * Whether the chain's pending set lists this signer as of the block of
     * the last event this peer handled that changes it (an inbound batch or a
     * snapshot update). The join service starts its force-join bounds from
     * this observation: a read at the head could list a JOIN whose inbound
     * messages this peer has not handled, and must not start them early.
     * False before any such event was handled. Undefined when no read
     * answered: not observed, but not known to be unlisted either.
     * A failed read at the pin moves the pin to the newest fully handled block
     * (below the completed-block watermark) when that is later, and reads
     * there: no pending-set event was handled between the two, so the answer
     * is the same at a block the node still holds. When that read fails too
     * (or the watermark is not past the pin), the node synchronizes its chain
     * membership at the chain's head block, which moves the pin there, and
     * reads at the new pin. A failed head read or an inbound run that cannot
     * be recovered leaves the pin, and the join is not observed.
     */
    public async isSignerPendingAtLastPendingSetChange(
        channelId: ChannelId = this.stateManager.channelId
    ): Promise<boolean | undefined> {
        const pinBlock = this.lastPendingSetChangeBlock;
        if (pinBlock === undefined) return false;
        const isPendingAtPin = await this.readSignerPendingAt(
            pinBlock,
            channelId
        );
        if (isPendingAtPin !== undefined) return isPendingAtPin;
        const watermark =
            this.stateManager.storage.eventSync.getLatestProcessedBlock(
                channelId
            );
        if (watermark !== undefined && watermark - 1 > pinBlock) {
            this.observePendingSetChangedAt(watermark - 1);
            const isPendingAtWatermark = await this.readSignerPendingAt(
                watermark - 1,
                channelId
            );
            if (isPendingAtWatermark !== undefined) return isPendingAtWatermark;
        }
        const failedPin = this.lastPendingSetChangeBlock ?? pinBlock;
        try {
            await this.refreshOnChainEligibility();
        } catch (error) {
            // a handler failure is not a failed read: it rejects
            if (!(error instanceof ChainReadFailedError)) throw error;
            this.warnPinUnread(failedPin, error);
            return undefined;
        }
        // judged by the pin: the refresh answers false also after it moved the pin
        const movedPin = this.lastPendingSetChangeBlock;
        if (movedPin === undefined || movedPin <= failedPin) return undefined;
        return this.readSignerPendingAt(movedPin, channelId);
    }

    private async readSignerPendingAt(
        blockNumber: BlockNumber,
        channelId: ChannelId
    ): Promise<boolean | undefined> {
        try {
            const pending = await this.stateManager.eventHandler.readAtBlock(
                blockNumber,
                (blockTag) =>
                    readChain(() =>
                        this.stateManager.stateChannelManagerContract.getPendingParticipants(
                            channelId,
                            { blockTag }
                        )
                    )
            );
            return !!pending && this.includesSigner(pending as Address[]);
        } catch (error) {
            // a revert with data or a refusal is an answer: it propagates
            if (!(error instanceof ChainReadFailedError)) throw error;
            // e.g. a node that no longer holds the state at the pin: not observed there
            this.warnPinUnread(blockNumber, error);
            return undefined;
        }
    }

    private warnPinUnread(blockNumber: BlockNumber, error: unknown): void {
        if (this.lastWarnedPinBlock === blockNumber) return;
        this.lastWarnedPinBlock = blockNumber;
        this.logger.warn(
            "The pending set could not be read at the last pending-set change; the join is not observed yet",
            { blockNumber, error: errorMessage(error) }
        );
    }

    /**
     * Whether the chain's pending set (unconsumed JOINs) lists this signer.
     * A failed read rejects the caller.
     */
    public async isSignerPendingOnChain(
        channelId: ChannelId = this.stateManager.channelId
    ): Promise<boolean> {
        return this.includesSigner(
            (await this.stateManager.stateChannelManagerContract.getPendingParticipants(
                channelId
            )) as Address[]
        );
    }

    /** Whether the chain's seated or pending participants list this signer. */
    public async isSignerOnChain(): Promise<boolean> {
        return this.includesSigner(await this.getOnChainParticipantUnion());
    }

    public async isSignerInLocalState(): Promise<boolean> {
        return this.includesSigner(
            await this.stateManager.getParticipantsCurrent()
        );
    }

    public async getOnChainThresholdSet(
        channelId: ChannelId = this.stateManager.channelId
    ): Promise<Address[]> {
        return (
            await this.stateManager.stateChannelManagerContract.getOnChainThresholdSet(
                channelId
            )
        ).map(String) as Address[];
    }

    /**
     * Whether the chain's threshold set lists this signer.
     */
    public async isSignerInThresholdSet(): Promise<boolean> {
        return this.includesSigner(await this.getOnChainThresholdSet());
    }

    /**
     * This signer's membership ended: the chain dropped its seat or pending
     * join. A committed status goes back to SYNCED. Both follow-ups subscribe
     * to that status change: ChannelJoinService ends the join, and
     * LeaveChannelService ends the exit and emits onLeftChannel.
     */
    public dropMembership(): void {
        const sm = this.stateManager;
        if (isCommittedParticipantStatus(sm.status))
            sm.setStatus(Status.SYNCED);
    }
}
