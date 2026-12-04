import { Status } from "@/types";
import {
    onChainSnapshot,
    stageKeptExitHop
} from "@test/fixtures/SizeTriggeredSnapshotStaging";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("E2E: size-triggered snapshot post", function () {
    it("a leaver whose own exit post never lands, then a final point above its exit -> the remaining members' stored proof passes the bound, their size-triggered posts land its final point, every remaining peer re-roots on it and the exit lands", async function () {
        const h = TestSession.getHarness();
        const { forkId, leaverIndex, remainingPeerIndices } =
            await stageKeptExitHop(h, { suppressRemainingPosts: false });

        await h.event.waitForEventCounts(
            "onStateSnapshotUpdated",
            remainingPeerIndices.map((peerId) => ({
                peerId,
                expectedCount: 1
            })),
            undefined,
            { mode: "atLeast" }
        );
        await h.event.waitUntilPeerStatus(leaverIndex, Status.SYNCED);

        const posted = await onChainSnapshot(h);
        expect(posted.forkId).to.equal(forkId);
        expect(posted.participants).to.not.include(
            h.getPeer(leaverIndex).address
        );
        for (const peerIndex of remainingPeerIndices) {
            const view = await storedProofView(h, peerIndex, forkId);
            expect(view!.anchor.hash, `peer ${peerIndex}`).to.equal(
                posted.hash
            );
            expect(view!.hopHeights.length, `peer ${peerIndex}`).to.be.at.most(
                1
            );
        }
    });
});
