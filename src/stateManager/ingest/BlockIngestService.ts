import type StateManager from "../StateManager";
import type AValidationStrategy from "../validationStrategy/AValidationStrategy";
import { Block } from "@/models";
import {
    BlockPosition,
    type StateProofModule
} from "@/stateProof/StateProofModule";
import { BlockOrigin } from "@/storage/QueueStorage";
import { BlockValidationResult } from "@/types";
import { type BlockRun, getRunPredecessor } from "@/types/blockRun";
import { Address, Bytes } from "@/types/types";
import { Logger } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import { LoggerUtils } from "@/utils/LoggerUtils";
import P2pEventHooksUtils from "@/utils/P2pEventHooksUtils";

import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";

/**
 * Runs an inbound block confirmation through the verification pipeline and
 * commits it on success. Entered from the queue (`BlockQueueManager`) with a
 * source-attributed entry, or from a struct-only caller via
 * `onBlockConfirmationStruct`. A detached run (a `BlockRun` with a detached
 * `stateProof`: a sync's dry run or a dispute replay) runs on that proof and
 * the separate dry-run state machine alone: no queue, no live effect.
 */
export default class BlockIngestService {
    private readonly logger: Logger;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "BlockIngest" });
    }

    /**
     * Struct adapter for callers that replay confirmations outside the queue
     * (dispute replay, a sync's dry run): wraps into an entry with no
     * transport. Both pass the detached `stateProof`
     * (`StateProofModule.detached`) the block runs on, from its tip: a
     * committed block is appended to it, and a block it cannot process now
     * is not appended (the caller reads the detached proof). A dry run names
     * the peer that served the block as its `source`, so the strategy's side
     * effects punish it like a live sender; dispute replay has none.
     */
    public async onBlockConfirmationStruct(
        blockConfirmation: BlockConfirmationStruct,
        options: {
            validationStrategy: AValidationStrategy;
            stateProof: StateProofModule;
            source?: Address;
        }
    ): Promise<boolean> {
        // Same decoding as network intake: bytes that do not decode are
        // refused through the strategy, like an inauthentic block.
        const block = Block.tryFromBlockConfirmation(blockConfirmation);
        if (!block) {
            const strategy = options.validationStrategy;
            return this.rejectBlock(
                strategy,
                await strategy.authenticateBlockFailed(blockConfirmation),
                "onBlockConfirmationStruct - block does not decode",
                {
                    block: LoggerUtils.getBlockConfirmationStructMetadata(
                        blockConfirmation
                    )
                }
            );
        }
        const entry = this.stateManager.storage.queues.createEntry(
            block,
            options.source
                ? { origin: BlockOrigin.NETWORK, senderAddress: options.source }
                : { origin: BlockOrigin.PROOF }
        );
        return this.onBlockConfirmation(
            { entry, stateProof: options.stateProof },
            options
        );
    }

    // Passes the block confirmation through a verification pipeline.
    // The run's entry is the CRDT accumulation of the block up to
    // scheduling; the run is atomic over it and its source attribution.
    // returns true if the block is valid and the state transition is successful
    // returns false -> the calling context should disconnect from the peer
    public async onBlockConfirmation(
        run: BlockRun,
        options?: {
            validationStrategy?: AValidationStrategy;
        }
    ): Promise<boolean> {
        const sm = this.stateManager;
        const { entry } = run;
        const stateProof = sm.getStateProof(run);
        const stateMachine = sm.getStateMachine(run);
        let strategy: AValidationStrategy | undefined;
        let block: Block | undefined;
        let keepConnection: boolean | undefined;
        // The VM is advanced by applyTransaction below; every exit that doesn't
        // reach success() must restore it, or later validations run against a
        // state the channel never agreed on (e.g. a rotated-past turn index).
        let stateBeforeTransitionValidation: Bytes | undefined;
        let restoreReason = "aborted before success";

        try {
            await sm.mutex.lock({ taskName: "onBlockConfirmation" });
            strategy =
                options?.validationStrategy ||
                sm.getActiveValidationStrategy(entry.block);
            block = entry.block;

            if (run.stateProof) {
                // a dry run runs only a block of the detached proof's fork
                // that it does not hold (a held one gives its signatures).
                // Nothing is queued
                const position = stateProof.hasProof(block.forkId)
                    ? stateProof.locateBlock(block)
                    : undefined;
                if (position === BlockPosition.Retained)
                    stateProof.mergeSignatures(block);
                if (
                    position !== BlockPosition.Ahead &&
                    position !== BlockPosition.Conflicting
                ) {
                    keepConnection = true;
                    return keepConnection;
                }
            } else {
                // A fork transition can land while we wait for the mutex, so the
                // block's fork may no longer be current. Don't validate against the
                // wrong fork: drop it if this node left the fork, else restore the
                // entry for a timeout sync that proves the unfamiliar fork.
                if (block.forkId !== sm.forkId) {
                    if (!sm.blockQueueManager.isSettledAsOldEntry(entry))
                        sm.blockQueueManager.restoreQueuedEntry(run, strategy);
                    keepConnection = true; // not a peer fault
                    return keepConnection;
                }

                if (sm.blockQueueManager.isPastBlock(block)) {
                    sm.blockQueueManager.settlePastBlock(entry, strategy);
                    return true;
                }
            }

            // no slot left: the last milestone stays full at the chain's block
            // bound after finality and compaction, and its dispute was requested.
            // The block is not inspected, executed or committed, and it is
            // not the sender's fault. A detached run judges the received
            // history, not this proof: the bound does not stop it
            if (
                !run.stateProof &&
                stateProof.isAtMilestoneBound(block.forkId)
            ) {
                // logged by coordinates: block metadata recovers signers
                this.logger.info(
                    "onBlockConfirmation - block not accepted: the last milestone is at its block bound",
                    { forkId: block.forkId, height: block.height }
                );
                stateProof.requestBoundDispute(block.forkId);
                // the entry waits in the queue, a posted block included
                sm.blockQueueManager.keepAtBound(entry);
                keepConnection = true;
                return keepConnection;
            }

            let validationResult: BlockValidationResult =
                BlockValidationResult.SUCCESS;

            if (!block.isAuthentic) {
                validationResult = await strategy.authenticateBlockFailed(
                    block.blockConfirmationStruct
                );

                keepConnection = await this.rejectBlock(
                    strategy,
                    validationResult,
                    "onBlockConfirmation - authentication failed",
                    { blockHash: block.hash }
                );
                return keepConnection;
            }

            validationResult =
                await sm.validationService.normalizeConfirmationSignatures(
                    run,
                    strategy
                );
            if (validationResult !== BlockValidationResult.SUCCESS) {
                return strategy.interpretFinalValidationResult(
                    validationResult
                );
            }

            // a detached run positions its state machine at the block's
            // predecessor; live pipelines already hold it (blocks execute
            // in order)
            const predecessor = getRunPredecessor(run);
            if (predecessor) await stateMachine.setState(predecessor.state);

            validationResult =
                await sm.validationService.validateBlockConfirmation(
                    run,
                    strategy
                );

            if (validationResult !== BlockValidationResult.SUCCESS) {
                // handle all non-success actions
                keepConnection =
                    await strategy.interpretFinalValidationResult(
                        validationResult
                    );
                if (!keepConnection) {
                    this.logger.warn(
                        "onBlockConfirmation - validateBlockConfirmation failed",
                        {
                            strategy: strategy.name,
                            validationResult:
                                BlockValidationResult[validationResult],
                            block: LoggerUtils.getBlockMetadata(
                                block,
                                stateProof
                            )
                        }
                    );
                }
                return keepConnection;
            }

            // SUCCESS, continue with state transition validation

            const coordinates = block.coordinates;
            const previousStateSnapshot =
                predecessor?.snapshot ??
                sm.snapshotAssemblyService.getPreviousStateSnapshotOrThrow(
                    coordinates
                );
            const inboundMessageBlocks = block.messageBlocks;

            const brokenInboundChainBlock =
                sm.validationService.findBrokenInboundMessageChainBlock(
                    previousStateSnapshot,
                    inboundMessageBlocks
                );

            if (brokenInboundChainBlock) {
                validationResult =
                    await strategy.invalidStateTransitionDetected(run);
                keepConnection = await this.rejectBlock(
                    strategy,
                    validationResult,
                    "onBlockConfirmation - broken inbound chain",
                    {
                        block: LoggerUtils.getBlockMetadata(block, stateProof)
                    }
                );
                return keepConnection;
            }

            const forgedInboundMessageBlock =
                await sm.validationService.detectForgedInboundMessageBlock(
                    block
                );

            if (forgedInboundMessageBlock) {
                validationResult =
                    await strategy.forgedInboundMessageBlockDetected(
                        block,
                        forgedInboundMessageBlock
                    );
                keepConnection = await this.rejectBlock(
                    strategy,
                    validationResult,
                    "onBlockConfirmation - forged inbound message block",
                    {
                        block: LoggerUtils.getBlockMetadata(block, stateProof)
                    }
                );
                return keepConnection;
            }

            // only a run the chain establishes enters the shared store. A
            // run it cannot establish (pruned below a newer snapshot) is
            // rejected locally: the block is not executed, its messages are
            // not stored, and pruning gives no verdict on the sender
            if (
                !(await sm.validationService.isConsumedInboundRunEstablished(
                    block,
                    previousStateSnapshot
                ))
            ) {
                this.logger.warn(
                    "onBlockConfirmation - block not accepted: the chain cannot establish its inbound run",
                    {
                        block: LoggerUtils.getBlockMetadata(block, stateProof)
                    }
                );
                keepConnection = true;
                return keepConnection;
            }

            // a detached run sets its predecessor state itself on the
            // separate state machine: no restore
            if (!run.stateProof)
                stateBeforeTransitionValidation = await stateMachine.getState();

            const assembled =
                await sm.snapshotAssemblyService.assembleFromTransaction(
                    coordinates,
                    block.tx,
                    previousStateSnapshot,
                    inboundMessageBlocks,
                    block.timestamp,
                    stateMachine
                );

            if (!assembled.success) {
                restoreReason = "state transition failed";
                validationResult =
                    await strategy.invalidStateTransitionDetected(run);
                keepConnection = await this.rejectBlock(
                    strategy,
                    validationResult,
                    "onBlockConfirmation - state transition failed",
                    {
                        block: LoggerUtils.getBlockMetadata(block, stateProof)
                    }
                );
                return keepConnection;
            }

            const { stateSnapshot, union } = assembled;

            // the block's inbound height is its snapshot's, as the replay
            // check on chain requires
            if (
                stateSnapshot.hash !== block.stateSnapshotHash ||
                block.inboundHeight !==
                    stateSnapshot.latestInboundMessageBlockHeight
            ) {
                restoreReason = "state snapshot hash mismatch";
                validationResult =
                    await strategy.invalidStateTransitionDetected(run);
                keepConnection = await this.rejectBlock(
                    strategy,
                    validationResult,
                    "onBlockConfirmation - state snapshot hash mismatch",
                    {
                        block: LoggerUtils.getBlockMetadata(block, stateProof)
                    }
                );
                return keepConnection;
            }

            // a live copy is relayed only by peers in the block's
            // participant union (`ValidationService.admitRelays`); a
            // detached run replays served or disputed history, no relay
            if (!run.stateProof) {
                const admitted = await sm.validationService.admitRelays(
                    entry,
                    union
                );
                if (!admitted) {
                    restoreReason = "every relay refused";
                    keepConnection = false;
                    return keepConnection;
                }
                run = { entry: admitted };
                block = admitted.block;
            }

            // every signer must be in the block's participant union
            const unexpectedSignatures =
                sm.validationService.getSignaturesOutsideUnion(
                    block,
                    block.allSignatures,
                    union
                );
            if (unexpectedSignatures.size > 0) {
                const signedBlock = block;
                restoreReason = "signers not in participant union";
                validationResult = await strategy.notAllSingersAreParticipants(
                    run,
                    unexpectedSignatures,
                    stateSnapshot
                );
                this.logger.warn(
                    "onBlockConfirmation - signers outside the participant union",
                    {
                        strategy: strategy.name,
                        validationResult:
                            BlockValidationResult[validationResult],
                        block: LoggerUtils.getBlockMetadata(block, stateProof),
                        author: block.signerAddress,
                        unexpectedSigners: [...unexpectedSignatures].map(
                            (signature) =>
                                signedBlock.signatureToAddress(signature)
                        ),
                        allowedSigners: union
                    }
                );
                if (validationResult !== BlockValidationResult.SUCCESS) {
                    keepConnection =
                        await strategy.interpretFinalValidationResult(
                            validationResult
                        );
                    return keepConnection;
                }
                // SUCCESS: the strategy stripped the stray signatures and cut
                // their byzantine senders — continue with the valid ones.
            }

            // All validations passed - proceed with success action
            await sm.blockCommitService.success(block, assembled, {
                stateProof,
                onBlockCommitted: () => {
                    // The VM keeps the advanced state once the block is
                    // stored - post-commit side-effect failures must not
                    // rewind it behind storage.
                    stateBeforeTransitionValidation = undefined;
                }
            });
            const blockMeta = LoggerUtils.getBlockMetadata(block, stateProof);
            this.logger.info(
                `onBlockConfirmation - success - ${blockMeta.blockHeight}`,
                {
                    strategy: strategy.name,
                    block: blockMeta
                }
            );
            keepConnection = true;
            return keepConnection;
        } catch (error) {
            this.logger.error("onBlockConfirmation - error", {
                strategy: strategy?.name,
                channelId: sm.channelId,
                blockHash: block?.hash,
                error: errorMessage(error),
                stack: error instanceof Error ? error.stack : undefined
            });
            throw error;
        } finally {
            // Any exit that advanced the VM without reaching success() —
            // validation aborts and thrown errors alike — must revert it before
            // the mutex frees the next task to run against the dirty state.
            if (stateBeforeTransitionValidation !== undefined) {
                await sm.snapshotAssemblyService.restoreState(
                    stateBeforeTransitionValidation,
                    restoreReason,
                    block
                );
            }
            // the queue drains its next height after this entry
            // (`BlockQueueManager.executeQueuedEntry`)
            sm.mutex.unlock({ scheduleNextAsMacroTask: true });
            if (!run.stateProof && block && keepConnection !== undefined) {
                P2pEventHooksUtils.notifyBlockConfirmationProcessed({
                    blockHash: block.hash,
                    keepConnection,
                    p2pEventHooks: sm.p2pEventHooks
                });
            }
        }
    }

    /**
     * Log the deviation and let the strategy decide whether the transport
     * survives it. Shared by the reject paths whose handling is identical.
     */
    private async rejectBlock(
        strategy: AValidationStrategy,
        validationResult: BlockValidationResult,
        message: string,
        meta: Record<string, unknown>
    ): Promise<boolean> {
        this.logger.warn(message, {
            strategy: strategy.name,
            validationResult: BlockValidationResult[validationResult],
            ...meta
        });
        return strategy.interpretFinalValidationResult(validationResult);
    }
}
