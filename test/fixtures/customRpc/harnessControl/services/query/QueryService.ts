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
import type { MessageBlockStorage } from "@/storage/MessageBlockStorage";
import type NetworkTransport from "@/transport/NetworkTransport";
import type {
    Address,
    BlockHeight,
    ForkId,
    Hash,
    Signature
} from "@/types/types";
import { Codec, Type } from "@/utils";
import { buildOwnProofThrough } from "@test/fixtures/OwnProofThrough";
import { ethers } from "ethers";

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

    /**
     * Heights of the retained blocks of `forkId` whose snapshot changes the
     * participant set against the point before it, ascending: the block's
     * stored predecessor, else the last retained point below it (from the
     * fork genesis). A change point the proof pruned (e.g. a join hop the
     * minimal proof elides) is not reported.
     */
    getParticipantChangeHeights(forkId: ForkId): BlockHeight[] {
        const stateProof = this.sm.stateProof;
        const heights: BlockHeight[] = [];
        const participants = (snapshot: StateSnapshot) =>
            snapshot.snapshotData.participants.map(String).sort().join();
        let previous = stateProof.getGenesis(forkId);
        const next = stateProof.getNextBlockHeight(forkId);
        for (let height = 1; height < next; height++) {
            const block = stateProof.getBlock(forkId, height);
            if (!block) continue;
            const snapshot = stateProof.getSnapshot(block.stateSnapshotHash);
            if (!snapshot) continue;
            const before =
                stateProof.getPrevious(block.coordinates).snapshot ?? previous;
            if (before && participants(snapshot) !== participants(before))
                heights.push(block.height);
            previous = snapshot;
        }
        return heights;
    }

    /** The latest retained block of `forkId` that `participant` signed, linked back from the tip. */
    findLatestSignedBlock(
        forkId: ForkId,
        participant: Address
    ): { block: Block; signature: Signature } | undefined {
        const stateProof = this.sm.stateProof;
        for (
            let block = stateProof.getTip(forkId)?.block;
            block;
            block = stateProof.getBlock(block.previousBlockHash)
        ) {
            const signature = block.findSignature(participant);
            if (signature) return { block, signature: signature as Signature };
        }
        return undefined;
    }

    /** Whether every member of the block's participant union (from the held snapshots) signed it. */
    didEveryoneSign(block: Block): boolean {
        return block.didEveryoneSign(
            this.sm.stateProof.getParticipantsUnion(
                block.coordinates,
                block.stateSnapshotHash
            )
        );
    }

    /** The snapshot the retained block at `height` results in (0: the fork genesis); none when pruned. */
    snapshotAt(forkId: ForkId, height: BlockHeight): StateSnapshot | undefined {
        const stateProof = this.sm.stateProof;
        if (height === 0) return stateProof.getGenesis(forkId);
        const block = stateProof.getBlock(forkId, height);
        return block && stateProof.getSnapshot(block.stateSnapshotHash);
    }

    /** The latest stored block of a message chain, or null before any block. */
    messageHead(
        messages: MessageBlockStorage
    ): { hash: Hash; height: BlockHeight } | null {
        const head = messages.headNotBehind(ethers.ZeroHash, 0);
        return head.hash === ethers.ZeroHash ? null : head;
    }

    /**
     * The fork this peer's reduction of `forkId` installed. The reduction
     * manager drops a completion at the fork's cleanup boundary: the active
     * fork's genesis then still names the fork it was reduced from.
     */
    async getCompletedReductionForkId(forkId: ForkId): Promise<ForkId | null> {
        const { reductionManager, stateProof } = this.sm;
        const completion = reductionManager["completions"].get(forkId);
        if (completion?.settled)
            return completion.promise.then(
                (completed) => completed?.reducedForkId ?? null,
                // a fatal attempt completes no reduction
                () => null
            );
        const activeForkId = this.sm.forkId;
        return reductionManager.isDeletedReducedFork(forkId) &&
            stateProof.getGenesis(activeForkId)?.snapshotData.originForkId ===
                forkId
            ? activeForkId
            : null;
    }

    /**
     * Hash of the head block of `forkId` (block zero at the fork genesis), or
     * of the retained block below `height` when provided.
     */
    previousBlockHash(forkId: ForkId, height?: BlockHeight | null): Hash {
        const stateProof = this.sm.stateProof;
        // an RPC caller's omitted height arrives as null
        if (height != null)
            return stateProof.getPrevious({ forkId, height }).block!.hash;
        return (stateProof.getTip(forkId)?.block.hash ??
            stateProof.getGenesis(forkId)?.hash ??
            ethers.ZeroHash) as Hash;
    }

    /**
     * State-snapshot hash to build the next block on top of: the head block's
     * snapshot hash, else the fork's genesis snapshot hash.
     */
    stateSnapshotHash(forkId: ForkId): Hash {
        const stateProof = this.sm.stateProof;
        return (stateProof.getTip(forkId)?.block.stateSnapshotHash ??
            stateProof.getGenesis(forkId)?.hash ??
            ethers.ZeroHash) as Hash;
    }

    /** Hash of the latest state-machine state held for `forkId`, or null for a fork not held. */
    latestStateMachineStateHash(forkId: ForkId): Hash | null {
        return (
            this.sm.stateProof.getTip(forkId)?.snapshot.stateMachineStateHash ??
            null
        );
    }

    async buildStateProofVerification(
        forkId: ForkId,
        blockHeight?: BlockHeight
    ): Promise<StateProofVerification | null> {
        const sm = this.sm;
        const agreementManager = sm.agreementManager;
        const genesis = sm.stateProof.getGenesis(forkId);
        if (!genesis) return null;
        const built = buildOwnProofThrough(sm.stateProof, forkId, blockHeight);
        // read before the chain walk: blocks keep landing during it and the
        // module prunes the snapshots this copy of the proof refers to
        const latestSnapshot = agreementManager.getLatestSnapshotFromStateProof(
            built.stateProof,
            forkId
        );
        if (!latestSnapshot)
            throw new Error(
                `buildStateProofVerification: the latest snapshot of fork ${forkId}'s own proof is not held`
            );
        const height = built.blockHeight;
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
                    chainWalk.start.snapshotData,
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
            latestSnapshotHash: String(latestSnapshot.hash),
            finalizedSnapshotHash: String(built.finalizedSnapshot.hash),
            startSnapshotHash: String(chainWalk.start.hash),
            startHeight: chainWalk.start.blockHeight,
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
