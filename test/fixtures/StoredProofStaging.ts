// @spec-test-coverage-ignore: stored proof staging exercised by explicit AgreementManagerStoredProof and E2E-StoredProof declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import { toProvenHistory } from "@/stateProof/storedTail";
import type { ProofEvidence, StoredProof, SyncPayload } from "@/types";
import type { ProvenHistory } from "@/types/disputes";
import type { BlockHeight, ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import {
    evidenceBlockHashesAt,
    snapshotAt,
    stageBlindPendingAuditor
} from "@test/fixtures/DisputeAuditStaging";
import { stageMissingParticipantSignature } from "@test/fixtures/LateSignatureStaging";
import {
    proofHeights,
    servedPayload,
    syncFromResponder
} from "@test/fixtures/MilestoneSyncStaging";
import {
    buildProofView,
    dropStoredBlock,
    exactFinalProofView,
    localFinalizedView,
    stageFinalThenUnfinalizedTail
} from "@test/fixtures/ProofOwnerStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import {
    conflictingBlock,
    installState,
    syncWithHeldInstall
} from "@test/fixtures/SyncInstallStaging";
import {
    servingSignedConflictAt,
    stageAnchoredHistory,
    syncEvidenceView
} from "@test/fixtures/SyncProofStaging";
import { stageSpectatorBehindUnfinalizedTail } from "@test/fixtures/SyncReplayBaseStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

type SnapshotPoint = { hash: string; height: number };

/** A peer's stored proof of one fork as plain values. */
export type StoredProofView = {
    anchor: SnapshotPoint;
    /** the block heights of each hop's milestone */
    hopHeights: number[][];
    finalized: SnapshotPoint;
    /** the stored state hashes to the final point's state hash */
    isStateHeld: boolean;
    /** the whole record, `Type.StoredProof`-encoded, to compare two reads */
    encoded: string;
};

/**
 * Peer `peerIndex`'s stored proof of `forkId` (default: its active fork)
 * once its queued stored-proof writes are done; null when none is stored.
 */
export async function storedProofView(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId?: ForkId
): Promise<StoredProofView | null> {
    const view = await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args, modules) => {
            const forkId = args.forkId ?? sm.forkId;
            // its read waits for the queued stored-proof writes
            await sm.stateProofModule.getLocalFinalizedSnapshot(forkId);
            const stored = sm.storage.storedProofs.get(forkId);
            const genesis =
                sm.storage.stateSnapshots.getGenesisSnapshotByForkId(forkId);
            if (!stored || !genesis) return null;
            const snapshotType = genesis.constructor as typeof StateSnapshot;
            const point = (struct: typeof stored.anchorSnapshot) => ({
                hash: String(snapshotType.from(struct).hash),
                height: Number(struct.blockHeight)
            });
            return {
                anchor: point(stored.anchorSnapshot),
                finalized: point(stored.finalizedSnapshot),
                isStateHeld:
                    modules.ethers.keccak256(stored.encodedFinalizedState) ===
                    stored.finalizedSnapshot.snapshotData.stateMachineStateHash,
                encoded: String(
                    modules.Codec.encode(stored, modules.Type.StoredProof)
                )
            };
        },
        { forkId: forkId ?? null }
    );
    if (!view) return null;
    const { hops } = toProvenHistory(
        Codec.decode(view.encoded, Type.StoredProof)
    );
    return {
        ...view,
        hopHeights: hops.map(({ milestone }) =>
            milestone.blockConfirmations.map(
                (confirmation) =>
                    Block.fromBlockConfirmation(confirmation).height
            )
        )
    };
}

/**
 * Peer `peerIndex`'s stored proof of `forkId` as stored now, without
 * waiting for queued writes, `Type.StoredProof`-encoded; null when none is
 * stored.
 */
async function storedProofRecord(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<string | null> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args, modules) => {
            const stored = sm.storage.storedProofs.get(args.forkId);
            if (!stored) return null;
            return String(
                modules.Codec.encode(stored, modules.Type.StoredProof)
            );
        },
        { forkId }
    );
}

/**
 * The heights of the final points in peer `peerIndex`'s stored proof of
 * `forkId`, in hop order: each hop's first block. Empty when none is stored.
 */
export async function storedFinalPointHeights(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId?: ForkId
): Promise<number[]> {
    const view = await storedProofView(h, peerIndex, forkId);
    return (view?.hopHeights ?? []).map(([pointHeight]) => pointHeight);
}

/** What the stored proof of `view` proves: all of it but its tail and head. */
function provenBy(view: StoredProofView): ProvenHistory {
    return toProvenHistory(Codec.decode(view.encoded, Type.StoredProof));
}

/** The final point a sync payload proves: its last milestone's first block. */
function servedFinalPoint(payload: SyncPayload): SnapshotPoint {
    return {
        hash: String(
            StateSnapshot.from(payload.milestoneSnapshots.at(-1)!).hash
        ),
        height: proofHeights(payload).at(-1)![0]
    };
}

/**
 * The spectator stands below the served final point and syncs: the install
 * writes the served final point, with its state, as its stored proof.
 */
export async function assertSyncAdvancesStoredProof(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    const served = servedFinalPoint(await servedPayload(h, responder, forkId));
    const before = await storedProofView(h, spectator.index, forkId);
    // premise - the spectator's own final point is below the served one
    expect(before, "the spectator's stored proof").to.not.equal(null);
    expect(before!.finalized.height).to.be.lessThan(served.height);

    const sync = await syncFromResponder(h, spectator, responder, forkId, tip);
    const after = await storedProofView(h, spectator.index, forkId);

    expect(sync.synced).to.equal(true);
    expect(after!.finalized).to.deep.equal(served);
    expect(after!.isStateHeld).to.equal(true);
}

/**
 * The spectator stands below the served final point and syncs from its own
 * final point; no hop since the fork genesis changes membership. The served
 * final point's run carries every signer of the direct hop to it, so it
 * replaces the spectator's own hop: the stored proof holds one hop.
 */
export async function assertSyncFoldsNonChangeHop(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    const served = servedFinalPoint(await servedPayload(h, responder, forkId));
    const before = await storedProofView(h, spectator.index, forkId);
    // premise - one own hop, below the served final point
    expect(before!.hopHeights).to.have.length(1);
    expect(before!.finalized.height).to.be.lessThan(served.height);

    const sync = await syncFromResponder(h, spectator, responder, forkId, tip);
    const after = await storedProofView(h, spectator.index, forkId);

    expect(sync.synced).to.equal(true);
    expect(after!.anchor).to.deep.equal(before!.anchor);
    expect(after!.hopHeights.map(([pointHeight]) => pointHeight)).to.deep.equal(
        [served.height]
    );
    expect(after!.finalized).to.deep.equal(served);
}

/**
 * Three participants finalize four blocks with no membership change: the
 * run of each later final point covers the hop before it, so a participant's
 * stored proof holds one hop, at its latest final point.
 */
export async function assertNonChangeAdvanceKeepsOneHop(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 3);
    await h.transition.advanceState({ count: 4, waitForFinalization: true });
    const finalized = (await localFinalizedView(h, 0))!;
    // premise - several final points were proven since the genesis
    expect(finalized.height).to.be.greaterThan(1);

    const view = await storedProofView(h, 0);

    expect(view!.hopHeights.map(([pointHeight]) => pointHeight)).to.deep.equal([
        finalized.height
    ]);
    expect(view!.finalized.hash).to.equal(finalized.hash);
}

/**
 * A participant's walk of a side-chain proof whose threshold-final block
 * conflicts with its own final point passes from the anchor; its real
 * `persistSyncEvidence` then runs with `maxDisputeUploadBytes` as the
 * dispute upload cap ("chain": the chain's own cap). Returns the key it
 * kept the record under (null: refused) and the record held for the
 * proof's final point.
 */
export async function persistSideChainSyncEvidence(
    h: MathPeerTestHarness,
    maxDisputeUploadBytes: "chain" | bigint
) {
    const { forkId, anchor, payload } = await stageAnchoredHistory(h, {
        blocksAfter: 2
    });
    const requester = h.getPeer(2);
    const localFinalized = (await localFinalizedView(h, requester.index))!;
    const conflicting = await servingSignedConflictAt(
        h,
        payload,
        anchor,
        localFinalized.height
    );
    const kept = await h.execOnHost(
        requester,
        async (sm, args, { Codec, Type }) => {
            const am = sm.agreementManager;
            const served = Codec.decode(args.encodedPayload, Type.SyncPayload);
            const evidence = {
                genesisStateSnapshotData:
                    served.latestForkGenesisSnapshot.snapshotData,
                milestoneSnapshots: served.milestoneSnapshots
            };
            const walk = await am.verifyStateProof(
                args.forkId,
                served.stateProof,
                evidence
            );
            if (!walk.valid) throw new Error("the side chain must walk");
            const cap =
                args.cap === null
                    ? await sm.disputeManager.getMaxDisputeUploadBytes()
                    : BigInt(args.cap);
            return (
                am.persistSyncEvidence(
                    args.forkId,
                    served.stateProof,
                    evidence,
                    walk,
                    served.latestFinalizedEncodedState,
                    cap
                ) ?? null
            );
        },
        {
            forkId,
            encodedPayload: Codec.encode(
                conflicting.payload,
                Type.SyncPayload
            ) as string,
            cap:
                maxDisputeUploadBytes === "chain"
                    ? null
                    : String(maxDisputeUploadBytes)
        }
    );
    return {
        kept,
        finalSnapshot: conflicting.finalSnapshot,
        evidence: await syncEvidenceView(
            h,
            requester,
            conflicting.finalSnapshot
        )
    };
}

/**
 * The spectator already holds the served final point as its own: the sync
 * keeps the local state and the stored proof is not written.
 */
export async function assertSyncKeepsNotNewerStoredProof(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 0
        });
    const served = servedFinalPoint(await servedPayload(h, responder, forkId));
    const before = await storedProofView(h, spectator.index, forkId);
    // premise - the spectator's own final point is the served one
    expect(before, "the spectator's stored proof").to.not.equal(null);
    expect(before!.finalized).to.deep.equal(served);

    const sync = await syncFromResponder(h, spectator, responder, forkId, tip);
    const after = await storedProofView(h, spectator.index, forkId);

    expect(sync.synced).to.equal(true);
    // the sync replays the blocks above the final point: only the tail and
    // the head move
    expect(provenBy(after!)).to.deep.equal(provenBy(before!));
}

/**
 * The spectator's sync stages the stored proof of the served final point,
 * then its install is held before the VM write. In that window, with
 * `"conflict"` a different block is stored at the served final point's
 * height (the commit then finds the conflict); with `"storedProofChanged"`
 * the stored proof is dropped, as another writer replacing it would. Either
 * way the install aborts: neither the state nor the stored proof the sync
 * staged is published.
 */
export async function assertAbortedInstallPublishesNoStoredProof(
    h: MathPeerTestHarness,
    duringHold: "conflict" | "storedProofChanged"
): Promise<void> {
    const { sync, before, after, installBefore, installAfter } =
        await syncWithInstallInterrupted(h, duringHold);

    expect(sync.synced).to.equal(false);
    expect(installAfter).to.deep.equal(installBefore);
    if (duringHold === "conflict") expect(after).to.deep.equal(before);
    else expect(after, "the dropped stored proof").to.equal(null);
}

/**
 * An install aborted because the stored proof changed after the sync staged
 * its own is no fault of the responder: no rejection, it is not
 * blacklisted.
 */
export async function assertStaleAbortKeepsResponder(
    h: MathPeerTestHarness
): Promise<void> {
    const { sync } = await syncWithInstallInterrupted(h, "storedProofChanged");

    expect(sync).to.deep.include({
        synced: false,
        rejections: [],
        blacklisted: false
    });
}

async function syncWithInstallInterrupted(
    h: MathPeerTestHarness,
    duringHold: "conflict" | "storedProofChanged"
) {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    const payload = await servedPayload(h, responder, forkId);
    const served = servedFinalPoint(payload);
    const before = await storedProofView(h, spectator.index, forkId);
    // premise - the spectator holds its own, earlier final point
    expect(before, "the spectator's stored proof").to.not.equal(null);
    expect(before!.finalized.height).to.be.lessThan(served.height);
    const installBefore = await installState(h, spectator, forkId);
    const block = await conflictingBlock(
        payload,
        served.height,
        spectator.signer
    );

    const sync = await syncWithHeldInstall(
        h,
        { requester: spectator, responder, forkId, tip },
        async () => {
            if (duringHold === "storedProofChanged") {
                await h.execOnHost(
                    spectator,
                    (sm, args) => sm.storage.storedProofs.delete(args.forkId),
                    { forkId }
                );
                return;
            }
            expect(
                await h
                    .control(spectator)
                    .spectate.storeBlockJustPersist(
                        Codec.encode(
                            block.signedBlock,
                            Type.SignedBlock
                        ) as string
                    )
                    .request()
            ).to.equal(block.hash);
        }
    );
    return {
        sync,
        before,
        after: await storedProofView(h, spectator.index, forkId),
        installBefore,
        installAfter: await installState(h, spectator, forkId)
    };
}

/**
 * A pending auditor below the head audits a dispute: the audit verifies the
 * head, a later final point than the auditor's own, and keeps it as proof
 * evidence. The stored proof is unchanged.
 */
export async function assertAuditKeepsStoredProof(
    h: MathPeerTestHarness
): Promise<void> {
    await h.scenario.preDisputeSetup();
    const forkId = h.activeForkId!;
    const { auditorIndex, headHeight } = await stageBlindPendingAuditor(
        h,
        [0, 1, 2]
    );
    await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
    const { dispute, auditingData } =
        await h.dispute.fetchConstructedDispute(0);
    const before = await storedProofView(h, auditorIndex, forkId);
    // premise - the auditor's own final point is below the head
    expect(before, "the auditor's stored proof").to.not.equal(null);
    expect(before!.finalized.height).to.be.lessThan(headHeight);

    await h.dispute.auditDispute(
        auditorIndex,
        dispute,
        dispute.postedAuditingData ? auditingData : undefined
    );
    const after = await storedProofView(h, auditorIndex, forkId);

    // premise - the audit verified the head and kept it as evidence
    expect(
        await evidenceBlockHashesAt(h, auditorIndex, forkId, headHeight),
        "the audit kept the verified head"
    ).to.have.length(1);
    expect(after).to.deep.equal(before);
}

/**
 * After a dispute moves the channel to a new fork, an advance of the old
 * fork's stored proof (queued before the change) runs: it writes nothing,
 * and the new fork's stored proof stays.
 */
export async function assertOldForkAdvanceKeepsActiveStoredProof(
    h: MathPeerTestHarness
): Promise<void> {
    const { originalForkId, newForkId, honestPeerIndices } =
        await h.scenario.fourPeersDisputeResolution();
    const peerIndex = honestPeerIndices[0];
    const before = await storedProofView(h, peerIndex, newForkId);
    // premise - the new fork's stored proof is the only one
    expect(before, "the new fork's stored proof").to.not.equal(null);
    expect(await storedProofView(h, peerIndex, originalForkId)).to.equal(null);

    await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => sm.stateProofModule.advanceStoredProof(args.forkId),
        { forkId: originalForkId }
    );
    const after = await storedProofView(h, peerIndex, newForkId);

    expect(after, "the new fork's stored proof").to.not.equal(null);
    expect(after!.anchor).to.deep.equal(before!.anchor);
    expect(await storedProofView(h, peerIndex, originalForkId)).to.equal(null);
}

/**
 * Peer 0 holds a re-root of its stored proof of the disputed source fork
 * (`queueHeldReRoot`), then computes the reduced successor fork and installs
 * its genesis, which starts the successor's stored proof; peer 0 is held at
 * the reduction submit. The released re-root writes nothing: the
 * successor's stored proof stays and the source fork has none.
 */
export async function assertHeldReRootKeepsSuccessorStoredProof(
    h: MathPeerTestHarness
): Promise<void> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
        transitionCount: 4
    });
    const peer = h.getPeer(0);
    const reRoot = await queueHeldReRoot(h, peer.index);
    const reduction = await h.rpcStub.holdReductionAttempt(
        peer.index,
        "submit"
    );
    try {
        await h.control(peer).stub.startTryReduce(sourceForkId).request();
        await waitFor(async () => (await reduction.entered()) === 1);
        const successorForkId = (await h
            .control(peer)
            .query.getForkId()
            .request()) as ForkId;
        const successorBefore = await storedProofRecord(
            h,
            peer.index,
            successorForkId
        );
        // premise - the successor's genesis install wrote its stored proof
        // while the source fork's re-root is still held
        expect(successorForkId).to.not.equal(sourceForkId);
        expect(successorBefore, "the successor's stored proof").to.not.equal(
            null
        );
        expect(
            await storedProofRecord(h, peer.index, sourceForkId),
            "the source fork's stored proof"
        ).to.equal(null);
        expect(
            await h
                .control(peer)
                .stub.getStoredProofWalkHoldEntered()
                .request(),
            "the held re-root"
        ).to.equal(1);

        await reRoot.release();

        expect(
            (await storedProofView(h, peer.index, successorForkId))?.encoded,
            "the successor's stored proof"
        ).to.equal(successorBefore);
        expect(
            await storedProofRecord(h, peer.index, sourceForkId),
            "the source fork's stored proof"
        ).to.equal(null);
    } finally {
        await reRoot.release();
        await reduction.release();
    }
}

/**
 * Blocks 0..1 final, then an unfinalized tail. The observer drops its
 * stored final block: its stored final point and the proof it builds are
 * unchanged (the stored proof is never checked against storage).
 */
export async function assertHistoryEditKeepsStoredFinalPoint(
    h: MathPeerTestHarness
): Promise<void> {
    const { observerIndex } = await stageFinalThenUnfinalizedTail(h, {
        postAnchor: false
    });
    const finalized = await localFinalizedView(h, observerIndex);
    const proofBefore = await buildProofView(h, observerIndex);
    const storedBefore = await storedProofView(h, observerIndex);
    // premise - block 1 is the stored final point
    expect(finalized?.height).to.equal(1);
    expect(storedBefore!.finalized.hash).to.equal(finalized!.hash);

    await dropStoredBlock(h, observerIndex, finalized!.height);

    expect(await localFinalizedView(h, observerIndex)).to.deep.equal(finalized);
    expect(await storedProofView(h, observerIndex)).to.deep.equal(storedBefore);
    const proofAfter = await buildProofView(h, observerIndex);
    expect(proofAfter.milestoneHeights).to.deep.equal(
        proofBefore.milestoneHeights
    );
    expect(proofAfter.finalized.hash).to.equal(finalized!.hash);
}

/**
 * Three peers, blocks 0..1 final, then a snapshot update: every peer's
 * stored proof is re-rooted at the posted snapshot. A later final block then
 * advances it above that anchor.
 */
export async function assertSnapshotUpdateReRootsStoredProof(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 0);
    const peerIndices = h.peers.map((peer) => peer.index);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: peerIndices,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices });
    h.event.resetEventSpies();

    const posted = await h.transition.postSnapshot();
    expect(posted, "the posted snapshot").to.not.equal(undefined);
    // the event is published once the handler, and so the re-root's
    // enqueue, is done
    await h.event.waitForEventCounts(
        "onStateSnapshotUpdated",
        peerIndices.map((peerId) => ({ peerId, expectedCount: 1 })),
        h.event.protocolEventTimeoutMs(),
        { mode: "atLeast" }
    );
    for (const peerIndex of peerIndices) {
        const view = await storedProofView(h, peerIndex);
        expect(view, `peer ${peerIndex}'s stored proof`).to.not.equal(null);
        expect(view!.anchor).to.deep.equal({
            hash: String(posted!.hash),
            height: Number(posted!.blockHeight)
        });
        expect(view!.isStateHeld).to.equal(true);
    }

    await h.transition.advanceState({
        count: 1,
        waitForPeers: peerIndices,
        waitForFinalization: true
    });
    for (const peerIndex of peerIndices) {
        const view = await storedProofView(h, peerIndex);
        expect(view!.anchor.hash).to.equal(String(posted!.hash));
        expect(view!.finalized.height).to.be.greaterThan(
            Number(posted!.blockHeight)
        );
    }
}

/**
 * Four peers; a dispute resolves onto a reduced fork. Each honest peer's
 * stored proof is on the new fork, rooted at its installed genesis (or at
 * the chain snapshot a later update posted), with the state; the old fork
 * has none. A final block on the new fork then advances it.
 */
export async function assertForkChangeResetsStoredProof(
    h: MathPeerTestHarness
): Promise<void> {
    const { originalForkId, newForkId, honestPeerIndices } =
        await h.scenario.fourPeersDisputeResolution();
    const anchorsBefore: SnapshotPoint[] = [];
    for (const peerIndex of honestPeerIndices) {
        const view = await storedProofView(h, peerIndex, newForkId);
        const peer = h.getPeer(peerIndex);
        const roots = [
            await genesisHash(h, peer, newForkId),
            String((await h.query.getLocalStateSnapshot(peer)).hash)
        ];
        expect(view, `peer ${peerIndex}'s stored proof`).to.not.equal(null);
        expect(roots).to.include(view!.anchor.hash);
        expect(view!.isStateHeld).to.equal(true);
        expect(await storedProofView(h, peerIndex, originalForkId)).to.equal(
            null
        );
        anchorsBefore.push(view!.anchor);
    }

    await h.transition.fromHonestPeersOnly((c) => c.add(1), {
        waitForFinalization: true
    });
    for (const [i, peerIndex] of honestPeerIndices.entries()) {
        const view = await storedProofView(h, peerIndex, newForkId);
        // block 0 of the new fork is at the genesis height: compare hashes
        expect(view!.hopHeights, "the proven hops").to.not.be.empty;
        expect(view!.finalized.hash).to.not.equal(anchorsBefore[i].hash);
    }
}

/**
 * Three peers finalize blocks 0..2. Peer 0's stored proof, rooted at the
 * fork genesis, is re-rooted at the snapshot of the block below its final
 * point: the anchor moves there, and the hop above it and the final point
 * with its state are kept. With `withoutRestartHistory`, the peer first
 * loses what a restart at the new anchor needs: the anchor's state and the
 * blocks below the final point (as pruning between hops leaves it); the
 * re-root from the stored hops alone must still pass.
 */
export async function assertReRootKeepsHopAboveAnchor(
    h: MathPeerTestHarness,
    options?: { withoutRestartHistory?: boolean }
): Promise<void> {
    await h.lifecycle.start(3, 0);
    const peerIndices = h.peers.map((peer) => peer.index);
    await h.transition.advanceState({
        count: 3,
        waitForPeers: peerIndices,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices });
    const peer = h.getPeer(0);
    const forkId = h.activeForkId!;
    const before = await storedProofView(h, peer.index, forkId);
    // premise - rooted at the genesis, one hop whose final point is above block 0
    expect(before, "the stored proof").to.not.equal(null);
    expect(before!.anchor.hash).to.equal(await genesisHash(h, peer, forkId));
    expect(before!.hopHeights).to.have.lengthOf(1);
    expect(before!.finalized.height).to.be.greaterThan(0);
    const anchorHeight = before!.finalized.height - 1;
    const anchorSnapshot = await snapshotAt(h, peer.index, anchorHeight);
    const anchor = String(anchorSnapshot.hash);
    if (options?.withoutRestartHistory) {
        expect(
            await h
                .control(peer)
                .stub.deleteStoredState(anchorSnapshot.stateMachineStateHash)
                .request(),
            "the anchor's state is dropped"
        ).to.equal(true);
        const { prunedHeights } = await h
            .control(peer)
            .stub.pruneStoredBlocksBelowAnchor(forkId, before!.finalized.height)
            .request();
        expect(prunedHeights, "the blocks below the final point").to.include(
            anchorHeight
        );
    }

    await reRootStoredProofAt(h, peer.index, anchor);
    const after = await storedProofView(h, peer.index, forkId);

    expect(after!.anchor).to.deep.equal({ hash: anchor, height: anchorHeight });
    expect(after!.hopHeights).to.deep.equal(before!.hopHeights);
    expect(after!.finalized).to.deep.equal(before!.finalized);
    expect(after!.isStateHeld).to.equal(true);
}

/**
 * The genesis of a reduced fork (peer 0's block 1 state, as a reduction
 * installs it) is stored, then its stored proof is reset: the new fork's
 * stored proof is that genesis alone with its state, and the old fork's
 * stored proof is gone.
 */
export async function assertGenesisResetStartsStoredProof(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 0);
    const peerIndices = h.peers.map((peer) => peer.index);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: peerIndices,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices });
    const peer = h.getPeer(0);
    const oldForkId = h.activeForkId!;
    // premise - the old fork holds a stored proof
    expect(await storedProofView(h, peer.index, oldForkId)).to.not.equal(null);

    const newGenesis = await resetToReducedFork(h, peer.index, oldForkId, 1);
    const after = await storedProofView(h, peer.index, newGenesis.forkId);

    expect(after, "the new fork's stored proof").to.not.equal(null);
    expect(after!.anchor).to.deep.equal({ hash: newGenesis.hash, height: 0 });
    expect(after!.hopHeights).to.deep.equal([]);
    expect(after!.finalized).to.deep.equal(after!.anchor);
    expect(after!.isStateHeld).to.equal(true);
    expect(await storedProofView(h, peer.index, oldForkId)).to.equal(null);
}

/**
 * Peer `peerIndex` stores the genesis of a fork reduced to the state at
 * `height` of `oldForkId` (as a reduction installs it) and resets its stored
 * proof there. Returns that genesis.
 */
export async function resetToReducedFork(
    h: MathPeerTestHarness,
    peerIndex: number,
    oldForkId: ForkId,
    height: BlockHeight
): Promise<{ forkId: ForkId; hash: Hash }> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const reduced = sm.storage.getStateSnapshot({
                forkId: args.oldForkId,
                height: args.height
            })!;
            const encodedState =
                sm.storage.stateMachineStates.getStateMachineState(
                    reduced.stateMachineStateHash
                )!;
            const genesis = (reduced.constructor as typeof StateSnapshot).from({
                ...reduced.toStruct(),
                forkId: reduced.snapshotDataHash,
                blockHeight: 0
            });
            // the install stores the genesis in the same step
            sm.storage.stateSnapshots.storeStateSnapshot(genesis);
            sm.stateProofModule.resetStoredProof(genesis, encodedState);
            return {
                forkId: String(genesis.forkID),
                hash: String(genesis.hash)
            };
        },
        { oldForkId, height }
    );
}

/**
 * Installs `storedProof` as peer `peerIndex`'s stored proof of its active
 * fork and each of `auditEvidence` as an audit record there, then reads the
 * final points a conflict counter rests on: the stored proof's own points
 * and the points audit evidence adds. `evidenceBefore` is the evidence read
 * before the install.
 */
export async function readConflictFinalPoints(
    h: MathPeerTestHarness,
    peerIndex: number,
    storedProof: StoredProof,
    auditEvidence: ProofEvidence[]
): Promise<{
    evidenceBefore: SnapshotPoint[];
    own: SnapshotPoint[];
    evidence: SnapshotPoint[];
}> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args, modules) => {
            const am = sm.agreementManager;
            const forkId = sm.forkId;
            const points = (snapshots: StateSnapshot[]) =>
                snapshots.map((snapshot) => ({
                    hash: String(snapshot.hash),
                    height: Number(snapshot.blockHeight)
                }));
            // its read waits for the queued stored-proof writes
            const evidenceBefore = points(
                await am.getEvidenceFinalPoints(forkId)
            );
            sm.storage.storedProofs.set(
                forkId,
                modules.Codec.decode(
                    args.encodedStoredProof,
                    modules.Type.StoredProof
                )
            );
            args.encodedAuditEvidence.forEach((encoded, i) =>
                sm.storage.proofEvidence.setAuditEvidence(
                    modules.ethers.id(`audited dispute ${i}`),
                    modules.Codec.decode(encoded, modules.Type.ProofEvidence)
                )
            );
            return {
                evidenceBefore,
                own: points(
                    await sm.stateProofModule.getProvableFinalPoints(forkId)
                ),
                evidence: points(await am.getEvidenceFinalPoints(forkId))
            };
        },
        {
            encodedStoredProof: ethers.hexlify(
                Codec.encode(storedProof, Type.StoredProof)
            ),
            encodedAuditEvidence: auditEvidence.map((record) =>
                ethers.hexlify(Codec.encode(record, Type.ProofEvidence))
            )
        }
    );
}

/**
 * {@link stageMissingParticipantSignature}: the writer lacks one signature on
 * its block, so its final point stays below that block, while the silenced
 * peer holds every signature and that block is its final point. The silenced
 * peer then disputes (self-removal) and the writer audits it for real, which
 * keeps the dispute's proof as audit evidence. Returns the writer, the
 * block's height, and the writer's own and evidence final points, with each
 * evidence point's exact final proof as the chain walks it.
 */
export async function stageAgreeingAuditEvidence(h: MathPeerTestHarness) {
    const { forkId, writer, silenced, height } =
        await stageMissingParticipantSignature(h);
    await waitFor(
        async () =>
            (await storedProofView(h, silenced.index, forkId))?.finalized
                .height === height,
        h.event.protocolEventTimeoutMs()
    );
    const evidenceBefore = await readEvidenceFinalPoints(h, writer.index);
    await h.control(silenced).dispute.setForceExit(true).request();
    await disputeOnHost(h, silenced.index, forkId);
    await h.event.waitForPeers("onDisputeCommitted", [writer.index], 1, {
        mode: "atLeast"
    });
    await waitFor(
        async () =>
            (await readEvidenceFinalPoints(h, writer.index)).evidence.length >
            0,
        h.event.protocolEventTimeoutMs()
    );
    const read = await readEvidenceFinalPoints(h, writer.index);
    const proofs = [];
    for (const point of read.evidence)
        proofs.push(await exactFinalProofView(h, writer.index, point.height));
    return { writer, height, evidenceBefore, ...read, proofs };
}

/** Peer `peerIndex`'s provable own final points and the ones its audit evidence adds, after its queued stored-proof writes. */
export async function readEvidenceFinalPoints(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<{ own: SnapshotPoint[]; evidence: SnapshotPoint[] }> {
    return h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const am = sm.agreementManager;
        const points = (snapshots: StateSnapshot[]) =>
            snapshots.map((snapshot) => ({
                hash: String(snapshot.hash),
                height: Number(snapshot.blockHeight)
            }));
        return {
            own: points(
                await sm.stateProofModule.getProvableFinalPoints(sm.forkId)
            ),
            evidence: points(await am.getEvidenceFinalPoints(sm.forkId))
        };
    });
}

/** `peerIndex` re-roots its stored proof at its held snapshot `anchorHash`. */
export async function reRootStoredProofAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    anchorHash: string
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const snapshot = sm.storage.stateSnapshots.getStateSnapshotByHash(
                args.anchor
            )!;
            await sm.stateProofModule.reRootStoredProof(snapshot);
        },
        { anchor: anchorHash }
    );
}

/**
 * Peer `peerIndex` queues a re-root of its stored proof at the snapshot one
 * below its final point, and the re-root's walk is held
 * (`stub.holdStoredProofWalkFrom`), so the stored-proof write queue waits
 * behind it. Returns the read record, the anchor, and `release`, which lets
 * the re-root run on and resolves once it is done.
 */
export async function queueHeldReRoot(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<{
    before: StoredProofView;
    anchor: SnapshotPoint;
    release: () => Promise<void>;
}> {
    const peer = h.getPeer(peerIndex);
    const stub = h.control(peer).stub;
    const before = await storedProofView(h, peerIndex);
    expect(before, "the stored proof").to.not.equal(null);
    expect(before!.hopHeights, "a hop to re-root").to.not.be.empty;
    const anchorHeight = before!.finalized.height - 1;
    const anchorSnapshot = await snapshotAt(h, peerIndex, anchorHeight);
    const anchor = { hash: String(anchorSnapshot.hash), height: anchorHeight };
    await stub.holdStoredProofWalkFrom(anchor.hash).request();
    await h.execOnHost(
        peer,
        (sm, args) => {
            const snapshot = sm.storage.stateSnapshots.getStateSnapshotByHash(
                args.anchor
            )!;
            // detached: the re-root waits at its walk until released
            void sm.stateProofModule.reRootStoredProof(snapshot);
        },
        { anchor: anchor.hash }
    );
    await waitFor(
        async () => (await stub.getStoredProofWalkHoldEntered().request()) === 1
    );
    return {
        before: before!,
        anchor,
        release: async () => {
            await stub.releaseStoredProofWalk().request();
            // the queue drains behind the released re-root
            await storedProofView(h, peerIndex);
        }
    };
}

async function genesisHash(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<Hash> {
    return (await h
        .control(peer)
        .query.getGenesisSnapshotHash(forkId)
        .request())!;
}
