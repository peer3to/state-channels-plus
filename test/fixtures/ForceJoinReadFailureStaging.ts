// @spec-test-coverage-ignore: force-join read failure staging exercised by explicit MembershipService declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { stagePendingJoinMissedByJoinerHandler } from "./PendingJoinEligibilityStaging";

/**
 * A pending joiner whose JOIN the chain lists, with the delays of its read
 * rechecks and its dispute requests (each still forwarded) recorded. The tests make its force-join dispute due on the host.
 */
async function stageForceJoinDue(h: MathPeerTestHarness) {
    const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
    const stub = h.control(joiner).stub;
    await stub.stubRecordPendingReadRechecks().request();
    await stub.stubRecordDisputeRequests().request();
    return { joiner, stub };
}

/**
 * The first force-join check reads the window's creation time, fails once and
 * arms a recheck; the recheck runs on its own timer, reads again and
 * requests the dispute.
 */
export async function runForceJoinRecheckAfterFailedWindowRead(
    h: MathPeerTestHarness
) {
    const { joiner, stub } = await stageForceJoinDue(h);
    const result = await h.execOnHost(joiner, async (sm) => {
        const { stub } = sm.p2pManager.localRpc;
        const forceJoin = sm.storage.forceJoin;
        const join = forceJoin.getJoin()!;
        forceJoin.updateJoin(join.id, {
            countingStartsAt: 1,
            isForceJoinDeadlinePassed: true
        });
        stub.stubFailChainReads("getDisputeWindowCreationTimestamp", 1);
        try {
            const service = sm.channelJoinService;
            const checkJoin = Reflect.get(service, "checkJoin");
            await Reflect.apply(checkJoin, service, []);
            const requestsAfterFailure =
                stub.getRecordedDisputeRequests().length;
            // the recheck runs on its own timer
            while (stub.getRecordedDisputeRequests().length === 0)
                await new Promise((resolve) => setTimeout(resolve, 20));
            return {
                requestsAfterFailure,
                requests: stub.getRecordedDisputeRequests(),
                forkId: String(sm.forkId),
                read: stub.getChainReadObservation(),
                isDisputeStarted: forceJoin.getJoin()?.isDisputeStarted ?? false
            };
        } finally {
            stub.restoreChainReadFailures();
        }
    });
    await stub.restoreDisputeRequestRecording().request();
    return {
        ...result,
        delays: await stub.getPendingReadRecheckDelays().request()
    };
}

/**
 * Two force-join checks fail at the window read and arm rechecks; a third
 * reads successfully and requests the dispute; the join is made due again
 * and a fourth check fails.
 */
export async function runForceJoinChecksAroundAGoodRead(
    h: MathPeerTestHarness
) {
    const { joiner, stub } = await stageForceJoinDue(h);
    await h.execOnHost(joiner, async (sm) => {
        const { stub } = sm.p2pManager.localRpc;
        const forceJoin = sm.storage.forceJoin;
        const service = sm.channelJoinService;
        const checkJoin = Reflect.get(service, "checkJoin");
        const check = () => Reflect.apply(checkJoin, service, []);
        const makeDue = () =>
            forceJoin.updateJoin(forceJoin.getJoin()!.id, {
                countingStartsAt: 1,
                isForceJoinDeadlinePassed: true,
                isDisputeStarted: false
            });
        try {
            makeDue();
            stub.stubFailChainReads("getDisputeWindowCreationTimestamp", 2);
            await check();
            await check();
            // the chain answers
            await check();
            // no recheck timer may run a check of its own meanwhile
            Reflect.apply(Reflect.get(service, "cancelTimer"), service, []);
            makeDue();
            stub.restoreChainReadFailures();
            stub.stubFailChainReads("getDisputeWindowCreationTimestamp", 1);
            await check();
            Reflect.apply(Reflect.get(service, "cancelTimer"), service, []);
        } finally {
            stub.restoreChainReadFailures();
        }
    });
    const requests = await stub.getRecordedDisputeRequests().request();
    await stub.restoreDisputeRequestRecording().request();
    return {
        delays: await stub.getPendingReadRecheckDelays().request(),
        requests
    };
}

/**
 * An observed join with its force-join deadline armed and its block bound
 * passed: the check's window read fails once. The recheck is armed and the
 * deadline timer is the one that was armed before the check.
 */
export async function runFailedWindowReadWithForceJoinDeadlineArmed(
    h: MathPeerTestHarness
) {
    const { joiner, stub } = await stageForceJoinDue(h);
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
            await Reflect.apply(Reflect.get(service, "checkJoin"), service, []);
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
    return {
        ...result,
        requests,
        delays: await stub.getPendingReadRecheckDelays().request()
    };
}
