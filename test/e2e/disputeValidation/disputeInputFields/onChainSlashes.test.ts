import { DisputeFraudProofType } from "@/types/sol-enums";
import { randomAddress } from "@test/factory";
import { expectUploadRefusedForSlashes } from "@test/fixtures/UnslashedClaimStaging";
import { MathTestSession as TestSession } from "@test/harness";

describe("E2E: dispute validation / disputeInputFields / onChainSlashes", function () {
    it("dispute.input.onChainSlashes includes address not slashed on-chain → upload refused with RaceConditionOnChainSlashes, nothing committed, nobody slashed", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup();

        await expectUploadRefusedForSlashes(h, [h.getPeer(0).address]);
    });

    it("dispute.input.onChainSlashes contains address not in latestStateSnapshot participants → InvalidDisputeReason", async function () {
        const h = TestSession.getHarness();

        await h.lifecycle.start(4, 2, {
            timeConfig: { evidenceTime: 8 }
        });

        // peer 1 misbehaves and gets slashed. After fork resolution, peer 1's
        // address is in the on-chain onChainSlashes registry, but NOT in
        // the new snapshot's participants.
        const slashedAddress = h.getPeer(1).address;
        const forkBeforeResolution = h.activeForkId!;
        await h.scenario.disputeAndResolve({
            maliciousPeerIndex: 1
        });
        await h.assert.snapshot.localSnapshotsChangedWait({
            previousForkId: forkBeforeResolution
        });

        await h.transition.advanceState({
            waitForPeers: [0, 2, 3]
        });
        h.event.resetEventSpies();
        h.contextApi.captureOriginalFork();

        await h.tamper.stubConstructDispute(
            3,
            async (dispute, sm, args) => {
                dispute.input.timeout.participant =
                    sm.p2pManager.localRpc.dispute.zeroAddress;
                dispute.input.selfRemoval = false;
                dispute.input.requireExistingDisputeWindow = false;
                dispute.input.onChainSlashes = [args.slashedAddress as string];
                // the committed list drops peer 1 from the historic set -> final, no auditing data owed
                dispute.postedAuditingData = false;
            },
            { args: { slashedAddress } }
        );

        await h.byzantine.submitInvalidStateTransitionBlock(2);

        await h.assert.dispute.initiatedAndCommitedWait({
            peersIndices: [3],
            initiatedWithAuditingData: false
        });

        await h.event.waitForPeers("onDisputeKilled", [0], 1, {
            mode: "atLeast"
        });
        await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
            disputeFraudProofType: DisputeFraudProofType.InvalidDisputeReason
        });
        await h.dispute.resolveDisputeWait({
            forkId: h.context.originalForkId!
        });
    });

    it("dispute.input.onChainSlashes has more distinct addresses than the channel has participants → upload refused with RaceConditionOnChainSlashes, nothing committed, nobody slashed", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({ peerCount: 4 });

        await expectUploadRefusedForSlashes(
            h,
            Array.from({ length: 8 }, randomAddress)
        );
    });
});
