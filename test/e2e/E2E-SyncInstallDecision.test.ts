import { DisputeFraudProofType } from "@/types/sol-enums";
import {
    encodePayload,
    syncFromResponder,
    syncFromServedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import {
    postJoinerBypassDispute,
    readDisputeKill
} from "@test/fixtures/OmittedInboundJoinerStaging";
import { localFinalizedView } from "@test/fixtures/ProofOwnerStaging";
import {
    assertOwnHistoryBehindServedInboundRefused,
    servingConflictAt,
    stageAnchoredHistory,
    stageJoinerBypassServedBySync,
    stageOwnFinalPointBehindMissedTopUp,
    syncEvidenceView
} from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("E2E: Sync install decision", function () {
    it("a participant asks a peer that serves a side chain conflicting with its own final point → the sync request fails, nothing is installed, the side chain is kept as sync evidence and the relaying peer stays connected and unblacklisted", async function () {
        const h = TestSession.getHarness();
        const { forkId, anchor, payload, latestHeight, responder } =
            await stageAnchoredHistory(h, { blocksAfter: 2 });
        const requester = h.getPeer(2);
        const localFinalized = await localFinalizedView(h, requester.index);
        const conflicting = await servingConflictAt(
            h,
            payload,
            anchor,
            localFinalized!.height
        );

        const sync = await syncFromServedPayload(
            h,
            requester,
            responder,
            encodePayload(conflicting),
            forkId,
            latestHeight
        );

        expect(sync).to.deep.equal({
            synced: false,
            rejections: [],
            blacklisted: false,
            latestHeight
        });
        expect((await localFinalizedView(h, requester.index))!.hash).to.equal(
            localFinalized!.hash
        );
        expect(
            (await syncEvidenceView(h, requester, anchor))?.finalizedHash
        ).to.equal(String(anchor.hash));
        expect(
            await h
                .control(requester)
                .query.isConnectedTo(responder.address)
                .request()
        ).to.equal(true);
    });

    it("an observer asks for an honest continuation it cannot check from its own final point (its local diamond missed a consumed top-up) → the first request installs nothing and blames nobody; once its local diamond holds the run the next request to the same peer installs the served head", async function () {
        const h = TestSession.getHarness();
        const staged = await stageOwnFinalPointBehindMissedTopUp(h);
        const responder = h.getPeer(0);
        try {
            const responderHead = (await h
                .control(responder)
                .query.getLatestBlockHeight(staged.forkId)
                .request())!;
            const requesterHead = await h
                .control(staged.requester)
                .query.getLatestBlockHeight(staged.forkId)
                .request();

            const first = await syncFromResponder(
                h,
                staged.requester,
                responder,
                staged.forkId,
                responderHead
            );
            expect(first).to.deep.equal({
                synced: false,
                rejections: [],
                blacklisted: false,
                latestHeight: requesterHead
            });

            expect(await staged.hold.release()).to.be.greaterThan(0);
            const second = await syncFromResponder(
                h,
                staged.requester,
                responder,
                staged.forkId,
                responderHead
            );
            expect(second).to.deep.equal({
                synced: true,
                rejections: [],
                blacklisted: false,
                latestHeight: responderHead
            });
        } finally {
            await staged.restoreGossip();
        }
    });

    it("a participant asks a peer that serves the history its own final point loses to (a joiner's JOIN more consumed at that height) → the request fails and blames nobody, nothing is installed, the proof is kept as sync evidence, no dispute is opened, and on its next turn the participant authors no block on the fork", async function () {
        const h = TestSession.getHarness();
        await assertOwnHistoryBehindServedInboundRefused(h);
    });

    it("a participant asks a peer that serves a proof ending one below its own final point, whose final block there has consumed a joiner's JOIN its own final point lacks → the request fails and blames nobody, nothing is installed, the proof is kept as sync evidence, no dispute is opened, and on its next turn the participant authors no block on the fork", async function () {
        const h = TestSession.getHarness();
        await assertOwnHistoryBehindServedInboundRefused(h, {
            belowOwnFinalPoint: true
        });
    });

    it("seated Charlie asks a relay that serves the colluders' side chain past his JOIN → nothing is installed and it is kept as sync evidence; when the colluders then dispute with that side chain, Charlie's DisputeFinalPointRegression from his own final point kills it on chain and exactly Alice and Bob, who signed both final points, are slashed", async function () {
        const h = TestSession.getHarness();
        const { history, sync, finalSnapshot, relay, headBefore } =
            await stageJoinerBypassServedBySync(h);
        const alice = h.getPeer(history.aliceIndex);
        const bob = h.getPeer(history.bobIndex);
        const charlie = h.getPeer(history.charlieIndex);
        expect(sync).to.deep.equal({
            synced: false,
            rejections: [],
            blacklisted: false,
            latestHeight: headBefore
        });
        expect(
            (await localFinalizedView(h, charlie.index))!.hash,
            "Charlie keeps his own final point"
        ).to.equal(String(history.charlieFinal.hash));
        expect(
            (await syncEvidenceView(h, charlie, finalSnapshot))?.finalizedHash
        ).to.equal(String(finalSnapshot.hash));

        const posted = await postJoinerBypassDispute(h, history);
        expect(
            posted.hopSnapshot.hash,
            "the dispute's hop is the side chain served to Charlie"
        ).to.equal(finalSnapshot.hash);

        await h.event.waitForPeers("onDisputeKilled", [charlie.index], 1, {
            mode: "atLeast"
        });
        const kill = await readDisputeKill(h, alice.address);
        expect(kill.killer).to.equal(charlie.address);
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeFinalPointRegression
        ]);
        await h.assert.dispute.slashedOnChainExactly([
            alice.address,
            bob.address
        ]);
        expect(
            await h
                .control(charlie)
                .query.isBlacklisted(relay.address)
                .request()
        ).to.equal(false);
    });
});
