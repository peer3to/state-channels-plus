import DisputeFraudProofService from "./DisputeFraudProofService";
import DisputeLatestStateAudit from "./DisputeLatestStateAudit";
import DisputeReplay from "./DisputeReplay";
import InvalidStateProofCounter from "./InvalidStateProofCounter";
import type StateManager from "../StateManager";
import { type StateProofEvidence } from "@/agreementManager/AgreementManager";
import { ChainReadFailedError } from "@/evm/p2pRuntime/rpcNodes/ChainReadFailedError";
import { Block, StateSnapshot } from "@/models";
import type { HeldPoint } from "@/stateProof/StateProofModule";
import { DisputeFraudProofStorage } from "@/storage/DisputeFraudProofStorage";
import { isCommittedParticipantStatus } from "@/types/flags";
import { ForkId } from "@/types/types";
import { Logger } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import { LoggerUtils } from "@/utils/LoggerUtils";
import {
    DisputeAuditingDataStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { keccak256 } from "ethers";

/**
 * The dispute audit. It runs the checks in order and stores the first
 * counter that applies: the checks on the dispute's input here, then the
 * proof walk and tail replay (`DisputeReplay`), then the checks on the
 * dispute's latest state (`DisputeLatestStateAudit`).
 */
export default class DisputeValidationService {
    private readonly disputeFraudProofService: DisputeFraudProofService;
    private readonly invalidStateProofCounter: InvalidStateProofCounter;
    private readonly disputeReplay: DisputeReplay;
    private readonly latestStateAudit: DisputeLatestStateAudit;
    private readonly logger: Logger;
    private readonly disputeFraudProofs: DisputeFraudProofStorage;

    /**
     * `viewProofs` is given for a peer's view, which is not on chain: its
     * counters stay there and never reach the kill of a committed dispute.
     */
    constructor(
        private readonly stateManager: StateManager,
        viewProofs?: DisputeFraudProofStorage
    ) {
        this.disputeFraudProofs =
            viewProofs ?? stateManager.storage.disputeFraudProofs;
        this.logger = stateManager.logger.child({
            component: "DisputeValidationService"
        });
        this.disputeFraudProofService = new DisputeFraudProofService(
            this.disputeFraudProofs,
            this.logger
        );
        this.invalidStateProofCounter = new InvalidStateProofCounter(
            stateManager,
            this.disputeFraudProofService,
            this.logger
        );
        this.disputeReplay = new DisputeReplay(
            stateManager,
            this.disputeFraudProofService,
            this.disputeFraudProofs,
            this.invalidStateProofCounter,
            this.logger
        );
        this.latestStateAudit = new DisputeLatestStateAudit(
            stateManager,
            this.disputeFraudProofService,
            this.logger,
            viewProofs !== undefined
        );
    }

    /**
     * The audit verdict on `dispute` (`validateDispute`); undefined when the
     * audit failed and is obsolete (`isAuditObsolete`). Any other failure
     * propagates. A settled fork alone does not stop an audit that does not
     * fail.
     */
    public async audit(
        dispute: DisputeStruct,
        onChainDisputeAuditingData?: DisputeAuditingDataStruct
    ): Promise<boolean | undefined> {
        try {
            return await this.validateDispute(
                dispute,
                onChainDisputeAuditingData
            );
        } catch (error) {
            if (!(await this.isAuditObsolete(dispute.input.forkId)))
                throw error;
            this.logger.info(
                "Dispute audit failed after its fork's reduction became final; ignored",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute),
                    error: errorMessage(error)
                }
            );
            return undefined;
        }
    }

    /**
     * The latest state of `dispute` for its window's reduction, replayed on a
     * detached proof and kept, when this member neither holds it nor got it
     * posted; undefined when it is at hand or cannot be replayed. A failed
     * replay is no counter evidence: the window is decided.
     */
    public async replayMissingLatestState(
        dispute: DisputeStruct,
        data?: DisputeAuditingDataStruct
    ): Promise<HeldPoint | undefined> {
        const { agreementManager, stateProof, status } = this.stateManager;
        // a spectator aborts instead
        if (!isCommittedParticipantStatus(status)) return undefined;
        const { forkId, stateProof: proof } = dispute.input;
        const { stateSnapshotHash } =
            agreementManager.getLatestBlockFromStateProof(proof)!;
        const posted = data?.latestStateSnapshot;
        const postedState = data?.latestFinalizedStateStateMachineState;
        const isPosted =
            posted &&
            postedState &&
            StateSnapshot.from(posted).hash === stateSnapshotHash &&
            keccak256(postedState) ===
                StateSnapshot.from(posted).stateMachineStateHash;
        if (isPosted || stateProof.getReductionState(forkId, stateSnapshotHash))
            return undefined;
        try {
            const audited = await new DisputeValidationService(
                this.stateManager,
                new DisputeFraudProofStorage()
            ).disputeReplay.replay(
                dispute,
                agreementManager.getStoredEvidence(forkId, proof)
            );
            if (!audited || !audited.latest) return undefined;
            this.keepReductionState(audited.latest);
            return audited.latest;
        } catch (error) {
            if (error instanceof ChainReadFailedError) throw error;
            this.logger.warn(
                "The final dispute's latest state is not replayable",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute),
                    error: errorMessage(error)
                }
            );
            return undefined;
        }
    }

    /**
     * Audits `dispute`. True when no counter applies; false when a dispute
     * fraud proof is stored. The checks the chain judges on the proof's
     * blocks alone come first, then the timeout and newer-state counters
     * that need no replay state, then the posted data's own faults. The proof is verified and its tail replayed from
     * the latest locally finalized state, then the chain's anchor; only
     * the chain tier establishes a fault. A
     * dispute that ends below the trusted final point in progress order
     * (inbound height first) is not replayed backward. The audit never
     * changes this peer's proof: an accepted
     * dispute's latest state is kept for reduction apart from it. Missing
     * required local data and read errors throw.
     */
    private async validateDispute(
        dispute: DisputeStruct,
        onChainDisputeAuditingData?: DisputeAuditingDataStruct
    ): Promise<boolean> {
        const { stateChannelManagerContract } = this.stateManager;
        const data = onChainDisputeAuditingData;
        const sentAtOnce = <T>(read: Promise<T>): Promise<T> => {
            // an earlier fault ends the audit: a later read can revert on that dispute
            read.catch(() => undefined);
            return read;
        };
        // reads of the dispute's bytes alone go out together and are judged in order
        const isInboundHashValid =
            stateChannelManagerContract.isDisputeInboundHashValid.staticCall(
                dispute
            );
        const isBelowAnchor = sentAtOnce(
            stateChannelManagerContract.isStateProofBelowOnChainAnchor.staticCall(
                dispute
            )
        );
        const hasHeaderMismatch = sentAtOnce(
            stateChannelManagerContract.hasStateProofHeaderMismatch.staticCall(
                dispute
            )
        );
        if (!(await isInboundHashValid)) {
            this.logger.warn("Dispute inbound hash not in chain", {
                dispute: LoggerUtils.getDisputeMetadata(dispute)
            });
            this.disputeFraudProofService.createDisputeInboundHashNotInChain(
                dispute
            );
            return false;
        }

        // the checks the chain judges on the proof's blocks alone come
        // first: a latest block on another channel or fork, not authentic or
        // not linked is countered here, never by a counter that reads it
        if (await isBelowAnchor) {
            this.createBelowOnChainAnchorProof(dispute);
            return false;
        }
        if (await hasHeaderMismatch) {
            this.createHeaderMismatchProof(dispute);
            return false;
        }
        if (await this.tryCreateInvalidBlockStructureProof(dispute))
            return false;

        // a provable timeout or newer-state offense needs no replay state:
        // it comes before the data obligation and any reconstruction
        if (!(await this.latestStateAudit.checkWithoutState(dispute)))
            return false;

        if (dispute.postedAuditingData && !data)
            throw new Error(
                "Dispute posted with auditing data, but auditing data missing"
            );
        // the data obligation comes before the proof walk and replay
        if (
            !data &&
            !(await this.stateManager.stateChannelManagerContract.isAuditingDataOmissionAllowed.staticCall(
                dispute
            ))
        ) {
            this.disputeFraudProofService.createDisputeLastMilestoneNotFinalAndNoAuditingData(
                dispute
            );
            return false;
        }

        const evidence: StateProofEvidence = data
            ? {
                  genesisStateSnapshotData: data.genesisStateSnapshotData,
                  milestoneSnapshots: data.milestoneSnapshots
              }
            : this.stateManager.agreementManager.getStoredEvidence(
                  dispute.input.forkId,
                  dispute.input.stateProof
              );
        const isLatestStateCorrect = sentAtOnce(
            stateChannelManagerContract.isCorrectLatestState.staticCall(dispute)
        );
        const isFinalizedStateInvalid =
            data &&
            sentAtOnce(
                stateChannelManagerContract.isDisputeFinalizedStateInvalid.staticCall(
                    dispute,
                    { auditingData: data }
                )
            );
        if (
            !this.isPostedLatestSnapshot(dispute, data) ||
            !(await isLatestStateCorrect)
        )
            return this.invalidStateProofCounter.reject(
                dispute,
                evidence,
                data
            );

        // contradictory signing slashes its signers; a conflicting dispute
        // is not killed for conflicting: reduction ranks it
        await this.tryCreateConflictingHistoriesProofs(dispute);

        if (data && (await isFinalizedStateInvalid)) {
            this.createInvalidFinalizedStateProof(dispute, data);
            return false;
        }

        const audited = await this.disputeReplay.replay(
            dispute,
            evidence,
            data
        );
        if (!audited) return false;

        if (!(await this.latestStateAudit.check(dispute, audited)))
            return false;
        if (!audited.latest) return true;
        if (this.disputeFraudProofs.getDisputeFraudProofForDispute(dispute))
            return false;
        this.keepReductionState(audited.latest);
        return true;
    }

    /**
     * Whether a failed audit of a dispute of `forkId` is obsolete: this node
     * installed a successor and left the fork, and the chain holds the
     * fork's reduction final: its reduction result is final
     * (`ReductionManager.readFinalReducedForkId`) or a successor's snapshot
     * cleared the window. A window only moves forward, so reads at the head
     * decide. Local deletion of the fork alone is no proof. Only an audit
     * failure is judged by this.
     */
    private async isAuditObsolete(forkId: ForkId): Promise<boolean> {
        const sm = this.stateManager;
        if (!sm.isLeftFork(forkId)) return false;
        if (
            (await sm.reductionManager.readFinalReducedForkId(
                sm.channelId,
                forkId
            )) !== undefined
        )
            return true;
        const [window] = await sm.stateChannelManagerContract.getDisputeWindows(
            sm.channelId,
            [forkId]
        );
        return window.evidence.creationTimestamp === 0n;
    }

    /**
     * The dispute's latest state is strictly below the chain's same-fork
     * anchor. Decided from the chain's anchor.
     */
    private createBelowOnChainAnchorProof(dispute: DisputeStruct): void {
        this.logger.warn("Dispute claims a state below the on-chain anchor", {
            dispute: LoggerUtils.getDisputeMetadata(dispute)
        });
        this.disputeFraudProofService.createDisputeStateProofBelowOnChainAnchor(
            dispute
        );
    }

    /** A block after the protected boundary names another channel or fork. */
    private createHeaderMismatchProof(dispute: DisputeStruct): void {
        this.logger.warn(
            "DisputeStateProofHeaderMismatch: a challengeable block names another channel or fork",
            { dispute: LoggerUtils.getDisputeMetadata(dispute) }
        );
        this.disputeFraudProofService.createDisputeStateProofHeaderMismatch(
            dispute
        );
    }

    /**
     * The first block after the protected boundary of the last milestone that
     * is not authentic or does not link to its predecessor in the run.
     */
    private async tryCreateInvalidBlockStructureProof(
        dispute: DisputeStruct
    ): Promise<boolean> {
        const run =
            dispute.input.stateProof.milestones.at(-1)?.blockConfirmations ??
            [];
        for (let blockIndex = 0; blockIndex < run.length; blockIndex++) {
            // the check reads only the block and the one before it
            const pair = run.slice(Math.max(0, blockIndex - 1), blockIndex + 1);
            const isInvalid =
                await this.stateManager.diamondStateMachine.localDisputeExecutor.isInvalidBlockStructureInStateProof.staticCall(
                    { milestones: [{ blockConfirmations: pair }] },
                    pair.length - 1
                );
            if (!isInvalid) continue;
            if (
                !(await this.stateManager.stateChannelManagerContract.isBlockChallengeEligible.staticCall(
                    dispute,
                    blockIndex
                ))
            )
                continue;
            this.logger.warn("Auditing: invalid state-proof block structure", {
                dispute: LoggerUtils.getDisputeMetadata(dispute),
                blockIndex
            });
            this.disputeFraudProofService.createDisputeInvalidBlockStructure(
                dispute,
                blockIndex
            );
            return true;
        }
        return false;
    }

    /**
     * Posted data carries the dispute's latest snapshot. That the proof's last
     * block commits it (block zero: the genesis; an empty proof has none) is
     * the chain's check.
     */
    private isPostedLatestSnapshot(
        dispute: DisputeStruct,
        data?: DisputeAuditingDataStruct
    ): boolean {
        return (
            !data ||
            StateSnapshot.from(data.latestStateSnapshot).hash ===
                dispute.input.latestStateSnapshotHash
        );
    }

    /**
     * Where a milestone of the dispute first differs from a block this peer
     * retains at that height, signers of both histories signed contradictory
     * histories: this peer's retained run against the milestone's run from
     * there is stored as a `ConflictingHistoriesProof` when the chain names
     * signers of both. Signers of the common prefix only are not named; a
     * pruned counterpart proves nothing.
     */
    private async tryCreateConflictingHistoriesProofs(
        dispute: DisputeStruct
    ): Promise<void> {
        const { forkId, stateProof } = dispute.input;
        let isStored = false;
        for (const milestone of stateProof.milestones) {
            const run: Block[] = [];
            for (const confirmation of milestone.blockConfirmations) {
                const block = Block.tryFromBlockConfirmation(confirmation);
                // an undecodable block ends the linked run
                if (!block || block.forkId !== forkId) break;
                const retained = this.stateManager.stateProof.getBlock(
                    forkId,
                    block.height
                );
                if (
                    run.length > 0 ||
                    (retained && retained.hash !== block.hash)
                )
                    run.push(block);
            }
            const histories =
                await this.stateManager.fraudProofService.findConflictingHistories(
                    run,
                    this.stateManager.stateProof
                );
            if (!histories) continue;
            this.logger.warn(
                "Dispute history and this peer's retained proof were both signed",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute),
                    slashes: histories.slashes
                }
            );
            this.stateManager.fraudProofService.createConflictingHistoriesProof(
                histories.proof,
                histories.slashes
            );
            isStored = true;
        }
        // proven fraud acts at once: with our dispute, or alone after it
        if (isStored) this.stateManager.disputeManager.requestDispute(forkId);
    }

    /**
     * The posted finalized state bytes are not the state of the proof's final
     * block. The chain decides it from the committed data alone, so a peer
     * that never held that state proves it too.
     */
    private createInvalidFinalizedStateProof(
        dispute: DisputeStruct,
        data: DisputeAuditingDataStruct
    ): void {
        this.logger.warn(
            "Dispute posted state bytes other than its final block's state",
            { dispute: LoggerUtils.getDisputeMetadata(dispute) }
        );
        this.disputeFraudProofService.createDisputeInvalidFinalizedState(
            dispute,
            { auditingData: data }
        );
    }

    /**
     * Keeps the accepted latest state a reduction may select; a fork deleted
     * at its cleanup boundary during the audit keeps nothing.
     */
    private keepReductionState(latest: HeldPoint): void {
        if (
            this.stateManager.reductionManager.isDeletedReducedFork(
                latest.snapshot.forkID
            )
        )
            return;
        this.stateManager.stateProof.keepReductionState(
            latest.snapshot,
            latest.state
        );
    }
}
