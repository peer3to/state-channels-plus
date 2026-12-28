import { Codec, hash, Type } from "@/utils";
import { readSlashingCalls } from "@test/fixtures/AcceptedOwnDisputeStaging";
import {
    runRefusedKillAndDispute,
    stageKillWithoutProvableProof,
    stageRefusedKillAndDispute
} from "@test/fixtures/AtomicDisputeSubmissionStaging";
import { recordHostErrors } from "@test/fixtures/BotConnectionFixesStaging";
import {
    eventPipelineOutcome,
    stageReasonlessInitialDispute,
    stageSlowAuditorPastEvidencePeriod,
    stripDisputeReasons,
    waitUntilAuditsSettled
} from "@test/fixtures/DisputeAuditStaging";
import {
    committedDisputeLogs,
    latestProofBlock,
    stageSpamAfterOwnDispute
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    killSpamDispute,
    stageHeldAudit,
    stageHeldEvidence,
    waitForCommittedDisputeOf
} from "@test/fixtures/EvidenceComparisonStaging";
import {
    readPeerPenalty,
    stageKillWithoutItsSlashEvent
} from "@test/fixtures/KillWithoutSlashStaging";
import {
    recordLogs,
    resendEvidenceAfterPeriod
} from "@test/fixtures/RefusedSubmissionStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";

// a long evidence period keeps the staged kill and evidence deadlines apart
const EVIDENCE_TIME = 14;
const EVIDENCE_PERIOD_EXPIRED = "RaceConditionDisputeEvidencePeriodExpired";
const WINDOW_NOT_OPEN = "RaceConditionDisputeWindowNotOpen";

describe("Unit: evidence submission when the dispute window opens", function () {
    it("U127: the initial dispute names a state below the peer's view -> the first audit finds more evidence and the peer's own dispute lands at once", async function () {
        const h = TestSession.getHarness();
        // peer 2 is away before block one: its view is the genesis
        await h.scenario.preDisputeSetupDisconnectedPeer();
        for (const peer of h.peers) {
            await h.rpcStub.suppressTimeoutCheck(peer.index);
            await h.rpcStub.holdReductionRace(peer.index);
        }
        const recorder = await h.rpcStub.recordEvidenceComparisons(0);
        await h.control(h.getPeer(2)).dispute.setForceExit(true).request();
        const initial = await h.tamper.postTamperedDispute(2, () => {}, {
            markMalicious: false
        });
        // the genesis claim: block zero alone
        expect(
            initial.dispute.input.stateProof.milestones.map(
                (milestone) => milestone.blockConfirmations.length
            )
        ).to.deep.equal([1]);
        expect(latestProofBlock(initial.dispute).height).to.equal(0);

        const own = await waitForCommittedDisputeOf(h, 1, h.getPeer(0).address);

        const audits = await recorder.audits();
        expect(audits[0]).to.include({ outcome: "resolved", answer: true });
        // the own dispute carries the peer's state above the initial genesis claim
        expect(latestProofBlock(own).height).to.be.greaterThan(0);
    });

    // each audited dispute is compared on its own
    it("U128: the initial dispute already represents the peer's state; a later lower-state dispute compared on its own shows the peer's higher view, and the peer submits its view once", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({ peerCount: 4, transitionCount: 2 });
        const forkId = h.activeForkId!;
        for (const peer of h.peers) {
            await h.rpcStub.suppressTimeoutCheck(peer.index);
            await h.rpcStub.holdReductionRace(peer.index);
        }
        const latest = await h
            .control(h.getPeer(0))
            .query.getLatestBlockInfo(forkId)
            .request();
        // the latest author writes again only after every other peer
        const lower = h.peers.find((peer) => peer.address === latest!.author)!;
        await h.network.blacklistAndDisconnectPeer(lower.index);
        const live = h.peers
            .map((peer) => peer.index)
            .filter((index) => index !== lower.index);
        await h.transition.advanceState({ count: 1, waitForPeers: live });
        const [initiatorIndex, auditorIndex] = live as [number, number];
        const recorder =
            await h.rpcStub.recordEvidenceComparisons(auditorIndex);
        const lowerRecorder = await h.rpcStub.recordEvidenceComparisons(
            lower.index
        );
        const submissions = await h.rpcStub.recordDisputeSubmissions(
            auditorIndex,
            { forward: true }
        );

        await h
            .control(h.getPeer(initiatorIndex))
            .dispute.setForceExit(true)
            .request();
        await h.tamper.postTamperedDispute(initiatorIndex, () => {}, {
            markMalicious: false
        });
        await waitUntilAuditsSettled(h, recorder, 1);
        expect((await recorder.audits())[0]).to.include({
            outcome: "resolved",
            answer: false
        });

        // the cut-off peer never saw the latest block: a lower state. An
        // exiting peer disputes by itself, so it first handles the initial one
        await waitUntilAuditsSettled(h, lowerRecorder, 1);
        await h.control(lower).dispute.setForceExit(true).request();
        await h.tamper.postTamperedDispute(lower.index, () => {}, {
            markMalicious: false
        });
        await waitUntilAuditsSettled(h, recorder, 2);

        const audits = await recorder.audits();
        expect(audits[1]).to.include({ outcome: "resolved", answer: true });
        expect(await recorder.comparisons()).to.have.length(2);
        await waitFor(
            async () =>
                (await submissions.submissions()).some(
                    (submission) => submission.waited
                ),
            h.event.protocolEventTimeoutMs()
        );
        const own = await submissions.submissions();
        expect(own).to.have.length(1);
        expect(
            Codec.decode(own[0].encodedDispute, Type.Dispute).input.disputer
        ).to.equal(h.getPeer(auditorIndex).address);
    });
});

describe("Unit: evidence that missed the evidence period", function () {
    it("the only standing dispute has a lower state, and the upload of the peer's higher view reaches the chain after the evidence period → the dispute is fatal", async function () {
        const h = TestSession.getHarness();
        const { forkId, uploads, evidenceEnd } = await stageHeldEvidence(h);
        const [auditor, other] = uploads;
        const errors = recordHostErrors(auditor.peer);
        try {
            await h.event.waitUntilTimestamp(evidenceEnd + 1);
            await auditor.recorder.release();

            const fatal = `dispute - our required dispute of fork ${forkId} cannot be submitted: the dispute window is not open and no missing on-chain slash explains it`;
            await waitFor(
                () => errors.errors.length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(errors.errors[0]).to.equal(fatal);
            expect(
                (await auditor.recorder.submissions()).map(
                    ({ revert }) => revert?.name
                )
            ).to.deep.equal([WINDOW_NOT_OPEN]);
            // the other peer's upload is just as late: it must not stay held
            await other.recorder.release();
            await TestSession.settleDetached({ expectedErrorIncludes: fatal });
        } finally {
            errors.remove();
        }
    });

    it("another participant's dispute with the same view landed in time → the late upload of that view ends quietly and is not sent again", async function () {
        const h = TestSession.getHarness();
        const { forkId, uploads, evidenceEnd } = await stageHeldEvidence(h);
        const [late, inTime] = uploads;
        const errors = recordHostErrors(late.peer);
        try {
            await inTime.recorder.release();
            // the late peer handles no dispute event while its upload is held
            await waitForCommittedDisputeOf(
                h,
                inTime.peer.index,
                inTime.peer.address
            );
            await h.event.waitUntilTimestamp(evidenceEnd + 1);
            await late.recorder.release();
            await h.rpcStub.waitUntilDisputeMutexIdle(late.peer.index);
            await TestSession.settleDetached();

            expect(errors.errors).to.deep.equal([]);
            expect(
                (await late.recorder.submissions()).map(
                    ({ revert }) => revert?.name
                )
            ).to.deep.equal([WINDOW_NOT_OPEN]);
            expect(
                await h.control(late.peer).query.didIDispute(forkId).request()
            ).to.equal(false);
        } finally {
            errors.remove();
        }
    });

    it("the audit of the only standing dispute, with a lower state, ends after the evidence period → fatal before any upload: the reduction would miss the auditor's higher view", async function () {
        const h = TestSession.getHarness();
        const staged = await stageHeldAudit(h);
        const { forkId, auditor, auditorUploads, otherUploads } = staged;
        const errors = recordHostErrors(auditor);
        try {
            await h.event.waitUntilTimestamp(staged.evidenceEnd + 1);
            const fatal = `dispute - our required dispute of fork ${forkId} cannot be submitted: the evidence period closed before our evidence was sent`;
            await expect(staged.startAudit()).to.be.rejectedWith(fatal);
            await waitFor(
                () => errors.errors.length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(errors.errors[0]).to.equal(fatal);
            expect(await auditorUploads.submissions()).to.deep.equal([]);
            // the other peer's upload is just as late: it must not stay held
            await otherUploads.release();
            await TestSession.settleDetached({
                expectedErrorIncludes: "our required dispute of fork"
            });
        } finally {
            errors.remove();
        }
    });

    it("the audit of the only standing dispute, with a lower state, ends after the evidence period while the auditor holds a stored fraud proof → no upload is sent: the fraud proof goes alone and slashes its offender, and the missed deadline is fatal", async function () {
        const h = TestSession.getHarness();
        const staged = await stageHeldAudit(h, { isFraudProofStored: true });
        const { forkId, auditor, auditorUploads, otherUploads, lower } = staged;
        const errors = recordHostErrors(auditor);
        try {
            await h.event.waitUntilTimestamp(staged.evidenceEnd + 1);
            const fatal = `dispute - our required dispute of fork ${forkId} cannot be submitted: the evidence period closed before our evidence was sent`;
            await expect(staged.startAudit()).to.be.rejectedWith(fatal);
            await waitFor(
                () => errors.errors.length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(errors.errors[0]).to.equal(fatal);
            expect(await readSlashingCalls(h)).to.deep.include({
                method: "applyFraudProofs",
                from: auditor.address,
                slashed: lower.address
            });
            const submissions = await auditorUploads.submissions();
            expect(
                submissions.filter(({ method, innerMethods }) =>
                    [method, ...innerMethods].some((name) =>
                        /^upload/.test(name)
                    )
                )
            ).to.deep.equal([]);
            // the other peer's upload is just as late: it must not stay held
            await otherUploads.release();
            await TestSession.settleDetached({
                expectedErrorIncludes: "our required dispute of fork"
            });
        } finally {
            errors.remove();
        }
    });

    it("the evidence upload of the only higher view is refused at submission, the auditor unable to pay its fee, and its resend runs after the evidence period → the resend uploads nothing and is fatal: the reduction would miss the auditor's higher view", async function () {
        const h = TestSession.getHarness();
        const staged = await stageHeldAudit(h);
        const { forkId, auditor, auditorUploads, otherUploads } = staged;
        const errors = recordHostErrors(auditor);
        try {
            const { audit, sent } = await resendEvidenceAfterPeriod(h, staged);

            const fatal = `dispute - our required dispute of fork ${forkId} cannot be submitted: the evidence period closed before our evidence was sent`;
            await expect(audit).to.be.rejectedWith(fatal);
            await waitFor(
                () => errors.errors.length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(errors.errors[0]).to.equal(fatal);
            expect(await auditorUploads.submissions()).to.have.length(sent);
            // the other peer's upload is just as late: it must not stay held
            await otherUploads.release();
            await TestSession.settleDetached({
                expectedErrorIncludes: "our required dispute of fork"
            });
        } finally {
            errors.remove();
        }
    });

    it("a force-join dispute that joins the waiting resend of a refused evidence upload of the only higher view, run after the evidence period → the resend uploads nothing and is fatal as for the evidence upload alone: not every joined attempt is a force join", async function () {
        const h = TestSession.getHarness();
        const staged = await stageHeldAudit(h);
        const { forkId, auditor, auditorUploads, otherUploads } = staged;
        const errors = recordHostErrors(auditor);
        try {
            const { audit, sent } = await resendEvidenceAfterPeriod(h, staged, {
                isForceJoinJoined: true
            });

            const fatal = `dispute - our required dispute of fork ${forkId} cannot be submitted: the evidence period closed before our evidence was sent`;
            await expect(audit).to.be.rejectedWith(fatal);
            await waitFor(
                () => errors.errors.length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(errors.errors[0]).to.equal(fatal);
            expect(await auditorUploads.submissions()).to.have.length(sent);
            // the other peer's upload is just as late: it must not stay held
            await otherUploads.release();
            await TestSession.settleDetached({
                expectedErrorIncludes: "our required dispute of fork"
            });
        } finally {
            errors.remove();
        }
    });

    it("the evidence upload of the only higher view, bundled with a stored fraud proof, is refused at submission, the auditor unable to pay its fee, and its resend runs after the evidence period → no upload is sent: the fraud proof goes alone and slashes its offender, and the missed deadline is fatal: the reduction would miss the auditor's higher view", async function () {
        const h = TestSession.getHarness();
        const staged = await stageHeldAudit(h, { isFraudProofStored: true });
        const { forkId, auditor, auditorUploads, otherUploads, lower } = staged;
        const errors = recordHostErrors(auditor);
        const carriesUpload = ({
            method,
            innerMethods
        }: {
            method: string;
            innerMethods: string[];
        }) => [method, ...innerMethods].some((name) => /^upload/.test(name));
        try {
            const { audit, sent } = await resendEvidenceAfterPeriod(h, staged);
            const refused = (await auditorUploads.submissions()).slice(0, sent);
            expect(
                refused.some(
                    (submission) =>
                        carriesUpload(submission) &&
                        submission.innerMethods.includes("applyFraudProofs")
                ),
                "premise - the refused upload carried the fraud proof"
            ).to.equal(true);

            const fatal = `dispute - our required dispute of fork ${forkId} cannot be submitted: the evidence period closed before our evidence was sent`;
            await expect(audit).to.be.rejectedWith(fatal);
            await waitFor(
                () => errors.errors.length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(errors.errors[0]).to.equal(fatal);
            expect(await readSlashingCalls(h)).to.deep.include({
                method: "applyFraudProofs",
                from: auditor.address,
                slashed: lower.address
            });
            const later = (await auditorUploads.submissions()).slice(sent);
            expect(later.filter(carriesUpload)).to.deep.equal([]);
            // the other peer's upload is just as late: it must not stay held
            await otherUploads.release();
            await TestSession.settleDetached({
                expectedErrorIncludes: "our required dispute of fork"
            });
        } finally {
            errors.remove();
        }
    });

    it("the audits end after the evidence period and another participant's dispute carried the same view in time → they end quietly and nothing is uploaded", async function () {
        const h = TestSession.getHarness();
        const staged = await stageHeldAudit(h);
        const { forkId, auditor, auditorUploads, other } = staged;
        const errors = recordHostErrors(auditor);
        try {
            await staged.otherUploads.release();
            await waitForCommittedDisputeOf(h, other.index, other.address);
            await h.event.waitUntilTimestamp(staged.evidenceEnd + 1);
            await staged.startAudit();
            await h.rpcStub.waitUntilDisputeMutexIdle(auditor.index);
            await TestSession.settleDetached();

            expect(errors.errors).to.deep.equal([]);
            expect(await auditorUploads.submissions()).to.deep.equal([]);
            expect(
                await h.control(auditor).query.didIDispute(forkId).request()
            ).to.equal(false);
        } finally {
            errors.remove();
        }
    });

    it("a leaving peer's first dispute carries the only higher view and reaches the chain after the evidence period of another peer's lower dispute → the dispute is fatal", async function () {
        const h = TestSession.getHarness();
        const { forkId, uploads, evidenceEnd } = await stageHeldEvidence(h, {
            isFirstLeaving: true
        });
        const [leaver, other] = uploads;
        const errors = recordHostErrors(leaver.peer);
        try {
            await h.event.waitUntilTimestamp(evidenceEnd + 1);
            await leaver.recorder.release();

            const fatal = `dispute - our required dispute of fork ${forkId} cannot be submitted: the evidence period closed before our evidence landed`;
            // the audit of the other peer's dispute can report first that the
            // same evidence was not sent in time
            await waitFor(
                () => errors.errors.includes(fatal),
                h.event.protocolEventTimeoutMs()
            );
            for (const error of errors.errors)
                expect(error).to.include(
                    `our required dispute of fork ${forkId} cannot be submitted: the evidence period closed before our evidence`
                );
            const [submission] = await leaver.recorder.submissions();
            expect(submission.revert?.name).to.equal(EVIDENCE_PERIOD_EXPIRED);
            // the other peer's upload is just as late: it must not stay held
            await other.recorder.release();
            await TestSession.settleDetached({
                expectedErrorIncludes: "our required dispute of fork"
            });
        } finally {
            errors.remove();
        }
    });

    it("a leaving peer's late first dispute, whose view another participant's dispute carried in time → it ends quietly although its self-removal is missing", async function () {
        const h = TestSession.getHarness();
        const { forkId, uploads, evidenceEnd } = await stageHeldEvidence(h, {
            isFirstLeaving: true
        });
        const [leaver, inTime] = uploads;
        const errors = recordHostErrors(leaver.peer);
        try {
            await inTime.recorder.release();
            await waitForCommittedDisputeOf(
                h,
                inTime.peer.index,
                inTime.peer.address
            );
            await h.event.waitUntilTimestamp(evidenceEnd + 1);
            await leaver.recorder.release();
            await h.rpcStub.waitUntilDisputeMutexIdle(leaver.peer.index);
            await TestSession.settleDetached();

            expect(errors.errors).to.deep.equal([]);
            const submissions = await leaver.recorder.submissions();
            expect(submissions.map(({ revert }) => revert?.name)).to.deep.equal(
                [EVIDENCE_PERIOD_EXPIRED]
            );
            expect(
                Codec.decode(submissions[0].encodedDispute, Type.Dispute).input
                    .selfRemoval
            ).to.equal(true);
            expect(
                await h.control(leaver.peer).query.didIDispute(forkId).request()
            ).to.equal(false);
        } finally {
            errors.remove();
        }
    });

    it("the latest block and the timeout of a refused dispute stand in two disputes → its view is missing next to either one alone and not next to both; another proof of the same timeout is no difference", async function () {
        const h = TestSession.getHarness();
        // peer 2 is away before block one: no later block becomes final
        await h.scenario.preDisputeSetupDisconnectedPeer();
        const { dispute } = await h.dispute.fetchConstructedDispute(0);
        const variant = (change: (copy: DisputeStruct) => void) => {
            const copy = Codec.decode(
                Codec.encode(dispute, Type.Dispute),
                Type.Dispute
            );
            change(copy);
            return Codec.encode(copy, Type.Dispute) as string;
        };
        const timeOut = (copy: DisputeStruct, minTimeStamp: number) => {
            copy.input.timeout.participant = h.getPeer(1).address;
            copy.input.timeout.blockHeight = 9;
            copy.input.timeout.minTimeStamp = minTimeStamp;
        };
        const lastRun = dispute.input.stateProof.milestones.at(-1)!;
        expect(
            lastRun.blockConfirmations.length,
            "premise - a block above the final block"
        ).to.be.greaterThan(1);

        const ours = variant((copy) => timeOut(copy, 100));
        const latestBlockOnly = variant(() => {});
        const timeoutOnly = variant((copy) => {
            copy.input.stateProof.milestones.at(-1)!.blockConfirmations.pop();
            timeOut(copy, 200);
        });
        const isMissing = (standing: string[]) =>
            h
                .control(h.getPeer(0))
                .dispute.isViewMissing(ours, standing)
                .request();

        expect(await isMissing([latestBlockOnly])).to.equal(true);
        expect(await isMissing([timeoutOnly])).to.equal(true);
        expect(await isMissing([latestBlockOnly, timeoutOnly])).to.equal(false);
    });
});

describe("Unit: kill then dispute", function () {
    it("U129: the initial dispute is invalid -> the auditor's kill and its own dispute go in one transaction, kill first, carrying the killed submitter's slash, and land without another valid dispute", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, waitUntilSettled } =
            await stageReasonlessInitialDispute(h, { hold: false });
        const forkId = h.activeForkId!;
        await waitUntilSettled();

        const recorded = await submissions.submissions();
        expect(recorded).to.have.length(1);
        const [submission] = recorded;
        expect(submission.method).to.equal("multicallIndependent");
        expect(submission.innerMethods[0]).to.equal("applyDisputeFraudProofs");
        expect(["uploadDispute", "uploadDisputeWithCalldata"]).to.include(
            submission.innerMethods.at(-1)
        );
        expect(submission.revert).to.equal(null);
        expect(submission.waited).to.equal(true);
        const replacement = Codec.decode(
            submission.encodedDispute,
            Type.Dispute
        );
        expect(replacement.input.disputer).to.equal(h.getPeer(0).address);
        expect(replacement.input.onChainSlashes).to.include(spammer.address);
        await h.assert.dispute.slashedOnChain(spammer.address);
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.include(hash(Codec.encode(replacement, Type.Dispute)));
    });

    it("a peer that already disputed audits an invalid dispute -> its kill goes out alone and lands", async function () {
        const h = TestSession.getHarness();
        const { kills } = await stageSpamAfterOwnDispute(h, {
            holdKill: false
        });
        await waitFor(
            async () =>
                (await kills.applies()).some(
                    (apply) => apply.waited || apply.error !== null
                ),
            h.event.protocolEventTimeoutMs()
        );
        const applies = await kills.applies();
        expect(applies).to.have.length(1);
        expect(applies[0].error).to.equal(null);
        expect(applies[0].waited).to.equal(true);
    });

    it("a peer learns of a kill but not of the slash made with it, live and through event catch-up → it neither blacklists nor disconnects the killed submitter and marks no slash; the slash event alone does", async function () {
        const h = TestSession.getHarness();
        const { spammer, live, caughtUp, control, catchUp } =
            await stageKillWithoutItsSlashEvent(h);

        await waitFor(
            async () =>
                h.event.getEventCallCount(live.index, "onDisputeKilled") > 0,
            h.event.protocolEventTimeoutMs()
        );
        expect(await readPeerPenalty(h, live, spammer)).to.deep.equal({
            isBlacklisted: false,
            isConnected: true,
            isMarkedSlashed: false
        });

        expect(
            h.event.getEventCallCount(caughtUp.index, "onDisputeKilled"),
            "premise - this peer missed the live event"
        ).to.equal(0);
        await catchUp();
        expect(
            h.event.getEventCallCount(caughtUp.index, "onDisputeKilled")
        ).to.equal(1);
        expect(await readPeerPenalty(h, caughtUp, spammer)).to.deep.equal({
            isBlacklisted: false,
            isConnected: true,
            isMarkedSlashed: false
        });

        // the peer that got the slash event penalizes the slashed address
        await waitFor(
            async () =>
                (await readPeerPenalty(h, control, spammer)).isMarkedSlashed,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            (await readPeerPenalty(h, control, spammer)).isBlacklisted
        ).to.equal(true);
    });

    it("U129: the replacement counts the killed submitter's slash -> before the bundle lands that slash is not on chain; the bundle lands the kill first and a fresh audit of the replacement passes", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, waitUntilSettled } =
            await stageReasonlessInitialDispute(h, { hold: true });
        await submissions.waitUntilHeld();
        const [held] = await submissions.submissions();
        expect(held.innerMethods[0]).to.equal("applyDisputeFraudProofs");
        const replacement = Codec.decode(held.encodedDispute, Type.Dispute);
        const auditingData = held.encodedAuditingData
            ? Codec.decode(held.encodedAuditingData, Type.DisputeAuditingData)
            : undefined;
        expect(replacement.input.onChainSlashes).to.include(spammer.address);

        // before the kill: the replacement's slash is not on chain
        expect(await h.query.onChainSlashedParticipants()).to.deep.equal([]);

        await submissions.release();
        await waitUntilSettled();
        const [landed] = await submissions.submissions();
        expect(landed.revert).to.equal(null);
        expect(landed.waited).to.equal(true);
        await h.assert.dispute.slashedOnChain(spammer.address);

        // after the kill in the same transaction: the slash is established
        const late = await h.dispute.auditDispute(3, replacement, auditingData);
        expect(late).to.include({ outcome: "returned", isValid: true });
        expect(late.storedProof).to.equal(undefined);
    });

    it("a slow auditor's kill and dispute come after another auditor's kill and replacement closed the evidence period → the chain takes the satisfied kill and refuses the upload as the lost evidence race: the marker rolls back, no kill goes alone, and its event pipeline stays alive", async function () {
        const h = TestSession.getHarness();
        const { forkId, slow, slowKills, slowSubmissions } =
            await stageSlowAuditorPastEvidencePeriod(h);

        await waitFor(
            async () =>
                (await slowSubmissions.submissions()).some(
                    (submission) => submission.revert !== null
                ),
            h.event.protocolEventTimeoutMs()
        );
        await h.rpcStub.waitUntilDisputeMutexIdle(slow.index);
        const submissions = await slowSubmissions.submissions();
        expect(submissions).to.have.length(1);
        expect(submissions[0].innerMethods[0]).to.equal(
            "applyDisputeFraudProofs"
        );
        expect(submissions[0].revert?.name).to.equal(EVIDENCE_PERIOD_EXPIRED);
        expect(await slowKills.applies()).to.deep.equal([]);
        // its dispute did not land, and its marker rolled back
        expect(
            (await committedDisputeLogs(h)).map((log) => log.disputer)
        ).to.not.include(slow.address);
        expect(
            await h.control(slow).query.didIDispute(forkId).request()
        ).to.equal(false);
        // every dispute event the slow auditor handled settled without a
        // pipeline failure, and it was not aborted
        expect(await eventPipelineOutcome(h, slow.index)).to.deep.equal({
            failedBlocks: 0,
            isDisposed: false
        });
    });

    it("a kill lands while a slow auditor's kill and dispute is in flight → its upload is refused as the lost evidence race, the replacement it queued is not sent once the evidence period closed, and neither stops the node", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            timeConfig: { evidenceTime: EVIDENCE_TIME }
        });
        const forkId = h.activeForkId!;
        for (const peer of h.peers) {
            await h.rpcStub.suppressTimeoutCheck(peer.index);
            await h.rpcStub.holdReductionRace(peer.index);
        }
        const spammer = h.getPeer(1);
        const slow = h.getPeer(2);
        for (const index of [1, 3]) await h.rpcStub.suppressDisputeKill(index);
        const killer = await h.rpcStub.suppressDisputeKill(0);
        const slowSubmissions = await h.rpcStub.recordDisputeSubmissions(
            slow.index,
            { forward: true }
        );
        const slowConstruction =
            await h.rpcStub.holdConstructDisputeAtStateProof(
                slow.index,
                forkId
            );

        await h.tamper.postTamperedDispute(spammer.index, stripDisputeReasons);
        await killer.waitUntilSkipped();
        // the slow auditor found the dispute invalid and builds its own
        await slowConstruction.waitUntilParked();
        const created = Number(
            await h.channelManager.getDisputeWindowCreationTimestamp(
                h.channelId,
                forkId
            )
        );

        // the kill lands alone and empties the window: the slow auditor
        // queues a replacement behind its own kill and dispute
        await killer.restore();
        await killSpamDispute(h, 0, spammer.address, forkId);
        await h.rpcStub.waitUntilDisputeMutexContended(slow.index);
        // another auditor's replacement lands
        await waitFor(
            async () =>
                (
                    await h.channelManager.getWindowCommitments(
                        h.channelId,
                        forkId
                    )
                ).length > 0,
            h.event.protocolEventTimeoutMs()
        );

        // the evidence period is over
        await h.event.waitUntilTimestamp(created + EVIDENCE_TIME + 1);
        const logs = await recordLogs(h, slow, ["disputeManager"]);
        await slowConstruction.resume();
        await h.rpcStub.waitUntilDisputeMutexIdle(slow.index);

        // the in-flight kill and dispute was sent with the kill and refused;
        // the queued replacement sees the closed period and is not sent
        await waitFor(
            async () =>
                (await logs.count(
                    "no dispute: the evidence period closed before our evidence was sent"
                )) >= 1,
            h.event.protocolEventTimeoutMs()
        );
        await logs.restore();
        const submissions = await slowSubmissions.submissions();
        expect(
            submissions.map((submission) =>
                submission.innerMethods.includes("applyDisputeFraudProofs")
            )
        ).to.deep.equal([true]);
        expect(
            submissions.map((submission) => submission.revert?.name)
        ).to.deep.equal([EVIDENCE_PERIOD_EXPIRED]);
        expect(
            await h.execOnHost(
                slow,
                (sm, args) => sm.storage.disputes.didIDispute(args.forkId),
                { forkId }
            )
        ).to.equal(false);
        expect(await eventPipelineOutcome(h, slow.index)).to.deep.equal({
            failedBlocks: 0,
            isDisposed: false
        });
    });

    it("the chain refuses the upload of a kill-and-dispute bundle with a custom error no dispute handler takes (ErrorDisputerNotMsgSender) → dispute() rejects fatally with our proof still frozen; the kill of the bundle landed and none goes alone", async function () {
        const h = TestSession.getHarness();
        const staged = await stageRefusedKillAndDispute(
            h,
            "unhandledCustomError"
        );
        const { spammer } = staged;

        const {
            rejected,
            disputed,
            recorded,
            applies,
            slashed,
            commitments,
            isKilled
        } = await runRefusedKillAndDispute(h, staged);

        expect(rejected).to.include("ErrorDisputerNotMsgSender");
        expect(disputed).to.equal(true);
        expect(recorded).to.have.length(1);
        expect(recorded[0].innerMethods[0]).to.equal("applyDisputeFraudProofs");
        expect(recorded[0].revert?.name).to.equal("ErrorDisputerNotMsgSender");
        // the kill landed, the upload did not
        expect(slashed).to.include(spammer.address);
        expect(isKilled).to.deep.equal([true]);
        expect(commitments).to.not.include(hash(recorded[0].encodedDispute));
        expect(applies).to.deep.equal([]);
        await TestSession.settleDetached({
            expectedErrorIncludes: "ErrorDisputerNotMsgSender"
        });
    });

    it("the upload of a kill-and-dispute bundle reverts without revert data → the chain cannot tell it from a lack of gas and reverts the whole bundle: dispute() rejects fatally, nothing of the bundle landed and no kill goes alone", async function () {
        const h = TestSession.getHarness();
        const staged = await stageRefusedKillAndDispute(h, "emptyRevert");
        const { spammer } = staged;

        const {
            rejected,
            disputed,
            recorded,
            applies,
            slashed,
            commitments,
            isKilled
        } = await runRefusedKillAndDispute(h, staged);

        expect(rejected).to.not.equal("");
        expect(disputed).to.equal(true);
        expect(recorded).to.have.length(1);
        expect(recorded[0]).to.include({ waited: false, revert: null });
        expect(slashed).to.not.include(spammer.address);
        expect(isKilled).to.deep.equal([false]);
        expect(commitments).to.not.include(hash(recorded[0].encodedDispute));
        expect(applies).to.deep.equal([]);
        await TestSession.settleDetached({ expectedErrorIncludes: rejected });
    });

    it("the upload of a kill-and-dispute bundle reverts with a reason string (Error(string)), which no dispute handler takes → dispute() rejects fatally with our proof still frozen; the kill of the bundle landed and none goes alone", async function () {
        const h = TestSession.getHarness();
        const staged = await stageRefusedKillAndDispute(
            h,
            "reasonStringRevert"
        );
        const { spammer } = staged;

        const {
            rejected,
            disputed,
            recorded,
            applies,
            slashed,
            commitments,
            isKilled
        } = await runRefusedKillAndDispute(h, staged);

        const reason = "Only self (facet) can call this (diamond) function";
        expect(rejected).to.equal(`Error (args: ${reason})`);
        expect(disputed).to.equal(true);
        expect(recorded).to.have.length(1);
        expect(recorded[0].innerMethods[0]).to.equal("applyDisputeFraudProofs");
        expect(recorded[0].revert).to.deep.equal({
            name: "Error",
            args: [reason]
        });
        // the kill landed, the upload did not
        expect(slashed).to.include(spammer.address);
        expect(isKilled).to.deep.equal([true]);
        expect(commitments).to.not.include(hash(recorded[0].encodedDispute));
        expect(applies).to.deep.equal([]);
        await TestSession.settleDetached({ expectedErrorIncludes: rejected });
    });

    it("an auditor that keeps no provable proof of the fork kills an invalid dispute inside the evidence period → its own dispute is required and cannot be built: dispute() rejects fatally, nothing is uploaded and the kill does not go alone", async function () {
        const h = TestSession.getHarness();
        const staged = await stageKillWithoutProvableProof(h);
        const { forkId, spammer } = staged;

        const { rejected, recorded, applies, slashed, commitments, isKilled } =
            await runRefusedKillAndDispute(h, staged);

        const fatal = `dispute - our required dispute of fork ${forkId} cannot be submitted: no provable proof of this fork is kept, or this view is behind the chain's anchor`;
        expect(rejected).to.equal(fatal);
        expect(recorded).to.deep.equal([]);
        expect(applies).to.deep.equal([]);
        // the spam stays as it was: not killed, its submitter not slashed
        expect(slashed).to.not.include(spammer.address);
        expect(commitments).to.have.length(1);
        expect(isKilled).to.deep.equal([false]);
        await TestSession.settleDetached({ expectedErrorIncludes: fatal });
    });
});
