import type StateManager from "../StateManager";
import { StateSnapshot } from "@/models";
import { Status } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import { Address, ChannelId, ChecksumAddress } from "@/types/types";
import {
    addressesEqual,
    getChecksumAddress,
    Logger,
    getJoiners,
    union
} from "@/utils";
import type {
    MessageBlockStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";

export enum SourceEligibility {
    ELIGIBLE,
    SLASHED,
    ABSENT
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
    /** The newest on-chain snapshot published (a closing one is not kept). */
    private publishedSnapshot?: StateSnapshot;
    /**
     * The chain's latest snapshot seen before the first install (OPENED).
     * It sets no order, but a genesis behind it was passed already.
     */
    private snapshotSeenBeforeInstall?: StateSnapshot;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "Membership" });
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

    /**
     * Publishes the chain's snapshot as the on-chain eligibility. Its caller
     * already left out a snapshot older than the published one
     * (`isOlderThanPublished`). Before the first install (OPENED) nothing
     * checked it against a proof, so it does not set the order: the
     * install's own chain snapshot is handled after it. It is kept as seen
     * before the install (`hasSnapshotNewerThan`).
     */
    public publishOnChainSnapshot(snapshot: StateSnapshotStruct): void {
        if (snapshot.snapshotData.participants.length > 0) {
            if (this.stateManager.status === Status.OPENED)
                this.snapshotSeenBeforeInstall = StateSnapshot.from(snapshot);
            else this.publishedSnapshot = StateSnapshot.from(snapshot);
        }
        this.onChainEligibility = new Set(
            snapshot.snapshotData.participants.map((participant) =>
                getChecksumAddress(String(participant))
            )
        );
        const inbound = this.stateManager.storage.inboundMessages;
        const lowerBlockHash =
            snapshot.snapshotData.latestInboundMessageBlockHash;
        const snapshotInboundHeight = Number(
            snapshot.snapshotData.latestInboundMessageBlockHeight
        );
        const head = inbound.headNotBehind(
            lowerBlockHash,
            snapshotInboundHeight
        );
        const pending = inbound.tryGetMessageBlocksInRange({
            upperBlockHash: head.hash,
            lowerBlockHash
        });
        for (const joiner of getJoiners(pending.blocks))
            this.onChainEligibility.add(getChecksumAddress(joiner));
    }

    /**
     * Whether `snapshot` is older than the published one, by content: on the
     * same fork behind it, inbound height first (`StateSnapshot.isLower`, the order the
     * proof's re-root uses), or on another fork this node left (the chain
     * never posts on a fork again after its successor). It must not replace
     * the newer one, which was handled already. A closing snapshot is never
     * older: it is the channel's last.
     */
    public isOlderThanPublished(snapshot: StateSnapshot): boolean {
        const published = this.publishedSnapshot;
        const isClosing = snapshot.snapshotData.participants.length === 0;
        if (!published || isClosing) return false;
        if (snapshot.forkID === published.forkID)
            return snapshot.isLower(published);
        return this.stateManager.isLeftFork(snapshot.forkID);
    }

    /**
     * Whether the chain held a snapshot newer than `genesis`, published or
     * seen before the first install: one on the genesis fork above it, or
     * one on any other fork (every other fork of the channel succeeds its
     * genesis fork).
     */
    public hasSnapshotNewerThan(genesis: StateSnapshot): boolean {
        return [this.publishedSnapshot, this.snapshotSeenBeforeInstall].some(
            (snapshot) =>
                snapshot !== undefined &&
                (snapshot.forkID !== genesis.forkID ||
                    genesis.isLower(snapshot))
        );
    }

    /**
     * A handled inbound block's JOINs are eligible while they are pending.
     * A block the published snapshot already consumed adds no one: an older
     * replay (a membership refresh read before that snapshot) must not
     * restore a joiner the snapshot seated and a later one removed.
     */
    public observeInboundMembership(block: MessageBlockStruct): void {
        // a JOIN at or below the published snapshot's inbound height is in
        // its participants, or was dropped by the chain
        const published = this.publishedSnapshot;
        if (
            published &&
            Number(block.blockHeight) <=
                Number(published.latestInboundMessageBlockHeight)
        )
            return;
        // this signer's own join is observed by ChannelJoinService: it
        // subscribes to the inbound and snapshot events and reads the
        // chain's pending set
        for (const joiner of getJoiners([block]))
            this.onChainEligibility.add(getChecksumAddress(joiner));
    }

    public publishOffChainEligibility(participants: readonly Address[]): void {
        this.offChainEligibility = new Set(
            participants.map(getChecksumAddress)
        );
    }

    public observeOnChainSlash(participant: Address): void {
        this.knownSlashes.add(getChecksumAddress(participant));
    }

    /**
     * The chain cleared the channel's storage for a snapshot, which is
     * published next. It keeps the slash records of that snapshot's
     * participants, so the known slashes it still holds stay known. Returns
     * the slashes the chain holds, none when no slash was known.
     */
    public async onStorageCleared(
        channelId: ChannelId
    ): Promise<readonly ChecksumAddress[]> {
        this.onChainEligibility.clear();
        this.offChainEligibility.clear();
        // a slash observed during the read is newer than its answer
        const known = [...this.knownSlashes];
        if (known.length === 0) return [];
        const slashed = (
            await this.stateManager.stateChannelManagerContract.getOnChainSlashedParticipants(
                channelId
            )
        ).map(getChecksumAddress);
        for (const participant of known)
            if (!slashed.includes(participant))
                this.knownSlashes.delete(participant);
        return slashed;
    }

    public resetEligibility(): void {
        this.onChainEligibility.clear();
        this.offChainEligibility.clear();
        this.knownSlashes.clear();
    }

    /**
     * Forgets the selected channel: its eligibility and the order of its
     * published snapshots.
     */
    public resetChannel(): void {
        this.resetEligibility();
        this.publishedSnapshot = undefined;
        this.snapshotSeenBeforeInstall = undefined;
    }

    public async refreshOnChainEligibility(): Promise<boolean> {
        if (this.eligibilityRefresh) return this.eligibilityRefresh;
        this.eligibilityRefresh = (async () => {
            const sm = this.stateManager;
            const membership = await sm.eventSyncService.readChainMembership(
                sm.channelId
            );
            for (const participant of membership.slashed)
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

    /**
     * The chain's participants and pending participants, both read in one
     * call at the same chain state.
     */
    public async getOnChainParticipantUnion(
        channelId: ChannelId = this.stateManager.channelId
    ): Promise<Address[]> {
        const contract = this.stateManager.stateChannelManagerContract;
        const [participantsResult, pendingResult] =
            await contract.multicall.staticCall([
                contract.interface.encodeFunctionData("getParticipants", [
                    channelId
                ]),
                contract.interface.encodeFunctionData(
                    "getPendingParticipants",
                    [channelId]
                )
            ]);
        const [participants] = contract.interface.decodeFunctionResult(
            "getParticipants",
            participantsResult
        );
        const [pendingParticipants] = contract.interface.decodeFunctionResult(
            "getPendingParticipants",
            pendingResult
        );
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
     * Whether the chain's pending set lists this signer and this peer handled
     * every inbound batch the chain holds (both read in one call at the
     * head). The join service starts its force-join bounds from this
     * observation: the chain could list a JOIN whose inbound messages this
     * peer has not handled, and must not start them early.
     */
    public async isSignerPendingInHandledInbound(): Promise<boolean> {
        const { channelId, stateChannelManagerContract: contract } =
            this.stateManager;
        const [pendingResult, balanceResult] =
            await contract.multicall.staticCall([
                contract.interface.encodeFunctionData(
                    "getPendingParticipants",
                    [channelId]
                ),
                contract.interface.encodeFunctionData("getChannelBalance", [
                    channelId
                ])
            ]);
        const [pending] = contract.interface.decodeFunctionResult(
            "getPendingParticipants",
            pendingResult
        );
        const [balance] = contract.interface.decodeFunctionResult(
            "getChannelBalance",
            balanceResult
        );
        return (
            this.includesSigner(pending as Address[]) &&
            !!this.stateManager.storage.inboundMessages.getMessageBlock(
                balance.latestInboundMessageBlockHash
            )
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
     * Punishes peer misconduct: blacklists each offender. A
     * spectator aborts only when an offender is a participant or pending
     * participant (the chain's threshold set); an outsider, another
     * spectator too, is only blacklisted, so it can never make an honest
     * spectator abort.
     */
    public async punishOffenders(
        offenders: ReadonlySet<Address>,
        reason: string
    ): Promise<void> {
        const sm = this.stateManager;
        for (const offender of offenders)
            sm.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
                offender,
                reason
            );
        if (
            offenders.size === 0 ||
            isCommittedParticipantStatus(sm.status) ||
            sm.abortFlush !== undefined
        )
            return;
        const thresholdSet = await this.getOnChainThresholdSet();
        if (
            [...offenders].some((offender) =>
                thresholdSet.some((member) => addressesEqual(member, offender))
            )
        )
            sm.abortSpectator(reason);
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
