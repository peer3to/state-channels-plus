import { SizeTriggeredPost } from "@/stateManager/snapshotUpdate/SnapshotUpdateService";
import {
    findSizeTriggerPoster,
    ONE_HOP_ABOVE_HALF_CAP,
    onChainSnapshot,
    postWhenStoredProofGrown,
    stageKeptExitHop,
    storedProofSize,
    TWO_HOPS_ABOVE_HALF_CAP
} from "@test/fixtures/SizeTriggeredSnapshotStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("SnapshotUpdateService.postWhenStoredProofGrown", function () {
    it("one hop above half the upload cap -> not due: nothing is posted", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2, {
            maxDisputeUploadBytes: ONE_HOP_ABOVE_HALF_CAP
        });
        const forkId = h.activeForkId!;
        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        const size = await storedProofSize(h, 0, forkId);
        expect(size!.hopCount, "premise: one hop").to.equal(1);
        expect(
            size!.encodedHopBytes * 2,
            "premise: above half the cap"
        ).to.be.greaterThan(ONE_HOP_ABOVE_HALF_CAP);

        const result = await postWhenStoredProofGrown(h, 0, forkId);

        expect(result).to.equal(SizeTriggeredPost.NotDue);
        expect((await onChainSnapshot(h)).height).to.equal(0);
    });

    it("two hops above half the upload cap, a member that does not post this final point -> not poster", async function () {
        const h = TestSession.getHarness();
        const { forkId, remainingPeerIndices } = await stageKeptExitHop(h, {
            suppressRemainingPosts: true
        });
        const size = await storedProofSize(h, 0, forkId);
        expect(size!.hopCount, "premise: the exit hop is kept").to.equal(2);
        expect(
            size!.encodedHopBytes * 2,
            "premise: above half the cap"
        ).to.be.greaterThan(TWO_HOPS_ABOVE_HALF_CAP);
        const poster = await findSizeTriggerPoster(
            h,
            0,
            remainingPeerIndices,
            forkId
        );
        const other = remainingPeerIndices.find(
            (peerIndex) => peerIndex !== poster
        )!;

        const result = await postWhenStoredProofGrown(h, other, forkId);

        expect(result).to.equal(SizeTriggeredPost.NotPoster);
    });

    it("two hops above half the upload cap, the poster, an inbound block on chain its final point has not consumed -> pending inbound: nothing is sent", async function () {
        const h = TestSession.getHarness();
        const { forkId, remainingPeerIndices } = await stageKeptExitHop(h, {
            suppressRemainingPosts: true
        });
        const poster = await findSizeTriggerPoster(
            h,
            0,
            remainingPeerIndices,
            forkId
        );
        // a member's top-up: an inbound JOIN no block has consumed yet
        await h.join.forceInboundJoinWait({
            participant: h.getPeer(poster).address,
            observePeerIndices: remainingPeerIndices
        });

        const result = await postWhenStoredProofGrown(h, poster, forkId);

        expect(result).to.equal(SizeTriggeredPost.PendingInbound);
    });

    it("two hops above half the upload cap, the poster, a dispute window on the fork -> disputed fork: nothing is sent", async function () {
        const h = TestSession.getHarness();
        const { forkId, remainingPeerIndices } = await stageKeptExitHop(h, {
            suppressRemainingPosts: true
        });
        const poster = await findSizeTriggerPoster(
            h,
            0,
            remainingPeerIndices,
            forkId
        );
        const disputer = remainingPeerIndices.find(
            (peerIndex) => peerIndex !== poster
        )!;
        // no dispute with the proof's milestones fits the small cap, so the
        // disputer builds one above it; without milestones it fits the
        // chain's cap and opens the window
        const restoreUploadCap = await h.rpcStub.raiseDisputeUploadCap(
            disputer,
            4 * TWO_HOPS_ABOVE_HALF_CAP
        );
        await h.tamper.postTamperedDispute(disputer, (dispute) => {
            dispute.input.stateProof.milestones = [];
        });
        await restoreUploadCap();

        const result = await postWhenStoredProofGrown(h, poster, forkId);

        expect(result).to.equal(SizeTriggeredPost.DisputedFork);
    });
});
