// @spec-test-coverage-ignore: force-join read failure staging exercised by explicit MembershipService declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { stagePendingJoinMissedByJoinerHandler } from "./PendingJoinEligibilityStaging";

/**
 * A pending joiner whose JOIN the chain lists, observed, with its force-join
 * deadline armed and its block bound passed, so its dispute is due by its
 * blocks; its dispute requests are recorded (each still forwarded). One join
 * check runs, as the service queues it, and its read of the window's
 * creation time fails once. Returns whether the deadline timer armed before
 * the check stayed, whether a recheck is armed, the read's observation,
 * whether the dispute started and the dispute requests.
 */
export async function runForceJoinCheckWithFailedWindowRead(
    h: MathPeerTestHarness
) {
    const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
    const stub = h.control(joiner).stub;
    await stub.stubRecordDisputeRequests().request();
    const result = await h.execOnHost(joiner, async (sm) => {
        const { stub } = sm.p2pManager.localRpc;
        const forceJoin = sm.storage.forceJoin;
        const service = sm.channelJoinService;
        try {
            forceJoin.updateJoin(forceJoin.getJoin()!.id, {
                countingStartsAt: 1
            });
            // arms the deadline and leaves it not passed
            await Reflect.apply(
                Reflect.get(service, "armUntilForceJoinDeadline"),
                service,
                [forceJoin.getJoin()!]
            );
            const deadlineTimer = Reflect.get(service, "timer");
            // the block bound is passed, so the dispute is due by its blocks
            forceJoin.updateJoin(forceJoin.getJoin()!.id, {
                countingFromHeight: 0,
                latestCountedHeight: 1_000_000
            });
            stub.stubFailChainReads("getDisputeWindowCreationTimestamp", 1);
            Reflect.apply(Reflect.get(service, "requestCheck"), service, []);
            // the failed check ends the queue; its report is the fatal one
            await Reflect.get(service, "checks").catch(() => {});
            return {
                hadDeadlineTimer: deadlineTimer !== undefined,
                isDeadlineTimerKept:
                    Reflect.get(service, "timer") === deadlineTimer,
                isRecheckArmed:
                    Reflect.get(service, "readRecheckTimer") !== undefined,
                read: stub.getChainReadObservation(),
                isDisputeStarted: forceJoin.getJoin()?.isDisputeStarted ?? false
            };
        } finally {
            Reflect.apply(Reflect.get(service, "cancelTimer"), service, []);
            stub.restoreChainReadFailures();
        }
    });
    const requests = await stub.getRecordedDisputeRequests().request();
    await stub.restoreDisputeRequestRecording().request();
    return { ...result, requests };
}
