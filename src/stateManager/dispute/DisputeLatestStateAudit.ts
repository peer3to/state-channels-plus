import type DisputeFraudProofService from "./DisputeFraudProofService";
import type { AuditedDispute } from "./DisputeReplay";
import DisputeTimeoutAudit from "./DisputeTimeoutAudit";
import type StateManager from "../StateManager";
import { Block, StateSnapshot } from "@/models";
import { isHigher } from "@/types/channelHeight";
import { Address, Bytes, Hash } from "@/types/types";
import { Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";

/** The counters against an audited dispute's latest state and output. */
export default class DisputeLatestStateAudit {
    private readonly timeoutAudit: DisputeTimeoutAudit;

    constructor(
        private readonly stateManager: StateManager,
        private readonly disputeFraudProofService: DisputeFraudProofService,
        private readonly logger: Logger,
        /** a peer's view, which is not on chain */
        isView: boolean
    ) {
        this.timeoutAudit = new DisputeTimeoutAudit(
            stateManager,
            disputeFraudProofService,
            logger,
            isView
        );
    }

    /**
     * The counters that need no replay state, checked before the data
     * obligation and any reconstruction: the timeout's state-free checks,
     * then a newer signature by the disputer. A proof without a decodable
     * last block, or whose last block is on another channel or fork, is left
     * to the later checks: the chain judges these counters only for a latest
     * block of the dispute's channel and fork. False when a counter is
     * stored.
     */
    public async checkWithoutState(dispute: DisputeStruct): Promise<boolean> {
        const last = dispute.input.stateProof.milestones
            .at(-1)
            ?.blockConfirmations.at(-1);
        const proofLatestBlock = last && Block.tryFromBlockConfirmation(last);
        if (
            !proofLatestBlock ||
            proofLatestBlock.channelId !== dispute.input.channelId ||
            proofLatestBlock.forkId !== dispute.input.forkId
        )
            return true;
        // the retained copy carries the on-chain timestamp
        const latestBlock =
            this.stateManager.stateProof.getBlock(proofLatestBlock.hash) ??
            proofLatestBlock;
        if (!(await this.timeoutAudit.check(dispute, latestBlock)))
            return false;
        return !(await this.tryCreateDisputeNotLatestStateProof(
            dispute,
            latestBlock
        ));
    }

    /**
     * The checks on the dispute's latest state, after `checkWithoutState`.
     * A dispute without a derived latest state (older than this peer's final
     * state, or proven unable to win) is not reconstructed: the caller then
     * submits its own newer state. With a state, the timeout is checked
     * again with it, and the disputer's newer signature again for a block
     * accepted since. False when a counter is stored.
     */
    public async check(
        dispute: DisputeStruct,
        audited: AuditedDispute
    ): Promise<boolean> {
        const { latest } = audited;
        if (!latest) {
            this.logger.info(
                "Dispute cannot supply the reduced state: its latest state is not reconstructed",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute),
                    finalized: LoggerUtils.getSnapshotMetadata(
                        audited.walk.finalizedSnapshot
                    )
                }
            );
            return true;
        }
        // the replayed copy carries the on-chain timestamp
        const latestBlock = latest.block;
        const latestStateSnapshot = latest.snapshot;
        const latestStateMachineState = latest.state;

        if (
            await this.tryCreateDisputeInboundAnchorBehindLatestStateProof(
                dispute,
                latestStateSnapshot
            )
        )
            return false;

        if (
            await this.tryCreateBalanceInvariantProof(
                dispute,
                audited.chainSnapshot,
                latestStateSnapshot,
                latestStateMachineState
            )
        )
            return false;

        if (
            !(await this.timeoutAudit.check(
                dispute,
                latestBlock,
                latestStateSnapshot,
                latestStateMachineState
            ))
        )
            return false;
        if (
            await this.tryCreateDisputeNotLatestStateProof(dispute, latestBlock)
        )
            return false;

        // [check] dispute input states a reason (same rule as DisputeUtils / InvalidDisputeReason)
        const hasReason =
            await this.stateManager.diamondStateMachine.localUtilityChecks.hasDisputeReason(
                dispute.input,
                latestStateSnapshot.toStruct()
            );

        if (!hasReason) {
            this.logger.warn(
                "Dispute input has no stated reason (timeout, slashes, self-removal, forced inbound, or existing window)",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute)
                }
            );
            this.disputeFraudProofService.createInvalidDisputeReason(
                dispute,
                latestStateSnapshot.toStruct()
            );
            return false;
        }

        const inboundMessageBlocks =
            await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                dispute.input.latestInboundMessageBlockHash as Hash,
                latestStateSnapshot.latestInboundMessageBlockHash,
                latestStateSnapshot.timestamp,
                dispute.input.channelId
            );
        if (!inboundMessageBlocks)
            throw new Error(
                "Dispute audit: the inbound run is unavailable after event recovery"
            );
        const isCorrectDisputeOutput =
            await this.stateManager.diamondStateMachine.localDisputeExecutor.isDisputeOutputCorrect.staticCall(
                dispute,
                latestStateSnapshot.toStruct(),
                latestStateMachineState,
                inboundMessageBlocks
            );

        if (!isCorrectDisputeOutput) {
            this.disputeFraudProofService.createDisputeInvalidOutputState(
                dispute,
                latestStateSnapshot.toStruct(),
                latestStateMachineState,
                inboundMessageBlocks
            );
            return false;
        }
        return true;
    }

    private async tryCreateDisputeInboundAnchorBehindLatestStateProof(
        dispute: DisputeStruct,
        latestStateSnapshot: StateSnapshot
    ): Promise<boolean> {
        // the forward walk can never reach a
        // lastInboundMessageBlockHeight below the pinned snapshot's
        // -> objective fraud
        const isInboundAnchorBehind =
            await this.stateManager.diamondStateMachine.localUtilityChecks.isDisputeInboundAnchorBehindLatestState.staticCall(
                dispute,
                latestStateSnapshot.toStruct()
            );
        if (!isInboundAnchorBehind) return false;

        this.logger.warn(
            "Dispute lastInboundMessageBlockHeight is behind its pinned snapshot's latestInboundMessageBlockHeight",
            { dispute: LoggerUtils.getDisputeMetadata(dispute) }
        );
        this.disputeFraudProofService.createDisputeInboundAnchorBehindLatestState(
            dispute,
            latestStateSnapshot.toStruct()
        );
        return true;
    }

    /**
     * Stores `DisputeInvalidBalanceInvariant` when the chain accepts it. The
     * latest state is judged at the outbound head it commits to: when the
     * chain's head is higher, the counter carries the outbound blocks between
     * the two. With a block this peer does not hold the chain does not judge
     * the withdrawals, only the deposits and the sum of the state.
     */
    private async tryCreateBalanceInvariantProof(
        dispute: DisputeStruct,
        chainSnapshot: StateSnapshot,
        latestStateSnapshot: StateSnapshot,
        latestStateMachineState: Bytes
    ): Promise<boolean> {
        const laterOutboundMessageBlocks =
            chainSnapshot.latestOutboundMessageBlockHeight >
            latestStateSnapshot.latestOutboundMessageBlockHeight
                ? this.stateManager.storage.outboundMessages.tryGetMessageBlocksInRange(
                      {
                          upperBlockHash:
                              chainSnapshot.latestOutboundMessageBlockHash,
                          lowerBlockHash:
                              latestStateSnapshot.latestOutboundMessageBlockHash
                      }
                  ).blocks
                : [];
        const isBroken =
            await this.stateManager.stateChannelManagerContract.isBalanceInvariantBroken.staticCall(
                dispute.input.channelId,
                latestStateSnapshot.snapshotData,
                latestStateMachineState,
                laterOutboundMessageBlocks
            );
        if (!isBroken) return false;
        this.logger.debug("Balance invariant failed", {
            dispute: LoggerUtils.getDisputeMetadata(dispute)
        });
        this.disputeFraudProofService.createDisputeInvalidBalanceInvariant(
            dispute,
            latestStateSnapshot.toStruct(),
            latestStateMachineState,
            laterOutboundMessageBlocks
        );
        return true;
    }

    /**
     * Stores `DisputeNotLatestState` when a block this peer's proof retains
     * on the dispute's fork is above the dispute's latest block by
     * `(inboundHeight, height)` and the disputer signed it. Without such
     * evidence an older view is no offense.
     */
    private async tryCreateDisputeNotLatestStateProof(
        dispute: DisputeStruct,
        latestBlock: Block
    ): Promise<boolean> {
        const { forkId, disputer } = dispute.input;
        // every held block the disputer signed is evidence
        for (const block of this.stateManager.stateProof.getSignedBlocks(
            forkId
        )) {
            const signature = block.findSignature(disputer as Address);
            if (!signature) continue;
            if (!isHigher(block, latestBlock)) continue;
            this.logger.debug("Dispute not latest state", {
                dispute: LoggerUtils.getDisputeMetadata(dispute)
            });
            this.disputeFraudProofService.createDisputeNotLatestState(
                dispute,
                block.encode(),
                signature
            );
            return true;
        }
        return false;
    }
}
