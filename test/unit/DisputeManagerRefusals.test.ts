import { Status } from "@/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import { disputeOnHostObserved } from "@test/fixtures/AtomicDisputeSubmissionStaging";
import { stageExitPostAndOwnDisputeHeld } from "@test/fixtures/BotConnectionFixesStaging";
import { stageReasonlessInitialDispute } from "@test/fixtures/DisputeAuditStaging";
import {
    committedDisputeLogs,
    holdReductions,
    killedDisputeLogs
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { assertRefusedReductionChallengeKeepsRole } from "@test/fixtures/PromotionStandingFixture";
import {
    refusedBundleCalls,
    storeOutdatedSlashCounter
} from "@test/fixtures/RacedKillStaging";
import { assertRefusalAfterLiveForkSwitch } from "@test/fixtures/ReductionForkSwitchStaging";
import { recordSelfSlashOnChain } from "@test/fixtures/RetainedSlashStaging";
import { killStoredDispute } from "@test/fixtures/StoredDisputeKillStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

const KILL_RACE = "RaceConditionOnChainSlashes";
const EVIDENCE_PERIOD_EXPIRED = "RaceConditionDisputeEvidencePeriodExpired";
/** The bundle sender's refusal to send a call the chain just refused. */
const REPEATED_CALL_FAILURE =
    "dispute - the next attempt would repeat a call the chain refused";

describe("Unit: DisputeManager refusals", function () {
    it("the chain refuses the leaver's upload with ErrorCantParticipateInDispute while the leaver has received no event of its exit snapshot → the membership read proves the exit: quiet, SYNCED, one onLeftChannel; the late snapshot events add none and abort nothing", async function () {
        const h = TestSession.getHarness();
        const { leaver, send, disputes, hostErrors, restore } =
            await stageExitPostAndOwnDisputeHeld(h);
        const releaseLogs = await h.rpcStub.holdContractLogs(leaver.index);
        const leftCount = () =>
            h.event.getEventCallCount(leaver.index, "onLeftChannel");
        try {
            expect(await send.release()).to.equal(null);
            await waitFor(
                async () =>
                    !(
                        await h.channelManager.getParticipants(h.channelId)
                    ).includes(leaver.address),
                h.event.protocolEventTimeoutMs()
            );
            expect(
                await h.control(leaver).query.getStatus().request()
            ).to.equal(Status.PARTICIPATING);
            expect(leftCount()).to.equal(0);

            await disputes.release();
            await h.event.waitUntilLeftChannel(leaver.index);
            const [submission, ...rest] = await disputes.submissions();
            expect(submission.revert?.name).to.equal(
                "ErrorCantParticipateInDispute"
            );
            expect(rest).to.deep.equal([]);
            expect(
                await h.control(leaver).query.getStatus().request()
            ).to.equal(Status.SYNCED);

            expect(await releaseLogs()).to.deep.equal([]);
            await TestSession.settleDetached();
            expect(leftCount()).to.equal(1);
            expect(h.event.getEventCallCount(leaver.index, "onAbort")).to.equal(
                0
            );
            expect(hostErrors).to.deep.equal([]);
        } finally {
            await releaseLogs();
            await restore();
        }
    });

    it("an auditor's stored kill says a listed slash is not on chain, and the slash lands before the kill → the chain refuses the kill (RaceConditionOnChainSlashes), the fresh audit finds the dispute valid: no second kill, no fatal error, the dispute stays committed and its disputer unslashed", async function () {
        const h = TestSession.getHarness();
        const { spammer, submissions, waitUntilSettled } =
            await stageReasonlessInitialDispute(h, { hold: true });
        await holdReductions(h);
        const disputer = h.getPeer(0);
        const auditor = h.getPeer(2);
        await submissions.waitUntilHeld();
        const [held] = await submissions.submissions();
        const replacement = Codec.decode(held.encodedDispute, Type.Dispute);
        // the slash the replacement lists is made by the kill in front of it
        expect(
            await h.dispute.auditDispute(
                auditor.index,
                replacement,
                held.encodedAuditingData
                    ? Codec.decode(
                          held.encodedAuditingData,
                          Type.DisputeAuditingData
                      )
                    : undefined
            )
        ).to.include({ outcome: "returned", isValid: false });
        const loneKills = await h.rpcStub.recordDisputeFraudProofApplies(
            auditor.index
        );
        const own = await h.rpcStub.recordDisputeSubmissions(auditor.index, {
            forward: true
        });
        await h.control(auditor).stub.restoreDisputeKill().request();

        await submissions.release();
        await waitUntilSettled();
        await waitForCommittedDisputeOf(h, auditor.index, disputer.address);
        await waitFor(
            async () =>
                (await refusedBundleCalls(h, auditor.address)).length > 0,
            h.event.protocolEventTimeoutMs()
        );
        await h.rpcStub.waitUntilDisputeMutexIdle(auditor.index);
        await TestSession.settleDetached();

        // the auditor's own upload lists the slash its refused kill did not make
        expect(await refusedBundleCalls(h, auditor.address)).to.deep.equal([
            [KILL_RACE, KILL_RACE]
        ]);
        const kills = (await own.submissions()).filter(({ innerMethods }) =>
            innerMethods.includes("applyDisputeFraudProofs")
        );
        expect(kills).to.have.length(1);
        expect(await loneKills.applies()).to.deep.equal([]);
        // only the spammer's dispute was killed
        expect(
            (await killedDisputeLogs(h)).map((log) => log.disputer)
        ).to.deep.equal([spammer.address]);
        expect(await h.query.onChainSlashedParticipants()).to.deep.equal([
            spammer.address
        ]);
    });

    it("a lone kill refused by a race whose fresh audit finds another reason → the new kill is sent and lands", async function () {
        const h = TestSession.getHarness();
        const { killer, spammer } = await h.scenario.stageUnkilledSpamDispute();
        await storeOutdatedSlashCounter(h, killer.index, spammer.address);
        const probe = await h.rpcStub.recordDisputeFraudProofApplies(
            killer.index
        );

        const { rejected } = await killStoredDispute(h, killer.index, {
            isOwnDisputeAccepted: true
        });

        expect(rejected).to.equal("");
        const applies = await probe.applies();
        expect(applies.map(({ customError }) => customError)).to.deep.equal([
            KILL_RACE,
            null
        ]);
        expect(applies[1].waited).to.equal(true);
        expect(
            (await killedDisputeLogs(h)).map((log) => log.disputer)
        ).to.deep.equal([spammer.address]);
        expect(await h.query.onChainSlashedParticipants()).to.include(
            spammer.address
        );
    });

    it("one bundle meets both a kill race and the end of the evidence period → both refusals are read from its receipt, the upload is not retried, and the fresh audit's kill goes alone and lands inside the kill period", async function () {
        const h = TestSession.getHarness();
        const evidenceTime = 14;
        const { killer, spammer, forkId } =
            await h.scenario.stageUnkilledSpamDispute({
                peerCount: 4,
                timeConfig: { evidenceTime },
                beforeDispute: () => holdReductions(h)
            });
        const other = h.getPeer(3);
        await storeOutdatedSlashCounter(h, killer.index, spammer.address);
        const uploads = await h.rpcStub.recordDisputeSubmissions(killer.index, {
            hold: true,
            forward: true
        });
        const loneKills = await h.rpcStub.recordDisputeFraudProofApplies(
            killer.index
        );
        const attempt = killStoredDispute(h, killer.index, {
            isOwnDisputeAccepted: false
        });
        // observed below; keeps a failure from being an unhandled rejection meanwhile
        attempt.catch(() => undefined);
        await uploads.waitUntilHeld();

        // the slash the held upload lists is on chain, so its evidence
        // deadline is what refuses it
        await recordSelfSlashOnChain(h, spammer.index);
        const created = Number(
            await h.channelManager.getDisputeWindowCreationTimestamp(
                h.channelId,
                forkId
            )
        );
        // a later honest dispute moves the end of the kill period past the
        // end of the evidence period
        await h.event.waitUntilTimestamp(created + evidenceTime / 2);
        await h.control(other).dispute.setForceExit(true).request();
        await h.tamper.postTamperedDispute(other.index, () => {}, {
            markMalicious: false
        });
        await h.event.waitUntilTimestamp(created + evidenceTime + 1);
        await uploads.release();
        const { rejected, disputed } = await attempt;

        expect(rejected).to.equal("");
        expect(disputed).to.equal(false);
        expect(await refusedBundleCalls(h, killer.address)).to.deep.equal([
            [KILL_RACE, EVIDENCE_PERIOD_EXPIRED]
        ]);
        const applies = await loneKills.applies();
        expect(applies).to.have.length(1);
        expect(applies[0]).to.include({ waited: true, error: null });
        expect(
            (await killedDisputeLogs(h)).map((log) => log.disputer)
        ).to.deep.equal([spammer.address]);
        expect(
            (await committedDisputeLogs(h)).map((log) => log.disputer)
        ).to.not.include(killer.address);
    });

    it("an upload refused for a missing slash whose rebuilt dispute is the same → fatal before the second send, the proof stays frozen", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        for (const peer of h.peers)
            await h.rpcStub.suppressTimeoutCheck(peer.index);
        const disputer = h.getPeer(0);
        // a self-removal is the dispute's own reason: one without is never sent
        await h.control(disputer).dispute.setForceExit(true).request();
        const uploads = await h.rpcStub.recordDisputeSubmissions(
            disputer.index,
            { failWith: { customError: KILL_RACE, at: "send" } }
        );

        const outcome = await disputeOnHostObserved(
            h,
            disputer,
            h.activeForkId!
        );

        expect(outcome.error).to.equal(REPEATED_CALL_FAILURE);
        expect(outcome.disputed).to.equal(true);
        expect(await uploads.submissions()).to.have.length(1);
        await TestSession.settleDetached({
            expectedErrorIncludes: REPEATED_CALL_FAILURE
        });
    });

    it("an upload refused for a moved inbound head after a sync left the fork → no inbound run is loaded, no retry and no fatal error", async function () {
        await assertRefusalAfterLiveForkSwitch(TestSession.getHarness(), {
            customError: "RaceConditionDisputeInboundNotLatest",
            customErrorArgs: [factory.hash(), factory.hash()]
        });
    });

    it("a reduction challenge refused with ErrorCantParticipateInDispute while the local state seats this off-chain inserted participant and the chain does not list it → it keeps PARTICIPATING: no onLeftChannel and no abort", async function () {
        await assertRefusedReductionChallengeKeepsRole(
            TestSession.getHarness()
        );
    });
});
