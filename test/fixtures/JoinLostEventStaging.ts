// @spec-test-coverage-ignore: staging for the join check of a lost inbound event, exercised by explicit declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { stagePendingJoinMissedByJoinerHandler } from "./PendingJoinEligibilityStaging";
import Clock from "@/Clock";

/**
 * A pending joiner whose JOIN the chain lists but whose inbound event never
 * reached its handler (so the joiner does not observe it). One join check runs
 * with the authorization deadline `deadlineOffsetSeconds` from the chain's
 * time (negative: passed). With `isLogServed` false the node answers no logs,
 * so the chain membership sync cannot recover the inbound block. Returns what
 * the check left (`checks` checks run, one by default): whether the join is counting (observed), kept,
 * whether the joiner now holds the inbound history the chain lists, and which
 * timers are armed, then the same after the join ends.
 */
export async function runJoinCheckWithLostEvent(
    h: MathPeerTestHarness,
    options: {
        deadlineOffsetSeconds: number;
        isLogServed: boolean;
        checks?: number;
    }
) {
    const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
    const blinded = options.isLogServed
        ? undefined
        : await h.rpcStub.hideChainLogs(joiner.index);
    const chainTime = (await Clock.getBlockchainTime()).timestamp;
    const stub = h.control(joiner).stub;
    try {
        const result = await h.execOnHost(
            joiner,
            async (sm, args, m) => {
                const forceJoin = sm.storage.forceJoin;
                const service = sm.channelJoinService;
                // the checks the join's own events queued arm their rechecks before the recording
                await Reflect.get(service, "checks");
                sm.p2pManager.localRpc.stub.stubRecordPendingReadRechecks();
                const staged = forceJoin.getJoin()!;
                const join = forceJoin.startJoin(
                    staged.submissionHeight,
                    args.chainTime + args.deadlineOffsetSeconds
                );
                const stateOf = async () => ({
                    isJoinKept: forceJoin.getJoin()?.id === join.id,
                    isCounting:
                        forceJoin.getJoin()?.countingStartsAt !== undefined,
                    isInboundHandled:
                        await sm.membershipService.isSignerPendingInHandledInbound(),
                    isBoundArmed:
                        Reflect.get(service, "joinBoundTimer") !== undefined,
                    isRecheckArmed:
                        Reflect.get(service, "readRecheckTimer") !== undefined
                });
                try {
                    for (let i = 0; i < args.checks; i++)
                        await Reflect.apply(
                            Reflect.get(service, "checkJoin"),
                            service,
                            []
                        );
                    const checked = await stateOf();
                    // the join ends through its status leaving PENDING_PARTICIPANT
                    sm.membershipService.dropMembership();
                    return {
                        checked,
                        ended: await stateOf(),
                        fourBlocksMs: m.Clock.getBlockSpanMs(4)
                    };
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
                checks: options.checks ?? 1,
                deadlineOffsetSeconds: options.deadlineOffsetSeconds
            }
        );
        return {
            ...result,
            delays: await stub.getPendingReadRecheckDelays().request()
        };
    } finally {
        await stub.restorePendingReadRecheckRecording().request();
        await blinded?.restore();
    }
}
