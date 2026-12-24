import { StateSnapshot } from "@/models";
import { Codec, Type } from "@/utils";
import {
    assertConflictingHistoryMissingTargetRejected,
    assertActiveDisputeAbortsSpectatorBeforeMissingTarget
} from "@test/fixtures/AtomicSyncStaging";
import {
    proofRecord,
    stageFrozenParticipant
} from "@test/fixtures/FrozenForkSyncStaging";
import {
    chainSnapshot,
    encodePayload,
    latestHeight,
    proofHeights,
    servedPayload,
    syncFromResponder,
    syncFromServedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// A sync for a fork whose proof is frozen takes nothing into that proof:
// no install, merge or replay. The chain's anchor is still adopted.
describe("Unit: sync of a frozen fork", function () {
    it("a valid higher proof for a frozen fork is discarded: the proof and its blocks stay unchanged, the requested height above it gives no sync and no verdict on the responder", async function () {
        const h = TestSession.getHarness();
        const { forkId, requester, responder, other, head } =
            await stageFrozenParticipant(h);
        // the others author one block the frozen requester never signs
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [responder.index, other.index],
            waitForFinalization: false
        });
        expect(await latestHeight(h, responder, forkId)).to.equal(head + 1);
        const before = await proofRecord(h, requester, forkId);
        // premise - the requester's proof is frozen at its head
        expect(before.isFrozen).to.equal(true);
        expect(before.nextHeight).to.equal(head + 1);

        expect(
            await syncFromResponder(h, requester, responder, forkId, head + 1)
        ).to.deep.equal({
            synced: false,
            rejections: [],
            blacklisted: false,
            latestHeight: head
        });
        expect(await proofRecord(h, requester, forkId)).to.deep.equal(before);
        expect(
            await h
                .control(requester)
                .query.getBlockHashAt(forkId, head + 1)
                .request()
        ).to.equal(null);
    });

    it("a valid proof above a frozen fork's head that ends below the requested height is rejected: the responder is blacklisted for 'proved height is below request', the frozen proof stays unchanged", async function () {
        const h = TestSession.getHarness();
        const { forkId, requester, responder, other, head } =
            await stageFrozenParticipant(h);
        // the others author one block the frozen requester never signs
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [responder.index, other.index],
            waitForFinalization: false
        });
        const provenHeight = await latestHeight(h, responder, forkId);
        const requestedHeight = head + 10;
        // premise - the served proof is above the frozen head and below the request
        expect(provenHeight).to.equal(head + 1);
        expect(provenHeight).to.be.lessThan(requestedHeight);
        const before = await proofRecord(h, requester, forkId);
        // premise - the requester's proof is frozen at its head
        expect(before.isFrozen).to.equal(true);
        expect(before.nextHeight).to.equal(head + 1);

        // an honest responder refuses a target above its head: it serves
        // its real proof anyway
        const served = await servedPayload(h, responder, forkId);
        expect(proofHeights(served).at(-1)!.at(-1)).to.equal(provenHeight);

        expect(
            await syncFromServedPayload(
                h,
                requester,
                responder,
                encodePayload(served),
                forkId,
                requestedHeight
            )
        ).to.deep.equal({
            synced: false,
            rejections: ["proved height is below request"],
            blacklisted: true,
            latestHeight: head
        });
        expect(await proofRecord(h, requester, forkId)).to.deep.equal(before);
        expect(
            await h
                .control(requester)
                .query.getBlockHashAt(forkId, head + 1)
                .request()
        ).to.equal(null);
    });

    it("a valid proof of a fork the chain disputes, served to a spectator that does not know the dispute for an explicit target above the height it proves → the spectator aborts on the active dispute before any other check, no verdict on the responder", async function () {
        await assertActiveDisputeAbortsSpectatorBeforeMissingTarget(
            TestSession.getHarness()
        );
    });

    it("a valid proof whose verified history conflicts with the requester's retained block, served for an explicit target above the height it proves → rejected for 'proved height is below request' before the conflict check, the responder blacklisted, the spectator aborts", async function () {
        await assertConflictingHistoryMissingTargetRejected(
            TestSession.getHarness()
        );
    });

    it("a sync of a frozen fork still adopts the newer chain anchor: the frozen proof starts at the anchor and stays frozen, the requester's own dispute stays", async function () {
        const h = TestSession.getHarness();
        const { forkId, requester, responder, head } =
            await stageFrozenParticipant(h);
        // the chain takes a snapshot of the fork the requester froze: the
        // requester's live snapshot event is held
        const posted = await h
            .control(responder)
            .transition.postStateSnapshot(forkId)
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
        expect(posted, "the responder posts its final snapshot").to.not.equal(
            null
        );
        const anchor = await chainSnapshot(h);
        expect(anchor.hash).to.equal(
            StateSnapshot.from(
                Codec.decode(posted!.encodedSnapshot, Type.StateSnapshot)
            ).hash
        );
        expect(anchor.blockHeight).to.be.greaterThan(0);
        const before = await proofRecord(h, requester, forkId);
        // premise - the frozen proof does not start at the anchor yet
        expect(before.record?.startSnapshotHash).to.not.equal(anchor.hash);

        expect(
            await syncFromResponder(h, requester, responder, forkId, head)
        ).to.deep.equal({
            // nothing of the proof is taken: no verdict on the responder
            synced: false,
            rejections: [],
            blacklisted: false,
            latestHeight: head
        });
        const after = await proofRecord(h, requester, forkId);
        expect(after.record?.startSnapshotHash).to.equal(anchor.hash);
        expect(after.isFrozen).to.equal(true);
        expect(after.nextHeight).to.equal(head + 1);
        expect(
            await h.control(requester).query.didIDispute(forkId).request()
        ).to.equal(true);
    });
});
