import { Status } from "@/types";
import {
    DisputeFraudProofType,
    FraudProofType,
    toSolidityFraudProofType
} from "@/types/sol-enums";
import { committedDisputeLogs } from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    expectUploadAfterLoneProofs,
    stageJoinerBypassProofsOverLimit
} from "@test/fixtures/FraudProofDeliveryStaging";
import {
    encodePayload,
    syncFromResponder,
    syncFromServedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import {
    expectReductionContinuesCharlie,
    readCharliesCommittedState,
    readDisputeKill,
    readOwnDisputeState
} from "@test/fixtures/OmittedInboundJoinerStaging";
import { localFinalizedView } from "@test/fixtures/ProofOwnerStaging";
import {
    assertOwnHistoryBehindServedInboundDisputed,
    readDisputeTransaction,
    servingConflictAt,
    stageAnchoredHistory,
    stageJoinerBypassServedBySync,
    stageOwnFinalPointBehindMissedTopUp,
    stageSpectatorOnSideChain
} from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("E2E: Sync install decision", function () {
    it("a participant asks a peer that serves a side chain conflicting with its own final point, whose block there only its author signed besides the author's own final block → the sync request fails, nothing is installed, the participant disputes the fork at once with a double-sign proof that slashes exactly the author, and the relaying peer, which signed neither block, stays connected and unblacklisted", async function () {
        const h = TestSession.getHarness();
        const { forkId, anchor, payload, latestHeight } =
            await stageAnchoredHistory(h, { blocksAfter: 2 });
        const requester = h.getPeer(2);
        const localFinalized = (await localFinalizedView(h, requester.index))!;
        const stored = (await h
            .control(requester)
            .query.getBlockByHeight(forkId, localFinalized.height)
            .request())!;
        // premise: another participant authored the requester's final block
        expect(stored.author).to.not.equal(requester.address);
        const relay = h.getPeer(
            [0, 1].find((index) => h.getPeer(index).address !== stored.author)!
        );
        const conflicting = await servingConflictAt(
            h,
            payload,
            anchor,
            localFinalized.height
        );

        const sync = await syncFromServedPayload(
            h,
            requester,
            relay,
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
            localFinalized.hash
        );
        await h.assert.dispute.committedWait({
            peersIndices: [requester.index],
            expectedCount: 1
        });
        await h.assert.dispute.slashedOnChainExactly([stored.author]);
        expect(
            await h
                .control(requester)
                .query.isConnectedTo(relay.address)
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

    it("a participant asks a relay that serves the history its own final point loses to (a joiner's JOIN more consumed at that height) → the request fails and blames the relay for nothing, nothing is installed, and the participant disputes the fork at once: its dispute is committed and it signs no block on the fork while it disputes", async function () {
        const h = TestSession.getHarness();
        await assertOwnHistoryBehindServedInboundDisputed(h);
    });

    it("a participant asks a relay that serves a proof ending one below its own final point, whose final block there has consumed a joiner's JOIN its own final point lacks → the request fails and blames the relay for nothing, nothing is installed, and the participant disputes the fork at once: its dispute is committed and it signs no block on the fork while it disputes", async function () {
        const h = TestSession.getHarness();
        await assertOwnHistoryBehindServedInboundDisputed(h, {
            belowOwnFinalPoint: true
        });
    });

    it("seated Charlie asks a relay that serves the colluders' side chain past his JOIN → nothing is installed and the relay is blamed for nothing; Charlie acts at once: one transaction applies the proof of the two conflicting final histories, which slashes exactly Alice and Bob, who signed both, and uploads his dispute, and the fork reduces to Charlie's history", async function () {
        const h = TestSession.getHarness();
        const { history, sync, relay, headBefore } =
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

        await h.assert.dispute.committedWait({
            peersIndices: [charlie.index],
            expectedCount: 1
        });
        expect(
            await readDisputeTransaction(
                h,
                charlie.address,
                String(history.forkId)
            )
        ).to.deep.equal({
            functions: ["applyFraudProofs", "uploadDispute"],
            proofTypes: [FraudProofType.ConflictingFinalHistories],
            historySlashes: [[alice.address, bob.address].sort()]
        });
        await h.assert.dispute.slashedOnChainExactly([
            alice.address,
            bob.address
        ]);
        const charliesLog = (await committedDisputeLogs(h)).find(
            (log) => log.disputer === charlie.address
        )!;
        await expectReductionContinuesCharlie(
            h,
            history,
            await readOwnDisputeState(h, history, charliesLog.commitment)
        );
        expect(
            await h
                .control(charlie)
                .query.isBlacklisted(relay.address)
                .request()
        ).to.equal(false);
    });

    it("seated Charlie is served the colluders' side chain past his JOIN, and the proof of the two conflicting final histories with his upload is over his calldata limit → the proof goes alone and is mined first, slashing exactly Alice and Bob; then his dispute is uploaded alone in a later transaction and lists both slashes", async function () {
        const h = TestSession.getHarness();
        const { history, sync, headBefore, lone, uploads } =
            await stageJoinerBypassProofsOverLimit(h);
        const alice = h.getPeer(history.aliceIndex);
        const bob = h.getPeer(history.bobIndex);
        const charlie = h.getPeer(history.charlieIndex);
        expect(sync).to.deep.equal({
            synced: false,
            rejections: [],
            blacklisted: false,
            latestHeight: headBefore
        });

        expect(lone).to.have.length(1);
        expect(lone[0]).to.include({ error: null, waited: true });
        // the lone call carries the one proof of the two final histories
        expect(lone[0].proofTypes).to.deep.equal([
            toSolidityFraudProofType(FraudProofType.ConflictingFinalHistories)
        ]);
        expect([alice.address, bob.address]).to.include.members(
            lone[0].participants
        );
        expect(
            await readDisputeTransaction(
                h,
                charlie.address,
                String(history.forkId)
            )
        ).to.deep.equal({
            functions: ["uploadDispute"],
            proofTypes: [],
            historySlashes: []
        });
        const landed = uploads.filter((upload) => upload.revert === null);
        expect(landed).to.have.length(1);
        await expectUploadAfterLoneProofs(
            h,
            charlie.address,
            [alice.address, bob.address],
            landed[0]
        );
        await h.assert.dispute.slashedOnChainExactly([
            alice.address,
            bob.address
        ]);
    });

    it("a spectator that synced the colluders' side chain past seated Charlie's JOIN joins the channel and then asks Charlie, whose final history kills its own → the request blames Charlie for nothing and the pending joiner disputes at once; Charlie kills that dispute with one final-history kill, which slashes exactly Alice and Bob and not the joiner, and the reduction continues Charlie's history with the joiner seated, and the joiner reduces onto that fork", async function () {
        const h = TestSession.getHarness();
        const { history, spectator, charlieHead } =
            await stageSpectatorOnSideChain(h);
        const alice = h.getPeer(history.aliceIndex);
        const bob = h.getPeer(history.bobIndex);
        const charlie = h.getPeer(history.charlieIndex);
        await h.join.joinChannelWait({ joiner: spectator });
        await h.event.waitUntilPeerStatus(
            spectator.index,
            Status.PENDING_PARTICIPANT
        );
        const headBefore = await h
            .control(spectator)
            .query.getLatestBlockHeight(history.forkId)
            .request();

        const sync = await syncFromResponder(
            h,
            spectator,
            charlie,
            history.forkId,
            charlieHead
        );

        expect(sync).to.deep.equal({
            synced: false,
            rejections: [],
            blacklisted: false,
            latestHeight: headBefore
        });
        await h.event.waitForPeers("onDisputeKilled", [charlie.index], 1, {
            mode: "atLeast"
        });
        const kill = await readDisputeKill(h, spectator.address);
        expect(kill.killer).to.equal(charlie.address);
        // Charlie's final block at the side chain's final height conflicts
        // with it, and his final history consumed the JOIN it skips: either
        // final-history kill holds, the auditor applies the first it finds
        expect(kill.appliedProofTypes).to.have.length(1);
        expect([
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            DisputeFraudProofType.DisputeFinalPointRegression
        ]).to.include(kill.appliedProofTypes[0]);
        const successorState = await expectReductionContinuesCharlie(
            h,
            history,
            await readCharliesCommittedState(h, history)
        );
        expect(
            successorState.participants,
            "the joiner is seated on the reduced fork"
        ).to.include(spectator.address);
        expect(successorState.participants).to.not.include(alice.address);
        expect(successorState.participants).to.not.include(bob.address);
        // the joiner's audit result of the dispute that continues Charlie's
        // history conflicts with its own side chain; it is kept, so the
        // joiner reduces onto the reduced fork
        await h.assert.dispute.reductionCompletedWait({
            sourceForkId: history.forkId,
            reducedForkId: (await h
                .control(charlie)
                .query.getCompletedReductionForkId(history.forkId)
                .request())!,
            peerIndices: [spectator.index]
        });
        await h.assert.dispute.slashedOnChainExactly([
            alice.address,
            bob.address
        ]);
    });

    it("a spectator that synced the colluders' side chain past seated Charlie's JOIN asks Charlie, whose final history kills its own → the request blames Charlie for nothing, nothing is installed, and the spectator aborts: it leaves the channel", async function () {
        const h = TestSession.getHarness();
        const { history, spectator, finalSnapshot, charlieHead } =
            await stageSpectatorOnSideChain(h);
        const charlie = h.getPeer(history.charlieIndex);
        const control = h.control(spectator);
        await control.stub.stubHoldNextAbort().request();

        const sync = await syncFromResponder(
            h,
            spectator,
            charlie,
            history.forkId,
            charlieHead
        );

        expect(sync).to.deep.equal({
            synced: false,
            rejections: [],
            blacklisted: false,
            latestHeight: finalSnapshot.blockHeight
        });
        expect(await control.stub.isAbortHeld().request()).to.equal(true);
        expect((await localFinalizedView(h, spectator.index))!.hash).to.equal(
            String(finalSnapshot.hash)
        );
        await control.stub.releaseHeldAbort().request();
        await h.event.waitForPeers("onAbort", [spectator.index], 1);
    });
});
