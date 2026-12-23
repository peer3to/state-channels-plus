import AValidationStrategy from "../validationStrategy/AValidationStrategy";

import Clock from "@/Clock";
import { Block, StateSnapshot } from "@/models";
import type StateManager from "@/stateManager";
import type { StateProofModule } from "@/stateProof/StateProofModule";
import {
    getSourcePeers,
    withoutSources,
    type QueuedBlockEntry
} from "@/storage/QueueStorage";
import {
    BlockValidationResult,
    Status,
    firstBlockGrace,
    timeoutWaitTime
} from "@/types";
import { type BlockRun, getRunPredecessor } from "@/types/blockRun";
import { isCommittedParticipantStatus } from "@/types/flags";
import {
    Address,
    ChannelId,
    ForkId,
    Timestamp,
    Signature
} from "@/types/types";
import { Codec, hash, Logger, Type } from "@/utils";
import { addressesEqual } from "@/utils/address";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { DisputeWindowStructOutput } from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";

import { ZeroHash } from "ethers";

export enum OnChainPostTiming {
    NOT_POSTED,
    ON_TIME,
    TOO_LATE
}

export default class ValidationService {
    private readonly logger: Logger;
    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "ValidationService" });
    }

    public async normalizeConfirmationSignatures(
        run: BlockRun,
        strategy: AValidationStrategy
    ): Promise<BlockValidationResult> {
        const malformed = new Set<Signature>();
        for (const signature of run.entry.block.confirmationSignatures) {
            try {
                // recovery is synchronous; `Address` admits a promise type
                void run.entry.block.signatureToAddress(signature);
            } catch {
                malformed.add(signature);
            }
        }
        return malformed.size
            ? strategy.malformedConfirmationSignatures(run, malformed)
            : BlockValidationResult.SUCCESS;
    }

    public async validateBlockConfirmation(
        run: BlockRun,
        strategy: AValidationStrategy
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        const stateProof = this.stateManager.getStateProof(run);
        // Check is correct channel
        if (
            !this.stateManager.channelId ||
            block.channelId != this.stateManager.channelId
        ) {
            this.logger.warn("validateBlockConfirmation - wrong channel", {
                strategy: strategy.name,
                stateManagerChannelId: String(this.stateManager.channelId),
                blockChannelId: String(block.channelId),
                block: LoggerUtils.getBlockMetadata(block, stateProof)
            });
            return await strategy.wrongChannel(block);
        }

        // Check if channel is open: a dry run runs on its detached fork
        if (
            !this.isChannelOpen(
                run.stateProof ? block.forkId : this.stateManager.forkId
            )
        ) {
            this.logger.warn("validateBlockConfirmation - channel not opened", {
                strategy: strategy.name,
                stateManagerForkId: String(this.stateManager.forkId),
                block: LoggerUtils.getBlockMetadata(block, stateProof)
            });
            return await strategy.channelNotOpened(run);
        }

        // Author is a participant; SUCCESS continues the remaining checks
        if (!(await this.isBlockAuthorParticipant(run))) {
            this.logger.warn(
                "validateBlockConfirmation - author is not participant",
                {
                    strategy: strategy.name,
                    block: LoggerUtils.getBlockMetadata(block, stateProof)
                }
            );
            const authorResult =
                await strategy.blockAuthorIsNotParticipant(run);
            if (authorResult !== BlockValidationResult.SUCCESS)
                return authorResult;
        }

        // Check conflicting block
        const conflictResult = await this.checkConflictingBlock(run, strategy);
        if (conflictResult !== BlockValidationResult.SUCCESS) {
            this.logger.warn("validateBlockConfirmation - conflicting block", {
                strategy: strategy.name,
                block: LoggerUtils.getBlockMetadata(block, stateProof)
            });
            return conflictResult;
        }

        // a local freeze does not stop a dry run on a detached proof: only
        // the chain's dispute does
        if (
            strategy.enforcesLiveForkAndOrderingGates &&
            (run.stateProof
                ? await this.isForkDisputedOnChain(
                      block.channelId,
                      block.forkId
                  )
                : await this.isDisputedFork(block.forkId, block.channelId))
        ) {
            this.logger.warn("validateBlockConfirmation - fork disputed", {
                strategy: strategy.name,
                block: LoggerUtils.getBlockMetadata(block, stateProof)
            });
            return await strategy.blockForkIsDisputed(run);
        }

        // isNext
        const expectedNextHeight = stateProof.getNextBlockHeight(block.forkId);
        if (
            strategy.enforcesLiveForkAndOrderingGates &&
            block.height > expectedNextHeight
        ) {
            this.logger.warn(
                "validateBlockConfirmation - block is in the future",
                {
                    strategy: strategy.name,
                    expectedNextHeight,
                    block: LoggerUtils.getBlockMetadata(block, stateProof)
                }
            );
            return await strategy.blockIsNotNextAndIsInTheFuture(run);
        }

        // Is linked
        if (!this.isLinked(block, this.previousOf(run))) {
            // if first produced block (block one) -> it does not link to block zero: wrong genesis fraud proof
            if (block.height === 1) {
                this.logger.warn("validateBlockConfirmation - wrong genesis", {
                    strategy: strategy.name,
                    block: LoggerUtils.getBlockMetadata(block, stateProof)
                });
                return await strategy.wrongGenesisDetected(run);
            }
            this.logger.warn("validateBlockConfirmation - block not linked", {
                strategy: strategy.name,
                block: LoggerUtils.getBlockMetadata(block, stateProof)
            });
            return await strategy.blockIsNotLinkedAndIsNotFirstBlock(run);
        }

        // isNextLeader - the state machine holds the block's predecessor state
        // (dispute replay and a dry run position it in BlockIngestService)
        const nextLeader = await this.stateManager
            .getStateMachine(run)
            .getNextToWrite();
        if (nextLeader !== block.author) {
            this.logger.warn(
                "validateBlockConfirmation - unexpected next leader",
                {
                    strategy: strategy.name,
                    block: LoggerUtils.getBlockMetadata(block, stateProof),
                    expectedNextLeader: nextLeader,
                    expectedNextHeight,
                    expectedForkId: this.stateManager.forkId
                }
            );
            return await strategy.invalidStateTransitionDetected(run);
        }

        // Time logic
        const timeResult = await this.validateTimeLogic(run, strategy);

        if (timeResult !== BlockValidationResult.SUCCESS) {
            this.logger.warn("Time validation failed", {
                strategy: strategy.name,
                validationResult: LoggerUtils.enumToString(
                    BlockValidationResult,
                    timeResult
                ),
                blockHeight: block.height
            });
        }
        return timeResult;
    }

    /**
     * The relay rule: `entry` without the sources outside the block's
     * participant `union`; each is punished, and what only it supplied is
     * not merged. Only a peer in a block's participant union relays it (a
     * participant signs and relays only the blocks whose union holds it),
     * so a pending joiner relaying a block from before its join is
     * refused. A copy the chain posted is not a relay: it stays, with its
     * posting time. Undefined when nothing but refused relays supplied the
     * block, or the channel is no longer followed.
     */
    public async admitRelays(
        entry: QueuedBlockEntry,
        union: readonly Address[]
    ): Promise<QueuedBlockEntry | undefined> {
        const sources = getSourcePeers(entry);
        const refused = new Set(
            [...sources].filter(
                (source) =>
                    !union.some((participant) =>
                        addressesEqual(participant, source)
                    )
            )
        );
        if (refused.size === 0) return entry;
        await this.stateManager.membershipService.punishOffenders(
            refused,
            "relayed a block whose participant union excludes it"
        );
        const isPostedOnChain = entry.block.onChainTimestamp !== undefined;
        if (
            (refused.size === sources.size && !isPostedOnChain) ||
            !this.isChannelEngaged()
        )
            return undefined;
        return withoutSources(entry, refused);
    }

    /**
     * The signatures of `block` among `signatures` whose signer is outside
     * the block's participant `union` (checksummed, as recovered).
     */
    public getSignaturesOutsideUnion(
        block: Block,
        signatures: Iterable<Signature>,
        union: readonly Address[]
    ): Set<Signature> {
        const members = new Set(union);
        return new Set(
            [...signatures].filter(
                (signature) => !members.has(block.signatureToAddress(signature))
            )
        );
    }

    /** The channel is still followed: not aborted and not closed. */
    public isChannelEngaged(): boolean {
        const sm = this.stateManager;
        return sm.abortFlush === undefined && sm.status !== Status.NOT_OPENED;
    }

    // ────────────────────── VALIDATION METHODS ─────────────────────

    public isChannelOpen(forkId: ForkId): boolean {
        return forkId !== ZeroHash;
    }

    /**
     * The per-block ingest gate: the fork is disputed locally, or the chain
     * holds its dispute. That chain read can run under the validation mutex,
     * so it can wait for the light client's block.
     */
    public async isDisputedFork(
        forkId: ForkId,
        channelId: ChannelId
    ): Promise<boolean> {
        if (this.isDisputedLocally(forkId)) return true;
        return this.isForkDisputedOnChain(channelId, forkId);
    }

    /**
     * Whether a spectator aborted on `window`, the chain's dispute window of
     * `forkId`: one the chain holds and has not reduced is active. A
     * spectator cannot rely on holding what that reduction needs, so it
     * neither schedules nor waits for it: it aborts at once. A reduced
     * window is followed through its reduction. A participant or pending
     * participant never aborts here.
     */
    public isAbortedOnWindow(
        forkId: ForkId,
        window: DisputeWindowStructOutput | undefined
    ): boolean {
        const sm = this.stateManager;
        if (
            isCommittedParticipantStatus(sm.status) ||
            !window ||
            window.evidence.creationTimestamp === 0n ||
            window.reducedResult.forkId !== ZeroHash
        )
            return false;
        sm.abortSpectator(`an active dispute of fork ${forkId} is on chain`);
        return true;
    }

    /**
     * Whether the chain holds a dispute of `forkId`.
     */
    public async isForkDisputedOnChain(
        channelId: ChannelId,
        forkId: ForkId
    ): Promise<boolean> {
        return await this.stateManager.stateChannelManagerContract.isForkDisputed(
            channelId,
            forkId
        );
    }

    /**
     * A fork this node left itself: not current, and its proof held or
     * deleted at its reduction's on-chain cleanup boundary. No chain read,
     * so it is decided synchronously. A fork known only from the chain or
     * from leftover data (a stored dispute, a genesis snapshot, reduction
     * inputs) is not one: it is unfamiliar, and its sender proves it by sync.
     */
    public isKnownStaleForkLocally(forkId: ForkId): boolean {
        const sm = this.stateManager;
        if (forkId === sm.forkId || forkId === ZeroHash) return false;
        return (
            this.stateManager.stateProof.hasProof(forkId) ||
            sm.reductionManager.isDeletedReducedFork(forkId)
        );
    }

    /** This peer disputes the fork, or a dispute of it is stored: no chain read. */
    public isDisputedLocally(forkId: ForkId): boolean {
        return (
            this.stateManager.storage.disputes.didIDispute(forkId) ||
            this.stateManager.storage.disputes.hasDispute(forkId)
        );
    }

    /**
     * Did the author invent an inbound message block? A carried inbound block
     * is legitimate if we already store it locally or the chain cannot show it
     * was never committed (stored, or at/below the snapshot's inbound head).
     */
    public async detectForgedInboundMessageBlock(
        block: Block
    ): Promise<MessageBlockStruct | undefined> {
        if (block.messageBlocks.length === 0) {
            return undefined;
        }

        for (const inboundBlock of block.messageBlocks) {
            const inboundBlockHash = hash(
                Codec.encode(inboundBlock, Type.MessageBlock)
            );

            const existsLocally =
                this.stateManager.storage.inboundMessages.getMessageBlock(
                    inboundBlockHash
                );
            if (existsLocally) {
                continue;
            }

            const isUncommitted =
                await this.stateManager.stateChannelManagerContract.isUncommittedInboundMessageBlock(
                    this.stateManager.channelId,
                    inboundBlock
                );

            if (isUncommitted) {
                return inboundBlock;
            }
        }

        return undefined;
    }

    /**
     * Whether the chain establishes the inbound run `block` consumes. A run
     * held locally needs nothing; otherwise the chain's
     * InboundMessagesProcessed logs are recovered into the shared store,
     * and what is recovered stays there also when the block later fails. A
     * carried run the chain cannot establish (pruned at or below a newer
     * snapshot's inbound head) never enters the store, and the block is not
     * executed on it.
     */
    public async isConsumedInboundRunEstablished(
        block: Block,
        previousStateSnapshot: StateSnapshot
    ): Promise<boolean> {
        const { messageBlocks } = block;
        if (messageBlocks.length === 0) return true;
        const run =
            await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                hash(
                    Codec.encode(
                        messageBlocks[messageBlocks.length - 1],
                        Type.MessageBlock
                    )
                ),
                previousStateSnapshot.latestInboundMessageBlockHash,
                previousStateSnapshot.timestamp
            );
        return run !== undefined;
    }

    public findBrokenInboundMessageChainBlock(
        previousStateSnapshot: StateSnapshot,
        inboundMessageBlocks: MessageBlockStruct[]
    ): MessageBlockStruct | undefined {
        if (inboundMessageBlocks.length === 0) {
            return undefined;
        }

        let expectedPreviousHash =
            previousStateSnapshot.snapshotData.latestInboundMessageBlockHash ??
            ZeroHash;
        let expectedHeight = BigInt(
            previousStateSnapshot.snapshotData
                .latestInboundMessageBlockHeight ?? 0n
        );

        for (const inboundBlock of inboundMessageBlocks) {
            if (inboundBlock.previousBlockHash !== expectedPreviousHash) {
                return inboundBlock;
            }
            expectedHeight += 1n;
            if (BigInt(inboundBlock.blockHeight ?? 0n) !== expectedHeight) {
                return inboundBlock;
            }
            expectedPreviousHash = hash(
                Codec.encode(inboundBlock, Type.MessageBlock)
            );
        }

        return undefined;
    }

    // ────────────────────── Helpers ─────────────────────

    /** What the run's block is judged from: its replay predecessor, else the history below it. */
    private previousOf(run: BlockRun): {
        block?: Block;
        snapshot?: StateSnapshot;
    } {
        return (
            getRunPredecessor(run) ??
            this.stateManager
                .getStateProof(run)
                .getPrevious(run.entry.block.coordinates)
        );
    }

    private async isBlockAuthorParticipant(run: BlockRun): Promise<boolean> {
        const { block } = run.entry;
        const channelId = block.channelId;
        const previousSnapshot = this.previousOf(run).snapshot;

        if (!previousSnapshot) {
            // No local anchor to bind against - fall back to the on-chain union.
            return (
                await this.stateManager.membershipService.getOnChainParticipantUnion(
                    channelId
                )
            ).includes(block.author);
        }

        // The author counts if it is in the previous snapshot, or in the block's
        // declared resulting snapshot bound to the block's coordinates.
        const resultingSnapshot = this.stateManager
            .getStateProof(run)
            .getSnapshot(block.stateSnapshotHash);
        // No declared snapshot in storage -> an empty snapshot contributes no
        // participants, so the check degrades to the previous snapshot alone.
        return await this.stateManager.diamondStateMachine.localUtilityChecks.isBlockAuthorParticipant(
            block.blockStruct,
            previousSnapshot.toStruct(),
            (resultingSnapshot ?? StateSnapshot.empty()).toStruct()
        );
    }

    /**
     * When the block's calldata was posted on chain, against its deadline.
     * Without a stored on-chain timestamp it is recovered from the chain only
     * when `shouldRecoverFromChain`: for a block received within agreementTime a
     * post found now is never too late, so the read cannot change its verdict.
     */
    private async getOnChainPostTiming(
        previousTimestamp: Timestamp,
        block: Block,
        shouldRecoverFromChain: boolean,
        stateProof: StateProofModule
    ): Promise<OnChainPostTiming> {
        const storedOnChainTimestamp = this.getStoredOnChainTimestamp(
            block,
            stateProof
        );
        if (storedOnChainTimestamp !== undefined) {
            block.onChainTimestamp = storedOnChainTimestamp;
        }

        // a block received in time is not posted too late: nothing to fetch
        if (block.onChainTimestamp === undefined && !shouldRecoverFromChain)
            return OnChainPostTiming.NOT_POSTED;

        // if doesn't have on-chain timestamp try and fetch it
        if (block.onChainTimestamp === undefined) {
            await this.stateManager.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
                block.forkId,
                block.height,
                block.author
            );

            const onChainTimestamp = this.getStoredOnChainTimestamp(
                block,
                stateProof
            );

            if (onChainTimestamp === undefined) {
                return OnChainPostTiming.NOT_POSTED;
            }
            block.onChainTimestamp = onChainTimestamp;
            stateProof.setOnChainTimestamp(block.hash, onChainTimestamp);
        }

        // => Block has on-chain timestamp

        const maxAllowedTimestamp =
            previousTimestamp +
            timeoutWaitTime(this.stateManager.timeConfig, block.height);

        if (block.onChainTimestamp > maxAllowedTimestamp) {
            return OnChainPostTiming.TOO_LATE;
        }

        return OnChainPostTiming.ON_TIME;
    }

    private getStoredOnChainTimestamp(
        block: Block,
        stateProof: StateProofModule
    ): Timestamp | undefined {
        return (
            stateProof.getBlock(block.hash)?.onChainTimestamp ??
            this.stateManager.storage.blockCalldata.getMatchingBlockCalldata(
                block
            )?.onChainTimestamp ??
            block.onChainTimestamp
        );
    }

    /** `block` extends `previous`'s block (block one extends block zero). */
    private isLinked(block: Block, previous: { block?: Block }): boolean {
        return previous.block?.hash === block.previousBlockHash;
    }

    private async checkConflictingBlock(
        run: BlockRun,
        strategy: AValidationStrategy
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        const stateProof = this.stateManager.getStateProof(run);
        // conflicting block ?
        const maybePreExistingBlock = stateProof.getBlock(
            block.forkId,
            block.height
        );

        // an identical stored block (dispute replay re-judges it) is no conflict
        if (!maybePreExistingBlock || maybePreExistingBlock.hash === block.hash)
            return BlockValidationResult.SUCCESS;

        // name change for clarity, it isn't a maybe anymore
        const conflictingBlock = maybePreExistingBlock;

        if (conflictingBlock.author === block.author) {
            this.logger.warn("checkConflictingBlock - double sign detected", {
                block: LoggerUtils.getBlockMetadata(block, stateProof)
            });
            return await strategy.doubleSignDetected(conflictingBlock, block);
        }

        // signers of both our retained run and the block signed conflicting
        // histories: provable whether or not the block links
        const histories =
            await this.stateManager.fraudProofService.findConflictingHistories(
                [block],
                stateProof
            );
        if (histories) {
            this.logger.warn(
                "checkConflictingBlock - conflicting histories signed",
                {
                    block: LoggerUtils.getBlockMetadata(block, stateProof),
                    slashes: histories.slashes
                }
            );
            const historiesResult = await strategy.conflictingHistoriesDetected(
                block,
                histories.proof,
                histories.slashes
            );
            if (historiesResult !== BlockValidationResult.SUCCESS)
                return historiesResult;
        }

        const isLinked = this.isLinked(
            block,
            stateProof.getPrevious(block.coordinates)
        );
        // If not linked we can't slash since the peer could have been building on the wrong 'reality' since someone performed a double sign
        if (isLinked) {
            this.logger.warn(
                "checkConflictingBlock - isLinked but conflict detected",
                {
                    block: LoggerUtils.getBlockMetadata(block, stateProof)
                }
            );
            return await strategy.invalidStateTransitionDetected(run);
        }

        // if first produced block (block one) -> it does not link to block zero: wrong genesis
        if (conflictingBlock.height === 1) {
            this.logger.warn("checkConflictingBlock - wrong genesis detected", {
                block: LoggerUtils.getBlockMetadata(block, stateProof)
            });
            return await strategy.wrongGenesisDetected(run);
        }

        return await strategy.conflictingButNotLinkedBlockDetected(run);
    }

    /**
     * Recover the previous block's calldata from the chain and, when it
     * matches, record its on-chain timestamp on the block and in the proof.
     */
    private async recoverPreviousOnChainTimestamp(
        previousBlock: Block,
        stateProof: StateProofModule
    ): Promise<void> {
        await this.stateManager.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
            previousBlock.forkId,
            previousBlock.height,
            previousBlock.author
        );

        const recoveredPreviousCalldata =
            this.stateManager.storage.blockCalldata.getMatchingBlockCalldata(
                previousBlock
            );
        if (recoveredPreviousCalldata) {
            previousBlock.onChainTimestamp =
                recoveredPreviousCalldata.onChainTimestamp;
            stateProof.setOnChainTimestamp(
                previousBlock.hash,
                recoveredPreviousCalldata.onChainTimestamp
            );
        }
    }

    /**
     * Ensure block.timestamp is within the allowed
     * p2pTime window of the previous timestamp, optionally
     * fetching a better on-chain timestamp if needed.
     */
    private async validateTimeLogic(
        run: BlockRun,
        strategy: AValidationStrategy
    ): Promise<BlockValidationResult> {
        const { block } = run.entry;
        const stateProof = this.stateManager.getStateProof(run);
        const nowSeconds = Clock.getTimeInSeconds();

        // the previous block: the block is linked (block zero carries the
        // genesis timestamp and has no author to post it)
        const previousBlock = this.previousOf(run).block!;
        // The chain reads the previous block's on-chain timestamp from the
        // proof (0 = unknown): when the chain holds that block's calldata
        // but this peer has not recovered it, recover it before asking.
        let isValidTimestamp: boolean;
        if (
            !previousBlock.isGenesis &&
            previousBlock.onChainTimestamp === undefined
        ) {
            // one call for the commitment read and the timestamp check: two
            // reads at the head can see the calldata appear between them
            const read = await this.readCommitmentAndTimestampCheck(
                block,
                previousBlock
            );
            if (read.isCommitted) {
                await this.recoverPreviousOnChainTimestamp(
                    previousBlock,
                    stateProof
                );
                isValidTimestamp = await this.isValidTimestamp(
                    block,
                    previousBlock
                );
            } else isValidTimestamp = read.isValidTimestamp;
        } else
            isValidTimestamp = await this.isValidTimestamp(
                block,
                previousBlock
            );
        const previousTimestamp = previousBlock.getRelevantTimestamp(
            block.author
        );
        const previousOriginalTimestamp = previousBlock.timestamp;

        if (!isValidTimestamp) {
            const graceSeconds = firstBlockGrace(
                this.stateManager.timeConfig,
                block.height
            );
            const violatedRule =
                block.height === 1
                    ? "timestamp >= previousOriginalTimestamp && timestamp <= previousTimestamp + evidenceTime + p2pTime"
                    : "timestamp >= previousOriginalTimestamp && timestamp <= previousTimestamp + p2pTime";

            // if first produced block or previous block has on-chain timestamp -> we have all the data (best timestamp) -> safe to create a fraud proof
            if (
                // first produced block: block zero carries the genesis timestamp and is never posted
                previousBlock.isGenesis ||
                //  previous block has on-chain timestamp
                previousBlock.onChainTimestamp !== undefined
            ) {
                // Already has best timestamp - persist InvalidTimestamp fraud proof
                LoggerUtils.logTimeValidationFailed(this.logger, {
                    block,
                    nowSeconds,
                    validationResult: BlockValidationResult.DISPUTE,
                    checkType: "objective",
                    allowedSkewSeconds:
                        graceSeconds + this.stateManager.timeConfig.p2pTime,
                    violatedRule,
                    previousTimestamp,
                    previousOriginalTimestamp
                });
                return await strategy.objectiveInvalidTimestampDetected(run);
            }

            // Try on-chain query to schedule validation for the previous block.
            await this.recoverPreviousOnChainTimestamp(
                previousBlock,
                stateProof
            );

            const previousBlockOnChainTimestamp =
                stateProof.getBlock(previousBlock.hash)?.onChainTimestamp ??
                previousBlock.onChainTimestamp;

            // if previousBlockOnChainTimestamp not set/updated or less than previousTimestamp -> we have the best timestamp already -> safe to create a fraud proof
            if (
                !previousBlockOnChainTimestamp ||
                previousBlockOnChainTimestamp <= previousTimestamp
            ) {
                // False - persist InvalidTimestamp fraud proof
                // Re-check which rule was violated (previousTimestamp may have changed, but we already computed violatedRule above)
                LoggerUtils.logTimeValidationFailed(this.logger, {
                    block,
                    nowSeconds,
                    validationResult: BlockValidationResult.DISPUTE,
                    checkType: "objective",
                    allowedSkewSeconds:
                        graceSeconds + this.stateManager.timeConfig.p2pTime,
                    violatedRule,
                    previousTimestamp,
                    previousOriginalTimestamp
                });
                return await strategy.objectiveInvalidTimestampDetected(run);
            }

            // True - Update the previous block with the on-chain timestamp (the proof already has it)
            previousBlock.onChainTimestamp = previousBlockOnChainTimestamp;

            // previousBlockOnChainTimestamp set - rerun validation - this time we have all the data to deduct the result
            return this.validateTimeLogic(run, strategy);
        }

        const receivedWithinAgreementTime =
            Math.abs(nowSeconds - block.timestamp) <=
            this.stateManager.timeConfig.agreementTime;

        // OBJECTIVE: Check if block was posted too late on-chain
        const onChainPostTiming = await this.getOnChainPostTiming(
            previousTimestamp,
            block,
            !receivedWithinAgreementTime,
            stateProof
        );
        if (onChainPostTiming === OnChainPostTiming.TOO_LATE) {
            const validationResult = await strategy.latePostDetected(run);
            // a pipeline that accepts the block has no failure to log
            if (validationResult === BlockValidationResult.SUCCESS)
                return validationResult;
            LoggerUtils.logTimeValidationFailed(this.logger, {
                block,
                nowSeconds,
                validationResult,
                checkType: "objective",
                allowedSkewSeconds: timeoutWaitTime(
                    this.stateManager.timeConfig,
                    block.height
                ),
                violatedRule:
                    block.height === 1
                        ? "onChainTimestamp <= previousTimestamp + evidenceTime + p2pTime + agreementTime + chainFallbackTime"
                        : "onChainTimestamp <= previousTimestamp + p2pTime + agreementTime + chainFallbackTime",
                previousTimestamp,
                previousOriginalTimestamp
            });
            return validationResult;
        }

        if (onChainPostTiming === OnChainPostTiming.ON_TIME) {
            LoggerUtils.logSubjectiveTimeValidationSucceeded(this.logger, {
                block,
                strategyName: strategy.name,
                validationPath: "on-chain-post-on-time",
                nowSeconds,
                agreementTimeSeconds: this.stateManager.timeConfig.agreementTime
            });
            return BlockValidationResult.SUCCESS;
        }

        // SUBJECTIVE: hasOnChainTimestamp check. A block replayed from a
        // verified synchronization proof is proven history, not a live
        // arrival: the agreement-window judgment does not apply to it, or a
        // suffix older than one window could never be applied.
        if (!receivedWithinAgreementTime) {
            return await strategy.subjectiveInvalidTimestampDetected(block);
        }

        LoggerUtils.logSubjectiveTimeValidationSucceeded(this.logger, {
            block,
            strategyName: strategy.name,
            validationPath: "subjective-window",
            nowSeconds,
            agreementTimeSeconds: this.stateManager.timeConfig.agreementTime
        });

        return BlockValidationResult.SUCCESS;
    }

    /**
     * The chain's timestamp check of `block` (`hasInvalidTimestamp`) on the
     * proof built from what this peer holds of `previousBlock`.
     */
    private async isValidTimestamp(
        block: Block,
        previousBlock: Block
    ): Promise<boolean> {
        return !(await this.stateManager.stateChannelManagerContract.hasInvalidTimestamp(
            this.stateManager.fraudProofService.buildInvalidTimestampProof(
                block,
                previousBlock
            )
        ));
    }

    /**
     * Whether the chain holds `previousBlock`'s calldata, and the chain's
     * timestamp check of `block` without its on-chain timestamp, in one
     * call at the head.
     */
    private async readCommitmentAndTimestampCheck(
        block: Block,
        previousBlock: Block
    ): Promise<{ isCommitted: boolean; isValidTimestamp: boolean }> {
        const contract = this.stateManager.stateChannelManagerContract;
        const [commitmentResult, timestampResult] =
            await contract.multicall.staticCall([
                contract.interface.encodeFunctionData(
                    "getBlockCallDataCommitment",
                    [
                        block.channelId,
                        previousBlock.forkId,
                        previousBlock.height,
                        previousBlock.author
                    ]
                ),
                contract.interface.encodeFunctionData("hasInvalidTimestamp", [
                    this.stateManager.fraudProofService.buildInvalidTimestampProof(
                        block,
                        previousBlock
                    )
                ])
            ]);
        const [isCommitted] = contract.interface.decodeFunctionResult(
            "getBlockCallDataCommitment",
            commitmentResult
        );
        const [hasInvalidTimestamp] = contract.interface.decodeFunctionResult(
            "hasInvalidTimestamp",
            timestampResult
        );
        return { isCommitted, isValidTimestamp: !hasInvalidTimestamp };
    }
}
