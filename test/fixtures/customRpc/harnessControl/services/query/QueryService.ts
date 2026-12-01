// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import { ExecutedHistoryArchive } from "./ExecutedHistoryArchive";
import QueryRpcMethods, {
    type BlockBundle,
    type StateProofVerification
} from "./QueryRpcMethods";
import type { HarnessControlRpcShape } from "../../HarnessControlRpc";
import type { GasUsageRow } from "@/evm/gasUsage/GasUsageTable";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type P2PManager from "@/P2PManager";
import { gasUsageReadSettleMs } from "@/rpc/internal/services/chainSigner/ChainSignerService";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { Address, BlockHeight, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";

/**
 * Read-only peer-state queries exposed to the test harness. Accessors live here
 * (not on the RpcMethods class) since every RpcMethods method is routable by
 * name at runtime.
 */
export class QueryService extends ANetworkRpcService<
    QueryRpcMethods,
    P2PManager<HarnessControlRpcShape>
> {
    /** What this peer executed, kept past its own pruning. */
    readonly executedHistory: ExecutedHistoryArchive;

    constructor(p2pManager: P2PManager<HarnessControlRpcShape>) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "HarnessQueryService"
            })
        );
        this.executedHistory = new ExecutedHistoryArchive(
            p2pManager.stateManager.storage.storedProofs
        );
    }

    get sm() {
        return this.p2pManager.stateManager;
    }
    get storage() {
        return this.sm.storage;
    }

    /**
     * The block this peer executed at `forkId:height`, with every signature
     * it stored (a hop keeps only those it needs), else one an audit
     * replayed there.
     */
    getBlockAt(forkId: ForkId, height: BlockHeight): Block | undefined {
        return (
            this.withStoredSignatures(
                this.sm.stateProofModule.executedBlock(forkId, height)
            ) ??
            this.executedHistory.getBlock(forkId, height) ??
            this.sm.stateProofModule.heldBlock(forkId, height)
        );
    }

    /** `block`, a copy of a block this peer holds, with every signature it stored on it; the replaced block when a test replaced it. */
    withStoredSignatures(block: Block | undefined): Block | undefined {
        const archived =
            block && this.executedHistory.getBlock(block.forkId, block.hash);
        if (
            archived &&
            this.executedHistory.isReplaced(block.hash) &&
            !this.sm.stateProofModule.tailBlock(block.forkId, block.hash)
        )
            return archived;
        if (archived) block.expandSignatures(archived.confirmationSignatures);
        return block;
    }

    /** The head block of `forkId`: of the stored proof, else of a fork this peer left. */
    getLatestBlock(forkId: ForkId): Block | undefined {
        if (forkId === this.sm.forkId || this.storage.storedProofs.get(forkId))
            return this.withStoredSignatures(
                this.sm.stateProofModule.latest(forkId)?.block
            );
        return this.executedHistory.getHistoryFrom(forkId, 0).blocks.at(-1);
    }

    /** The participants before and after `block`, one this peer executed. */
    getExecutedParticipantsUnion(block: Block): Address[] {
        const { stateProofModule } = this.sm;
        const previous = this.executedHistory.getBlock(
            block.forkId,
            block.height - 1
        );
        return this.storage.getParticipantsUnionFromSnapshots(
            (previous && this.executedHistory.getPointOf(previous)?.snapshot) ??
                stateProofModule.previous(block.coordinates).snapshot,
            this.executedHistory.getPointOf(block)?.snapshot ??
                stateProofModule.snapshotAt(block.coordinates)
        );
    }

    /**
     * The chain's reduce over `forkId`'s locally readable dispute window, with
     * the reduced head's height; null when the window is not readable locally.
     */
    async reduceWindow(forkId: ForkId) {
        const disputes =
            await this.sm.reductionManager.getSyncedForkDisputes(forkId);
        if (!disputes) return null;
        const reducedOutput =
            await this.sm.stateChannelManagerContract.reduce.staticCall(
                disputes
            );
        return {
            disputes,
            reducedOutput,
            reducedHeight: Number(
                reducedOutput.latestBlock.transaction.header.transactionCnt
            )
        };
    }

    /**
     * Whether the commit step (`BlockCommitService.shouldSignBlock`) would
     * sign the latest stored block of `forkId`; null when none is stored.
     */
    async wouldSignLatestBlock(forkId: ForkId): Promise<boolean | null> {
        const block = this.getLatestBlock(forkId);
        if (!block) return null;
        return await this.wouldSign(
            block,
            this.getExecutedParticipantsUnion(block)
        );
    }

    /** `shouldSignBlock` on the block this peer executed at the coordinate, for `participantsUnion`; null without one. */
    async wouldSignBlock(
        forkId: ForkId,
        height: BlockHeight,
        participantsUnion: Address[]
    ): Promise<boolean | null> {
        const block = this.getBlockAt(forkId, height);
        return block ? await this.wouldSign(block, participantsUnion) : null;
    }

    /** The distinct blocks at the coordinate that proof evidence of `forkId` holds in its hops (final blocks and their support). */
    getEvidenceBlocksAt(forkId: ForkId, height: BlockHeight): Block[] {
        const blocks = this.storage.proofEvidence
            .getForkEvidence(forkId)
            .flatMap(({ proof }) => proof.hops)
            .flatMap(({ milestone }) => milestone.blockConfirmations)
            .map((confirmation) => Block.fromBlockConfirmation(confirmation))
            .filter((block) => block.height === height);
        return [
            ...new Map(blocks.map((block) => [block.hash, block])).values()
        ];
    }

    /** Project a live `Block` into a serializable bundle for the harness. */
    toBlockBundle(block: Block): BlockBundle {
        return {
            hash: String(block.hash),
            author: String(block.author),
            height: Number(block.height),
            stateSnapshotHash: String(block.stateSnapshotHash),
            encodedSignedBlock: Codec.encode(
                block.signedBlock,
                Type.SignedBlock
            ) as string,
            encodedBlockConfirmation: Codec.encode(
                block.blockConfirmationStruct,
                Type.BlockConfirmation
            ) as string,
            timestamp: Number(block.timestamp),
            onChainTimestamp:
                block.onChainTimestamp === undefined
                    ? null
                    : Number(block.onChainTimestamp),
            confirmationSignatures: [...block.confirmationSignatures].map(
                String
            ),
            confirmationSignerAddresses: [
                ...block.confirmationSignerAddresses
            ].map(String)
        };
    }

    /** The heights this peer proved or executed whose participants differ from those below. */
    getParticipantChangeHeights(forkId: ForkId): BlockHeight[] {
        return this.executedHistory
            .getMembership(forkId)
            .filter(
                ({ members }, index, points) =>
                    index > 0 && members !== points[index - 1].members
            )
            .map(({ height }) => height);
    }

    async buildStateProofVerification(
        forkId: ForkId,
        blockHeight?: BlockHeight
    ): Promise<StateProofVerification | null> {
        const sm = this.sm;
        const agreementManager = sm.agreementManager;
        const genesis =
            this.storage.stateSnapshots.getGenesisSnapshotByForkId(forkId);
        if (!genesis) return null;

        // a fork without blocks proves height 0, not the -1 genesis marker
        const height =
            blockHeight ??
            Math.max(0, this.sm.stateProofModule.nextHeight(forkId) - 1);
        const build = async () => {
            const built = await sm.stateProofModule.buildStateProof(
                forkId,
                height
            );
            return {
                ...built,
                // read with the proof: the final point passes the head later
                latestSnapshotHash: String(
                    agreementManager.getLatestSnapshotFromStateProof(
                        built.stateProof,
                        forkId
                    ).hash
                )
            };
        };
        const built = await this.p2pManager.localRpc.stub.withHeadAt(
            forkId,
            height,
            build
        );
        const proof = built.stateProof;

        const chainWalk = await agreementManager.walkFromChainAnchor(
            forkId,
            proof,
            built.evidence
        );
        let isFinal: boolean | null = null;
        let onChainFinalizedSnapshotHash: string | null = null;
        if (proof.milestones.length > 0) {
            const { isFinal: milestoneIsFinal, finalizedSnapshotHash } =
                await sm.stateChannelManagerContract.isMilestoneFinal.staticCall(
                    forkId,
                    built.startSnapshot.snapshotData,
                    proof.milestones[0]
                );
            isFinal = milestoneIsFinal;
            onChainFinalizedSnapshotHash = String(finalizedSnapshotHash);
        }

        const latestBlock =
            agreementManager.getLatestBlockFromStateProof(proof);
        return {
            blockHeight: Number(height),
            milestoneCount: proof.milestones.length,
            latestProofHeight: latestBlock ? Number(latestBlock.height) : null,
            milestoneConfirmationHeights: proof.milestones.map((milestone) =>
                milestone.blockConfirmations.map((confirmation) =>
                    Number(Block.fromBlockConfirmation(confirmation).height)
                )
            ),
            milestoneSnapshotHashes: built.evidence.milestoneSnapshots.map(
                (snapshot) => String(StateSnapshot.from(snapshot).hash)
            ),
            verified: chainWalk.valid,
            chainReplayBlockIndex: chainWalk.replayBlockIndex,
            isFinal,
            onChainFinalizedSnapshotHash,
            latestSnapshotHash: built.latestSnapshotHash,
            finalizedSnapshotHash: String(built.finalizedSnapshot.hash),
            startSnapshotHash: String(built.startSnapshot.hash),
            genesisSnapshotHash: String(genesis.hash)
        };
    }

    /**
     * The peer's gas usage table, settled by its one owner in `src` under the
     * same bound as the public read.
     */
    async settledGasUsage(): Promise<{ gasUsage: GasUsageRow[] }> {
        return {
            gasUsage: await this.sm.signer.gasUsage.settledSnapshot(
                gasUsageReadSettleMs(this.router.defaultRequestTimeoutMs)
            )
        };
    }

    private wouldSign(
        block: Block,
        participantsUnion: Address[]
    ): Promise<boolean> {
        return this.sm.blockCommitService["shouldSignBlock"](
            block,
            participantsUnion
        );
    }

    public createRPCMethods(transport: NetworkTransport): QueryRpcMethods {
        return new QueryRpcMethods(transport, this);
    }
}

export default QueryService;
