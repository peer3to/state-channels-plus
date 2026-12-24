import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { assertOwnJoinAndExitInOneSync } from "@test/fixtures/OwnMembershipSyncStaging";
import { failSyncThatRecoversPostedBlock } from "@test/fixtures/RecoveredPostStaging";
import {
    assertAnchorAdoptedDuringSyncSurvivesMerge,
    assertEquivocationAcceptedBeforeMergeAborts,
    assertInvalidBlockPastBoundRejectsWholeProof,
    assertLatePostStopsPendingJoinerSync,
    assertProofStartAboveHeldBlockDropsIt,
    assertProvableConflictBeforeMergeDisputed,
    assertRejectedTailPublishesNoEvents,
    assertSnapshotAheadDuringSyncAborts,
    assertSnapshotPostedDuringSyncFollowedByIt,
    assertSyncedBlocksPublishEventsOnceInOrder,
    assertUnprovableConflictBeforeMergeAbstains,
    syncTailBeforeOwnTurn,
    syncTailWithLatePost
} from "@test/fixtures/SyncMergeStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// A sync judges its proof on a detached copy; only its one merge changes the
// canonical view, checked against what that view became meanwhile.
describe("Unit: sync merge", function () {
    describe("a canonical view that moved during the dry run", function () {
        it("a live block of the same author at a synced height, accepted while the verified sync waits for its merge → the accepted block stays, the author's double signing aborts the spectator, no verdict on the responder", async function () {
            await assertEquivocationAcceptedBeforeMergeAborts(
                TestSession.getHarness()
            );
        });

        it("a participant accepts a live block of the same author at a synced height while its verified sync waits for its merge → the accepted block stays, the conflicting-histories proof is stored and disputed with, no verdict on the responder", async function () {
            await assertProvableConflictBeforeMergeDisputed(
                TestSession.getHarness()
            );
        });

        it("a retained block at a synced height that shares no signer with the synced history → the sync takes nothing and abstains, the retained block stays, the spectator keeps spectating", async function () {
            await assertUnprovableConflictBeforeMergeAbstains(
                TestSession.getHarness()
            );
        });
    });

    describe("a held block the served proof skips", function () {
        it("a spectator holds another unfinalized block 1 and the served proof starts at final block 2 → the sync installs block 2 and drops the held block: no conflict, no abort, nobody blacklisted", async function () {
            await assertProofStartAboveHeldBlockDropsIt(
                TestSession.getHarness()
            );
        });
    });

    describe("a synced block posted after its author's deadline", function () {
        it("a participant's next block → the sync abstains and takes, signs and relays nothing; its author's timeout is forced at once, the responder is not blacklisted", async function () {
            expect(
                await syncTailWithLatePost(TestSession.getHarness())
            ).to.deep.equal({
                verdict: SyncVerdict.Abstained,
                isResponderBlacklisted: false,
                gainedBlocks: 0,
                signatures: 0,
                relayed: 0,
                hasForcedAuthorAtOnce: true
            });
        });

        it("a pending joiner's sync reaches it above a valid tail block → the sync abstains and keeps nothing, the joiner stays pending and signs nothing, the responder is not blacklisted", async function () {
            await assertLatePostStopsPendingJoinerSync(
                TestSession.getHarness()
            );
        });
    });

    describe("a snapshot posted during a sync", function () {
        it("its event arrives after the merge → the sync verified against the earlier snapshot succeeds and the proof starts at the new anchor; the late event changes nothing", async function () {
            await assertSnapshotPostedDuringSyncFollowedByIt(
                TestSession.getHarness()
            );
        });

        it("its event arrives before the merge and is ahead of the spectator's canonical tip → the spectator aborts, the sync merges nothing and gives no verdict", async function () {
            await assertSnapshotAheadDuringSyncAborts(TestSession.getHarness());
        });

        it("its event arrives before the merge and the spectator holds that block → the merge takes the tail and keeps the newer start", async function () {
            await assertAnchorAdoptedDuringSyncSurvivesMerge(
                TestSession.getHarness()
            );
        });
    });

    describe("own membership changes", function () {
        it("a pending joiner's join and its own exit within one sync → the join seats it and ends, the exit is committed, and once final the leave ends once on chain, with no dispute", async function () {
            await assertOwnJoinAndExitInOneSync(TestSession.getHarness());
        });
    });

    describe("the milestone bound", function () {
        it("an invalid tail block past the bound → the whole proof is rejected: neither its final point nor the valid blocks within the bound are kept", async function () {
            await assertInvalidBlockPastBoundRejectsWholeProof(
                TestSession.getHarness()
            );
        });
    });

    describe("contract events of synced blocks", function () {
        it("two synced blocks → nothing before the merge, then each block's events once in block order, then one turn notice; a later live copy of the tip publishes nothing", async function () {
            await assertSyncedBlocksPublishEventsOnceInOrder(
                TestSession.getHarness()
            );
        });

        it("a rejected proof whose first tail block passed the dry run → no event is published", async function () {
            await assertRejectedTailPublishesNoEvents(TestSession.getHarness());
        });
    });

    describe("a posted block the dry run recovers", function () {
        it("the sync is rejected for a later block → nothing of the proof is taken, and the canonical pipeline applies the posted block once, also when its event arrives later", async function () {
            expect(
                await failSyncThatRecoversPostedBlock(TestSession.getHarness())
            ).to.deep.equal({ gainedBySync: 0, gained: 1, postedIntakes: 1 });
        });
    });

    describe("signing synced blocks", function () {
        it("a participant syncs two blocks posted on chain, the next writer after the second only → it signs the first, not the second, and relays both", async function () {
            expect(
                await syncTailBeforeOwnTurn(TestSession.getHarness(), true)
            ).to.deep.equal({
                relayed: [
                    { height: 1, isSignedBySelf: true },
                    { height: 2, isSignedBySelf: false }
                ],
                signatures: 1
            });
        });

        it("a participant syncs the same two blocks without a chain post → it signs and relays both", async function () {
            expect(
                await syncTailBeforeOwnTurn(TestSession.getHarness(), false)
            ).to.deep.equal({
                relayed: [
                    { height: 1, isSignedBySelf: true },
                    { height: 2, isSignedBySelf: true }
                ],
                signatures: 2
            });
        });
    });
});
