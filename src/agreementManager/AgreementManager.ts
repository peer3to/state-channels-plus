import { Block, StateSnapshot } from "@/models";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import {
    getGenesisSnapshot,
    readAnchor,
    selectReceivedHops
} from "@/stateProof/proofHelpers";
import type StateProofModule from "@/stateProof/StateProofModule";
import type { ProofTierWalk, StateProofEvidence } from "@/stateProof/types";
import Storage from "@/storage";
import { ReduceData } from "@/types";
import {
    Address,
    Bytes,
    ChannelId,
    ForkId,
    Hash,
    Signature
} from "@/types/types";
import { Codec, Logger, Type } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { StateChannelManagerInterface } from "@typechain-types";
import {
    DisputeConfirmationStruct,
    DisputeStruct,
    ReduceOutputStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { ZeroHash } from "ethers";

/**
 * AgreementManager interprets storage for the agreement reads: signed
 * blocks, walk evidence, audit results, fork disputes and reduce data. The
 * node's own proof and every proof walk belong to `StateProofModule`.
 */
class AgreementManager {
    constructor(
        private storage: Storage,
        private eventSyncService: EventSyncService,
        private readonly stateProofModule: StateProofModule,
        private logger: Logger,
        /** the channel is set after construction, so it is read on use */
        private readonly getChannelId: () => ChannelId,
        private readonly stateChannelManagerContract: StateChannelManagerInterface
    ) {
        this.logger = logger.child({ component: "AgreementManager" });
    }

    public getLatestSignedBlockByParticipant(
        forkId: ForkId,
        participantAdr: Address
    ): { block: Block; signature: Signature } | undefined {
        for (const block of this.stateProofModule.executedBlocksDown(forkId)) {
            const signature = block.findSignature(participantAdr);

            if (signature) {
                return {
                    block,
                    signature: signature as Signature
                };
            }
        }

        return undefined;
    }

    public didEveryoneSignBlock(block: Block): boolean {
        const thresholdAddresses = new Set<Address>(
            this.stateProofModule.getParticipantsUnion(
                block.coordinates,
                block.stateSnapshotHash
            )
        );

        return block.didEveryoneSign(thresholdAddresses);
    }

    /**
     * The walk evidence for a proof this peer did not build: the fork
     * genesis and each milestone's snapshot from storage by its first
     * block's commitment. An entry the walk never reads (a dropped or anchor-holding
     * run) is filled with the genesis when storage lacks it; a read entry
     * that is missing makes that walk report a snapshot mismatch.
     */
    public getStoredEvidence(
        forkId: ForkId,
        stateProof: StateProofStruct
    ): StateProofEvidence {
        const genesis = getGenesisSnapshot(this.storage, forkId);
        return {
            genesisStateSnapshotData: genesis.snapshotData,
            milestoneSnapshots: stateProof.milestones.map(
                ({ blockConfirmations: [first] }) => {
                    const block =
                        first && Block.tryFromBlockConfirmation(first);
                    const snapshot =
                        block &&
                        this.storage.stateSnapshots.getStateSnapshotByHash(
                            block.stateSnapshotHash
                        );
                    return (snapshot ?? genesis).toStruct();
                }
            )
        };
    }

    /** The same-fork anchor the chain holds, else undefined. */
    public getChainAnchor(forkId: ForkId): Promise<StateSnapshot | undefined> {
        return readAnchor(
            this.stateChannelManagerContract,
            this.channelId,
            forkId
        );
    }

    /**
     * Keeps the `latest` point an audit of `disputeHash` accepted as its
     * audit result, for the reduction of its window: its snapshot, and its
     * state when held. No block, snapshot, state or change point is written.
     * The result is kept also when a hop's final block of `stateProof` that
     * `walk` verified conflicts with the block held at its height: the
     * reduction of the window needs it. False on such a conflict.
     */
    public persistAuditResult(
        disputeHash: Hash,
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk,
        latest: { snapshot: StateSnapshot; encodedState?: Bytes }
    ): boolean {
        const start = walk.start ?? getGenesisSnapshot(this.storage, forkId);
        const hops = selectReceivedHops(stateProof, evidence, walk, start);
        const conflicts = hops.some(({ milestone }) => {
            const block = Block.fromBlockConfirmation(
                milestone.blockConfirmations[0]
            );
            const stored = this.stateProofModule.executedBlock(
                forkId,
                block.height
            );
            return !!stored && stored.hash !== block.hash;
        });
        this.storage.disputes.storeAuditResult(disputeHash, {
            forkId,
            latestSnapshot: latest.snapshot,
            encodedLatestState: latest.encodedState
        });
        return !conflicts;
    }

    /** The snapshot of the proof's latest block (held, else an audit result's); the fork genesis for an empty proof. */
    public getLatestSnapshotFromStateProof(
        stateProof: StateProofStruct,
        forkId: ForkId
    ): StateSnapshot {
        const latestBlock = this.getLatestBlockFromStateProof(stateProof);
        if (!latestBlock) return getGenesisSnapshot(this.storage, forkId);

        const latestSnapshot = this.storage.getSnapshotIncludingAudited(
            latestBlock.stateSnapshotHash
        );

        if (!latestSnapshot) {
            throw new Error(
                `Missing latest snapshot for hash ${latestBlock.stateSnapshotHash}`
            );
        }

        return latestSnapshot;
    }

    public getLatestBlockFromStateProof(
        stateProof: StateProofStruct
    ): Block | undefined {
        const last = stateProof.milestones.at(-1);
        return last && this.stateProofModule.getLastBlockFromMilestone(last);
    }

    public getForkDisputeConfirmations(
        disputeCommitments: readonly Hash[]
    ): DisputeConfirmationStruct[] {
        return disputeCommitments.map((commitment) => {
            const disputeConfirmation =
                this.storage.disputes.getDisputeConfirmation(commitment);
            if (!disputeConfirmation) {
                throw new Error(
                    `Missing Dispute Confirmation in storage for dispute commitment ${commitment}`
                );
            }
            return disputeConfirmation;
        });
    }

    public getForkDisputes(
        disputeCommitments: readonly Hash[]
    ): DisputeStruct[] {
        return this.getForkDisputeConfirmations(disputeCommitments).map(
            (disputeConfirmation) =>
                Codec.decode(
                    disputeConfirmation.signedDispute.encodedDispute,
                    Type.Dispute
                )
        );
    }

    /** The reduced head's snapshot and state (held, else an audit result's) with the inbound run the reduce applied. */
    public async getReduceData(
        forkId: ForkId,
        reducedOutput: ReduceOutputStruct
    ): Promise<ReduceData | undefined> {
        // reducedOutput latestStateSnapshot
        this.logger.debug(
            "ReduceOutput",
            LoggerUtils.getReducedOutputMetadata(reducedOutput)
        );
        let reducedLatestStateSnapshot: StateSnapshot | undefined;
        let reducedLatestEncodedStateMachineState: Bytes | undefined;
        if (
            !reducedOutput.latestBlock ||
            reducedOutput.latestBlock.transaction.header.forkId === ZeroHash
        ) {
            // Genesis state case - use the genesis snapshot for this fork
            const genesisSnapshot =
                this.storage.stateSnapshots.getGenesisSnapshotByForkId(forkId);
            if (!genesisSnapshot) {
                throw new Error(`No genesis snapshot found for fork ${forkId}`);
            }
            reducedLatestStateSnapshot = genesisSnapshot;
            reducedLatestEncodedStateMachineState =
                this.storage.stateMachineStates.getStateMachineState(
                    genesisSnapshot.stateMachineStateHash
                );
            if (!reducedLatestEncodedStateMachineState)
                throw new Error(
                    "Missing latestEncodedState for reducedOutput in storage for syncing"
                );
        } else {
            // Normal case - use the block's state snapshot
            reducedLatestStateSnapshot =
                this.storage.getSnapshotIncludingAudited(
                    reducedOutput.latestBlock.stateSnapshotHash
                );
            // Get the corresponding stateMachineState (an open tail block's
            // state is replayed: only the final point and head states are held)
            reducedLatestEncodedStateMachineState =
                reducedLatestStateSnapshot &&
                (await this.stateProofModule.readState(
                    reducedLatestStateSnapshot
                ));
            // a node behind a non-genesis reduced head never received its
            // snapshot or state -> no reduce data yet, and the caller retries
            // or follows the chain
            if (
                !reducedLatestStateSnapshot ||
                !reducedLatestEncodedStateMachineState
            ) {
                this.logger.warn(
                    "No reduce data: reduced head state not held",
                    {
                        forkId,
                        reducedOutput:
                            LoggerUtils.getReducedOutputMetadata(reducedOutput)
                    }
                );
                return undefined;
            }
        }

        // the run the chain applied in its reduce. we cannot invent blocks whose
        // log never reached us -> no reduce data yet, and the caller retries
        const inboundMessageBlocksAppliedInReduce =
            await this.eventSyncService.loadSynchronizedInboundRun(
                reducedOutput.latestInboundMessageBlockHash as Hash,
                reducedLatestStateSnapshot.latestInboundMessageBlockHash,
                reducedLatestStateSnapshot.timestamp
            );
        if (!inboundMessageBlocksAppliedInReduce) {
            this.logger.warn("No reduce data: inbound run unavailable", {
                forkId,
                reducedOutput:
                    LoggerUtils.getReducedOutputMetadata(reducedOutput),
                snapshotInboundHash: String(
                    reducedLatestStateSnapshot.latestInboundMessageBlockHash
                )
            });
            return undefined;
        }
        return {
            forkId: forkId,
            reducedOutput: reducedOutput,
            latestStateSnapshot: reducedLatestStateSnapshot.toStruct(),
            encodedStateMachineState: reducedLatestEncodedStateMachineState,
            inboundMessageBlocks: inboundMessageBlocksAppliedInReduce
        };
    }

    // PRIVATE

    private get channelId(): ChannelId {
        return this.getChannelId();
    }
}

export default AgreementManager;
