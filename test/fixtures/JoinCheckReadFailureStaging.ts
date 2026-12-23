// @spec-test-coverage-ignore: join check read failure staging exercised by explicit MembershipService declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { stagePendingJoinMissedByJoinerHandler } from "./PendingJoinEligibilityStaging";

/** The wrapped chain reads of the join checks that fail once. */
export type JoinCheckRead =
    | "droppedSignerOnChain"
    | "landedPendingSet"
    | "landedBlockchainTime"
    | "landedSignerOnChain";

/**
 * A pending joiner whose JOIN the chain lists but whose handler missed it:
 * the join is not observed. One join check runs, as the service queues it,
 * with its `read` failing once. Returns what it left: whether it armed a
 * recheck, whether the timer armed before it stayed, whether the join and
 * the membership stayed, and the read's observation.
 */
export async function runJoinCheckWithFailingRead(
    h: MathPeerTestHarness,
    read: JoinCheckRead
) {
    const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
    const stub = h.control(joiner).stub;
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
            const before = sm.status;
            try {
                if (args.read === "landedBlockchainTime")
                    stub.stubFailBlockchainTimeReads(1);
                else
                    stub.stubFailChainReads(
                        args.read === "landedPendingSet"
                            ? "getPendingParticipants"
                            : "getParticipants",
                        1
                    );
                Reflect.apply(
                    Reflect.get(service, "requestCheck"),
                    service,
                    []
                );
                // the failed check ends the queue; its report is the fatal one
                await Reflect.get(service, "checks").catch(() => {});
                return {
                    isStatusKept: sm.status === before,
                    isJoinKept: forceJoin.getJoin()?.id === join.id,
                    isExpiryTimerKept:
                        Reflect.get(service, "timer") === expiryTimer,
                    isRecheckArmed:
                        Reflect.get(service, "readRecheckTimer") !== undefined,
                    read: stub.getChainReadObservation()
                };
            } finally {
                if (args.read === "landedBlockchainTime")
                    stub.restoreBlockchainTimeReadFailures();
                else stub.restoreChainReadFailures();
                Reflect.apply(Reflect.get(service, "cancelTimer"), service, []);
            }
        },
        { read }
    );
    const requests = await stub.getRecordedDisputeRequests().request();
    await stub.restoreDisputeRequestRecording().request();
    return { ...result, requests };
}

/**
 * A spectator the chain does not list holds a join whose authorization
 * ended. One join check runs, as the service queues it, with its `read`
 * failing once. The join is ended by the log the service writes when it
 * does. Returns what the check left: how often the join ended, whether the
 * join stayed and whether a recheck is armed.
 */
export async function runUnlistedJoinCheckWithFailingRead(
    h: MathPeerTestHarness,
    read: "landedBlockchainTime" | "landedSignerOnChain"
) {
    await h.lifecycle.start(2, 0);
    const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
    return await h.execOnHost(
        spectator,
        async (sm, args) => {
            const { stub } = sm.p2pManager.localRpc;
            const service = sm.channelJoinService;
            const forceJoin = sm.storage.forceJoin;
            // a join whose authorization ended, that never landed
            const join = forceJoin.startJoin(0, 1);
            // record-only: each line still reaches the logger
            const logger = Reflect.get(service, "logger");
            const info = logger.info.bind(logger);
            let endings = 0;
            logger.info = (...infoArgs: Parameters<typeof info>) => {
                if (
                    infoArgs[0] ===
                    "The join authorization expired before the join landed"
                )
                    endings += 1;
                return info(...infoArgs);
            };
            try {
                if (args.read === "landedBlockchainTime")
                    stub.stubFailBlockchainTimeReads(1);
                else stub.stubFailChainReads("getParticipants", 1);
                Reflect.apply(
                    Reflect.get(service, "requestCheck"),
                    service,
                    []
                );
                // the failed check ends the queue; its report is the fatal one
                await Reflect.get(service, "checks").catch(() => {});
                return {
                    endings,
                    isJoinKept: forceJoin.getJoin()?.id === join.id,
                    isRecheckArmed:
                        Reflect.get(service, "readRecheckTimer") !== undefined,
                    read: stub.getChainReadObservation()
                };
            } finally {
                if (args.read === "landedBlockchainTime")
                    stub.restoreBlockchainTimeReadFailures();
                else stub.restoreChainReadFailures();
                logger.info = info;
                Reflect.apply(Reflect.get(service, "cancelTimer"), service, []);
            }
        },
        { read }
    );
}
