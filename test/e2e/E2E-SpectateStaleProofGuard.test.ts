import { Status } from "@/types";
import {
    latestHeight,
    syncFromResponder
} from "@test/fixtures/MilestoneSyncStaging";
import {
    spectatorAbortsWithoutSyncWait,
    stageStaleResponder
} from "@test/fixtures/SpectateStaleProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("E2E: Spectate stale-proof guard", function () {
    it("aborts sync when on-chain snapshot is more advanced than what participant proved", async function () {
        const h = TestSession.getHarness();

        await h.lifecycle.start(2, 0, {
            timeConfig: {
                p2pTime: 5,
                agreementTime: 2,
                chainFallbackTime: 2,
                evidenceTime: 10
            }
        });

        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        // the head: a node keeps no proof of a height below its final point
        const staleBlockHeight = 2;

        // Stub both participants to respond with a stale proof regardless of what
        // was actually requested by the spectator.
        await h.rpcStub.stubSpectateStaleProof([0, 1], staleBlockHeight);
        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        await h.transition.postSnapshotWait();

        // With stale proofs, the guard aborts every sync attempt, so SYNCED is never reached.
        await spectatorAbortsWithoutSyncWait(h, [0, 1]);
    });

    it("aborts sync when a peer answers with undecodable junk bytes", async function () {
        const h = TestSession.getHarness();

        await h.lifecycle.start(2, 2, {
            timeConfig: {
                p2pTime: 5,
                agreementTime: 2,
                chainFallbackTime: 2,
                evidenceTime: 10
            }
        });

        // Both participants reply to spectate requests with bytes that are NOT a
        // valid encoded SyncPayload, so the spectator's Codec.decode throws and
        // it must abort every sync attempt instead of crashing/hanging.
        await h.rpcStub.stubSpectateJunkPayload([0, 1]);

        await spectatorAbortsWithoutSyncWait(h, [0, 1]);
    });

    // a proof that ends below the chain's anchor is no
    // fault by itself; only a missed explicit request target is judged.
    it("a participant served a valid proof behind the on-chain snapshot for the height it asked → no verdict: the responder is not blacklisted and the participant keeps its view", async function () {
        const h = TestSession.getHarness();
        const { requester, responder, forkId, staleHeight } =
            await stageStaleResponder(h);
        const head = await latestHeight(h, requester, forkId);
        const stateBefore = await h
            .control(requester)
            .query.getLatestStateMachineStateHash(forkId)
            .request();
        const query = h.control(requester).query;
        expect(
            await query.isConnectedTo(responder.address).request(),
            "premise: the requester is connected to the responder"
        ).to.equal(true);
        expect(
            await query.getStrikes(responder.address).request(),
            "premise: no strike before the sync"
        ).to.equal(0);
        await h.control(requester).stub.recordSyncReductionWindows().request();

        expect(
            await syncFromResponder(
                h,
                requester,
                responder,
                forkId,
                staleHeight
            )
        ).to.deep.equal({
            synced: false,
            rejections: [],
            blacklisted: false,
            latestHeight: head
        });
        const applied = await h
            .control(requester)
            .stub.getSyncReductionWindows()
            .request();
        await h.control(requester).stub.restoreSyncReductionWindows().request();
        expect(
            applied.map((sync) => ({
                responder: sync.responder,
                synced: sync.synced
            })),
            "the stale payload was delivered and applied once: no timeout"
        ).to.deep.equal([{ responder: responder.address, synced: false }]);
        expect(
            await query.getStrikes(responder.address).request(),
            "no strike against the responder"
        ).to.equal(0);
        expect(
            await query.isConnectedTo(responder.address).request(),
            "the connection to the responder is kept"
        ).to.equal(true);
        expect(
            await query.getLatestStateMachineStateHash(forkId).request()
        ).to.equal(stateBefore);
        expect(await query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
    });

    it("a participant served a valid proof behind the on-chain snapshot for a higher explicit target → proved height is below request: the responder is blacklisted and the participant keeps its view", async function () {
        const h = TestSession.getHarness();
        const { requester, responder, forkId } = await stageStaleResponder(h);
        const head = await latestHeight(h, requester, forkId);
        const stateBefore = await h
            .control(requester)
            .query.getLatestStateMachineStateHash(forkId)
            .request();

        expect(
            await syncFromResponder(h, requester, responder, forkId, head)
        ).to.deep.equal({
            synced: false,
            rejections: ["proved height is below request"],
            blacklisted: true,
            latestHeight: head
        });
        expect(
            await h
                .control(requester)
                .query.getLatestStateMachineStateHash(forkId)
                .request()
        ).to.equal(stateBefore);
        expect(await h.control(requester).query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
    });
});
