import type DisputeFraudProofService from "./DisputeFraudProofService";
import type StateManager from "../StateManager";
import {
    type ProofTierWalk,
    type StateProofEvidence
} from "@/agreementManager/AgreementManager";
import { Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { StateSnapshotStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { DisputeInvalidStateProofStruct } from "@typechain-types/contracts/V1/types/DisputeFraudProofTypes";
import {
    DisputeAuditingDataStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";

/** Builds and stores the `DisputeInvalidStateProof` counter the chain accepts. */
export default class InvalidStateProofCounter {
    constructor(
        private readonly stateManager: StateManager,
        private readonly disputeFraudProofService: DisputeFraudProofService,
        private readonly logger: Logger
    ) {}

    /**
     * The chain's walk rejects the proof, or its latest state is not the
     * proof's. The counter points at the walk step that fails (any step when
     * only the latest state is wrong), at its block for a per-block fault.
     * With posted data the committed data is the evidence. With omitted data
     * the evidence is this peer's own snapshots; without a milestone's
     * snapshot, a broken block of that milestone is countered instead
     * (`findPointedBlockFault`), else the missing evidence is fatal. The
     * chain judges the counter before it is stored: a counter it rejects is
     * fatal.
     */
    public async reject(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        data?: DisputeAuditingDataStruct,
        chainWalk?: ProofTierWalk
    ): Promise<false> {
        this.logger.warn("Auditing: Invalid state proof", {
            dispute: LoggerUtils.getDisputeMetadata(dispute)
        });
        const walk =
            chainWalk ??
            (await this.stateManager.agreementManager.walkFromChainAnchor(
                dispute.input.forkId,
                dispute.input.stateProof,
                evidence
            ));
        const milestoneIndex = walk.valid ? 0 : walk.failedMilestoneIndex;
        if (!data && walk.snapshotMismatch) {
            // the walk judges a hop's snapshot before its blocks: without that
            // snapshot, a broken block of the milestone is the earlier step
            const proof = await this.findPointedBlockFault(
                dispute,
                evidence,
                milestoneIndex
            );
            if (!proof)
                throw new Error(
                    "Dispute audit: the proof is invalid, but this peer lacks the milestone snapshots to prove it on chain"
                );
            this.disputeFraudProofService.createDisputeInvalidStateProof(
                dispute,
                proof
            );
            return false;
        }
        const blockIndex = walk.valid ? undefined : walk.failedBlockIndex;
        const proof = this.toInvalidStateProof(
            this.readGenesis(dispute),
            evidence,
            data,
            milestoneIndex,
            blockIndex
        );
        if (
            !(await this.stateManager.stateChannelManagerContract.isStateProofStepInvalid.staticCall(
                dispute,
                proof
            ))
        )
            throw new Error(
                `Dispute audit: the chain rejects the invalid-state-proof counter at milestone ${milestoneIndex}`
            );
        this.disputeFraudProofService.createDisputeInvalidStateProof(
            dispute,
            proof
        );
        return false;
    }

    /**
     * The first block of milestone `milestoneIndex` the chain judges broken
     * by the per-block rules (decoding, fork and channel, link, signatures):
     * such a counter needs no snapshot of that milestone. Undefined when no
     * block is broken. One multicall judges every block's counter.
     */
    private async findPointedBlockFault(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        milestoneIndex: number
    ): Promise<DisputeInvalidStateProofStruct | undefined> {
        const { milestones } = dispute.input.stateProof;
        const genesis = this.readGenesis(dispute);
        const proofs = milestones[milestoneIndex].blockConfirmations.map(
            (_, blockIndex) =>
                this.toInvalidStateProof(
                    genesis,
                    evidence,
                    undefined,
                    milestoneIndex,
                    blockIndex
                )
        );
        const contract = this.stateManager.stateChannelManagerContract;
        const results = await contract.multicall.staticCall(
            proofs.map((proof) =>
                contract.interface.encodeFunctionData(
                    "isStateProofStepInvalid",
                    [dispute, proof]
                )
            )
        );
        return proofs.find(
            (_, blockIndex) =>
                contract.interface.decodeFunctionResult(
                    "isStateProofStepInvalid",
                    results[blockIndex]
                )[0]
        );
    }

    /** The disputed fork's genesis; its absence is an internal failure. */
    private readGenesis(dispute: DisputeStruct): StateSnapshotStruct {
        const genesis = this.stateManager.stateProof.getGenesis(
            dispute.input.forkId
        );
        if (!genesis)
            throw new Error(
                `Dispute audit: no genesis held for fork ${dispute.input.forkId}`
            );
        return genesis.toStruct();
    }

    /**
     * The invalid-state-proof counter at milestone `milestoneIndex`, at its
     * block `blockIndex` when given. With posted data the committed data is
     * the evidence; with omitted data it is this peer's own snapshots.
     */
    private toInvalidStateProof(
        genesis: StateSnapshotStruct,
        evidence: StateProofEvidence,
        data: DisputeAuditingDataStruct | undefined,
        milestoneIndex: number,
        blockIndex: number | undefined
    ): DisputeInvalidStateProofStruct {
        return {
            milestoneIndex,
            hasBlockIndex: blockIndex !== undefined,
            blockIndex: blockIndex ?? 0,
            // the omitted-data counter reads only the genesis data here
            auditingData: data ?? {
                genesisStateSnapshotData: evidence.genesisStateSnapshotData,
                milestoneSnapshots: [],
                latestStateSnapshot: genesis,
                latestFinalizedStateStateMachineState: "0x",
                inboundMessageBlocks: [],
                outboundMessageBlocks: []
            },
            previousStateSnapshot:
                evidence.milestoneSnapshots[milestoneIndex - 1] ?? genesis,
            resultingStateSnapshot:
                evidence.milestoneSnapshots[milestoneIndex] ?? genesis
        };
    }
}
