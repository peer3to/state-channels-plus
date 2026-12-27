import type StateManager from "../StateManager";
import type ADiamondStateMachine from "@/ADiamondStateMachine";
import { Block, BlockCoordinates, StateSnapshot } from "@/models";
import type { ParticipantChanges } from "@/stateProof/types";

import { Address, Bytes, Hash, Timestamp } from "@/types/types";
import { Codec, Type, difference, hash, Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { getParticipantsUnion } from "@/utils/participantUtils";
import {
    BalanceStruct,
    MessageBlockStruct,
    MessageStruct,
    StateSnapshotStruct,
    TransactionStruct
} from "@typechain-types/contracts/V1/types/DataTypes";

/** A block's assembled transition, as the commit takes it. */
export type AssembledTransition = {
    successCallback: () => void;
    stateAfterInbound: Bytes;
    participantChanges: ParticipantChanges;
    stateSnapshot: StateSnapshot;
    /** the block's participant union: its previous and resulting participants */
    union: Address[];
    outboundMessageBlock?: MessageBlockStruct;
};

/**
 * Assembles the resulting snapshot for a block: consumes pending inbound
 * message blocks, applies them to the state machine, builds the outbound
 * message block, and diffs the participant set. Shared by the authoring path
 * (`BlockProductionService.playTransaction`) and the ingest path
 * (`BlockIngestService.onBlockConfirmation`).
 */
export default class SnapshotAssemblyService {
    private readonly logger: Logger;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "SnapshotAssembly" });
    }

    /**
     * The assembly sequence both pipelines share: apply the transaction, apply
     * the inbound blocks, diff the participant set and build the resulting
     * snapshot. The authoring and validating side must compute the snapshot
     * identically or every block fails its hash check - this method is the one
     * owner of that sequence. No success when the transaction fails or the
     * whole block leaves the state unchanged; every other guard and the failure
     * policy stay with the caller.
     */
    public async assembleFromTransaction(
        coordinates: BlockCoordinates,
        tx: TransactionStruct,
        previousStateSnapshot: StateSnapshot,
        inboundMessageBlocks: MessageBlockStruct[],
        timestamp: Timestamp,
        stateMachine: ADiamondStateMachine
    ): Promise<{ success: false } | ({ success: true } & AssembledTransition)> {
        const transition = await stateMachine.stateTransition(tx);
        if (!transition.success) return { success: false };
        const { outboundMessages } = transition;

        const inboundCallbacks = await this.applyInboundMessageBlocks(
            inboundMessageBlocks,
            stateMachine
        );
        // the block's contract events, published when it is committed:
        // the inbound messages' first, then the transaction's
        const successCallback = () => {
            for (const callback of inboundCallbacks) callback();
            transition.successCallback();
        };
        const stateAfterInbound = await stateMachine.getState();
        const stateHash = hash(stateAfterInbound);
        // the next writer comes from the state: a block that changes nothing
        // would leave the turn with its author, who could stall the channel
        // with such blocks. The replay on chain has the same rule
        if (stateHash === previousStateSnapshot.stateMachineStateHash)
            return { success: false };

        // the state machine starts at the previous snapshot's state
        const finalParticipants = await stateMachine.getParticipants();
        const participantChanges = this.computeParticipantChanges(
            previousStateSnapshot.snapshotData.participants as Address[],
            finalParticipants
        );

        const { stateSnapshot, outboundMessageBlock } =
            await this.createStateSnapshot(
                stateHash,
                coordinates,
                previousStateSnapshot,
                timestamp,
                outboundMessages,
                inboundMessageBlocks,
                finalParticipants
            );

        return {
            success: true,
            successCallback,
            stateAfterInbound,
            participantChanges,
            stateSnapshot,
            union: getParticipantsUnion(previousStateSnapshot, stateSnapshot),
            outboundMessageBlock
        };
    }

    public getPreviousStateSnapshotOrThrow(
        coordinates: BlockCoordinates
    ): StateSnapshot {
        const previousStateSnapshot =
            this.stateManager.stateProof.getPrevious(coordinates).snapshot;
        if (!previousStateSnapshot)
            throw new Error(
                "createStateSnapshot for block - previousStateSnapshot undefined"
            );
        return previousStateSnapshot;
    }

    /**
     * Rolls the state machine back to the state captured before an assembly.
     * The assembly advances the VM; every caller exit that does not commit the
     * block (failed validation, failed authoring, thrown error) restores it.
     * A failed restore is fatal: the runtime aborts instead of serving on
     * the dirty VM. It does not throw, so the caller's own outcome stands
     * and the caller still releases the mutex.
     */
    public async restoreState(
        encodedState: Bytes,
        reason: string,
        block?: Block
    ): Promise<void> {
        try {
            await this.stateManager.diamondStateMachine.setState(encodedState);
            this.logger.debug(
                "restored local state after a block that was not committed",
                {
                    reason,
                    block: block
                        ? LoggerUtils.getBlockMetadata(block)
                        : undefined
                }
            );
        } catch (error) {
            this.logger.error(
                "failed to restore local state after a block that was not committed; aborting",
                {
                    reason,
                    block: block
                        ? LoggerUtils.getBlockMetadata(block)
                        : undefined,
                    error
                }
            );
            this.stateManager.abort();
        }
    }

    private async createStateSnapshot(
        stateMachineStateHash: Hash,
        coordinates: BlockCoordinates,
        previousStateSnapshot: StateSnapshot,
        timestamp: Timestamp,
        outboundMessages: MessageStruct[],
        inboundMessageBlocks: MessageBlockStruct[],
        participants: Address[]
    ): Promise<{
        stateSnapshot: StateSnapshot;
        outboundMessageBlock?: MessageBlockStruct;
    }> {
        const previousSnapshotData = previousStateSnapshot.snapshotData;
        let latestInboundMessageBlockHash =
            previousSnapshotData.latestInboundMessageBlockHash;
        let totalDeposits = previousSnapshotData.totalDeposits;
        const originForkId = previousSnapshotData.originForkId;

        let { latestOutboundMessageBlockHash, totalWithdrawals } =
            previousSnapshotData;
        let latestOutboundMessageBlockHeight = BigInt(
            previousSnapshotData.latestOutboundMessageBlockHeight ?? 0n
        );
        let latestInboundMessageBlockHeight = BigInt(
            previousSnapshotData.latestInboundMessageBlockHeight ?? 0n
        );
        if (inboundMessageBlocks.length > 0) {
            const lastInboundBlock =
                inboundMessageBlocks[inboundMessageBlocks.length - 1];
            latestInboundMessageBlockHash = hash(
                Codec.encode(lastInboundBlock, Type.MessageBlock)
            );
            latestInboundMessageBlockHeight = BigInt(
                lastInboundBlock.blockHeight ?? latestInboundMessageBlockHeight
            );
            totalDeposits = lastInboundBlock.totalBalance;
        }

        let outboundMessageBlock: MessageBlockStruct | undefined;

        if (outboundMessages.length > 0) {
            totalWithdrawals = await this.calculateTotalBalance(
                outboundMessages,
                totalWithdrawals
            );

            latestOutboundMessageBlockHeight =
                latestOutboundMessageBlockHeight + 1n;

            outboundMessageBlock = {
                previousBlockHash: latestOutboundMessageBlockHash,
                blockHeight: latestOutboundMessageBlockHeight,
                messages: outboundMessages,
                totalBalance: totalWithdrawals,
                timestamp: BigInt(timestamp)
            };

            latestOutboundMessageBlockHash = hash(
                Codec.encode(outboundMessageBlock, Type.MessageBlock)
            );
        }

        const stateSnapshot: StateSnapshotStruct = {
            forkId: coordinates.forkId,
            blockHeight: BigInt(coordinates.height),
            timestamp: timestamp,
            snapshotData: {
                originForkId,
                stateMachineStateHash: stateMachineStateHash,
                participants,
                latestInboundMessageBlockHash,
                latestInboundMessageBlockHeight,
                latestOutboundMessageBlockHash,
                latestOutboundMessageBlockHeight,
                totalDeposits,
                totalWithdrawals
            }
        };
        this.logger.debug(`Creating state snapshot #${coordinates.height}`, {
            args: {
                stateMachineStateHash,
                coordinates,
                timestamp,
                outboundMessagesLength: outboundMessages.length,
                outboundMessages: outboundMessages.map((message) =>
                    LoggerUtils.getMessageStructMeta(message)
                ),
                inboundMessageBlocksLength: inboundMessageBlocks.length,
                participants
            },
            previousSnapshotHash: previousStateSnapshot.hash,
            latestInboundMessageBlockHash,
            latestInboundMessageBlockHeight:
                latestInboundMessageBlockHeight.toString(),
            latestOutboundMessageBlockHash,
            latestOutboundMessageBlockHeight:
                latestOutboundMessageBlockHeight.toString(),
            totalDeposits: totalDeposits.toString(),
            totalWithdrawals: totalWithdrawals.toString(),
            stateSnapshot: LoggerUtils.getSnapshotMetadata(
                StateSnapshot.from(stateSnapshot)
            ),
            outboundMessageBlock: outboundMessageBlock
                ? LoggerUtils.getMessageBlockMetadata(outboundMessageBlock)
                : "",
            previousSnapshot: LoggerUtils.getSnapshotMetadata(
                previousStateSnapshot
            )
        });
        return {
            stateSnapshot: StateSnapshot.from(stateSnapshot),
            outboundMessageBlock
        };
    }

    /**
     * Applies the inbound messages to the state machine. The snapshot's
     * deposits come from the last inbound block's `totalBalance`
     * (`createStateSnapshot`). The publications of their contract events,
     * in order.
     */
    private async applyInboundMessageBlocks(
        inboundMessageBlocks: MessageBlockStruct[],
        stateMachine: ADiamondStateMachine
    ): Promise<(() => void)[]> {
        const callbacks: (() => void)[] = [];
        for (const messageBlock of inboundMessageBlocks) {
            this.logger.debug(
                `Applying inbound message block at height ${messageBlock.blockHeight} to state machine`
            );
            for (const message of messageBlock.messages) {
                this.logger.debug(
                    `Processing inbound message of type ${LoggerUtils.decodeMessageType(String(message.messageType))}`
                );
                const { success, successCallback } =
                    await stateMachine.processInboundMessage(message);
                if (!success) {
                    throw new Error("Failed to process inbound message");
                }
                callbacks.push(successCallback);
            }
        }
        return callbacks;
    }

    private computeParticipantChanges(
        previousParticipants: Address[],
        finalParticipants: Address[]
    ): ParticipantChanges {
        const previousSet = new Set(previousParticipants);
        const finalSet = new Set(finalParticipants);

        return {
            left: difference(previousSet, finalSet),
            joined: difference(finalSet, previousSet)
        };
    }

    private async calculateTotalBalance(
        balances: { balance: BalanceStruct }[],
        initialTotal: BalanceStruct
    ): Promise<BalanceStruct> {
        let total = initialTotal;

        for (const balance of balances) {
            total = await this.stateManager.diamondStateMachine.addBalance(
                total,
                balance.balance
            );
        }

        return total;
    }
}
