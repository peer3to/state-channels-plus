// @spec-test-coverage-ignore: own final point staging exercised by explicit StateProofModule declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type StateSnapshot from "@/models/StateSnapshot";
import { toProvenHistory } from "@/stateProof/storedTail";
import type { StoredProof } from "@/types/disputes";
import type { BlockHeight, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import {
    type StoredProofView,
    storedProofView
} from "@test/fixtures/StoredProofStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/** Three peers finalize blocks 0..2; peer 0's stored final point. */
export async function stageOwnFinalPoint(
    h: MathPeerTestHarness
): Promise<StoredProofView["finalized"]> {
    await h.lifecycle.start(3, 0);
    await h.transition.advanceState({
        count: 3,
        waitForPeers: h.peers.map((peer) => peer.index),
        waitForFinalization: true
    });
    const view = await storedProofView(h, 0);
    expect(view?.hopHeights, "premise: a stored hop").to.not.be.empty;
    return view!.finalized;
}

/**
 * Three peers finalize blocks 0..1 and then 2..4, every block signed by all.
 * Peer 0's stored proof is then kept with its hop at block 1 in front of its
 * last hop, as when its compaction does not verify: a valid proof with two
 * milestones. No peer checks writer timeouts or starts a dispute, and no
 * block follows, so nothing compacts it again. Returns the stored hop heights.
 */
export async function stageStoredProofWithEarlierHop(
    h: MathPeerTestHarness
): Promise<{ forkId: ForkId; hopHeights: number[][] }> {
    await h.lifecycle.start(3, 2); // blocks 0..1
    const indices = h.peers.map((peer) => peer.index);
    for (const index of indices) await h.rpcStub.suppressTimeoutCheck(index);
    await h.dispute.suppressDisputeInitiation(indices);
    const forkId = h.activeForkId!;
    const earlier = await storedProofView(h, 0, forkId);
    const [earlierHop] = toProvenHistory(
        Codec.decode(earlier!.encoded, Type.StoredProof)
    ).hops.slice(-1);
    expect(earlierHop, "premise: a stored hop at block 1").to.not.equal(
        undefined
    );
    await h.transition.advanceState({
        count: 3,
        waitForPeers: indices,
        waitForFinalization: true
    });
    const later = Codec.decode(
        (await storedProofView(h, 0, forkId))!.encoded,
        Type.StoredProof
    );
    await installStoredProof(h, 0, {
        ...later,
        hops: [earlierHop, ...later.hops]
    });
    return {
        forkId,
        hopHeights: (await storedProofView(h, 0, forkId))!.hopHeights
    };
}

/** Hops that a staged record holds: the peer's own, or its own with every signature dropped. */
type StagedRecord = "real" | "unproven";

/** Waits until peer `peerIndex` builds its proofs from an anchor at `height`. */
export async function waitForConstructionStart(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: BlockHeight
): Promise<void> {
    await waitFor(
        async () =>
            (await h.execOnHost(h.getPeer(peerIndex), async (sm) =>
                Number(
                    (await sm.stateProofModule.getConstructionStart(sm.forkId))
                        .snapshot.blockHeight
                )
            )) === height,
        h.event.protocolEventTimeoutMs()
    );
}

/** Stores `storedProof` as peer `peerIndex`'s stored proof of its active fork. */
export async function installStoredProof(
    h: MathPeerTestHarness,
    peerIndex: number,
    storedProof: StoredProof
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args, modules) => {
            // its read waits for the queued stored-proof writes
            await sm.stateProofModule.getLocalFinalizedSnapshot(sm.forkId);
            sm.storage.storedProofs.set(
                sm.forkId,
                modules.Codec.decode(
                    args.encodedStoredProof,
                    modules.Type.StoredProof
                )
            );
        },
        {
            encodedStoredProof: ethers.hexlify(
                Codec.encode(storedProof, Type.StoredProof)
            )
        }
    );
}

/** The heights of peer `peerIndex`'s own final points: all of them, and those it can prove. */
export async function readFinalPointHeights(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<{ all: number[]; provable: number[] }> {
    return h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const proofs = sm.stateProofModule;
        return {
            all: (await proofs.getFinalPoints(sm.forkId)).map((point) =>
                Number(point.blockHeight)
            ),
            provable: (await proofs.getProvableFinalPoints(sm.forkId)).map(
                (point) => Number(point.blockHeight)
            )
        };
    });
}

/** Peer `peerIndex`'s final point as held now, without the queued stored-proof writes. */
export async function heldFinalPoint(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<StoredProofView["finalized"] | null> {
    return h.execOnHost(h.getPeer(peerIndex), (sm) => {
        const held = sm.stateProofModule.getHeldLocalFinalizedSnapshot(
            sm.forkId
        );
        return held
            ? { hash: String(held.hash), height: Number(held.blockHeight) }
            : null;
    });
}

/**
 * Peer `peerIndex` proves its final point at `height` from its stored proof
 * (kept, with unsigned hops, or with no hop) and `otherRecords`. Returns the
 * hash of the point the chain's walk of the proof ends at, and how often the
 * other records were read. The stored proof is put back.
 */
export async function proveFinalPointWith(
    h: MathPeerTestHarness,
    peerIndex: number,
    options: {
        height: BlockHeight;
        ownHops: "kept" | "unproven" | "none";
        otherRecords: StagedRecord[];
    }
): Promise<{ otherReads: number; provedHash: string | null }> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const proofs = sm.stateProofModule;
            const forkId = sm.forkId;
            // its read waits for the queued stored-proof writes
            await proofs.getLocalFinalizedSnapshot(forkId);
            const stored = sm.storage.storedProofs.get(forkId)!;
            const realHops = stored.hops;
            const unprovenHops = realHops.map((hop) => ({
                ...hop,
                milestone: {
                    blockConfirmations: hop.milestone.blockConfirmations.map(
                        (confirmation) => ({ ...confirmation, signatures: [] })
                    )
                }
            }));
            const ownHops = {
                kept: realHops,
                unproven: unprovenHops,
                none: []
            }[args.ownHops];
            // without its tail: the last hop's run is then the hop's own
            sm.storage.storedProofs.set(forkId, {
                ...stored,
                hops: ownHops,
                tail: args.ownHops === "kept" ? stored.tail : []
            });
            let otherReads = 0;
            try {
                const proof = await proofs.tryProveFinalPoint(
                    forkId,
                    args.height,
                    async () => {
                        otherReads += 1;
                        return args.otherRecords.map((record) =>
                            record === "real" ? realHops : unprovenHops
                        );
                    }
                );
                if (!proof) return { otherReads, provedHash: null };
                const walk =
                    await sm.stateChannelManagerContract.verifyMilestones.staticCall(
                        proof
                    );
                const snapshotType = (await proofs.getConstructionStart(forkId))
                    .snapshot.constructor as typeof StateSnapshot;
                return {
                    otherReads,
                    provedHash: walk.valid
                        ? String(snapshotType.from(walk.finalizedSnapshot).hash)
                        : null
                };
            } finally {
                sm.storage.storedProofs.set(forkId, stored);
            }
        },
        options
    );
}
