import type { Milestone, ProofView } from "./ProofView";
import { Block, StateSnapshot } from "@/models";
import type { MessageBlockStorage } from "@/storage/MessageBlockStorage";
import { Address, Hash } from "@/types/types";
import { getChecksumAddress } from "@/utils/address";
import { getJoiners } from "@/utils/participantUtils";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";

/** `previous snapshot hash:resulting snapshot hash` of one hop. */
type SnapshotPairKey = string;

/** The hop's required signers as the chain counts them; undefined when the consumed inbound run is not held. */
export type RequiredSigners = (
    previous: StateSnapshot,
    resulting: StateSnapshot
) => Set<Address> | undefined;

/**
 * Finality and compaction of a proof in memory: the required signers of
 * each hop as the chain counts them, the runs that collect them, whether
 * the held signatures prove the proof from its start (also from a newer
 * anchor), and the compaction that keeps it minimal.
 */
export class Finality {
    constructor(
        /** the runtime's inbound message blocks: the runs a hop consumes */
        private readonly inboundMessages: MessageBlockStorage
    ) {}

    /**
     * The hop's required signers as the chain counts them: the previous and
     * resulting participants plus every joiner whose JOIN the hop consumes,
     * including one that exits within the same hop. Undefined when the
     * consumed inbound run is not stored.
     */
    getRequiredSigners(
        previous: StateSnapshot,
        resulting: StateSnapshot
    ): Set<Address> | undefined {
        const upper = resulting.latestInboundMessageBlockHash;
        const lower = previous.latestInboundMessageBlockHash;
        let consumed: MessageBlockStruct[] = [];
        if (upper !== lower) {
            const run = this.inboundMessages.tryGetMessageBlocksInRange({
                upperBlockHash: upper,
                lowerBlockHash: lower
            });
            if (run.missingBlockHash) return undefined;
            consumed = run.blocks;
        }
        return new Set(
            [
                ...previous.snapshotData.participants,
                ...resulting.snapshotData.participants,
                ...getJoiners(consumed)
            ].map(checksum)
        );
    }

    /**
     * `getRequiredSigners` with each base and candidate pair read once:
     * for one operation, since the stored inbound runs grow between
     * operations.
     */
    createSignerLookup(): RequiredSigners {
        const requiredByPair = new Map<
            SnapshotPairKey,
            Set<Address> | undefined
        >();
        return (previous, resulting) => {
            const pair: SnapshotPairKey = `${previous.hash}:${resulting.hash}`;
            if (!requiredByPair.has(pair))
                requiredByPair.set(
                    pair,
                    this.getRequiredSigners(previous, resulting)
                );
            return requiredByPair.get(pair);
        };
    }

    /**
     * Each milestone's shortest linked run from its block that collects its
     * required signers, counted from the start on; undefined when one has
     * none: the proof does not verify on its own. The last run may reach
     * into the tail. `requiredSigners`: the operation's
     * lookup.
     */
    getProvenRuns(
        view: ProofView,
        requiredSigners: RequiredSigners
    ): Block[][] | undefined {
        const children = view.getChildren();
        const runs: Block[][] = [];
        let base = view.start;
        for (const milestone of view.milestones) {
            const snapshot = view.getSnapshot(milestone.blockHash);
            const required = requiredSigners(base, snapshot);
            const run =
                required &&
                this.collectRun(
                    children,
                    view.blocks.get(milestone.blockHash)!,
                    required
                );
            if (!run) return undefined;
            runs.push(run);
            base = snapshot;
        }
        return runs;
    }

    /**
     * Moves the proof's start to a newer on-chain anchor (`ProofView.reRoot`)
     * and judges the result: false when the anchor conflicts with the
     * proof's finality. A proof the held signatures proved must still verify
     * from the anchor on; one they did not prove is not judged by it. The
     * proof must still end at a block: the anchor's, or a milestone above it.
     */
    reRoot(
        view: ProofView,
        anchor: StateSnapshot,
        anchorBlockHash: Hash | undefined
    ): boolean {
        const requiredSigners = this.createSignerLookup();
        const wasProven =
            this.getProvenRuns(view, requiredSigners) !== undefined;
        view.reRoot(anchor, anchorBlockHash);
        if (
            wasProven &&
            this.getProvenRuns(view, requiredSigners) === undefined
        )
            return false;
        return !!view.startBlockHash || view.milestones.length > 0;
    }

    /**
     * The required signers of every hop whose run holds `blockHash` (its
     * previous final point, its milestone and their joiners): a late
     * signature of one counts for that run.
     */
    getHopSigners(view: ProofView, blockHash: Hash): Set<Address> {
        const requiredSigners = this.createSignerLookup();
        const signers = new Set<Address>();
        let base = view.start;
        for (const milestone of view.milestones) {
            const snapshot = view.getSnapshot(milestone.blockHash);
            if (view.getRunWithTail(milestone).includes(blockHash))
                for (const signer of requiredSigners(base, snapshot) ?? [])
                    signers.add(signer);
            base = snapshot;
        }
        return signers;
    }

    /**
     * Brings the proof back to its minimal form: from the start, each next
     * milestone is the highest held point whose run collects its required
     * signers. A later point needs no more signers from a later base, so the
     * farthest milestone never loses finality the previous ones proved. When
     * the held signatures do not reach the current final point (a synced
     * final milestone before the replay appended the blocks that carry its
     * required signers), the current milestones stay and only extend. The
     * tail is what lies above the last final point.
     */
    compact(view: ProofView): void {
        const requiredSigners = this.createSignerLookup();
        const height = (hash: Hash) => view.getHeight(hash);
        const finalHeight = height(view.getFinalHash());
        let milestones = this.extend(view, [], requiredSigners);
        const reached = milestones.at(-1)
            ? height(milestones.at(-1)!.blockHash)
            : view.start.blockHeight;
        // the kept last milestone's run reaches into the tail as it is now
        if (reached < finalHeight)
            milestones = this.extend(
                view,
                view.milestones.map((milestone) => ({
                    ...milestone,
                    runHashes: view.getRunWithTail(milestone)
                })),
                requiredSigners
            );
        view.milestones = milestones;
        const last = milestones.at(-1);
        if (last) {
            const newFinalHeight = height(last.blockHash);
            view.tail = view.tail.filter(
                (hash) => height(hash) > newFinalHeight
            );
        }
    }

    /**
     * `milestones` extended greedily: each next milestone is the highest point
     * its base proves, never past the first change of the participant set
     * above the base. Every set change stays its own milestone.
     */
    private extend(
        view: ProofView,
        milestones: Milestone[],
        requiredSigners: RequiredSigners
    ): Milestone[] {
        const height = (hash: Hash) => view.getHeight(hash);
        // milestones and the tail never overlap: the tail is above the final point
        const candidates = [
            ...view.milestones.map((milestone) => milestone.blockHash),
            ...view.tail
        ].sort((a, b) => height(b) - height(a));
        const children = view.getChildren();
        let base = milestones.at(-1)
            ? view.getSnapshot(milestones.at(-1)!.blockHash)
            : view.start;
        for (;;) {
            const setChange = this.findSetChange(view, candidates, base);
            let next: Milestone | undefined;
            for (const candidate of candidates) {
                if (height(candidate) <= base.blockHeight) break;
                if (setChange && height(candidate) > height(setChange))
                    continue;
                const required = requiredSigners(
                    base,
                    view.getSnapshot(candidate)
                );
                const run =
                    required &&
                    this.collectRun(
                        children,
                        view.blocks.get(candidate)!,
                        required
                    );
                if (!run) continue;
                next = {
                    blockHash: candidate,
                    runHashes: run.map((block) => block.hash)
                };
                break;
            }
            if (!next) return milestones;
            milestones.push(next);
            base = view.getSnapshot(next.blockHash);
        }
    }

    /** The lowest of `candidates` above `base` whose participant set differs from the base's. */
    private findSetChange(
        view: ProofView,
        candidates: Hash[],
        base: StateSnapshot
    ): Hash | undefined {
        const participants = this.getParticipantSet(base);
        let change: Hash | undefined;
        for (const candidate of candidates) {
            if (view.getHeight(candidate) <= base.blockHeight) break;
            const changed = this.getParticipantSet(view.getSnapshot(candidate));
            if (
                changed.size !== participants.size ||
                [...changed].some(
                    (participant) => !participants.has(participant)
                )
            )
                change = candidate;
        }
        return change;
    }

    /**
     * The shortest linked run from `first` whose signers cover `required`,
     * along `children` (each block by the hash it follows).
     */
    private collectRun(
        children: Map<Hash, Block>,
        first: Block,
        required: Set<Address>
    ): Block[] | undefined {
        const remaining = new Set(required);
        const run: Block[] = [];
        for (
            let block: Block | undefined = first;
            block;
            block = children.get(block.hash)
        ) {
            run.push(block);
            for (const signer of block.acceptedSignerAddresses)
                remaining.delete(signer);
            if (remaining.size === 0) return run;
        }
        return undefined;
    }

    private getParticipantSet(snapshot: StateSnapshot): Set<Address> {
        return new Set(snapshot.snapshotData.participants.map(checksum));
    }
}

function checksum(address: Address | string): Address {
    return getChecksumAddress(address) as Address;
}
