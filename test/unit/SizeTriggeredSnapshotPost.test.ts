import { SizeTriggeredPost } from "@/stateManager/snapshotUpdate/SnapshotUpdateService";
import {
    ONE_HOP_ABOVE_HALF_CAP,
    onChainSnapshot,
    postAtOnce,
    postWhenStoredProofGrown,
    stageKeptExitHop,
    storedProofSize,
    suppressSizeTriggeredPosts,
    TWO_HOPS_ABOVE_HALF_CAP
} from "@test/fixtures/SizeTriggeredSnapshotStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("SnapshotUpdateService.postWhenStoredProofGrown", function () {
    it("one hop above half the upload cap -> due: this member posts its final point, and the chain anchor is that final point", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2, {
            maxDisputeUploadBytes: ONE_HOP_ABOVE_HALF_CAP
        });
        const forkId = h.activeForkId!;
        await suppressSizeTriggeredPosts(h);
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

        expect(
            (await onChainSnapshot(h)).height,
            "premise: the chain anchor is below the final point"
        ).to.be.lessThan(size!.finalHeight);

        const result = await postWhenStoredProofGrown(h, 0, forkId);

        expect(result).to.equal(SizeTriggeredPost.Posted);
        expect((await onChainSnapshot(h)).height).to.equal(size!.finalHeight);
    });

    it("two hops above half the upload cap, every remaining member posts the same final point at once -> one post lands, the others are refused, and the chain anchor is that final point", async function () {
        const h = TestSession.getHarness();
        const { forkId, remainingPeerIndices } = await stageKeptExitHop(h, {
            suppressRemainingPosts: true
        });
        const sizes = await Promise.all(
            remainingPeerIndices.map((peerIndex) =>
                storedProofSize(h, peerIndex, forkId)
            )
        );
        const finalHeight = sizes[0]!.finalHeight;
        expect(
            sizes.map((size) => size!.finalHeight),
            "premise: one final point"
        ).to.deep.equal(remainingPeerIndices.map(() => finalHeight));
        expect(sizes[0]!.hopCount, "premise: the exit hop is kept").to.equal(2);
        expect(
            sizes[0]!.encodedHopBytes * 2,
            "premise: above half the cap"
        ).to.be.greaterThan(TWO_HOPS_ABOVE_HALF_CAP);

        const results = await postAtOnce(h, remainingPeerIndices, forkId);

        expect([...results].sort()).to.deep.equal([
            SizeTriggeredPost.Posted,
            SizeTriggeredPost.Refused,
            SizeTriggeredPost.Refused
        ]);
        expect((await onChainSnapshot(h)).height).to.equal(finalHeight);
    });

    it("two hops above half the upload cap, an inbound block on chain its final point has not consumed -> pending inbound: nothing is sent", async function () {
        const h = TestSession.getHarness();
        const { forkId, remainingPeerIndices } = await stageKeptExitHop(h, {
            suppressRemainingPosts: true
        });
        const poster = remainingPeerIndices[0]!;
        // a member's top-up: an inbound JOIN no block has consumed yet
        await h.join.forceInboundJoinWait({
            participant: h.getPeer(poster).address,
            observePeerIndices: remainingPeerIndices
        });

        const result = await postWhenStoredProofGrown(h, poster, forkId);

        expect(result).to.equal(SizeTriggeredPost.PendingInbound);
    });

    it("two hops above half the upload cap, a dispute window on the fork -> disputed fork: nothing is sent", async function () {
        const h = TestSession.getHarness();
        const { forkId, remainingPeerIndices } = await stageKeptExitHop(h, {
            suppressRemainingPosts: true
        });
        const poster = remainingPeerIndices[0]!;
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
