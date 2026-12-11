// @spec-test-coverage-ignore: staging for the removal check of a peer that was away, exercised by explicit declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";

/**
 * What the removal check (`LeaveChannelService.dropIfRemovedWhileAway`) does on
 * peer 0 of a live three-peer channel. The snapshot lists no one and the peer
 * never installed it. `failedReads` is the failed-read count the check starts
 * from, `failures` how many of its signer-on-chain reads get no answer
 * (`failNextSignerOnChainReads`; with `isOtherError` they fail with a refusal of
 * the chain access, which is no read failure). `guard` first gives the peer an exit, ends its
 * membership, or starts a join. Returns the delays and names of the rechecks armed, the timers cancelled, the
 * recheck still armed, and the chain reads and membership drops the check
 * made. The recheck armed is cancelled before returning.
 */
export async function runRemovalChecks(
    h: MathPeerTestHarness,
    options: {
        failedReads: number[];
        failures: number;
        guard?: "exit" | "left" | "join";
        isOtherError?: boolean;
    }
) {
    await h.lifecycle.start(3, 0);
    const peer = h.getPeer(0);
    const stub = h.control(peer).stub;
    await stub.recordMembershipEndChecks().request();
    await stub
        .failNextSignerOnChainReads(options.failures, options.isOtherError)
        .request();
    const recheckMaxDelayMs = await stub
        .getChainReadRecheckMaxDelayMs()
        .request();
    const checked = await h.execOnHost(
        peer,
        async (sm, args) => {
            const service = sm.leaveChannelService;
            const timeouts = sm.timeoutManager;
            const scheduleTask = timeouts.scheduleTask;
            const cancelTask = timeouts.cancelTask;
            const armed: { delayMs: number; name: string }[] = [];
            let cancelled = 0;
            timeouts.scheduleTask = (task, delayMs, name) => {
                if (name === "removal check recheck")
                    armed.push({ delayMs, name });
                return Reflect.apply(scheduleTask, timeouts, [
                    task,
                    delayMs,
                    name
                ]);
            };
            timeouts.cancelTask = (timer) => {
                cancelled += 1;
                return Reflect.apply(cancelTask, timeouts, [timer]);
            };
            const emptyBalance = { amount: 0n, data: "0x" };
            const snapshot = {
                forkId: sm.forkId,
                blockHeight: 0n,
                timestamp: 1n,
                snapshotData: {
                    originForkId: sm.forkId,
                    stateMachineStateHash: sm.forkId,
                    participants: [],
                    latestInboundMessageBlockHash: sm.forkId,
                    latestInboundMessageBlockHeight: 0n,
                    latestOutboundMessageBlockHash: sm.forkId,
                    latestOutboundMessageBlockHeight: 0n,
                    totalDeposits: emptyBalance,
                    totalWithdrawals: emptyBalance
                }
            };
            const isRecheckArmed = () =>
                Reflect.get(service, "removalRecheckTimer") !== undefined;
            try {
                if (args.guard === "exit")
                    Reflect.apply(
                        Reflect.get(service, "startExit"),
                        service,
                        []
                    );
                if (args.guard === "left")
                    sm.membershipService.dropMembership();
                if (args.guard === "join")
                    sm.storage.forceJoin.startJoin(0, Date.now());
                let error: string | undefined;
                for (const failedReads of args.failedReads)
                    try {
                        await Reflect.apply(
                            Reflect.get(service, "dropIfRemovedWhileAway"),
                            service,
                            [snapshot, failedReads]
                        );
                    } catch (thrown) {
                        error = (thrown as Error).message;
                    }
                return {
                    armed,
                    cancelled,
                    error,
                    isRecheckArmed: isRecheckArmed()
                };
            } finally {
                const timer = Reflect.get(service, "removalRecheckTimer");
                if (timer) cancelTask.call(timeouts, timer);
                timeouts.scheduleTask = scheduleTask;
                timeouts.cancelTask = cancelTask;
            }
        },
        { ...options }
    );
    return { ...checked, recheckMaxDelayMs };
}
