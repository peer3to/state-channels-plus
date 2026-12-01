import { Block, StateSnapshot } from "@/models";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import { getHopSigners, getJoiners } from "@/stateProof/hopSigners";
import {
    getGenesisSnapshot,
    isAboveStart,
    readAnchor,
    selectReceivedHops,
    toWalkInput
} from "@/stateProof/proofHelpers";
import type StateProofModule from "@/stateProof/StateProofModule";
import {
    type FinalHistory,
    ProofTier,
    type ProofTierWalk,
    type StateProofEvidence
} from "@/stateProof/types";
import Storage, { SortOrder } from "@/storage";
import type { EvidenceKey } from "@/storage/keys";
import { ReduceData } from "@/types";
import type { StoredProofHop } from "@/types/disputes";
import {
    Address,
    BlockHeight,
    Bytes,
    ChannelId,
    ForkId,
    Hash,
    Signature
} from "@/types/types";
import { Codec, difference, Logger, Type } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import type { LocalDiamondContract } from "@/utils/localDiamond";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { StateChannelManagerInterface } from "@typechain-types";
import type {
    ProofWalkInputStruct,
    ProofWalkResultStructOutput
} from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import {
    DisputeConfirmationStruct,
    DisputeStruct,
    ReduceOutputStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { dataLength, ZeroHash } from "ethers";

// the most genesis-hop misses remembered for one fork
const MAX_GENESIS_HOP_MISSES = 256;

/** A fork the chain anchor left whose proof evidence or history is not released yet. */
type LeftForkId = ForkId;

/**
 * A block's signatures outside its admission union, by kind
 * (`getSignerAdmission`). Every other signature is admitted.
 */
export type SignerAdmission = {
    /** outside the node-independent union, or an author outside the previous and resulting participants */
    foreign: Set<Signature>;
    /** outside this node's union but inside the node-independent one, or not judgeable against it for a run this node lacks */
    viewDependent: Set<Signature>;
    /** judged only with a consumed inbound run on this node's own hop that it does not hold after event recovery */
    unresolved: Set<Signature>;
};

/** Whether `admission` holds any signature outside the admission union. */
export function hasStraySignatures(admission: SignerAdmission): boolean {
    return (
        admission.foreign.size +
            admission.viewDependent.size +
            admission.unresolved.size >
        0
    );
}

type VerifiedProofOptions = {
    replayFromIndex?: number;
};

/**
 * AgreementManager verifies state proofs from the latest trusted start. It
 * also interprets storage for the other agreement reads. The node's own
 * proof belongs to `StateProofModule`.
 */
class AgreementManager {
    // the fork of the latest chain anchor this peer applied
    private anchorForkId?: ForkId;
    // forks the chain anchor left that this node still executed or whose
    // history a mirrored dispute held back: retried at every anchor event
    private readonly leftForks = new Set<LeftForkId>();
    // the upper inbound hashes of hops from `forkId`'s genesis whose run event
    // recovery could not supply: a later signer on such a hop is stripped
    // without another chain log scan. Reset on another fork.
    private genesisHopMisses?: {
        forkId: ForkId;
        upperInboundHashes: Set<Hash>;
    };

    constructor(
        private storage: Storage,
        private eventSyncService: EventSyncService,
        private readonly stateProofModule: StateProofModule,
        private logger: Logger,
        /** the channel is set after construction, so it is read on use */
        private readonly getChannelId: () => ChannelId,
        /** the fork this node executes: only its stored proof advances */
        private readonly getActiveForkId: () => ForkId,
        private readonly localDiamondContract: LocalDiamondContract,
        private readonly stateChannelManagerContract: StateChannelManagerInterface
    ) {
        this.logger = logger.child({ component: "AgreementManager" });
    }

    public getLatestSignedBlockByParticipant(
        forkId: ForkId,
        participantAdr: Address
    ): { block: Block; signature: Signature } | undefined {
        const blocks = this.storage.blocks.getIterator(forkId, SortOrder.DESC);

        for (const block of blocks) {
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
            this.storage.getParticipantsUnion(
                block.coordinates,
                block.stateSnapshotHash
            )
        );

        return block.didEveryoneSign(thresholdAddresses);
    }

    /**
     * The final points audit evidence of `forkId` adds for a conflict
     * counter: the hop points of each record that agrees with this peer's
     * stored proof, above the local diamond's anchor, at heights where the
     * stored proof has no final point. A record whose hop point conflicts
     * with one of the stored proof's points is skipped. Each is proved by
     * `tryBuildFinalProofAt`.
     */
    public async getEvidenceFinalPoints(
        forkId: ForkId
    ): Promise<StateSnapshot[]> {
        const start = await this.stateProofModule.getConstructionStart(forkId);
        const own = await this.stateProofModule.getFinalPoints(forkId);
        return (await this.getAgreeingEvidenceHops(forkId))
            .flat()
            .map(({ snapshot }) => StateSnapshot.from(snapshot))
            .filter(
                (point) =>
                    !own.some(
                        (ownPoint) => ownPoint.blockHeight === point.blockHeight
                    ) && isAboveStart(start, point.blockHeight)
            );
    }

    /**
     * Proves exactly a final point at `finalHeight`: the stored proof's
     * point there (`getProvableFinalPoints`), else, only when the stored
     * proof has no point at that height, a point of agreeing audit evidence
     * (`getEvidenceFinalPoints`). The proof is the record's hops up to the
     * hop whose point is at that height, those wholly below the local
     * diamond's anchor left out, when they prove that point from the
     * anchor. The hop keeps its later virtual votes; the view does not move.
     * Undefined at any other height, at or below the anchor, or when the
     * walk does not prove that point: no final proof is rebuilt from block
     * history.
     */
    public tryBuildFinalProofAt(
        forkId: ForkId,
        finalHeight: BlockHeight
    ): Promise<ProofWalkInputStruct | undefined> {
        return this.stateProofModule.tryProveFinalPoint(
            forkId,
            finalHeight,
            () => this.getAgreeingEvidenceHops(forkId)
        );
    }

    /**
     * This peer's own final history on `forkId`: its stored proof's points
     * (`getProvableFinalPoints`), for a conflict also those of agreeing
     * audit evidence (`getEvidenceFinalPoints`), each proved by
     * `tryBuildFinalProofAt`.
     */
    public async getOwnFinalHistory(forkId: ForkId): Promise<FinalHistory> {
        const [own, evidence] = await Promise.all([
            this.stateProofModule.getProvableFinalPoints(forkId),
            this.getEvidenceFinalPoints(forkId)
        ]);
        return {
            conflictPoints: [...own, ...evidence],
            regressionPoints: own,
            proveAt: (finalHeight) =>
                this.tryBuildFinalProofAt(forkId, finalHeight)
        };
    }

    /**
     * Walks `stateProof` from each trusted start in order: the latest locally
     * finalized state, the local diamond's anchor, the chain's anchor. A tier
     * without a start is skipped. With `fromTier` the local diamond, the
     * local finalized state is only reported, not walked. The caller stops at
     * the first tier it accepts. Any read error throws: it is no verdict.
     */
    public async *walkStateProofTiers(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        fromTier:
            | ProofTier.LocalFinalized
            | ProofTier.LocalDiamond = ProofTier.LocalFinalized
    ): AsyncGenerator<ProofTierWalk> {
        const input = toWalkInput(this.channelId, forkId, stateProof, evidence);
        const localFinalized =
            await this.stateProofModule.getLocalFinalizedSnapshot(forkId);
        if (localFinalized && fromTier === ProofTier.LocalFinalized)
            yield {
                ...this.toTierWalk(
                    ProofTier.LocalFinalized,
                    await this.localDiamondContract.verifyMilestonesFromTrustedStart.staticCall(
                        input,
                        localFinalized.toStruct()
                    )
                ),
                localFinalized
            };
        const local = this.localDiamondContract;
        const result = await local.verifyMilestones.staticCall(input);
        yield {
            ...this.toTierWalk(ProofTier.LocalDiamond, result),
            localFinalized
        };
        yield {
            ...(await this.walkFromChainAnchor(forkId, stateProof, evidence)),
            localFinalized
        };
    }

    /** The chain tier's walk alone. */
    public async walkFromChainAnchor(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence
    ): Promise<ProofTierWalk> {
        const contract = this.stateChannelManagerContract;
        const result = await contract.verifyMilestones.staticCall(
            toWalkInput(this.channelId, forkId, stateProof, evidence)
        );
        return this.toTierWalk(ProofTier.Chain, result);
    }

    /**
     * The first tier from `fromTier` (`walkStateProofTiers`) whose walk
     * accepts the proof; the chain's walk when none does.
     */
    public async verifyStateProof(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        fromTier:
            | ProofTier.LocalFinalized
            | ProofTier.LocalDiamond = ProofTier.LocalFinalized
    ): Promise<ProofTierWalk> {
        let walk: ProofTierWalk | undefined;
        for await (walk of this.walkStateProofTiers(
            forkId,
            stateProof,
            evidence,
            fromTier
        ))
            if (walk.valid) return walk;
        return walk!;
    }

    /**
     * The walk evidence for a proof this peer did not build: the fork
     * genesis and each milestone's snapshot from storage (else from proof
     * evidence) by its first block's commitment. An entry the walk never reads (a dropped or anchor-holding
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
                        this.storage.getSnapshotIncludingEvidence(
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
     * Keeps what an audit's accepted `walk` verified of `stateProof` as the
     * audit evidence of `disputeHash`, outside block history: the start (the
     * fork genesis without one), each threshold hop above it as received
     * with the snapshot it proves, the walk's final point with
     * `encodedFinalizedState` and the dispute's `latest` point with its
     * state (`0x` when not held). No block, snapshot or change point is
     * written. When a hop's final block conflicts with the block stored at
     * its height or with a final block of other evidence of its fork,
     * nothing is kept (false).
     */
    public persistAuditEvidence(
        disputeHash: Hash,
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk,
        states: {
            encodedFinalizedState?: Bytes;
            latest: { snapshot: StateSnapshot; encodedState?: Bytes };
        }
    ): boolean {
        const start = walk.start ?? getGenesisSnapshot(this.storage, forkId);
        const hops = selectReceivedHops(stateProof, evidence, walk, start);
        const conflicts = hops.some(({ milestone }) => {
            const block = Block.fromBlockConfirmation(
                milestone.blockConfirmations[0]
            );
            const stored = this.storage.blocks.getBlock(forkId, block.height);
            return [
                ...(stored ? [stored] : []),
                ...this.getEvidenceFinalBlocks(forkId, block.height)
            ].some((other) => other.hash !== block.hash);
        });
        if (conflicts) return false;
        this.storage.proofEvidence.setAuditEvidence(disputeHash, {
            forkId,
            proof: {
                anchorSnapshot: start.toStruct(),
                hops,
                finalizedSnapshot: walk.finalizedSnapshot.toStruct(),
                encodedFinalizedState: states.encodedFinalizedState ?? "0x"
            },
            latestSnapshot: states.latest.snapshot.toStruct(),
            encodedLatestState: states.latest.encodedState ?? "0x"
        });
        return true;
    }

    /**
     * Keeps a synced `stateProof` that `walk` verified but the sync does not
     * install as sync evidence of `forkId`, outside block history: the walk's
     * start (the fork genesis without one), each threshold hop above it as
     * received with the snapshot it proves, and the walk's final point with
     * `encodedFinalizedState` (`0x` when it is not the state there), which is
     * also its latest point. Nothing else is written. Undefined when the hops
     * do not fit in a dispute upload (`maxDisputeUploadBytes`: no dispute
     * can carry that history) or the fork holds the maximum of sync records.
     */
    public persistSyncEvidence(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk,
        encodedFinalizedState: Bytes | undefined,
        maxDisputeUploadBytes: bigint
    ): EvidenceKey | undefined {
        const start = walk.start ?? getGenesisSnapshot(this.storage, forkId);
        const hops = selectReceivedHops(stateProof, evidence, walk, start);
        const hopBytes = dataLength(
            Codec.encode(
                { milestones: hops.map(({ milestone }) => milestone) },
                Type.StateProof
            )
        );
        if (BigInt(hopBytes) > maxDisputeUploadBytes) {
            this.logger.warn(
                "Sync evidence not kept: its hops do not fit in a dispute upload",
                {
                    forkId,
                    finalized: LoggerUtils.getSnapshotMetadata(
                        walk.finalizedSnapshot
                    ),
                    ...LoggerUtils.getTransactionSizeMetadata(
                        hopBytes,
                        Number(maxDisputeUploadBytes)
                    )
                }
            );
            return undefined;
        }
        const finalized = walk.finalizedSnapshot.toStruct();
        const state =
            encodedFinalizedState !== undefined &&
            walk.finalizedSnapshot.commitsToState(encodedFinalizedState)
                ? encodedFinalizedState
                : "0x";
        return this.storage.proofEvidence.setSyncEvidence({
            forkId,
            proof: {
                anchorSnapshot: start.toStruct(),
                hops,
                finalizedSnapshot: finalized,
                encodedFinalizedState: state
            },
            latestSnapshot: finalized,
            encodedLatestState: state
        });
    }

    /**
     * The chain anchor is now `anchor`: when it left the fork of the anchor
     * before it, that fork's proof evidence is dropped once this node no
     * longer executes it, and its history is pruned once the local diamond
     * also mirrors no dispute on it. A fork not released yet is retried at
     * every later anchor event.
     */
    public dropLeftForkEvidence(anchor: StateSnapshot): void {
        const left = this.anchorForkId;
        this.anchorForkId = anchor.forkID;
        if (left !== undefined && left !== anchor.forkID)
            this.leftForks.add(left);
        for (const forkId of [...this.leftForks])
            void this.tryReleaseLeftFork(forkId).catch((error) =>
                this.logger.warn("Left fork not pruned", {
                    forkId,
                    error: errorMessage(error)
                })
            );
    }

    /** The final blocks (each hop's first block) at `height` that audit evidence of `forkId` holds. */
    public getEvidenceFinalBlocks(
        forkId: ForkId,
        height: BlockHeight
    ): Block[] {
        return this.storage.proofEvidence
            .getForkAuditEvidence(forkId)
            .flatMap(({ proof }) => proof.hops)
            .map(({ milestone }) =>
                Block.fromBlockConfirmation(milestone.blockConfirmations[0])
            )
            .filter((block) => block.height === height);
    }

    /**
     * Persists what `walk` verified of a synced `stateProof`: the start, and
     * the blocks the walk checked (each kept milestone from its first block,
     * the run holding the start from the start block, selected by position
     * as the walk selects them) with the snapshots its threshold hops prove
     * and a change point where a hop changes the set. The last milestone's
     * blocks from `replayFromIndex` (the walk's tail by default), by block
     * identity also where the proof repeats one earlier, are left to their
     * own replay. Signatures merge into stored blocks; nothing is
     * overwritten. The conflict check runs now (undefined on a conflict),
     * the write later. The write checks again and stores nothing on a
     * conflict found then (false). The final history advances the view.
     */
    public stageVerifiedProof(
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk,
        options?: VerifiedProofOptions
    ): (() => boolean) | undefined {
        const replayFromIndex =
            options?.replayFromIndex ?? walk.replayBlockIndex;
        const start = walk.start;
        const lastIndex = stateProof.milestones.length - 1;
        const tail = new Set<Hash>();
        const kept: Block[] = [];
        const hops = selectReceivedHops(stateProof, evidence, walk, start).map(
            ({ milestone, snapshot }) => ({
                block: Block.fromBlockConfirmation(
                    milestone.blockConfirmations[0]
                ),
                snapshot: StateSnapshot.from(snapshot)
            })
        );
        stateProof.milestones.forEach((milestone, i) => {
            const blocks = milestone.blockConfirmations.map((confirmation) =>
                Block.tryFromBlockConfirmation(confirmation)
            );
            const first = blocks[0];
            const last = blocks.at(-1);
            // wholly below the start: dropped by the walk, never verified
            if (start && (!last || last.height < start.blockHeight)) return;
            const holdsStart = !!start && first!.height <= start.blockHeight;
            const fromIndex = holdsStart
                ? start!.blockHeight - first!.height
                : 0;
            blocks.forEach((block, j) => {
                if (j < fromIndex) return;
                if (i === lastIndex && j >= replayFromIndex)
                    tail.add(block!.hash);
                else kept.push(block!);
            });
        });
        const verified = kept.filter((block) => !tail.has(block.hash));
        const blocks = this.storage.blocks;
        const conflicts = () =>
            verified.some((block) => {
                const stored = blocks.getBlock(block.forkId, block.height);
                return stored && !stored.equals(block);
            });
        if (conflicts()) return undefined;
        return () => {
            if (conflicts()) return false;
            for (const block of verified)
                blocks.storeBlock(block, {
                    hash: block.hash,
                    coordinates: block.coordinates
                });
            if (start) this.storage.stateSnapshots.storeStateSnapshot(start);
            // each proven hop: its snapshot, and a change point where the set changes
            let participants = new Set(
                (
                    start?.snapshotData ?? evidence.genesisStateSnapshotData
                ).participants.map(String)
            );
            for (const { block, snapshot } of hops) {
                if (snapshot.hash !== block.stateSnapshotHash) continue;
                this.storage.stateSnapshots.storeStateSnapshot(snapshot);
                const next = new Set(
                    snapshot.snapshotData.participants.map(String)
                );
                if (
                    next.size !== participants.size ||
                    difference(next, participants).size
                )
                    this.storage.participantSetChanges.storeChangePoint(
                        block.forkId,
                        block.height
                    );
                participants = next;
            }
            return true;
        };
    }

    /** The snapshot of the proof's latest block (held, else from proof evidence); the fork genesis for an empty proof. */
    public getLatestSnapshotFromStateProof(
        stateProof: StateProofStruct,
        forkId: ForkId
    ): StateSnapshot {
        const latestBlock = this.getLatestBlockFromStateProof(stateProof);
        if (!latestBlock) return getGenesisSnapshot(this.storage, forkId);

        const latestSnapshot = this.storage.getSnapshotIncludingEvidence(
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

    /** The reduced head's snapshot and state (held, else from proof evidence) with the inbound run the reduce applied. */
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
                this.storage.getSnapshotIncludingEvidence(
                    reducedOutput.latestBlock.stateSnapshotHash
                );
            // Get the corresponding stateMachineState
            reducedLatestEncodedStateMachineState =
                reducedLatestStateSnapshot &&
                this.storage.getStateIncludingEvidence(
                    reducedLatestStateSnapshot.stateMachineStateHash
                );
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

    /**
     * Signer admission: the block's `signatures` the chain does not count
     * for its finality from this node's view. A signer is admitted when it is
     * a previous or resulting participant, a joiner the block consumes, or in
     * the hop from this node's final point to the block (a leaver whose
     * departure is not final yet, a joiner that exits within the hop). A
     * signer outside that union but inside the hop from the fork's genesis,
     * which no node's view changes, is view-dependent: another honest node
     * can admit it. The author must be a previous or resulting participant.
     * Without the resulting snapshot only the block's own union is known.
     * Both hops end at the previous snapshot: the block's own run adds only
     * its joiners and the resulting participants, already in its own union,
     * so the run it carries is never read. Without the previous snapshot the
     * hops end at the resulting one. A run missing on this node's hop defers
     * the signer (unresolved); one missing only on the hop from the genesis
     * cannot arrive by waiting, so the signer is view-dependent. That miss is
     * remembered per fork and hop end, so a later signer on the same hop is
     * stripped without another chain log scan.
     */
    public async getSignerAdmission(
        block: Block,
        signatures: Set<Signature>,
        previous?: StateSnapshot,
        resulting?: StateSnapshot
    ): Promise<SignerAdmission> {
        const admission: SignerAdmission = {
            foreign: new Set(),
            viewDependent: new Set(),
            unresolved: new Set()
        };
        const members = new Set<Address>(
            this.storage.getParticipantsUnionFromSnapshots(previous, resulting)
        );
        const blockUnion = new Set<Address>([
            ...members,
            ...getJoiners(block.messageBlocks)
        ]);
        let outside = new Set<Signature>();
        for (const signature of signatures) {
            const signer = block.signatureToAddress(signature);
            if (signature === block.originalSignature) {
                if (!members.has(signer)) admission.foreign.add(signature);
            } else if (!blockUnion.has(signer)) outside.add(signature);
        }
        if (outside.size === 0) return admission;
        const genesis = this.storage.stateSnapshots.getGenesisSnapshotByForkId(
            block.forkId
        );
        if (!resulting || !genesis) {
            for (const signature of outside) admission.foreign.add(signature);
            return admission;
        }

        const hopEnd = previous ?? resulting;

        // this node's union: the hop from its final point to the block. The
        // queued stored-proof writes are not awaited: a lagging final point
        // only widens this union, and the hop from the genesis decides foreign
        const finalPoint =
            this.stateProofModule.getHeldLocalFinalizedSnapshot(block.forkId) ??
            (await this.stateProofModule.getConstructionStart(block.forkId))
                .snapshot;
        if (finalPoint.blockHeight < block.height) {
            const nodeUnion = await getHopSigners(
                this.eventSyncService,
                finalPoint,
                hopEnd
            );
            if (!nodeUnion) {
                admission.unresolved = outside;
                return admission;
            }
            outside = new Set(
                [...outside].filter(
                    (signature) =>
                        !nodeUnion.has(block.signatureToAddress(signature))
                )
            );
            if (outside.size === 0) return admission;
        }

        // the node-independent union: the hop from the fork's genesis
        const forkUnion = this.isGenesisHopMiss(block.forkId, hopEnd)
            ? undefined
            : await getHopSigners(this.eventSyncService, genesis, hopEnd);
        if (!forkUnion) {
            // waiting cannot supply a run this hop needs and recovery cannot
            // return: stripped like a view-dependent signer
            this.recordGenesisHopMiss(block.forkId, hopEnd);
            admission.viewDependent = outside;
            return admission;
        }
        for (const signature of outside) {
            if (forkUnion.has(block.signatureToAddress(signature)))
                admission.viewDependent.add(signature);
            else admission.foreign.add(signature);
        }
        return admission;
    }

    // PRIVATE

    /**
     * Releases the left fork `forkId` unless this node still executes it:
     * drops its proof evidence, then prunes its history (Phase 1). It stays
     * held while a mirrored dispute keeps its history.
     */
    private async tryReleaseLeftFork(forkId: LeftForkId): Promise<void> {
        if (forkId === this.getActiveForkId()) return;
        this.storage.proofEvidence.dropFork(forkId);
        // the fork's block history goes with it (Phase 1)
        if (await this.stateProofModule.pruneLeftFork(forkId))
            this.leftForks.delete(forkId);
    }

    /**
     * The hops of each audit evidence record of `forkId` whose hop points
     * agree with the stored proof's: a record with another snapshot at one of
     * the stored proof's final heights is left out. Sync evidence is no final
     * point source: it serves snapshot lookups only.
     */
    private async getAgreeingEvidenceHops(
        forkId: ForkId
    ): Promise<StoredProofHop[][]> {
        const own = await this.stateProofModule.getFinalPoints(forkId);
        return this.storage.proofEvidence
            .getForkAuditEvidence(forkId)
            .map(({ proof }) => proof.hops)
            .filter((hops) =>
                hops.every(({ snapshot }) => {
                    const point = StateSnapshot.from(snapshot);
                    return own.every(
                        (ownPoint) =>
                            ownPoint.blockHeight !== point.blockHeight ||
                            ownPoint.hash === point.hash
                    );
                })
            );
    }

    private get channelId(): ChannelId {
        return this.getChannelId();
    }

    private toTierWalk(
        tier: ProofTier,
        result: ProofWalkResultStructOutput
    ): ProofTierWalk {
        return {
            tier,
            start: result.usedNonGenesisStart
                ? StateSnapshot.from(result.startSnapshot)
                : undefined,
            valid: result.valid,
            snapshotMismatch: result.snapshotMismatch,
            finalizedSnapshot: StateSnapshot.from(result.finalizedSnapshot),
            replayBlockIndex: Number(result.replayBlockIndex),
            failedMilestoneIndex: Number(result.failedMilestoneIndex),
            failedBlockIndex: result.isBlockFault
                ? Number(result.failedBlockIndex)
                : undefined
        };
    }

    /** Whether event recovery already failed the hop from `forkId`'s genesis to `hopEnd`. */
    private isGenesisHopMiss(forkId: ForkId, hopEnd: StateSnapshot): boolean {
        return (
            this.genesisHopMisses?.forkId === forkId &&
            this.genesisHopMisses.upperInboundHashes.has(
                hopEnd.snapshotData.latestInboundMessageBlockHash as Hash
            )
        );
    }

    /** Remembers a failed recovery of the hop from `forkId`'s genesis to `hopEnd`; the oldest goes first at the bound. */
    private recordGenesisHopMiss(forkId: ForkId, hopEnd: StateSnapshot): void {
        if (this.genesisHopMisses?.forkId !== forkId)
            this.genesisHopMisses = { forkId, upperInboundHashes: new Set() };
        const misses = this.genesisHopMisses.upperInboundHashes;
        misses.add(hopEnd.snapshotData.latestInboundMessageBlockHash as Hash);
        if (misses.size > MAX_GENESIS_HOP_MISSES)
            misses.delete(misses.values().next().value!);
    }
}

export default AgreementManager;
