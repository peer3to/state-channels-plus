import type { Finality } from "./Finality";
import { getProofBytes } from "./ProofBuilder";
import type { ProofStore } from "./ProofStore";
import { ProofView } from "./ProofView";
import {
    type AdmissionViolation,
    type ForkInstall,
    type ProofGrowthLimits,
    type ProofWalk,
    type SyncedStart
} from "./types";
import { Block, StateSnapshot } from "@/models";
import {
    Address,
    Bytes,
    ChannelId,
    ForkId,
    Hash,
    Signature
} from "@/types/types";
import type {
    MilestoneProofStruct,
    StateProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers } from "ethers";

/** A fork and a height on it, as signed: a height above the safe integers stays exact. */
type BlockCoordinatesKey = `${string}:${string}`;

/**
 * Received proofs: the admission limits a received proof must keep, the
 * different blocks it holds at one height, the proof a fork install starts
 * from (a genesis or a verified sync), a verified history that conflicts
 * with the retained one, and the merge of received or late signatures into
 * the retained blocks.
 */
export class IncomingProofs {
    constructor(
        private readonly store: ProofStore,
        private readonly finality: Finality,
        private readonly limits: ProofGrowthLimits,
        /** the channel is set after construction, so it is read on use */
        private readonly getChannelId: () => ChannelId
    ) {}

    /**
     * Why a received proof is refused before any verification: a milestone
     * above the chain's block bound (`findMilestoneAboveBound`, checked
     * first), a whole proof above the sync's byte limit, or a block above
     * the block limit. Undefined when it is within all of them.
     */
    findAdmissionViolation(
        stateProof: StateProofStruct
    ): AdmissionViolation | undefined {
        const milestoneViolation = this.findMilestoneAboveBound(stateProof);
        if (milestoneViolation) return milestoneViolation;
        const proofBytes = getProofBytes(stateProof.milestones);
        const maxProofBytes = this.limits.syncProofBytes;
        if (proofBytes > maxProofBytes)
            return `the proof is ${proofBytes} bytes, above ${maxProofBytes}`;
        for (const { blockConfirmations } of stateProof.milestones)
            for (const { signedBlock } of blockConfirmations) {
                const violation = this.findSizeViolation(
                    signedBlock.encodedBlock
                );
                if (violation) return `a block of the proof is ${violation}`;
            }
        return undefined;
    }

    /**
     * Why an encoded block, or a sync answer's encoded start snapshot, is
     * refused for its size alone. Undefined when it is within the limit, and
     * for a peer's value that is no bytes: its decoding judges that.
     */
    findSizeViolation(encoded: Bytes): AdmissionViolation | undefined {
        if (!ethers.isBytesLike(encoded)) return undefined;
        const bytes = ethers.dataLength(encoded);
        const maxBytes = this.limits.maxBlockBytes;
        return bytes > maxBytes
            ? `${bytes} bytes, above ${maxBytes}`
            : undefined;
    }

    /**
     * The first milestone, the last included, that holds more blocks than
     * the chain's bound. Undefined when every milestone is within it.
     */
    findMilestoneAboveBound(
        stateProof: StateProofStruct
    ): AdmissionViolation | undefined {
        const maxBlocks = this.limits.maxMilestoneBlocks;
        const milestoneIndex = stateProof.milestones.findIndex(
            (milestone) => milestone.blockConfirmations.length > maxBlocks
        );
        if (milestoneIndex < 0) return undefined;
        const blocks =
            stateProof.milestones[milestoneIndex].blockConfirmations.length;
        return `milestone ${milestoneIndex} has ${blocks} blocks, above the bound of ${maxBlocks}`;
    }

    /**
     * The different blocks a received proof holds at one height of one fork,
     * a group per such height; empty when every height holds one block. Every
     * milestone counts, also the blocks no walk checks. Copies of a block are
     * one block with the signatures of every copy.
     */
    findConflictingBlocks(stateProof: StateProofStruct): Block[][] {
        const heights = new Map<BlockCoordinatesKey, Map<Hash, Block>>();
        for (const milestone of stateProof.milestones)
            for (const block of this.decodeRun(milestone)) {
                if (!block) continue;
                const key: BlockCoordinatesKey = `${String(block.forkId)}:${String(block.tx.header.transactionCnt)}`;
                const blocks = heights.get(key) ?? new Map<Hash, Block>();
                heights.set(key, blocks);
                const held = blocks.get(block.hash);
                // a copy can carry another author signature than the first one
                if (held) held.expandSignatures(block.allSignatures);
                else blocks.set(block.hash, block);
            }
        return [...heights.values()]
            .filter((blocks) => blocks.size > 1)
            .map((blocks) => [...blocks.values()]);
    }

    /**
     * Installs a fork's proof: builds it (`buildInstalledView`), stores what
     * it refers to with the final point's full state, then drops the
     * signatures outside each block's applicable set
     * (`dropIneligibleSignatures`, which reads the stored blocks and
     * snapshots). The fork's previous proof must be released first: a
     * replacement that keeps its admitted signatures is a detached copy
     * (`keepAdmitted`). The installed proof in memory, for the caller to
     * settle.
     */
    install(install: ForkInstall & { synced?: SyncedStart }): ProofView {
        const view = this.buildInstalledView(install);
        this.store.storeInstalled(view, install.finalState);
        this.dropIneligibleSignatures(view);
        return view;
    }

    /**
     * The blocks of a received proof a sync judges as one incoming history,
     * ascending by height, each once: the blocks the walk verified (the
     * threshold-verified milestones and the last milestone up to its replay
     * index, from the walk's start block, which the walk authenticates
     * unless it is the genesis' block zero; blocks below it are unchecked)
     * and the unfinalized `tail` the dry run replays, whose later signatures support
     * the blocks they link to. A block repeated by overlapping runs keeps
     * the signatures of every occurrence.
     */
    getIncomingBlocks(
        stateProof: StateProofStruct,
        walk: ProofWalk,
        tail: Block[]
    ): Block[] {
        const startHeight = walk.start.blockHeight;
        const isGenesisStart = startHeight === 0;
        const milestones = stateProof.milestones;
        const blocks = new Map<Hash, Block>();
        const add = (block: Block) => {
            const held = blocks.get(block.hash);
            if (held) held.mergeFrom(block);
            else blocks.set(block.hash, block);
        };
        for (const [milestoneIndex, milestone] of milestones.entries()) {
            const decoded = this.decodeRun(milestone);
            const fromIndex = this.checkedRunStart(decoded, startHeight);
            // wholly below the start: the chain checks none of its blocks
            if (fromIndex === undefined) continue;
            const run =
                milestoneIndex === milestones.length - 1
                    ? decoded.slice(0, walk.replayBlockIndex)
                    : decoded;
            for (const [index, block] of run.entries())
                if (
                    index >= fromIndex &&
                    block &&
                    !(isGenesisStart && block.height === 0)
                )
                    add(block);
        }
        for (const block of tail) add(block);
        return [...blocks.values()].sort((a, b) => a.height - b.height);
    }

    /**
     * The runs of `blocks` (one fork's, ascending by height) that start at a
     * block whose height this proof retains another block at, each linked
     * upward from there, in ascending order; empty when every block both
     * hold is the same.
     */
    findRetainedConflicts(forkId: ForkId, blocks: Block[]): Block[][] {
        const runs: Block[][] = [];
        for (let index = 0; index < blocks.length; index++) {
            const retained = this.store.getBlockAt(
                forkId,
                blocks[index].height
            );
            if (!retained || retained.hash === blocks[index].hash) continue;
            const run = [blocks[index]];
            while (blocks[index + 1]?.previousBlockHash === run.at(-1)!.hash)
                run.push(blocks[++index]);
            runs.push(run);
        }
        return runs;
    }

    /**
     * Unions the signatures of a verified received proof into the retained
     * blocks (`mergeBlocks`); the forks whose proofs took a signature.
     */
    mergeProof(stateProof: StateProofStruct): ForkId[] {
        return this.mergeBlocks(
            stateProof.milestones.flatMap((milestone) =>
                this.decodeRun(milestone).filter(
                    (block): block is Block => block !== undefined
                )
            )
        );
    }

    /**
     * Unions the accepted signatures of `blocks` into the retained blocks and
     * records their on-chain timestamps. Each block is touched alone. A
     * signer outside the block's participant union counts when a hop whose
     * run holds the block requires it: its proof is then read once. A
     * signer the retained block already holds a signature of adds none:
     * one signature per signer. The forks whose proofs took a signature, for
     * the caller to settle once.
     */
    mergeBlocks(blocks: Block[]): ForkId[] {
        const views = new Map<ForkId, ProofView | undefined>();
        const getView = (forkId: ForkId) => {
            if (!views.has(forkId))
                views.set(forkId, this.store.loadView(forkId));
            return views.get(forkId);
        };
        const changed = new Set<ForkId>();
        for (const block of blocks) {
            // an on-chain timestamp is a chain fact the timeout defense reads, not a signature
            if (block.onChainTimestamp !== undefined)
                this.store.setOnChainTimestamp(
                    block.hash,
                    block.onChainTimestamp
                );
            const stored = this.store.getBlock(block.hash);
            if (this.store.isFrozen(block.forkId) || !stored) continue;
            // the store keeps one signature per signer
            const accepted = this.getEligibleSignatures(block, () =>
                getView(block.forkId)
            );
            if (
                accepted.length > 0 &&
                this.store.addSignatures(block.hash, accepted)
            )
                changed.add(block.forkId);
        }
        return [...changed];
    }

    /**
     * Each stored block of a replacing proof that `previous` (the fork's
     * proof it replaces) also held keeps the signatures admitted first, its
     * author signature included: the admitted block takes the stored one's
     * place, then takes from the replacing copy only the eligible
     * signatures of signers it lacked and its on-chain timestamp
     * (`mergeBlocks`). Another signature of an admitted signer is not kept.
     */
    keepAdmitted(previous: ProofView): void {
        const replacing: Block[] = [];
        for (const admitted of previous.blocks.values()) {
            const stored = this.store.getBlock(admitted.hash);
            if (!stored) continue;
            this.store.replaceBlock(admitted);
            replacing.push(stored);
        }
        this.mergeBlocks(replacing);
    }

    /**
     * The proof a fork install starts, in memory. At the fork genesis: block
     * zero. At an earlier served point: that point with its block. At the
     * walk's final point: the walk's start (the chain's anchor, else the
     * genesis), its block where the walk checks it, and the milestones the
     * walk proved above it (`addVerifiedMilestones`).
     */
    private buildInstalledView(
        install: ForkInstall & { synced?: SyncedStart }
    ): ProofView {
        const { genesis, synced } = install;
        if (!synced || !("walk" in synced))
            return ProofView.fromStart(
                this.getChannelId(),
                genesis,
                synced?.point ?? genesis,
                synced?.block
            );
        const start = synced.walk.start;
        const view = ProofView.fromStart(
            this.getChannelId(),
            genesis,
            start,
            start.isGenesis
                ? undefined
                : this.findAnchorRunBlock(synced.stateProof, start)
        );
        this.addVerifiedMilestones(view, synced);
        if (!view.startBlockHash && !view.milestones.length)
            throw new Error(
                `StateProofModule - fork ${view.forkId} starts at an anchor without its block or a milestone above it`
            );
        return view;
    }

    /**
     * Drops from a stored, newly installed proof every signature outside a
     * block's applicable set: a verified proof may carry them (the contract
     * ignores them), the proof keeps none. The stored copy of a reduced
     * block is replaced.
     */
    private dropIneligibleSignatures(view: ProofView): void {
        for (const hash of view.getReferences().blocks) {
            const block = view.blocks.get(hash)!;
            const eligible = new Set(
                this.getEligibleSignatures(block, () => view)
            );
            const ineligible = new Set(
                [...block.confirmationSignatures].filter(
                    (signature) => !eligible.has(signature)
                )
            );
            if (ineligible.size === 0) continue;
            block.removeConfirmationSignatures(ineligible);
            this.store.replaceBlock(block);
        }
    }

    /**
     * The confirmation signatures of `block` a proof keeps: accepted by the
     * contracts and recoverable, by a signer of the block's applicable
     * threshold set (its participant union, or the required signers of a
     * hop whose run holds the block; `getView` reads that proof only for a
     * signer outside the union). The block itself keeps one signature per
     * signer (`Block.expandSignatures`). A signature that names no signer
     * is ignored, as the contracts ignore it.
     */
    private getEligibleSignatures(
        block: Block,
        getView: () => ProofView | undefined
    ): Signature[] {
        const union = new Set(
            this.store.getParticipantsUnion(
                block.coordinates,
                block.stateSnapshotHash
            )
        );
        let hopSigners: Set<Address> | undefined;
        const isEligible = (signer: Address) => {
            if (union.has(signer)) return true;
            const view = getView();
            hopSigners ??= view
                ? this.finality.getHopSigners(view, block.hash)
                : new Set();
            return hopSigners.has(signer);
        };
        // a signature the contracts reject names no signer (a received
        // proof's unchecked positions carry any bytes)
        return [...block.confirmationSignatures].filter((signature) => {
            const signer = block.tryGetSigner(signature);
            return signer !== undefined && isEligible(signer);
        });
    }

    /**
     * Adds to `view` the milestones the walk proved final above its start,
     * with no block above the final block: each earlier milestone with its
     * verified run up to the final block, the final milestone with its
     * block alone. Overlapping runs repeat a block: it keeps every
     * occurrence's signatures (a milestone may need a signer only one
     * carries). The replay runs the tail above the final block through the
     * validation pipeline; until it appends the blocks that carry the final
     * milestone's required signers, the held signatures do not prove it.
     * The consumed inbound run must be stored.
     */
    private addVerifiedMilestones(
        view: ProofView,
        synced: Exclude<SyncedStart, { point: StateSnapshot }>
    ): void {
        const { stateProof, milestoneSnapshots, walk } = synced;
        const startHeight = walk.start.blockHeight;
        const final = walk.finalizedSnapshot;
        const finalHeight = final.blockHeight;
        let previous = walk.start;
        for (const [index, milestone] of stateProof.milestones.entries()) {
            if (previous.hash === final.hash) break;
            const run = this.decodeRun(milestone);
            const block = run[0];
            // a milestone wholly below the start, and the run holding the
            // start, prove no hop: the chain does not check them as one
            if (
                this.checkedRunStart(run, startHeight) === undefined ||
                !block ||
                block.height <= startHeight
            )
                continue;
            const snapshot = StateSnapshot.from(milestoneSnapshots[index]);
            if (!this.finality.getRequiredSigners(previous, snapshot))
                throw new Error(
                    `StateProofModule - the inbound run of the verified milestone at ${block.height} of fork ${block.forkId} is not stored`
                );
            if (run.some((runBlock) => !runBlock))
                throw new Error(
                    `StateProofModule - the run of the verified milestone at ${block.height} of fork ${block.forkId} does not decode`
                );
            const milestoneRun = (run as Block[]).filter(
                (runBlock) => runBlock.height <= finalHeight
            );
            for (const runBlock of milestoneRun) {
                const held = view.blocks.get(runBlock.hash);
                if (held) held.mergeFrom(runBlock);
                else view.blocks.set(runBlock.hash, runBlock);
            }
            view.snapshots.set(snapshot.hash, snapshot);
            view.milestones.push({
                blockHash: block.hash,
                runHashes: milestoneRun.map((runBlock) => runBlock.hash)
            });
            previous = snapshot;
        }
        if (previous.hash !== final.hash)
            throw new Error(
                `StateProofModule - the verified milestones do not reach the final point ${final.hash}`
            );
    }

    /** A milestone's blocks; a block that does not decode is undefined (blocks below a walk's start are unchecked). */
    private decodeRun(milestone: MilestoneProofStruct): (Block | undefined)[] {
        return milestone.blockConfirmations.map(
            (confirmation) =>
                Block.tryFromBlockConfirmation(confirmation) ?? undefined
        );
    }

    /**
     * Where the chain's walk checks a milestone's blocks from a start at
     * `startHeight` (0 for the genesis: block zero): undefined for a milestone
     * wholly below the start (its last block decodes below it), else from the
     * start's block in the run holding it, else from the first block. Blocks
     * before that position are never checked (`_checkedRunStart`).
     */
    private checkedRunStart(
        run: (Block | undefined)[],
        startHeight: number
    ): number | undefined {
        const last = run.at(-1);
        if (last && last.height < startHeight) return undefined;
        const first = run[0];
        if (!first) return 0;
        return first.height <= startHeight ? startHeight - first.height : 0;
    }

    /**
     * The anchor's block where the walk checks it: in the first milestone not
     * wholly below the anchor, at the anchor's offset from its first block.
     * Blocks of milestones wholly below the anchor are never checked.
     */
    private findAnchorRunBlock(
        stateProof: StateProofStruct,
        anchor: StateSnapshot
    ): Block | undefined {
        for (const milestone of stateProof.milestones) {
            const run = milestone.blockConfirmations;
            const last =
                run.at(-1) && Block.tryFromBlockConfirmation(run.at(-1)!);
            if (!last || last.height < anchor.blockHeight) continue;
            const first = Block.tryFromBlockConfirmation(run[0]);
            if (!first || first.height > anchor.blockHeight) return undefined;
            const confirmation = run[anchor.blockHeight - first.height];
            const block =
                confirmation && Block.tryFromBlockConfirmation(confirmation);
            return block?.stateSnapshotHash === anchor.hash ? block : undefined;
        }
        return undefined;
    }
}
