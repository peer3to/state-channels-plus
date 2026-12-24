import { stageWindowCommitmentsDispute } from "@test/fixtures/DisputeAuditStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// The dispute update hook reads the window's commitments from the chain. The
// observed peer is an honest auditor of an invalid block; its local-diamond
// and chain reads are recorded, and every read still reaches the real contracts.
describe("Unit: dispute update hook window commitments", function () {
    it("a committed dispute's update notification follows a chain read of the window's commitments, and no local diamond read", async function () {
        const h = TestSession.getHarness();
        const { observed, observation, commits } =
            await stageWindowCommitmentsDispute(h);

        expect(observation.local.reads).to.equal(0);
        expect(observation.chain.reads).to.be.greaterThan(0);
        expect(observation.chain.failures).to.deep.equal([]);
        // each committed dispute notified the app once
        expect(commits).to.be.greaterThan(0);
        expect(
            h.event.getEventCallCount(observed.index, "onDisputeUpdate")
        ).to.equal(commits);
    });
});
