// @spec-test-coverage-ignore: staging for the join check of a lost inbound event, exercised by explicit declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { stagePendingJoinMissedByJoinerHandler } from "./PendingJoinEligibilityStaging";
import Clock from "@/Clock";

/**
 * A pending joiner whose JOIN the chain lists but whose inbound event never
 * reached its handler (the pinned lookup answers false). One join check runs
 * with the authorization deadline `deadlineOffsetSeconds` from the chain's
 * time (negative: passed). With `isLogServed` false the node answers no logs,
 * so the chain membership sync cannot recover the inbound block. Returns what
 * the check left: whether the join is counting (observed), kept, and which
 * timers are armed, then the same after the join ends.
 */
export async function runJoinCheckWithLostEvent(
    h: MathPeerTestHarness,
    options: { deadlineOffsetSeconds: number; isLogServed: boolean }
) {
    const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
    const blinded = options.isLogServed
        ? undefined
        : await h.rpcStub.hideChainLogs(joiner.index);
    const chainTime = (await Clock.getBlockchainTime()).timestamp;
    try {
        return await h.execOnHost(
            joiner,
            async (sm, args) => {
                const forceJoin = sm.storage.forceJoin;
                const service = sm.channelJoinService;
                const staged = forceJoin.getJoin()!;
                const join = forceJoin.startJoin(
                    staged.submissionHeight,
                    args.chainTime + args.deadlineOffsetSeconds
                );
                const stateOf = () => ({
                    isJoinKept: forceJoin.getJoin()?.id === join.id,
                    isCounting:
                        forceJoin.getJoin()?.countingStartsAt !== undefined,
                    isPinSet:
                        Reflect.get(
                            sm.membershipService,
                            "lastPendingSetChangeBlock"
                        ) !== undefined,
                    isBoundArmed:
                        Reflect.get(service, "joinBoundTimer") !== undefined,
                    isRecheckArmed:
                        Reflect.get(service, "readRecheckTimer") !== undefined
                });
                try {
                    await Reflect.apply(
                        Reflect.get(service, "checkJoin"),
                        service,
                        []
                    );
                    const checked = stateOf();
                    // the join ends through its status leaving PENDING_PARTICIPANT
                    sm.membershipService.dropMembership();
                    return { checked, ended: stateOf() };
                } finally {
                    Reflect.apply(
                        Reflect.get(service, "cancelTimer"),
                        service,
                        []
                    );
                }
            },
            {
                chainTime,
                deadlineOffsetSeconds: options.deadlineOffsetSeconds
            }
        );
    } finally {
        await blinded?.restore();
    }
}
