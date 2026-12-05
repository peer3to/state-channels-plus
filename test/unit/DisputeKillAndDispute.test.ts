import { Codec, hash, Type } from "@/utils";
import { withGasHeadroom } from "@/utils/gas";
import {
    eventPipelineOutcome,
    expectFirstDetachedRefusal,
    expectOwnUploadLanded,
    expectSlowAuditorLostRaceNoOp,
    stageReasonlessInitialDispute,
    stageRefusedKillAndDispute,
    stageSplitKillAndDispute,
    stageSlowAuditorPastEvidencePeriod,
    stripDisputeReasons,
    waitUntilAuditsSettled
} from "@test/fixtures/DisputeAuditStaging";
import {
    commitmentOf,
    committedDisputeLogs,
    killedDisputeLogs,
    stageSpamAfterOwnDispute
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    killAndDisputeStoredDispute,
    killSpamDispute,
    waitForCommittedDisputeOf
} from "@test/fixtures/EvidenceComparisonStaging";
import { readChainSlashes } from "@test/fixtures/FraudProofDeliveryStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

// a long evidence period keeps the staged kill and evidence deadlines apart
const EVIDENCE_TIME = 14;

describe("Unit: evidence submission when the dispute window opens", function () {
    it("U127: the initial dispute names a state below the peer's view -> the first audit finds more evidence and the peer's own dispute lands at once", async function () {
        const h = TestSession.getHarness();
        // peer 2 is away before block 0: its view is the genesis
        await h.scenario.preDisputeSetupDisconnectedPeer();
        for (const peer of h.peers) {
            await h.rpcStub.suppressTimeoutCheck(peer.index);
            await h.rpcStub.holdReductionRace(peer.index);
        }
        const recorder = await h.rpcStub.recordEvidenceComparisons(0);
        const stateProofBuilds = await h.rpcStub.countStateProofBuilds(0);
        await h.control(h.getPeer(2)).dispute.setForceExit(true).request();
        const initial = await h.tamper.postTamperedDispute(2, () => {}, {
            markMalicious: false
        });
        expect(initial.dispute.input.stateProof.milestones).to.have.length(0);

        const own = await waitForCommittedDisputeOf(h, 1, h.getPeer(0).address);

        const audits = await recorder.audits();
        expect(audits[0]).to.include({ outcome: "resolved", answer: true });
        // the own dispute carries the peer's state above the initial genesis claim
        expect(own.input.stateProof.milestones.length).to.be.greaterThan(0);
        // the proof built during the audit served the comparison and the upload
        expect(await stateProofBuilds.count()).to.equal(1);
    });

    it("U128: the initial dispute already represents the peer's state; a later lower-state dispute is still audited, and the peer submits nothing", async function () {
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

        // the cut-off peer never saw the latest block: a lower state
        await h.control(lower).dispute.setForceExit(true).request();
        await h.tamper.postTamperedDispute(lower.index, () => {}, {
            markMalicious: false
        });
        await waitUntilAuditsSettled(h, recorder, 2);

        const audits = await recorder.audits();
        expect(audits[1]).to.include({ outcome: "resolved", answer: false });
        expect(await recorder.comparisons()).to.have.length(1);
        expect(await submissions.submissions()).to.have.length(0);
    });
});

describe("Unit: kill then dispute", function () {
    it("U129: the initial dispute is invalid -> the auditor's kill and its own dispute go in one multicall, kill first; the dispute lists none of the kill's slashes, needs the open window, and lands", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, waitUntilSettled } =
            await stageReasonlessInitialDispute(h, { hold: false });
        const forkId = h.activeForkId!;
        await waitUntilSettled();

        const recorded = await submissions.submissions();
        expect(recorded).to.have.length(1);
        const [submission] = recorded;
        expect(submission.method).to.equal("multicallBestEffortLast");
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
        expect(replacement.input.onChainSlashes).to.deep.equal([]);
        expect(replacement.input.requireExistingDisputeWindow).to.equal(true);
        await h.assert.dispute.slashedOnChain(spammer.address);
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.include(hash(Codec.encode(replacement, Type.Dispute)));
    });

    it("the kill in the auditor's kill-and-dispute multicall reverts and with it the whole multicall -> its own dispute is sent again alone and lands, then the kill goes alone and lands", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, kills } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                refuseKill: true
            });
        const forkId = h.activeForkId!;
        await waitFor(
            async () => (await kills!.applies()).some((apply) => apply.waited),
            h.event.protocolEventTimeoutMs()
        );

        const [multicall, upload, ...rest] = await submissions.submissions();
        expect(rest).to.deep.equal([]);
        expect(multicall.method).to.equal("multicallBestEffortLast");
        expect(multicall.innerMethods[0]).to.equal("applyDisputeFraudProofs");
        expect(multicall.revert?.name).to.equal("RaceConditionOnChainSlashes");
        expect(multicall.waited).to.equal(false);
        expect(["uploadDispute", "uploadDisputeWithCalldata"]).to.include(
            upload.method
        );
        expect(upload.revert).to.equal(null);
        expect(upload.waited).to.equal(true);
        const own = Codec.decode(upload.encodedDispute, Type.Dispute);
        expect(own.input.disputer).to.equal(h.getPeer(0).address);
        expect(own.input.onChainSlashes).to.deep.equal([]);
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.include(hash(Codec.encode(own, Type.Dispute)));
        // the resend is the same dispute: one initiation
        expect(h.event.getEventCallCount(0, "onInitiatingDispute")).to.equal(1);
        // the other peers handle the resent dispute as committed
        expect(
            hash(
                Codec.encode(
                    await waitForCommittedDisputeOf(h, 2, own.input.disputer),
                    Type.Dispute
                )
            )
        ).to.equal(hash(Codec.encode(own, Type.Dispute)));
        const applies = await kills!.applies();
        expect(applies).to.have.length(1);
        expect(applies[0].participants).to.deep.equal([spammer.address]);
        expect(applies[0].error).to.equal(null);
        await h.assert.dispute.slashedOnChain(spammer.address);
    });

    it("the chain refuses the kill in the auditor's kill-and-dispute for a reason that is not moot, alone too, and with it the whole multicall -> its own dispute is sent again alone and lands, the kill is not sent again, and its refusal surfaces after the upload", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, kills } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                undecodableKillProof: true
            });
        const forkId = h.activeForkId!;
        await waitFor(
            async () =>
                (await submissions.submissions()).some(
                    (submission) => submission.waited
                ),
            h.event.protocolEventTimeoutMs()
        );

        // the multicall's estimate is refused: only the lone upload is sent
        const [upload, ...rest] = await submissions.submissions();
        expect(rest).to.deep.equal([]);
        expect(["uploadDispute", "uploadDisputeWithCalldata"]).to.include(
            upload.method
        );
        expect(upload.revert).to.equal(null);
        const own = Codec.decode(upload.encodedDispute, Type.Dispute);
        expect(own.input.disputer).to.equal(h.getPeer(0).address);
        expect(own.input.onChainSlashes).to.deep.equal([]);
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.include(hash(Codec.encode(own, Type.Dispute)));
        // dispute() rethrew the kill's refusal once the upload landed
        await h.rpcStub.waitUntilDisputeMutexIdle(0);
        expect(await eventPipelineOutcome(h, 0)).to.deep.equal({
            failedBlocks: 1,
            isDisposed: false
        });
        await TestSession.expectFirstDetachedError({
            includes: "Delegatecall failed",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        expect(await kills!.applies()).to.deep.equal([]);
        expect(
            await h.channelManager.getOnChainSlashedParticipants(h.channelId)
        ).to.not.include(spammer.address);
    });

    it("the kill's refusal alone is not moot and our resent upload is refused as a fraud proof the chain no longer judges -> our own dispute is retried and lands first, and the kill's refusal surfaces after it", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, kills } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                undecodableKillProof: true,
                uploadFailure: {
                    customError: "RaceConditionBlockHeightTooOld",
                    at: "send",
                    times: 1
                }
            });
        const forkId = h.activeForkId!;
        await waitFor(
            async () =>
                (await submissions.submissions()).some(
                    (submission) => submission.waited
                ),
            h.event.protocolEventTimeoutMs()
        );

        // the multicall's estimate is refused: the lone upload is refused
        // once, and the retry's upload lands
        const [refused, retried, ...rest] = await submissions.submissions();
        expect(rest).to.deep.equal([]);
        expect(refused.waited).to.equal(false);
        expect(retried.revert).to.equal(null);
        const own = await expectOwnUploadLanded(h, forkId, retried);
        expect(own.input.disputer).to.equal(h.getPeer(0).address);
        await TestSession.expectFirstDetachedError({
            includes: "Delegatecall failed",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        expect(await kills!.applies()).to.deep.equal([]);
        expect(
            await h.channelManager.getOnChainSlashedParticipants(h.channelId)
        ).to.not.include(spammer.address);
    });

    it("the multicall is refused for a reason that is not moot, but the kill alone is now refused as moot -> our dispute is sent again alone and lands, the kill goes alone after it and lands, and dispute() does not fail", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, kills, killEstimates } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                uploadFailure: {
                    customError: "ErrorDisputeCommitmentNotAvailable",
                    at: "send",
                    times: 1
                },
                killEstimateFailure: {
                    customError: "RaceConditionOnChainSlashes",
                    times: 1
                }
            });
        const forkId = h.activeForkId!;
        await waitFor(
            async () => (await kills!.applies()).some((apply) => apply.waited),
            h.event.protocolEventTimeoutMs()
        );

        const [multicall, upload, ...rest] = await submissions.submissions();
        expect(rest).to.deep.equal([]);
        expect(multicall.method).to.equal("multicallBestEffortLast");
        expect(multicall.innerMethods[0]).to.equal("applyDisputeFraudProofs");
        expect(["uploadDispute", "uploadDisputeWithCalldata"]).to.include(
            upload.method
        );
        await expectOwnUploadLanded(h, forkId, upload);
        // the check of the kill alone, then the lone kill's own estimate
        expect(await killEstimates!.count()).to.equal(2);
        const applies = await kills!.applies();
        expect(applies).to.have.length(1);
        expect(applies[0].error).to.equal(null);
        await h.assert.dispute.slashedOnChain(spammer.address);
    });

    it("the multicall is refused for a reason that is not moot and the check of the kill alone fails without a refusal (a transport failure) -> our dispute is sent again alone and lands, and the kill goes alone after it and lands", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, kills, killEstimates } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                uploadFailure: {
                    customError: "ErrorDisputeCommitmentNotAvailable",
                    at: "send",
                    times: 1
                },
                killEstimateFailure: {
                    message: "kill estimate transport failure",
                    times: 1
                }
            });
        const forkId = h.activeForkId!;
        await waitFor(
            async () => (await kills!.applies()).some((apply) => apply.waited),
            h.event.protocolEventTimeoutMs()
        );

        const [multicall, upload, ...rest] = await submissions.submissions();
        expect(rest).to.deep.equal([]);
        expect(multicall.method).to.equal("multicallBestEffortLast");
        expect(["uploadDispute", "uploadDisputeWithCalldata"]).to.include(
            upload.method
        );
        await expectOwnUploadLanded(h, forkId, upload);
        expect(await killEstimates!.count()).to.equal(2);
        const applies = await kills!.applies();
        expect(applies).to.have.length(1);
        expect(applies[0].error).to.equal(null);
        await h.assert.dispute.slashedOnChain(spammer.address);
    });

    it("the mined kill-and-dispute multicall fails with a refusal that is not moot, and the chain refuses the kill alone too -> our dispute is sent again alone and lands, its initiation is reported once, the kill is not sent again, and its refusal surfaces after the upload", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, kills, killEstimates } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                uploadFailure: {
                    customError: "ErrorDisputeCommitmentNotAvailable",
                    at: "wait",
                    times: 1
                },
                killEstimateFailure: {
                    customError: "ErrorDisputeCommitmentNotAvailable"
                }
            });
        const forkId = h.activeForkId!;
        await waitFor(
            async () =>
                (await submissions.submissions()).some(
                    (submission) => submission.waited
                ),
            h.event.protocolEventTimeoutMs()
        );

        const [multicall, upload, ...rest] = await submissions.submissions();
        expect(rest).to.deep.equal([]);
        expect(multicall.method).to.equal("multicallBestEffortLast");
        expect(multicall.waited).to.equal(false);
        expect(["uploadDispute", "uploadDisputeWithCalldata"]).to.include(
            upload.method
        );
        await expectOwnUploadLanded(h, forkId, upload);
        // the multicall was sent, so its initiation was reported; the
        // resend is the same dispute
        expect(h.event.getEventCallCount(0, "onInitiatingDispute")).to.equal(1);
        await TestSession.expectFirstDetachedError({
            includes: "ErrorDisputeCommitmentNotAvailable",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        expect(await killEstimates!.count()).to.equal(1);
        expect(await kills!.applies()).to.deep.equal([]);
        expect(
            await h.channelManager.getOnChainSlashedParticipants(h.channelId)
        ).to.not.include(spammer.address);
    });

    it("the multicall is refused for a reason that is not moot and the chain takes the kill alone -> the refusal is the upload's: no resend, dispute() rejects with it, and the kill goes alone after it and lands", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, kills } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                uploadFailure: {
                    customError: "ErrorDisputeCommitmentNotAvailable",
                    at: "send",
                    times: 1
                }
            });

        await expectFirstDetachedRefusal(
            h,
            "ErrorDisputeCommitmentNotAvailable"
        );
        await h.rpcStub.waitUntilDisputeMutexIdle(0);

        // no resend: no later submission carries the multicall's dispute (the
        // landed kill empties the window, so a new replacement may follow)
        const [multicall, ...later] = await submissions.submissions();
        expect(multicall.method).to.equal("multicallBestEffortLast");
        expect(
            later.map((submission) => submission.encodedDispute)
        ).to.not.include(multicall.encodedDispute);
        const applies = await kills!.applies();
        expect(applies).to.have.length(1);
        expect(applies[0].error).to.equal(null);
        await h.assert.dispute.slashedOnChain(spammer.address);
    });

    it("the mined kill-and-dispute multicall fails because the kill period ended -> dispute() rejects with RaceConditionDisputeKillPeriodExpired, the kill alone is not checked, and our dispute is not sent again", async function () {
        const h = TestSession.getHarness();
        const { submissions, kills, killEstimates } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                uploadFailure: {
                    customError: "RaceConditionDisputeKillPeriodExpired",
                    at: "wait",
                    times: 1
                },
                // a check of the kill alone would take the moot path and resend;
                // the finally's lone kill takes this refusal as a no-op
                killEstimateFailure: {
                    customError: "RaceConditionOnChainSlashes",
                    times: 1
                }
            });

        await TestSession.expectFirstDetachedError({
            includes: "RaceConditionDisputeKillPeriodExpired",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        await h.rpcStub.waitUntilDisputeMutexIdle(0);

        const recorded = await submissions.submissions();
        expect(recorded).to.have.length(1);
        expect(recorded[0].method).to.equal("multicallBestEffortLast");
        expect(recorded[0].waited).to.equal(false);
        // only the finally's lone kill is estimated, never a check alone
        expect(await killEstimates!.count()).to.equal(1);
        expect(await kills!.applies()).to.deep.equal([]);
    });

    it("an auditor audits an invalid dispute -> the state proof it built during the audit serves the kill and dispute: one build, and the multicall lands", async function () {
        const h = TestSession.getHarness();
        const { submissions, stateProofBuilds, waitUntilSettled } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                countStateProofBuilds: { failFirst: false }
            });
        await waitUntilSettled();
        const [submission] = await submissions.submissions();
        expect(submission.method).to.equal("multicallBestEffortLast");
        expect(submission.revert).to.equal(null);
        expect(await stateProofBuilds!.count()).to.equal(1);
    });

    it("the state proof built during the audit fails -> the kill and dispute builds its own: two builds, and the multicall lands", async function () {
        const h = TestSession.getHarness();
        const { submissions, stateProofBuilds, waitUntilSettled } =
            await stageReasonlessInitialDispute(h, {
                hold: false,
                countStateProofBuilds: { failFirst: true }
            });
        await waitUntilSettled();
        const [submission] = await submissions.submissions();
        expect(submission.method).to.equal("multicallBestEffortLast");
        expect(submission.revert).to.equal(null);
        expect(await stateProofBuilds!.count()).to.equal(2);
    });

    it("a peer that already disputed audits an invalid dispute -> no state proof is built, and its kill goes out alone and lands", async function () {
        const h = TestSession.getHarness();
        const { kills, stateProofBuilds } = await stageSpamAfterOwnDispute(h, {
            holdKill: false,
            countStateProofBuilds: true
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
        expect(await stateProofBuilds!.count()).to.equal(0);
    });

    it("U129: the replacement lists none of the kill's slashes -> held before the multicall, an auditor already finds it valid; the multicall lands the kill first and the replacement stays valid", async function () {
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
        expect(replacement.input.onChainSlashes).to.deep.equal([]);

        // before the kill: the replacement does not depend on it
        const early = await h.dispute.auditDispute(
            2,
            replacement,
            auditingData
        );
        expect(early).to.include({ outcome: "returned", isValid: true });
        expect(early.storedProof).to.equal(undefined);

        await submissions.release();
        await waitUntilSettled();
        const [landed] = await submissions.submissions();
        expect(landed.revert).to.equal(null);
        expect(landed.waited).to.equal(true);
        await h.assert.dispute.slashedOnChain(spammer.address);

        const late = await h.dispute.auditDispute(3, replacement, auditingData);
        expect(late).to.include({ outcome: "returned", isValid: true });
        expect(late.storedProof).to.equal(undefined);
    });

    it("CN-5: the kill and the auditor's own dispute do not fit one transaction -> the kill goes alone first, then the dispute alone; it lists no slash, needs the open window, and lands", async function () {
        const h = TestSession.getHarness();
        const { forkId, auditor, spammer, kills, uploads } =
            await stageSplitKillAndDispute(h, { lostRace: false });

        const applies = await kills.applies();
        expect(applies).to.have.length(1);
        expect(applies[0]).to.include({ error: null, waited: true });
        expect(applies[0].participants).to.deep.equal([spammer.address]);
        const recorded = await uploads.submissions();
        expect(recorded).to.have.length(1);
        const [upload] = recorded;
        expect(["uploadDispute", "uploadDisputeWithCalldata"]).to.include(
            upload.method
        );
        expect(upload.revert).to.equal(null);
        const replacement = Codec.decode(upload.encodedDispute, Type.Dispute);
        expect(replacement.input.disputer).to.equal(auditor.address);
        expect(replacement.input.onChainSlashes).to.deep.equal([]);
        expect(replacement.input.requireExistingDisputeWindow).to.equal(true);
        // the kill landed in its own transaction, before the upload's
        const [killed] = await killedDisputeLogs(h);
        const ownCommit = (await committedDisputeLogs(h)).find(
            (log) => log.commitment === commitmentOf(replacement)
        );
        expect(ownCommit, "the upload's commit log").to.not.equal(undefined);
        expect(killed.disputer).to.equal(spammer.address);
        expect(killed.transactionHash).to.not.equal(ownCommit!.transactionHash);
        expect(
            [killed.blockNumber, killed.logIndex],
            "the kill lands first"
        ).to.satisfy(
            ([blockNumber, logIndex]: number[]) =>
                blockNumber < ownCommit!.blockNumber ||
                (blockNumber === ownCommit!.blockNumber &&
                    logIndex < ownCommit!.logIndex)
        );
        await h.assert.dispute.slashedOnChain(spammer.address);
        // the lone kill emptied the window, so the other peers may replace
        // the dispute too
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.include(hash(Codec.encode(replacement, Type.Dispute)));
    });

    it("CN-5: the kill and the auditor's own dispute do not fit one transaction, and the lone kill's send fails -> its own dispute is still uploaded and lands without a slash; the spammer stays unslashed and the kill's failure surfaces after the upload", async function () {
        const h = TestSession.getHarness();
        const { forkId, auditor, spammer, kills, uploads } =
            await stageSplitKillAndDispute(h, {
                lostRace: false,
                killFailure: { message: "the kill send failed", at: "send" }
            });

        const applies = await kills.applies();
        expect(applies).to.have.length(1);
        expect(applies[0].participants).to.deep.equal([spammer.address]);
        expect(applies[0].error).to.equal("the kill send failed");
        const [upload] = await uploads.submissions();
        expect(upload.revert).to.equal(null);
        const own = Codec.decode(upload.encodedDispute, Type.Dispute);
        expect(own.input.disputer).to.equal(auditor.address);
        expect(own.input.onChainSlashes).to.deep.equal([]);
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.include(hash(Codec.encode(own, Type.Dispute)));
        expect(
            await h.channelManager.getOnChainSlashedParticipants(h.channelId)
        ).to.not.include(spammer.address);
        // dispute() rethrew the kill's failure once the upload was sent
        await h.rpcStub.waitUntilDisputeMutexIdle(auditor.index);
        expect(await eventPipelineOutcome(h, auditor.index)).to.deep.equal({
            failedBlocks: 1,
            isDisposed: false
        });
        await TestSession.expectFirstDetachedError({
            includes: "the kill send failed",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
    });

    it("CN-5: the kill and the auditor's own dispute do not fit one transaction, the lone kill's send fails, and the upload is refused as a fraud proof the chain no longer judges -> its own dispute is retried and lands, and the kill's failure surfaces after it", async function () {
        const h = TestSession.getHarness();
        const { forkId, auditor, spammer, kills, uploads } =
            await stageSplitKillAndDispute(h, {
                lostRace: false,
                killFailure: { message: "the kill send failed", at: "send" },
                uploadFailure: {
                    customError: "RaceConditionBlockHeightTooOld",
                    at: "send",
                    times: 1
                }
            });

        const applies = await kills.applies();
        expect(applies).to.have.length(1);
        expect(applies[0].error).to.equal("the kill send failed");
        // the first upload is refused; the retry's upload lands
        const [refused, retried, ...rest] = await uploads.submissions();
        expect(rest).to.deep.equal([]);
        expect(refused.waited).to.equal(false);
        expect(retried.revert).to.equal(null);
        const own = await expectOwnUploadLanded(h, forkId, retried);
        expect(own.input.disputer).to.equal(auditor.address);
        expect(
            await h.channelManager.getOnChainSlashedParticipants(h.channelId)
        ).to.not.include(spammer.address);
        await h.rpcStub.waitUntilDisputeMutexIdle(auditor.index);
        await TestSession.expectFirstDetachedError({
            includes: "the kill send failed",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
    });

    it("CN-5: the kill and the auditor's own dispute do not fit one transaction, and its fraud proof does not fit with its upload either -> three transactions: the kill alone, then the fraud proof alone, then the upload alone, which lists the proof's slash and lands", async function () {
        const h = TestSession.getHarness();
        const { auditor, spammer, offender, kills, lone, uploads } =
            await stageSplitKillAndDispute(h, {
                lostRace: false,
                loneFraudProof: {}
            });

        const applies = await kills.applies();
        expect(applies).to.have.length(1);
        expect(applies[0]).to.include({ error: null, waited: true });
        expect(applies[0].participants).to.deep.equal([spammer.address]);
        const loneApplies = await lone!.applies();
        expect(loneApplies).to.have.length(1);
        expect(loneApplies[0]).to.include({ error: null, waited: true });
        expect(loneApplies[0].participants).to.deep.equal([offender!.address]);
        const recorded = await uploads.submissions();
        expect(recorded).to.have.length(1);
        const [upload] = recorded;
        expect(["uploadDispute", "uploadDisputeWithCalldata"]).to.include(
            upload.method
        );
        expect(upload.fraudProofParticipants).to.deep.equal([]);
        expect(upload.revert).to.equal(null);
        const own = Codec.decode(upload.encodedDispute, Type.Dispute);
        expect(own.input.disputer).to.equal(auditor.address);
        expect(own.input.onChainSlashes).to.deep.equal([offender!.address]);
        // each lands in its own transaction, in this order
        const [killed] = await killedDisputeLogs(h);
        expect(killed.disputer).to.equal(spammer.address);
        const [slashed, ...moreSlashes] = await readChainSlashes(
            h,
            offender!.address
        );
        expect(moreSlashes).to.deep.equal([]);
        const ownCommit = (await committedDisputeLogs(h)).find(
            (log) => log.commitment === commitmentOf(own)
        );
        expect(ownCommit, "the upload's commit log").to.not.equal(undefined);
        expect(killed.blockNumber, "the kill lands first").to.be.lessThan(
            slashed.blockNumber
        );
        expect(
            slashed.blockNumber,
            "the fraud proof lands before the upload"
        ).to.be.lessThan(ownCommit!.blockNumber);
    });

    it("CN-5: the kill, the auditor's fraud proof and its upload each go alone, and both the lone kill and the lone fraud proof fail -> its own dispute is still uploaded without the proof's slash and lands, and the kill's failure, not the fraud proof's, surfaces after the upload", async function () {
        const h = TestSession.getHarness();
        const { forkId, auditor, offender, kills, lone, uploads } =
            await stageSplitKillAndDispute(h, {
                lostRace: false,
                killFailure: { message: "the kill send failed", at: "send" },
                loneFraudProof: {
                    failWith: {
                        message: "the lone fraud proofs failed",
                        at: "send"
                    }
                }
            });
        // dispute() holds its mutex until the upload was mined
        await h.rpcStub.waitUntilDisputeMutexIdle(auditor.index);

        const applies = await kills.applies();
        expect(applies).to.have.length(1);
        expect(applies[0].error).to.equal("the kill send failed");
        const loneApplies = await lone!.applies();
        expect(loneApplies).to.have.length(1);
        expect(loneApplies[0].error).to.equal("the lone fraud proofs failed");
        const [upload, ...rest] = await uploads.submissions();
        expect(rest).to.deep.equal([]);
        expect(upload.revert).to.equal(null);
        const own = await expectOwnUploadLanded(h, forkId, upload);
        expect(own.input.disputer).to.equal(auditor.address);
        expect(own.input.onChainSlashes).to.deep.equal([]);
        expect(await readChainSlashes(h, offender!.address)).to.deep.equal([]);
        // the kill's failure is rethrown first, once the upload was sent
        await TestSession.expectFirstDetachedError({
            includes: "the kill send failed",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
    });

    it("a slow auditor's kill and dispute land after another auditor's kill and replacement closed the evidence period → the multicall lands its kill, its refused upload is a no-op, no kill is sent alone, and its event pipeline stays alive", async function () {
        const h = TestSession.getHarness();
        const { forkId, slow, slowKills, slowSubmissions } =
            await stageSlowAuditorPastEvidencePeriod(h, {});

        // the slow auditor's multicall landed with its kill first; only its
        // upload was refused, and no kill was sent alone
        await waitFor(
            async () =>
                (await slowSubmissions.submissions()).some(
                    (submission) => submission.waited
                ),
            h.event.protocolEventTimeoutMs()
        );
        const [multicall] = await slowSubmissions.submissions();
        expect(multicall.method).to.equal("multicallBestEffortLast");
        expect(multicall.innerMethods[0]).to.equal("applyDisputeFraudProofs");
        expect(multicall.revert?.name).to.equal(
            "RaceConditionDisputeEvidencePeriodExpired"
        );
        // its dispute did not land, and its marker rolled back
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.have.length(1);
        expect(
            await h.execOnHost(
                slow,
                (sm, args) => sm.storage.disputes.didIDispute(args.forkId),
                { forkId }
            )
        ).to.equal(false);

        // every dispute event the slow auditor handled settled without a
        // pipeline failure, and it was not aborted
        await h.rpcStub.waitUntilDisputeMutexIdle(slow.index);
        expect(await eventPipelineOutcome(h, slow.index)).to.deep.equal({
            failedBlocks: 0,
            isDisposed: false
        });
        expect(await slowKills.applies()).to.deep.equal([]);
        expect(await slowSubmissions.submissions()).to.have.length(1);
    });

    it("a slow auditor's kill and dispute land after the evidence period closed, and a searching estimator answers the least gas at which the best-effort multicall succeeds, sent with the signer's headroom → the upload still reaches its evidence check and names the lost evidence race: a no-op, the kill landed in the multicall, no kill is sent alone, and the event pipeline stays alive", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSlowAuditorPastEvidencePeriod(h, {
            minimumEstimate: true
        });

        const multicall = await expectSlowAuditorLostRaceNoOp(h, staged);
        expect(multicall.revert?.name).to.equal(
            "RaceConditionDisputeEvidencePeriodExpired"
        );
        const estimates = await staged.bestEffortEstimates!();
        expect(
            estimates.map(({ method, refusal }) => ({ method, refusal }))
        ).to.deep.equal([
            {
                method: "multicall",
                refusal: "RaceConditionDisputeEvidencePeriodExpired"
            },
            { method: "multicallBestEffortLast", refusal: null }
        ]);
        // the kill replays nothing: the least gas plus the signer's headroom
        expect(multicall.gasLimit).to.equal(
            String(withGasHeadroom(BigInt(estimates[1].answer!)))
        );
    });

    it("a slow auditor's kill and dispute land after the evidence period closed and the upload's refusal carries no revert data → the all-or-nothing estimate's refusal classifies it as the lost evidence race: a no-op, the kill landed in the multicall, no kill is sent alone, and the event pipeline stays alive", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSlowAuditorPastEvidencePeriod(h, {
            refuseUpload: "emptyRevert"
        });

        const multicall = await expectSlowAuditorLostRaceNoOp(h, staged);
        expect(multicall.lastCallRevertData).to.equal("0x");
    });

    it("a slow auditor's kill and dispute land after the evidence period closed and the upload's facet reverts without data, which the proxy reports as its \"Delegatecall failed\" Error(string) → the all-or-nothing estimate's refusal classifies it as the lost evidence race: a no-op, the kill landed in the multicall, no kill is sent alone, and the event pipeline stays alive", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSlowAuditorPastEvidencePeriod(h, {
            refuseUpload: "emptyFacetRevert"
        });

        const multicall = await expectSlowAuditorLostRaceNoOp(h, staged);
        expect(multicall.revert).to.deep.equal({
            name: "Error",
            args: ["StateChannelManagerProxy - Delegatecall failed"]
        });
    });

    it("the upload of a mined kill-and-dispute multicall is refused with a custom error no dispute handler takes (ErrorDisputerNotMsgSender) → the kill landed once in the multicall, the marker rolled back, dispute() rejects with the refusal, and no kill is sent alone", async function () {
        const h = TestSession.getHarness();
        const { forkId, spammer, slow, submissions, applies } =
            await stageRefusedKillAndDispute(h, "unhandledCustomError");

        const outcome = await killAndDisputeStoredDispute(
            h,
            slow.index,
            spammer.address,
            forkId
        );

        expect(outcome.rejected).to.match(/^ErrorDisputerNotMsgSender\b/);
        expect(outcome.disputed).to.equal(false);
        const recorded = await submissions.submissions();
        expect(recorded).to.have.length(1);
        expect(recorded[0]).to.include({
            method: "multicallBestEffortLast",
            waited: true
        });
        expect(recorded[0].innerMethods[0]).to.equal("applyDisputeFraudProofs");
        expect(recorded[0].revert?.name).to.equal("ErrorDisputerNotMsgSender");
        expect(await applies.applies()).to.deep.equal([]);
        // only peer 0's replacement is in the window
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.have.length(1);
    });

    it("the upload of a mined kill-and-dispute multicall is refused without revert data while its all-or-nothing estimate succeeded → nothing classifies the refusal: the kill landed once in the multicall, the marker rolled back, dispute() rejects, and no kill is sent alone", async function () {
        const h = TestSession.getHarness();
        const { forkId, spammer, slow, submissions, applies } =
            await stageRefusedKillAndDispute(h, "emptyRevert");

        const outcome = await killAndDisputeStoredDispute(
            h,
            slow.index,
            spammer.address,
            forkId
        );

        expect(outcome.rejected).to.equal("dispute upload reverted: 0x");
        expect(outcome.disputed).to.equal(false);
        const recorded = await submissions.submissions();
        expect(recorded).to.have.length(1);
        expect(recorded[0]).to.include({
            method: "multicallBestEffortLast",
            waited: true,
            lastCallRevertData: "0x"
        });
        expect(recorded[0].innerMethods[0]).to.equal("applyDisputeFraudProofs");
        expect(await applies.applies()).to.deep.equal([]);
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.have.length(1);
    });

    it("a kill lands while a slow auditor's kill and dispute is in flight → the replacement it queues is built and its lone upload, refused because the evidence period closed, is a no-op", async function () {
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
        await slowConstruction.resume();
        await h.rpcStub.waitUntilDisputeMutexIdle(slow.index);

        // the in-flight kill and dispute and the queued replacement were
        // built; both uploads were refused and neither stopped the node
        expect(await slowConstruction.uploadConstructions()).to.equal(2);
        const [multicall, replacement] = await slowSubmissions.submissions();
        expect(multicall.method).to.equal("multicallBestEffortLast");
        expect(multicall.revert?.name).to.equal(
            "RaceConditionDisputeEvidencePeriodExpired"
        );
        expect(["uploadDispute", "uploadDisputeWithCalldata"]).to.include(
            replacement.method
        );
        expect(replacement.revert?.name).to.equal(
            "RaceConditionDisputeEvidencePeriodExpired"
        );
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
});
