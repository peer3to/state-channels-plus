import { Block, StateSnapshot } from "@/models";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import { getHopSigners, getJoiners } from "@/stateProof/hopSigners";
import type StateProofModule from "@/stateProof/StateProofModule";
import Storage from "@/storage";
import { Address, Signature } from "@/types/types";

/**
 * A block's signatures outside its admission union, by kind
 * (`getSignerAdmission`). Every other signature is admitted.
 */
export type SignerAdmission = {
    /** outside the node-independent union, or an author outside the previous and resulting participants */
    foreign: Set<Signature>;
    /** outside this node's union but inside the node-independent one */
    viewDependent: Set<Signature>;
    /** judged only with a consumed inbound run, on this node's hop or the hop from the genesis, that it does not hold after event recovery */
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

/**
 * Decides which confirmation signatures of a block count for its finality
 * from this node's view (`getSignerAdmission`).
 */
class SignerAdmissionService {
    constructor(
        private readonly storage: Storage,
        private readonly eventSyncService: EventSyncService,
        private readonly stateProofModule: StateProofModule
    ) {}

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
     * hops end at the resulting one. A run missing on either hop defers the
     * signer (unresolved): every node holds its fork's inbound run from the
     * genesis, as consumed or as served by its sync. With `heldRunsOnly` the
     * runs are read from local storage only, with no chain call: a caller
     * under the state mutex loads them before it (`loadAdmissionRuns`).
     */
    public async getSignerAdmission(
        block: Block,
        signatures: Set<Signature>,
        previous?: StateSnapshot,
        resulting?: StateSnapshot,
        options?: { heldRunsOnly?: boolean }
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

        // this node's union: the hop from its final point to the block (for
        // the final block: the last hop). The
        // queued stored-proof writes are not awaited: a lagging final point
        // only widens this union, and the hop from the genesis decides foreign
        const finalPoint = await this.stateProofModule.getFinalPointBelow(
            block.forkId,
            block.height
        );
        if (finalPoint.blockHeight < block.height) {
            const nodeUnion = await getHopSigners(
                this.eventSyncService,
                finalPoint,
                hopEnd,
                { heldRunOnly: options?.heldRunsOnly }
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
        const forkUnion = await getHopSigners(
            this.eventSyncService,
            genesis,
            hopEnd,
            { heldRunOnly: options?.heldRunsOnly }
        );
        if (!forkUnion) {
            admission.unresolved = outside;
            return admission;
        }
        for (const signature of outside) {
            if (forkUnion.has(block.signatureToAddress(signature)))
                admission.viewDependent.add(signature);
            else admission.foreign.add(signature);
        }
        return admission;
    }

    /**
     * Loads, with chain recovery, the inbound run a signer admission of
     * `block` after `previous` reads (`getSignerAdmission`): the run from the
     * fork's genesis to `previous`, which holds the run from any final point
     * on the fork. Nothing to load when every confirmation signer is in
     * `previous`'s participants or the block's joiners, which hold the
     * resulting participants too. A caller that holds the state mutex calls
     * this before it, then reads the admission with `heldRunsOnly`. A
     * signature that recovers no signer has none to admit: the pipeline
     * drops it under the mutex (`normalizeConfirmationSignatures`).
     */
    public async loadAdmissionRuns(
        block: Block,
        previous: StateSnapshot
    ): Promise<void> {
        const blockUnion = new Set<Address>([
            ...this.storage.getParticipantsUnionFromSnapshots(previous),
            ...getJoiners(block.messageBlocks)
        ]);
        const isOutsideSigner = (signature: Signature) => {
            try {
                return !blockUnion.has(block.signatureToAddress(signature));
            } catch {
                return false;
            }
        };
        const hasOutsideSigner = [...block.allSignatures].some(
            (signature) =>
                signature !== block.originalSignature &&
                isOutsideSigner(signature)
        );
        const genesis = this.storage.stateSnapshots.getGenesisSnapshotByForkId(
            block.forkId
        );
        if (!hasOutsideSigner || !genesis) return;
        await getHopSigners(this.eventSyncService, genesis, previous);
    }
}

export default SignerAdmissionService;
