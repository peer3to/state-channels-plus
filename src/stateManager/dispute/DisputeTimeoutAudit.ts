import type DisputeFraudProofService from "./DisputeFraudProofService";
import type StateManager from "../StateManager";
import { Block, StateSnapshot } from "@/models";
import type { BlockCalldataRecoveryResult } from "@/stateManager/eventSync/EventSyncService";
import { earliestTimeoutTimestamp } from "@/types";
import { isHigher } from "@/types/channelHeight";
import {
    Address,
    BlockCalldata,
    BlockHeight,
    Bytes,
    ForkId,
    Signature,
    Timestamp
} from "@/types/types";
import { Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { getParticipantsUnion } from "@/utils/participantUtils";
import { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ethers } from "ethers";

/** The counters against a dispute's timeout. */
export default class DisputeTimeoutAudit {
    constructor(
        private readonly stateManager: StateManager,
        private readonly disputeFraudProofService: DisputeFraudProofService,
        private readonly logger: Logger,
        /** a peer's view, which is not on chain */
        private readonly isView: boolean
    ) {}

    /**
     * The timeout counters. Without the latest state (a dispute that cannot
     * win) only the state-free checks run: the timeout links to the latest
     * state, is not too early, and the accused block is not threshold-signed.
     * The timeout's previous block is the dispute's latest block (block zero
     * at the fork genesis). The counters with the accused block's own
     * evidence come first; when none applies, this peer's threshold-final
     * state at or above the timeout's `(inboundHeight, height)` pair is the
     * last counter. False when a counter is stored.
     */
    public async check(
        dispute: DisputeStruct,
        latestBlock: Block,
        latestStateSnapshot?: StateSnapshot,
        latestStateMachineState?: Bytes
    ): Promise<boolean> {
        const { timeout, forkId } = dispute.input;
        if (timeout.participant == ethers.ZeroAddress) return true;
        const coordinates = { forkId, height: Number(timeout.blockHeight) };
        // the accused block and the snapshots its threshold counter needs
        const block = this.stateManager.stateProof.getBlock(
            coordinates.forkId,
            coordinates.height
        );
        const latestSnapshotForThreshold =
            latestStateSnapshot ??
            this.stateManager.stateProof.getSnapshot(
                latestBlock.stateSnapshotHash
            );
        const thresholdSnapshot =
            block &&
            this.stateManager.stateProof.getSnapshot(block.stateSnapshotHash);
        // [check] isLinked to stateProof: the block after the latest one (block one after block zero)
        if (latestBlock.height + 1 !== coordinates.height) {
            this.disputeFraudProofService.createTimeoutNotLinkedToLatestState(
                dispute
            );
            return false;
        }

        // [check] isParticipantNext. The peek is one simulated call, so it
        // needs no lock.
        if (latestStateSnapshot && latestStateMachineState !== undefined) {
            const nextToWrite =
                await this.stateManager.diamondStateMachine.peekNextToWrite(
                    latestStateMachineState
                );
            if (nextToWrite !== timeout.participant) {
                this.disputeFraudProofService.createTimeoutParticipantNotNext(
                    dispute,
                    latestStateSnapshot.toStruct(),
                    latestStateMachineState
                );
                return false;
            }
        }

        // [check] isTimedoutTooEarly
        const timeoutTimestamp = await this.getTimeoutTimestamp(dispute);
        const previousPost = await this.getCountedPreviousPost(
            dispute,
            latestBlock
        );
        // the boundary of DisputeFraudProofFacet._handleTimeoutTooEarly: at
        // the deadline itself the timeout is still too early. The upload
        // itself refuses a `minTimeStamp` after that time, a view's audit too
        if (
            (this.isView && timeoutTimestamp < Number(timeout.minTimeStamp)) ||
            timeoutTimestamp <
                earliestTimeoutTimestamp(
                    this.stateManager.timeConfig,
                    coordinates.height,
                    Math.max(
                        latestBlock.timestamp,
                        previousPost?.onChainTimestamp ?? 0
                    )
                )
        ) {
            this.disputeFraudProofService.createTimeoutTooEarly(
                dispute,
                previousPost
            );
            return false;
        }

        // [check] N/N Threshold, with the direct signatures on the accused
        // block; another author's block at that height is no such evidence.
        // A pruned snapshot leaves the offense unprovable.
        if (
            block &&
            block.author === timeout.participant &&
            latestSnapshotForThreshold &&
            thresholdSnapshot &&
            // the signers the chain counts: the latest and threshold
            // snapshots' participants (the block before may be pruned)
            block.didEveryoneSign(
                getParticipantsUnion(
                    latestSnapshotForThreshold,
                    thresholdSnapshot
                )
            )
        ) {
            this.disputeFraudProofService.createTimeoutThreshold(
                dispute,
                block.blockConfirmationStruct,
                latestSnapshotForThreshold.toStruct(),
                thresholdSnapshot.toStruct()
            );
            return false;
        }
        // [check] isPostedOnChain. The evidence is
        // the timed-out participant's exact posting at the timeout height,
        // as the chain holds it at that slot. The canonical block at that
        // height is no such evidence: it may be another author's, carry
        // other signature bytes, or be missing (pruned, or not taken on a
        // disputed fork).
        const recovery =
            latestStateSnapshot && latestStateMachineState !== undefined
                ? await this.recoverPosting(
                      dispute,
                      coordinates.height,
                      timeout.participant as Address
                  )
                : undefined;
        const timeoutPosting = recovery?.blockCalldata;
        // a post this node cannot read may be in time: no signature for it
        if (this.isView && recovery?.isFound && !timeoutPosting) return false;
        if (
            timeoutPosting &&
            latestStateSnapshot &&
            latestStateMachineState !== undefined
        ) {
            const proof =
                this.disputeFraudProofService.buildTimeoutCalldataPosted(
                    latestStateSnapshot.toStruct(),
                    latestStateMachineState,
                    timeoutPosting,
                    previousPost
                );
            // The contract owns every predicate used by the apply handler.
            // Preflight the exact proof so an auditor never submits an
            // invalid proof and gets itself slashed.
            const isValid =
                await this.stateManager.stateChannelManagerContract.validateTimeoutCalldataPostedProof.staticCall(
                    proof,
                    dispute
                );
            if (isValid) {
                this.disputeFraudProofService.storeTimeoutCalldataPosted(
                    dispute,
                    proof
                );
                return false;
            }
            this.logger.warn(
                "TimeoutCalldataPosted proof is not valid on-chain; continuing dispute audit",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute)
                }
            );
        }
        // [check] a threshold-final state on this fork reaches the timeout's pair
        if (
            await this.tryCreateTimeoutSupersededByFinalStateProof(
                dispute,
                latestBlock
            )
        )
            return false;
        return true;
    }

    /**
     * The time the timeout is judged at: the creation of the fork's window.
     * A view of a fork without a window is judged at the latest block, as
     * the upload that opens the window. The posting slots are read after it,
     * so a post before that block is always seen.
     */
    private async getTimeoutTimestamp(
        dispute: DisputeStruct
    ): Promise<Timestamp> {
        const { channelId, forkId } = dispute.input;
        const contract = this.stateManager.stateChannelManagerContract;
        const windowCreation = Number(
            await contract.getDisputeWindowCreationTimestamp(channelId, forkId)
        );
        if (windowCreation) return windowCreation;
        if (!this.isView)
            throw new Error(
                "Timeout timestamp not found, dispute state not synced locally"
            );
        const { blockTimestamp } = await contract.isKillPeriodExpired(
            channelId,
            forkId
        );
        return Number(blockTimestamp);
    }

    /**
     * The chain's posting at a slot of the dispute's fork (a height and its
     * author), recovered when its event has not reached this node: the
     * timeout counters are judged against the posting the chain holds.
     */
    private async recoverPosting(
        dispute: DisputeStruct,
        height: BlockHeight,
        author: Address
    ): Promise<BlockCalldataRecoveryResult> {
        return this.stateManager.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
            dispute.input.forkId as ForkId,
            height,
            author
        );
    }

    /**
     * The post of the dispute's latest block the timeout deadline runs from,
     * by the chain's rule and order (`DisputeFraudProofFacet._getTimeoutDeadline`).
     * None when the timed-out participant signed that block, and when the
     * upload verified that its author had not posted; a status named for
     * another producer is not verified. The deadline then runs from the
     * block's own timestamp. None too when this node could not recover the
     * post: a counter without it claims an earlier deadline, so it stays valid.
     */
    private async getCountedPreviousPost(
        dispute: DisputeStruct,
        latestBlock: Block
    ): Promise<BlockCalldata | undefined> {
        // block zero has no author to post it
        if (latestBlock.isGenesis) return undefined;
        const { timeout } = dispute.input;
        const signature =
            timeout.participantSignatureOnPreviousBlock as Signature;
        if (
            signature &&
            signature !== "0x" &&
            latestBlock.tryGetSigner(signature) === timeout.participant
        )
            return undefined;
        if (
            timeout.previousBlockProducer === latestBlock.author &&
            !timeout.previousBlockProducerPostedCalldata
        )
            return undefined;
        await this.recoverPosting(
            dispute,
            latestBlock.height,
            latestBlock.author
        );
        return this.stateManager.storage.blockCalldata.getMatchingBlockCalldata(
            latestBlock
        );
    }

    /**
     * This peer's latest threshold-final state on the dispute's fork is at or
     * above the timeout's pair `(latest block inboundHeight, timeout height)`
     * (block zero: the genesis inbound height): that progress was produced, so the
     * timeout is false. It needs no state, block or calldata at the timeout
     * height. The chain judges the counter before it is stored; a counter it
     * rejects is fatal, as an invalid proof without evidence the chain
     * accepts is.
     */
    private async tryCreateTimeoutSupersededByFinalStateProof(
        dispute: DisputeStruct,
        latestBlock: Block
    ): Promise<boolean> {
        const { forkId, timeout } = dispute.input;
        const final = this.stateManager.agreementManager.getFinalProof(forkId);
        if (!final) return false;
        const { finalProof, finalizedSnapshot } = final;
        const timeoutPair = {
            inboundHeight: latestBlock.inboundHeight,
            height: Number(timeout.blockHeight)
        };
        if (isHigher(timeoutPair, finalizedSnapshot.channelHeight))
            return false;
        const proof = { finalProof };
        const logMetadata = {
            dispute: LoggerUtils.getDisputeMetadata(dispute),
            finalized: LoggerUtils.getSnapshotMetadata(finalizedSnapshot)
        };
        if (
            !(await this.stateManager.stateChannelManagerContract.isTimeoutSupersededByFinalState.staticCall(
                dispute,
                proof
            ))
        ) {
            throw new Error(
                `Dispute audit: the chain rejects this peer's final state at height ${finalizedSnapshot.blockHeight} against the timeout at height ${timeout.blockHeight}`
            );
        }
        this.logger.warn(
            "Dispute timeout pair is at or below this peer's threshold-final state",
            logMetadata
        );
        this.disputeFraudProofService.createTimeoutSupersededByFinalState(
            dispute,
            proof
        );
        return true;
    }
}
