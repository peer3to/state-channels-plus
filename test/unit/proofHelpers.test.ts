import { StateSnapshot } from "@/models";
import { isAboveStart, selectReceivedHops } from "@/stateProof/proofHelpers";
import { ProofTier, type ProofTierWalk } from "@/stateProof/types";
import type { StoredProof, StoredProofHop } from "@/types/disputes";
import * as factory from "@test/factory";
import { expect } from "chai";

/** A genesis snapshot: its fork ID is its snapshot data hash. */
function genesisSnapshot(): StateSnapshot {
    const snapshot = factory.stateSnapshot({ blockHeight: 0 });
    return StateSnapshot.from({
        ...snapshot.toStruct(),
        forkId: snapshot.snapshotDataHash
    });
}

/** The received hops `selectReceivedHops` takes from `proof`, as a served proof with one milestone per hop. */
function selectHops(
    proof: StoredProof,
    start: StateSnapshot | undefined,
    replayBlockIndex: number
): StoredProofHop[] {
    const walk: ProofTierWalk = {
        tier: ProofTier.Chain,
        valid: true,
        snapshotMismatch: false,
        finalizedSnapshot: StateSnapshot.from(proof.finalizedSnapshot),
        replayBlockIndex,
        failedMilestoneIndex: 0
    };
    return selectReceivedHops(
        { milestones: proof.hops.map(({ milestone }) => milestone) },
        {
            genesisStateSnapshotData: factory.snapshotData(),
            milestoneSnapshots: proof.hops.map(({ snapshot }) => snapshot)
        },
        walk,
        start
    );
}

describe("selectReceivedHops", function () {
    // one block per milestone: no tail starts at index 1
    const NO_TAIL = 1;

    it("a start above the genesis → the hops at or below its height are left out, the rest keep their own snapshots", function () {
        const proof = factory.storedProof(factory.hash(), 4);
        const start = factory.stateSnapshot({ blockHeight: 2 });

        const hops = selectHops(proof, start, NO_TAIL);

        expect(hops).to.deep.equal([proof.hops[2], proof.hops[3]]);
    });

    it("the genesis as start → a hop at height 0 is kept", function () {
        // hops at heights 0 and 1
        const proof = factory.storedProof(factory.hash(), 2, -1);

        const hops = selectHops(proof, genesisSnapshot(), NO_TAIL);

        expect(hops).to.deep.equal(proof.hops);
    });

    it("no start → every hop is kept", function () {
        const proof = factory.storedProof(factory.hash(), 2, -1);

        expect(selectHops(proof, undefined, NO_TAIL)).to.deep.equal(proof.hops);
    });

    it("the last milestone replays from its first block → it proves no hop and is left out", function () {
        const proof = factory.storedProof(factory.hash(), 3);

        const hops = selectHops(proof, undefined, 0);

        expect(hops).to.deep.equal([proof.hops[0], proof.hops[1]]);
    });

    it("a milestone whose first block does not decode → it is left out, the hops around it keep their own snapshots", function () {
        const proof = factory.storedProof(factory.hash(), 3);
        const [confirmation] = proof.hops[1].milestone.blockConfirmations;
        proof.hops[1].milestone.blockConfirmations = [
            {
                ...confirmation,
                signedBlock: {
                    ...confirmation.signedBlock,
                    encodedBlock: "0x00"
                }
            }
        ];

        const hops = selectHops(proof, undefined, NO_TAIL);

        expect(hops).to.deep.equal([proof.hops[0], proof.hops[2]]);
    });
});

describe("isAboveStart", function () {
    it("the anchor's own height is not above it", function () {
        const snapshot = factory.stateSnapshot({ blockHeight: 2 });

        expect(
            isAboveStart({ canUseOnChainSnapshot: true, snapshot }, 2)
        ).to.equal(false);
    });

    it("the height after the anchor is above it", function () {
        const snapshot = factory.stateSnapshot({ blockHeight: 2 });

        expect(
            isAboveStart({ canUseOnChainSnapshot: true, snapshot }, 3)
        ).to.equal(true);
    });

    it("block 0 is above the fork genesis", function () {
        expect(
            isAboveStart(
                { canUseOnChainSnapshot: false, snapshot: genesisSnapshot() },
                0
            )
        ).to.equal(true);
    });
});
