// @spec-test-coverage-ignore: lone-kill apply staging shared by its DisputeManager unit declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { RaceConditionErrorName } from "@/utils/evmErrorHandler";
import { holdReductions } from "@test/fixtures/DisputeWindowWorkflowStaging";
import { killStoredDispute } from "@test/fixtures/StoredDisputeKillStaging";

/**
 * An unkilled spam dispute whose killer sends its kill alone; the kill's
 * first apply is answered at the contract boundary by the real revert data
 * of `customError` (the SDK's own decoder and its race rules decide the
 * outcome), a later one would run for real. Returns the kill's rejection,
 * the recorded applies and whether the killer still stores its counter.
 */
export async function runKillWithApplyRace(
    h: MathPeerTestHarness,
    customError: RaceConditionErrorName
) {
    const { killer, spammer } = await h.scenario.stageUnkilledSpamDispute();
    const probe = await h.rpcStub.recordDisputeFraudProofApplies(killer.index, {
        failWith: { customError, at: "send", times: 1 }
    });
    const { rejected } = await killStoredDispute(h, killer.index, {
        isOwnDisputeAccepted: true
    });
    return {
        rejected,
        spammer,
        applies: await probe.applies(),
        storedCounters: await h.execOnHost(
            killer,
            (sm) => sm.storage.disputeFraudProofs.getDisputeFraudProofs().length
        ),
        slashed: await h.query.onChainSlashedParticipants()
    };
}

/**
 * An unkilled spam dispute whose killer sends its kill alone; the apply
 * fails with a failure that is no custom error, at its send or at its
 * `wait`. Returns the kill's rejection, the recorded applies and the chain's
 * slashed participants.
 */
export async function runKillWithUnrecognizedApplyFailure(
    h: MathPeerTestHarness,
    at: "send" | "wait",
    message: string
) {
    const { killer, spammer } = await h.scenario.stageUnkilledSpamDispute();
    const probe = await h.rpcStub.recordDisputeFraudProofApplies(killer.index, {
        failWith: { message, at }
    });
    const { rejected } = await killStoredDispute(h, killer.index, {
        isOwnDisputeAccepted: true
    });
    return {
        rejected,
        spammer,
        applies: await probe.applies(),
        slashed: await h.query.onChainSlashedParticipants()
    };
}

/**
 * A real late kill: the killer decides on its lone kill inside the kill
 * period and parks at the send; the send is released only after the chain's
 * kill period is over, so the real transaction meets the expired period.
 * Time is the input. Returns the kill-period state at the release, the kill's
 * rejection, the recorded applies and the chain's slashed participants.
 */
export async function runKillSentAfterKillPeriod(h: MathPeerTestHarness) {
    const { killer, spammer, forkId } =
        await h.scenario.stageUnkilledSpamDispute({
            timeConfig: { evidenceTime: 6 },
            beforeDispute: () => holdReductions(h)
        });
    const probe = await h.rpcStub.recordDisputeFraudProofApplies(killer.index, {
        hold: true
    });
    const attempt = killStoredDispute(h, killer.index, {
        isOwnDisputeAccepted: true
    });
    // observed below; keeps a failure from being an unhandled rejection meanwhile
    attempt.catch(() => undefined);
    await probe.waitUntilHeld(1);
    const { killPeriodEnd } = await h.query.killPeriod(forkId, killer.index);
    await h.event.waitUntilTimestamp(killPeriodEnd + 2);
    const periodAtRelease = await h.query.killPeriod(forkId, killer.index);
    await probe.release();
    const { rejected } = await attempt;
    return {
        rejected,
        spammer,
        periodAtRelease,
        applies: await probe.applies(),
        slashed: await h.query.onChainSlashedParticipants(killer.index)
    };
}
