// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import QueryRpcMethods, {
    type BlockBundle,
    type StateProofVerification
} from "./QueryRpcMethods";
import type { GasUsageRow } from "@/evm/gasUsage/GasUsageTable";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type P2PManager from "@/P2PManager";
import { gasUsageReadSettleMs } from "@/rpc/internal/services/chainSigner/ChainSignerService";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { BlockHeight, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";

/**
 * Read-only peer-state queries exposed to the test harness. Accessors live here
 * (not on the RpcMethods class) since every RpcMethods method is routable by
 * name at runtime.
 */
export class QueryService extends ANetworkRpcService<QueryRpcMethods> {
    constructor(p2pManager: P2PManager) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "HarnessQueryService"
            })
        );
    }

    get sm() {
        return this.p2pManager.stateManager;
    }
    get storage() {
        return this.sm.storage;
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
        const block = this.storage.blocks.getLatestBlock(forkId);
        if (!block) return null;
        return await this.sm.blockCommitService["shouldSignBlock"](block);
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

    getParticipantChangeHeights(forkId: ForkId): BlockHeight[] {
        return this.storage.participantSetChanges
            .getChangePointsInRange(forkId)
            .map(Number);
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
            Math.max(0, this.storage.blocks.getLatestBlockHeight(forkId));
        const built = await sm.stateProofModule.buildStateProof(forkId, height);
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
            latestSnapshotHash: String(
                agreementManager.getLatestSnapshotFromStateProof(proof, forkId)
                    .hash
            ),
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

    public createRPCMethods(transport: NetworkTransport): QueryRpcMethods {
        return new QueryRpcMethods(transport, this);
    }
}

export default QueryService;
