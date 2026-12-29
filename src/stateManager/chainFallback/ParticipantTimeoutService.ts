import type StateManager from "../StateManager";
import Clock from "@/Clock";

import type { Block } from "@/models";
import { earliestTimeoutTimestamp } from "@/types";
import { Address, BlockHeight, Bytes, ForkId, Timestamp } from "@/types/types";
import { Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { TimeoutStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ZeroAddress } from "ethers";

/** The delay of a fixed recheck of a participant timeout. */
export const TIMEOUT_RECHECK_DELAY_MS = 1000;

// scheduleCheck reason when the latest block does not settle the timeout yet
export const UNCERTAIN_TIMEOUT_RECHECK_REASON =
    "timeoutParticipantBeforeCertain";
// scheduleCheck reason when the predecessor posted during timeout construction
export const PREDECESSOR_POSTED_RECHECK_REASON =
    "timeoutParticipantAfterPredecessorPosted";

/**
 * Owns the participant-timeout check: schedules it, decides whether the
 * deadline really passed (including the on-chain calldata races that grant the
 * writer extra time), and turns a genuine timeout into a dispute.
 */
export default class ParticipantTimeoutService {
    private readonly logger: Logger;
    /** The check that came due during the freeze. */
    private checkAfterFreeze?: () => void;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "ParticipantTimeout" });
    }

    /**
     * Single owner for scheduling a timeout check. `reason` prefixes the task
     * label so the scheduled work stays identifiable in the logs. `isForced`
     * comes from `forceTimeout`; a recheck keeps it only while the deadline
     * is unknown.
     */
    public scheduleCheck(
        forkId: ForkId,
        blockHeight: BlockHeight,
        participantAddress: Address,
        delayMs: number,
        reason: string,
        isForced = false
    ): void {
        if (!this.stateManager.isActiveFork(forkId)) return;
        this.stateManager.timeoutManager.scheduleTask(
            () =>
                this.tryTimeoutParticipant(
                    forkId,
                    blockHeight,
                    participantAddress,
                    isForced
                ),
            delayMs,
            `${reason} - fork ${forkId} - block ${blockHeight} - participant ${participantAddress}`
        );
    }

    /**
     * Times out the author of a rejected posted block once the deadline has
     * passed: the post occupies the calldata slot but does not stop the timeout.
     */
    public forceTimeout(block: Block): void {
        this.scheduleCheck(
            block.forkId,
            block.height,
            block.author,
            0,
            "timeoutParticipantAfterPostedBlockRejected",
            true
        );
    }

    /** The freeze ended without our signature: the check that came due meanwhile runs. */
    public onFreezeEnded(): void {
        this.checkAfterFreeze?.();
        this.checkAfterFreeze = undefined;
    }

    /**
     * Whether the chain takes `timeout` now and no later post can refute it. All is read at
     * one block. For a forced one the caller judges the post in the writer's slot.
     */
    public async isTimeoutCertain(
        forkId: ForkId,
        timeout: TimeoutStruct
    ): Promise<boolean> {
        const { blockTimestamp, windowCreation, isPosted, isPreviousPosted } =
            await this.readTimeoutFacts(forkId, timeout);
        const validFrom = BigInt(timeout.minTimeStamp);
        return (
            blockTimestamp >= validFrom &&
            (windowCreation === 0n || windowCreation >= validFrom) &&
            (!isPosted || Boolean(timeout.isForced)) &&
            (timeout.previousBlockProducer === ZeroAddress ||
                isPreviousPosted ===
                    timeout.previousBlockProducerPostedCalldata)
        );
    }

    /**
     * A refused `timeout` rebuilt from the posts the chain holds now. `remainingSeconds`: how
     * long the chain still refuses it.
     */
    public async withCurrentPosts(
        forkId: ForkId,
        timeout: TimeoutStruct
    ): Promise<{ timeout: TimeoutStruct; remainingSeconds: number }> {
        const sm = this.stateManager;
        const { isPosted, isPreviousPosted, blockTimestamp } =
            await this.readTimeoutFacts(forkId, timeout);
        const blockHeight = Number(timeout.blockHeight);
        const previousBlock = sm.stateProof.getPrevious({
            forkId,
            height: blockHeight
        }).block;
        let minTimeStamp = Number(timeout.minTimeStamp);
        // a writer that signed the predecessor gains no time from its post
        if (
            isPreviousPosted &&
            previousBlock &&
            !previousBlock.findSignature(timeout.participant as Address)
        ) {
            await sm.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
                forkId,
                previousBlock.height,
                previousBlock.author
            );
            const post =
                sm.storage.blockCalldata.getMatchingBlockCalldata(
                    previousBlock
                );
            if (post)
                minTimeStamp = Math.max(
                    minTimeStamp,
                    earliestTimeoutTimestamp(
                        sm.timeConfig,
                        blockHeight,
                        post.onChainTimestamp
                    )
                );
        }
        return {
            timeout: {
                ...timeout,
                minTimeStamp,
                isForced: Boolean(timeout.isForced) || isPosted,
                previousBlockProducerPostedCalldata: isPreviousPosted
            },
            remainingSeconds: Math.max(0, minTimeStamp - Number(blockTimestamp))
        };
    }

    // Tries to timeout a participant by checking did the participant fail to transition the state within time - if successful -> creates a dispute
    private async tryTimeoutParticipant(
        forkId: ForkId,
        blockHeight: BlockHeight,
        participantAddress: Address,
        isForced = false
    ): Promise<void> {
        const sm = this.stateManager;
        if (participantAddress === sm.signerAddress) {
            return;
        }

        const { disputes } = sm.storage;
        // read under the validation mutex, so an install in flight
        // completes first
        const previousBlock = await sm.withMutex(
            async () => {
                // a stored block at this height (own signature or not) was
                // accepted; a sync that installed a later state skipped it
                if (!this.isNextHeightUnsafe(forkId, blockHeight))
                    return undefined;
                // a frozen member starts no new timeout; the check runs if the freeze ends
                if (disputes.didIDispute(forkId)) {
                    this.checkAfterFreeze = () =>
                        this.scheduleCheck(
                            forkId,
                            blockHeight,
                            participantAddress,
                            0,
                            "timeoutParticipantAfterFreeze",
                            isForced
                        );
                    return undefined;
                }
                const participants =
                    await sm.diamondStateMachine.getParticipants();
                if (!participants.includes(sm.signerAddress)) return undefined;
                // previous height not stored yet -> the check armed at that
                // turn judges this one
                return sm.stateProof.getPrevious({
                    forkId,
                    height: blockHeight
                }).block;
            },
            { taskName: "timeout height check" }
        );
        if (!previousBlock) return;
        // check is good time to timeout (block zero carries the genesis timestamp).
        // A check that waits for a deadline is a plain one: the pipeline judges
        // a posted block again against that deadline
        const previousRelevantTimestamp =
            previousBlock.getRelevantTimestamp(participantAddress);
        const timeoutMinTimestamp = earliestTimeoutTimestamp(
            sm.timeConfig,
            blockHeight,
            previousRelevantTimestamp
        );
        let difference = timeoutMinTimestamp - Clock.getTimeInSeconds();
        if (difference > 0) {
            this.logger.info(
                `tryTimeoutParticipant - rescheduling in (${difference}s)`,
                {
                    forkId,
                    blockHeight,
                    participantAddress,
                    difference,
                    previousRelevantTimestamp,
                    previousBlock: LoggerUtils.getBlockMetadata(previousBlock)
                }
            );
            this.scheduleCheck(
                forkId,
                blockHeight,
                participantAddress,
                difference * 1000,
                "timeoutParticipantDelayed"
            );
            return;
        }

        // A timeout added to an existing dispute window is judged against the
        // window's original creation time, not the new transaction timestamp.
        // Do not submit if that window opened before this timeout became valid;
        // the on-chain race-condition guard repeats this check authoritatively.
        if (await this.doesWindowPredateTimeout(forkId, timeoutMinTimestamp)) {
            this.logger.info(
                "tryTimeoutParticipant - existing dispute window predates timeout deadline; not submitting",
                { forkId, blockHeight, participantAddress, timeoutMinTimestamp }
            );
            return;
        }

        // (race condition) check did previous participant post on-chain granting this one extra time;
        // block zero has no author to post it
        if (!previousBlock.isGenesis && !previousBlock.onChainTimestamp) {
            const recovery =
                await sm.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
                    previousBlock.forkId,
                    previousBlock.height,
                    previousBlock.author
                );

            if (recovery.validationScheduled) {
                this.logger.info(
                    "tryTimeoutParticipant - waiting for previous on-chain block validation",
                    {
                        forkId,
                        blockHeight,
                        participantAddress,
                        previousBlock:
                            LoggerUtils.getBlockMetadata(previousBlock),
                        validationScheduled: recovery.validationScheduled
                    }
                );
                this.scheduleTimeoutParticipantRetry(
                    forkId,
                    blockHeight,
                    participantAddress,
                    "previousOnChainBlockValidation",
                    false
                );
                return;
            }

            const matchingPreviousCalldata =
                sm.storage.blockCalldata.getMatchingBlockCalldata(
                    previousBlock
                );
            // a writer that signed the predecessor gains no time from its post
            if (
                matchingPreviousCalldata &&
                !previousBlock.findSignature(participantAddress)
            ) {
                difference =
                    earliestTimeoutTimestamp(
                        sm.timeConfig,
                        blockHeight,
                        matchingPreviousCalldata.onChainTimestamp
                    ) - Clock.getTimeInSeconds();
                if (difference > 0) {
                    this.logger.info(
                        `tryTimeoutParticipant - after fetching, rescheduling in (${difference}s)`,
                        {
                            forkId,
                            blockHeight,
                            participantAddress,
                            difference,
                            previousBlock: previousBlock
                        }
                    );
                    this.scheduleCheck(
                        forkId,
                        blockHeight,
                        participantAddress,
                        difference * 1000,
                        "timeoutParticipantDelayed"
                    );
                    return;
                }
            }
        }
        // No race condition on previous block on-chain calldata

        // check if the current block's calldata slot is occupied on-chain
        const commitment =
            await sm.stateChannelManagerContract.getBlockCallDataCommitment(
                sm.channelId,
                forkId,
                blockHeight,
                participantAddress
            );
        if (commitment.found) {
            // Commitment found, but block not accepted by BlockConfirmation pipeline
            return await this.onPostedCommitment(
                forkId,
                blockHeight,
                participantAddress,
                timeoutMinTimestamp,
                isForced
            );
        }

        // (race condition) check if current block posted on-chain
        const recovery =
            await sm.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
                forkId,
                blockHeight,
                participantAddress
            );
        // calldata in hand without a query means the pipeline is already in
        // flight -> re-check, never time out a participant who did post
        if (recovery.validationScheduled || recovery.blockCalldata) {
            this.logger.info(
                "tryTimeoutParticipant - waiting for current on-chain block validation",
                {
                    forkId,
                    blockHeight,
                    participantAddress,
                    validationScheduled: recovery.validationScheduled
                }
            );
            this.scheduleTimeoutParticipantRetry(
                forkId,
                blockHeight,
                participantAddress,
                "currentOnChainBlockValidation",
                isForced
            );
            return;
        }

        const updatedBlock = sm.stateProof.getBlock(forkId, blockHeight);
        if (updatedBlock?.onChainTimestamp) {
            return; // block found and accepted
        }
        // the recovery's own commitment read: a commitment it found has no
        // validation in flight, so the pipeline did not accept the block
        if (recovery.isFound) {
            // commitment exists on-chain, but block confirmation pipeline didn't accept it
            return await this.onPostedCommitment(
                forkId,
                blockHeight,
                participantAddress,
                timeoutMinTimestamp,
                isForced
            );
        }
        // block not found on-chain -> normal timeout
        return await this.createTimeOutDispute(
            forkId,
            blockHeight,
            participantAddress,
            timeoutMinTimestamp,
            false
        );
    }

    /**
     * Linkage: a timeout names the height right after the latest state this
     * node holds. Read under the validation mutex.
     */
    private isNextHeightUnsafe(
        forkId: ForkId,
        blockHeight: BlockHeight
    ): boolean {
        const sm = this.stateManager;
        return (
            sm.isActiveFork(forkId) &&
            sm.stateProof.getNextBlockHeight(forkId) === blockHeight
        );
    }

    private scheduleTimeoutParticipantRetry(
        forkId: ForkId,
        blockHeight: BlockHeight,
        participantAddress: Address,
        reason: string,
        isForced: boolean
    ): void {
        this.scheduleCheck(
            forkId,
            blockHeight,
            participantAddress,
            TIMEOUT_RECHECK_DELAY_MS,
            `timeoutParticipantAfterOnChainValidation - ${reason}`,
            isForced
        );
    }

    /**
     * A plain check hands the posted block back so the pipeline judges it; a
     * rejection requests the forced check. A forced timeout is slashable
     * unless it names the writer at the next height.
     */
    private async onPostedCommitment(
        forkId: ForkId,
        blockHeight: BlockHeight,
        participantAddress: Address,
        timeoutMinTimestamp: Timestamp,
        isForced: boolean
    ): Promise<void> {
        const sm = this.stateManager;
        if (!isForced) {
            const posted = sm.storage.blockCalldata.getBlockCalldata(
                forkId,
                blockHeight,
                participantAddress
            );
            if (posted) {
                this.logger.info(
                    "tryTimeoutParticipant - posted block handed to the pipeline",
                    { forkId, blockHeight, participantAddress }
                );
                await sm.blockQueueManager.ingestPostedBlock(posted);
                return;
            }
            // the chain shows the commitment before its event stored the
            // calldata: recover it and check again,
            // never time out a participant who did post
            const recovery =
                await sm.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
                    forkId,
                    blockHeight,
                    participantAddress
                );
            // re-check only while the post is on its way into the pipeline;
            // the participant did post, so no timeout is due
            if (!recovery.validationScheduled && !recovery.blockCalldata) {
                this.logger.warn(
                    "tryTimeoutParticipant - posted commitment's calldata not found; no timeout",
                    { forkId, blockHeight, participantAddress }
                );
                return;
            }
            this.scheduleTimeoutParticipantRetry(
                forkId,
                blockHeight,
                participantAddress,
                "currentOnChainBlockValidation",
                false
            );
            return;
        }
        const isWritersTurn = await sm.withMutex(
            async () =>
                this.isNextHeightUnsafe(forkId, blockHeight) &&
                (await sm.diamondStateMachine.getNextToWrite()) ===
                    participantAddress,
            { taskName: "forced timeout writer check" }
        );
        if (!isWritersTurn) return;
        await this.createTimeOutDispute(
            forkId,
            blockHeight,
            participantAddress,
            timeoutMinTimestamp,
            true
        );
    }

    private async createTimeOutDispute(
        forkId: ForkId,
        blockHeight: BlockHeight,
        participantAddress: Address,
        timeoutMinTimestamp: Timestamp,
        isForced: boolean
    ): Promise<void> {
        const sm = this.stateManager;
        const previousBlock = sm.stateProof.getPrevious({
            forkId,
            height: blockHeight
        }).block;
        // pruned since the check read it: a later state passed this height
        if (!previousBlock) return;
        // the predecessor's post merged here since `timeoutMinTimestamp` was
        // computed: the deadline moved, so the check runs again with it
        if (
            earliestTimeoutTimestamp(
                sm.timeConfig,
                blockHeight,
                previousBlock.getRelevantTimestamp(participantAddress)
            ) > timeoutMinTimestamp
        ) {
            this.scheduleCheck(
                forkId,
                blockHeight,
                participantAddress,
                TIMEOUT_RECHECK_DELAY_MS,
                PREDECESSOR_POSTED_RECHECK_REASON
            );
            return;
        }
        let previousBlockProducerPostedCalldata = false;
        let postedMinimum: Timestamp | undefined;
        // the chain judges the claim, so read the predecessor's post there; block zero has no author to post it
        if (!previousBlock.isGenesis)
            previousBlockProducerPostedCalldata = (
                await sm.stateChannelManagerContract.getBlockCallDataCommitment(
                    sm.channelId,
                    forkId,
                    previousBlock.height,
                    previousBlock.author
                )
            ).found;
        // a post not applied here moves the deadline unless the writer signed
        // it. Only the exact predecessor posted makes it available: another
        // block posted at its slot moves nothing
        const postAtSlot = sm.storage.blockCalldata.getBlockCalldata(
            forkId,
            previousBlock.height,
            previousBlock.author
        );
        const post =
            sm.storage.blockCalldata.getMatchingBlockCalldata(previousBlock);
        if (
            previousBlockProducerPostedCalldata &&
            !previousBlock.onChainTimestamp &&
            !previousBlock.findSignature(participantAddress) &&
            (post || !postAtSlot)
        ) {
            postedMinimum =
                post &&
                earliestTimeoutTimestamp(
                    sm.timeConfig,
                    blockHeight,
                    post.onChainTimestamp
                );
            const remainingMs = postedMinimum
                ? (postedMinimum - Clock.getTimeInSeconds()) * 1000
                : 0;
            // post not recovered yet or its deadline still ahead -> check again
            if (!postedMinimum || remainingMs > 0) {
                this.scheduleCheck(
                    forkId,
                    blockHeight,
                    participantAddress,
                    Math.max(TIMEOUT_RECHECK_DELAY_MS, remainingMs),
                    PREDECESSOR_POSTED_RECHECK_REASON,
                    // an unknown deadline moved nothing yet
                    isForced && !postedMinimum
                );
                return;
            }
            // the window as the chain records it
            if (
                await this.doesWindowPredateTimeout(
                    forkId,
                    Math.max(timeoutMinTimestamp, postedMinimum)
                )
            ) {
                this.logger.info(
                    "createTimeOutDispute - existing dispute window predates the moved deadline; not submitting",
                    {
                        forkId,
                        blockHeight,
                        participantAddress,
                        postedMinimum
                    }
                );
                return;
            }
        }

        const timeout: TimeoutStruct = {
            participant: participantAddress.toString(),
            blockHeight: BigInt(blockHeight),
            minTimeStamp: Math.max(timeoutMinTimestamp, postedMinimum ?? 0),
            isForced: isForced,
            previousBlockProducer: previousBlock.author.toString(),
            previousBlockProducerPostedCalldata:
                previousBlockProducerPostedCalldata,
            participantSignatureOnPreviousBlock:
                (previousBlock.findSignature(participantAddress) as Bytes) ||
                "0x"
        };

        // the last read before the freeze: a dispute with this timeout is
        // signed only when the writer can no longer refute it
        const readAt = await sm.eventSyncService.readHead();
        if (!(await this.isTimeoutCertain(forkId, timeout))) {
            // only a later block changes the answer
            if (await sm.eventHandler.isHeadReached(readAt + 1))
                this.scheduleCheck(
                    forkId,
                    blockHeight,
                    participantAddress,
                    0,
                    UNCERTAIN_TIMEOUT_RECHECK_REASON,
                    isForced
                );
            return;
        }

        LoggerUtils.logTimeoutDetected(
            this.logger,
            blockHeight,
            previousBlock,
            timeout
        );

        // persist timeout locally, unless a block or an installed later state
        // passed this height during construction
        const stored = await sm.withMutex(
            () => {
                if (!this.isNextHeightUnsafe(forkId, blockHeight)) return false;
                sm.storage.timeout.storeTimeout(forkId, timeout);
                return true;
            },
            { taskName: "timeout store" }
        );
        if (!stored) return;

        // Time has fully elapsed - create dispute immediately
        await sm.disputeManager.dispute(forkId);
    }

    /** What the chain judges `timeout` with, read at one block. */
    private async readTimeoutFacts(
        forkId: ForkId,
        timeout: TimeoutStruct
    ): Promise<{
        blockTimestamp: bigint;
        windowCreation: bigint;
        isPosted: boolean;
        isPreviousPosted: boolean;
    }> {
        const { stateChannelManagerContract: contract, channelId } =
            this.stateManager;
        const { interface: manager } = contract;
        const slotCall = (height: bigint, author: string) =>
            manager.encodeFunctionData("getBlockCallDataCommitment", [
                channelId,
                forkId,
                height,
                author
            ]);
        const height = BigInt(timeout.blockHeight);
        const [encodedKillPeriod, encodedCreation, ...encodedSlots] =
            await contract.multicall.staticCall([
                manager.encodeFunctionData("isKillPeriodExpired", [
                    channelId,
                    forkId
                ]),
                manager.encodeFunctionData(
                    "getDisputeWindowCreationTimestamp",
                    [channelId, forkId]
                ),
                slotCall(height, String(timeout.participant)),
                slotCall(height - 1n, String(timeout.previousBlockProducer))
            ]);
        const [isPosted, isPreviousPosted] = encodedSlots.map(
            (encodedSlot): boolean =>
                manager.decodeFunctionResult(
                    "getBlockCallDataCommitment",
                    encodedSlot
                )[0]
        );
        const [, , , blockTimestamp] = manager.decodeFunctionResult(
            "isKillPeriodExpired",
            encodedKillPeriod
        );
        const [windowCreation] = manager.decodeFunctionResult(
            "getDisputeWindowCreationTimestamp",
            encodedCreation
        );
        return { blockTimestamp, windowCreation, isPosted, isPreviousPosted };
    }

    // whether a dispute window on the fork opened before the timeout became valid
    private async doesWindowPredateTimeout(
        forkId: ForkId,
        timeoutMinTimestamp: Timestamp
    ): Promise<boolean> {
        const disputeWindowCreationTimestamp = Number(
            await this.stateManager.stateChannelManagerContract.getDisputeWindowCreationTimestamp(
                this.stateManager.channelId,
                forkId
            )
        );
        return (
            disputeWindowCreationTimestamp !== 0 &&
            disputeWindowCreationTimestamp < timeoutMinTimestamp
        );
    }
}
