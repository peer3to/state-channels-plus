import { DisputeFraudProofType } from "@/types/sol-enums";
import {
    captureEarlierView,
    stubEarlierViewDispute
} from "@test/fixtures/EarlierViewStaging";
import { MathTestSession as TestSession } from "@test/harness";

describe("E2E: dispute validation / notLatestState", function () {
    it("dispute.input.stateProof truncated below disputer's last signed block → DisputeNotLatestState", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup();
        const forkId = h.activeForkId!;

        // peer 0's view at block 2, captured before finality moves past it
        const earlierView = await captureEarlierView(h, 0, 2);

        await h.transition.advanceState({ count: 3 });
        //  now it is peer 2's turn, the tip is block 5 (blocks 1..5)

        // peer 0's dispute claims that earlier view: latest at block 2,
        // while peer 0 has signed block 5
        await stubEarlierViewDispute(h, 0, earlierView);

        //  peer 1 submits a double sign block
        await h.byzantine.submitDoubleSignBlock(1);

        await h.assert.dispute.initiatedAndCommitedWait({
            peersIndices: [0],
            initiatedWithAuditingData: false
        });

        await h.event.waitForPeers("onDisputeKilled", [0], 1, {
            mode: "atLeast"
        });
        await h.assert.storage.honestPeersStoredDisputeFraudProof({
            disputeFraudProofType: DisputeFraudProofType.DisputeNotLatestState,
            atLeastOneHonestPeer: true
        });
        // The malformed dispute is dead, but the replacement-dispute race does
        // not guarantee which valid counter-dispute supplies the reduced fork.
        await h.dispute.resolveDisputeWait({
            forkId,
            assertMaliciousRemoved: false
        });
    });
});
