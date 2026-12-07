import { Status } from "@/types";
import { readTrackedJoin } from "@test/fixtures/ForceJoinCountingStaging";
import { joinDeadlineIn } from "@test/fixtures/PinnedPendingSetExitStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

describe("E2E: Join with a lost inbound event", function () {
    it("a joiner whose JOIN inbound event is dropped observes its join after the authorization deadline, through the chain membership sync", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        const { peer: joiner } = await h.join.addSpectatorAuthoring({
            authoringPeerIndices: [0, 1],
            minimumBlocks: 2,
            maximumBlocks: 20,
            statusTimeoutMessage: "Joiner did not reach SYNCED"
        });
        await h.assert.sync.peersInSyncWait();
        // the writers omit the JOIN, so the joiner stays pending
        const restoreInboundInclusion0 =
            await h.byzantine.stubPendingInboundInclusion(0);
        const restoreInboundInclusion1 =
            await h.byzantine.stubPendingInboundInclusion(1);
        // the joiner never receives the event that shows it its JOIN
        const dropped = await h.rpcStub.dropInboundMessageLogs(joiner.index);
        try {
            await h.join.joinChannelWait({
                joiner,
                jcOverrides: { deadlineTimestamp: await joinDeadlineIn(10) }
            });
            await dropped.waitUntilDropped();
            expect(
                await h
                    .control(h.getPeer(joiner.index))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PENDING_PARTICIPANT);
            // observed: the force-join bounds start counting
            await waitFor(
                async () =>
                    (await readTrackedJoin(h, h.getPeer(joiner.index)))
                        ?.countingStartsAt !== undefined
            );
        } finally {
            await dropped.release();
            await restoreInboundInclusion0();
            await restoreInboundInclusion1();
        }
    });
});
