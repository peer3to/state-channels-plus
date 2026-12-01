// @spec-test-coverage-ignore: join check read failure staging exercised by explicit MembershipService declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { stagePendingJoinMissedByJoinerHandler } from "./PendingJoinEligibilityStaging";

/** The wrapped chain reads of the join checks that fail once. */
export type JoinCheckRead =
    | "droppedSignerOnChain"
    | "landedBlockchainTime"
    | "landedSignerOnChain";

/**
 * A pending joiner whose JOIN the chain lists but whose handler missed it:
 * the join is not observed. One join check runs with its `read` failing
 * once, then another with every read answering. Returns what the failed
 * check left (the recheck delays, whether it armed a recheck, whether the
 * timer armed before it stayed, whether the join and the membership stayed)
 * and what the answered check left.
 */
export async function runJoinCheckWithFailingRead(
    h: MathPeerTestHarness,
    read: JoinCheckRead
) {
    const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
    const stub = h.control(joiner).stub;
    await stub.stubRecordPendingReadRechecks().request();
    await stub.stubRecordDisputeRequests().request();
    const result = await h.execOnHost(
        joiner,
        async (sm, args) => {
            const { stub } = sm.p2pManager.localRpc;
            const forceJoin = sm.storage.forceJoin;
            const service = sm.channelJoinService;
            const staged = forceJoin.getJoin()!;
            // an observed join after its own force-join dispute, or an
            // unobserved join whose authorization ended: the chain decides
            const join =
                args.read === "droppedSignerOnChain"
                    ? staged
                    : forceJoin.startJoin(staged.submissionHeight, 1);
            if (args.read === "droppedSignerOnChain")
                forceJoin.updateJoin(join.id, {
                    countingStartsAt: 1,
                    isDisputeStarted: true
                });
            // the timer the join check must leave armed
            Reflect.apply(Reflect.get(service, "armUntilJoinExpiry"), service, [
                join
            ]);
            const expiryTimer = Reflect.get(service, "timer");
            const checkJoin = Reflect.get(service, "checkJoin");
            const check = () => Reflect.apply(checkJoin, service, []);
            const stateOf = () => ({
                isJoinKept: forceJoin.getJoin()?.id === join.id,
                status: sm.status,
                isExpiryTimerKept:
                    Reflect.get(service, "timer") === expiryTimer,
                isRecheckArmed:
                    Reflect.get(service, "readRecheckTimer") !== undefined
            });
            const failRead = () =>
                args.read === "landedBlockchainTime"
                    ? stub.stubFailBlockchainTimeReads(1)
                    : stub.stubFailChainReads("getParticipants", 1);
            const restoreRead = () =>
                args.read === "landedBlockchainTime"
                    ? stub.restoreBlockchainTimeReadFailures()
                    : stub.restoreChainReadFailures();
            const before = stateOf();
            try {
                failRead();
                await check();
                const failed = {
                    ...stateOf(),
                    read: stub.getChainReadObservation()
                };
                // the recheck's own timer must not run a check meanwhile
                Reflect.apply(
                    Reflect.get(service, "cancelReadRecheck"),
                    service,
                    []
                );
                restoreRead();
                await check();
                const answered = stateOf();
                return { before, failed, answered };
            } finally {
                restoreRead();
                Reflect.apply(Reflect.get(service, "cancelTimer"), service, []);
            }
        },
        { read }
    );
    const requests = await stub.getRecordedDisputeRequests().request();
    await stub.restoreDisputeRequestRecording().request();
    return {
        ...result,
        requests,
        delays: await stub.getPendingReadRecheckDelays().request()
    };
}
