import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status } from "@/types";
import {
    compactedBlockVerdict,
    finalHistoryBlockVerdict,
    owedBlockVerdict,
    preJoinBlockVerdict
} from "@test/fixtures/OwedBlockSourceStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// A peer that sends a block we do not know owes a proof of the latest fork at
// that block's height or above. A proof that does not verify or ends below
// that height, and a relay of a block whose participants exclude the sender,
// blacklist the sender. A spectator requester aborts only when the sender is
// a participant or pending participant: an outsider can never make it abort.
describe("E2E: owed-block source verdicts", function () {
    it("a spectator asks an outsider for a block it sent that the spectator missed; its valid proof carries the block above the final point, still to be processed, and leaves the outsider no participant at it → the outsider is blacklisted with no strike and the spectator stays SYNCED", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "spectator",
            "outsiderValidProof"
        );
        expect(
            verdict.wasAnnouncedBlockHeld,
            "premise - the spectator did not hold the block"
        ).to.equal(false);
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Verified]);
        expect(
            verdict.isAnnouncedBlockHeld,
            "the proof carried the block"
        ).to.equal(true);
        expect(
            verdict.announcedBlockHeight,
            "premise - the block is above the spectator's final point"
        ).to.be.greaterThan(verdict.requesterFinalHeight);
        // the proof itself is valid
        expect(verdict.rejections).to.deep.equal([]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.SYNCED);
    });

    it("an outsider re-sends a SYNCED spectator a block the spectator holds → no sync: the outsider is neither asked nor blacklisted, no strike, and the spectator stays SYNCED", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "spectator",
            "outsiderHeldBlock"
        );
        expect(
            verdict.wasAnnouncedBlockHeld,
            "premise - the spectator holds the block"
        ).to.equal(true);
        expect(verdict.syncVerdicts).to.deep.equal([]);
        expect(verdict.completedSyncs).to.equal(0);
        expect(verdict.syncRequests).to.equal(0);
        expect(verdict.rejections).to.deep.equal([]);
        expect(verdict.isBlacklisted).to.equal(false);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.SYNCED);
    });

    it("a spectator asks an outsider for an unknown block it authored at the spectator's tip height; its valid proof meets the height and holds another block there, and the block, still to be processed, leaves the outsider no participant at it → the outsider is blacklisted with no strike, the block is not taken and the spectator stays SYNCED", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "spectator",
            "outsiderUnknownBlock"
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Verified]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAnnouncedBlockHeld).to.equal(false);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.SYNCED);
    });

    it("a spectator asks an outsider for a block it sent that the spectator missed; its valid proof ends below the block's height → rejected as below the request: the outsider is blacklisted with no strike and the spectator stays SYNCED", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "spectator",
            "outsiderStaleProof"
        );
        expect(
            verdict.wasAnnouncedBlockHeld,
            "premise - the spectator did not hold the block"
        ).to.equal(false);
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Rejected]);
        expect(verdict.rejections).to.deep.equal([
            "proved height is below request"
        ]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.SYNCED);
    });

    it("a spectator's queue timeout asks a participant for its block that the participant's later finality compacted away; its newer proof meets the height → the obsolete block is dropped, the participant gets no strike or blacklist and the spectator stays SYNCED", async function () {
        const verdict = await compactedBlockVerdict(TestSession.getHarness());
        expect(
            verdict.isCompactedAtSource,
            "premise - the source's proof no longer holds the block"
        ).to.equal(true);
        expect(verdict.isQueued, "premise - the block was queued").to.equal(
            true
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Verified]);
        expect(verdict.nextHeight, "the sync met the height").to.be.greaterThan(
            verdict.blockHeight
        );
        expect(verdict.isBlockHeld).to.equal(false);
        expect(verdict.isStillQueued).to.equal(false);
        expect(verdict.isBlacklisted).to.equal(false);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.SYNCED);
    });

    it("a spectator's queue timeout asks a participant for its queued block; the participant's proof carries it as an intermediate block of a final run whose adjacent snapshots the requester does not hold → the proof covers it as final history: no blacklist, no strike, no abort, SYNCED", async function () {
        const verdict = await finalHistoryBlockVerdict(
            TestSession.getHarness(),
            "intermediateRunBlock"
        );
        expect(verdict.isQueued, "premise - the block was queued").to.equal(
            true
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Verified]);
        expect(
            verdict.isBlockHeld,
            "premise - the proof carried the block"
        ).to.equal(true);
        expect(
            verdict.finalHeight,
            "premise - the block is at or below the final point"
        ).to.be.at.least(verdict.blockHeight);
        expect(
            verdict.hasPreviousSnapshot,
            "premise - the snapshot before the block is not held"
        ).to.equal(false);
        expect(
            verdict.hasResultingSnapshot,
            "premise - the block's own snapshot is not held"
        ).to.equal(false);
        expect(verdict.provenSources).to.equal(1);
        expect(verdict.isBlacklisted).to.equal(false);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.SYNCED);
    });

    it("a spectator's queue timeout asks a leaver for its queued exit block; the leaver's proof carries it as final history and the requester does not hold the snapshot before it → the proof covers it as final history: no blacklist, no strike, no abort, SYNCED", async function () {
        const verdict = await finalHistoryBlockVerdict(
            TestSession.getHarness(),
            "exitBlock"
        );
        expect(verdict.isQueued, "premise - the block was queued").to.equal(
            true
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Verified]);
        expect(
            verdict.isBlockHeld,
            "premise - the proof carried the exit block"
        ).to.equal(true);
        expect(
            verdict.finalHeight,
            "premise - the exit block is at or below the final point"
        ).to.be.at.least(verdict.blockHeight);
        expect(
            verdict.hasPreviousSnapshot,
            "premise - the snapshot before the exit block is not held"
        ).to.equal(false);
        expect(verdict.provenSources).to.equal(1);
        expect(verdict.isBlacklisted).to.equal(false);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.SYNCED);
    });

    it("a spectator's queue timeout asks a pending joiner for the block it sent from before its join; its valid proof carries the block above the final point, still to be processed, but the joiner is no participant at it → the joiner is blacklisted with no strike and the spectator aborts", async function () {
        const verdict = await preJoinBlockVerdict(TestSession.getHarness());
        expect(
            verdict.joinerStatus,
            "premise - the joiner is pending"
        ).to.equal(Status.PENDING_PARTICIPANT);
        expect(verdict.isQueued, "premise - the block was queued").to.equal(
            true
        );
        expect(
            verdict.isBlockHeld,
            "premise - the joiner's proof carries the block"
        ).to.equal(true);
        expect(
            verdict.blockHeight,
            "premise - the block is above the spectator's final point"
        ).to.be.greaterThan(verdict.requesterFinalHeight);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(true);
    });

    it("a spectator asks an outsider for a block it sent that the spectator missed; its proof does not decode → rejected as undecodable: the outsider is blacklisted with no strike and the spectator stays SYNCED", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "spectator",
            "outsiderInvalidProof"
        );
        expect(
            verdict.wasAnnouncedBlockHeld,
            "premise - the spectator did not hold the block"
        ).to.equal(false);
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Rejected]);
        expect(verdict.rejections).to.deep.equal(["payload undecodable"]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.SYNCED);
    });

    it("a spectator's queue timeout asks a participant for its queued block; its proof does not verify → the participant is blacklisted with no strike and the spectator aborts", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "spectator",
            "memberInvalidProof"
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Rejected]);
        expect(verdict.rejections).to.deep.equal(["payload undecodable"]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(true);
    });

    it("a participant asks an outsider for an unknown block it authored at the participant's tip height; its valid proof meets the height, and the block, still to be processed, leaves the outsider no participant at it → the outsider is blacklisted with no strike, the participant stays PARTICIPATING", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "participant",
            "outsiderUnknownBlock"
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Verified]);
        expect(verdict.isAnnouncedBlockHeld).to.equal(false);
        // the proof itself is valid
        expect(verdict.rejections).to.deep.equal([]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.PARTICIPATING);
    });

    it("a participant asks an outsider for an unknown block it authored; the outsider answers with more milestone snapshots than milestones → rejected: the outsider is blacklisted with no strike, the participant keeps running and stays PARTICIPATING", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "participant",
            "outsiderExcessSnapshots"
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Rejected]);
        expect(verdict.rejections).to.have.length(1);
        expect(verdict.rejections[0]).to.match(
            /^\d+ milestone snapshots for \d+ milestones$/
        );
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.PARTICIPATING);
    });

    it("a participant asks an outsider for an unknown block it authored; the outsider answers with 524,289 bytes that are no sync payload → rejected for the size, before decoding: the outsider is blacklisted with no strike, the participant keeps running and stays PARTICIPATING", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "participant",
            "outsiderOversizedAnswer"
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Rejected]);
        expect(verdict.rejections).to.deep.equal([
            "the answer is 524289 bytes, above 524288"
        ]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.PARTICIPATING);
    });

    it("a participant asks an outsider for an unknown block it authored; the outsider's answer, within the size limit, names the same bytes so often that it describes 4 million messages → rejected as undecodable: the outsider is blacklisted with no strike, the participant keeps running and stays PARTICIPATING", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "participant",
            "outsiderReusedBytes"
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Rejected]);
        expect(verdict.rejections).to.deep.equal(["payload undecodable"]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.PARTICIPATING);
    });

    it("a participant asks an outsider for an unknown block it authored; the outsider's answer, within the size limit, claims 8 million messages it does not hold → rejected as undecodable: the outsider is blacklisted with no strike, the participant keeps running and stays PARTICIPATING", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "participant",
            "outsiderClaimedMessages"
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Rejected]);
        expect(verdict.rejections).to.deep.equal(["payload undecodable"]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.PARTICIPATING);
    });

    it("a participant's queue timeout asks the other participant for its queued block; its proof does not verify → that participant is blacklisted with no strike, the requester stays PARTICIPATING", async function () {
        const verdict = await owedBlockVerdict(
            TestSession.getHarness(),
            "participant",
            "memberInvalidProof"
        );
        expect(verdict.syncVerdicts).to.deep.equal([SyncVerdict.Rejected]);
        expect(verdict.isBlacklisted).to.equal(true);
        expect(verdict.strikes).to.equal(0);
        expect(verdict.isAborted).to.equal(false);
        expect(verdict.status).to.equal(Status.PARTICIPATING);
    });
});
