// @spec-test-coverage-ignore: staging for the join check of a lost inbound event, exercised by explicit declarations
import { fundForGas, randomAddress } from "../factory";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { stagePendingJoinMissedByJoinerHandler } from "./PendingJoinEligibilityStaging";
import Clock from "@/Clock";

/**
 * A pending joiner whose JOIN the chain lists but whose inbound event never
 * reached its handler (the pinned lookup answers false). One join check runs
 * with the authorization deadline `deadlineOffsetSeconds` from the chain's
 * time (negative: passed). With `isLogServed` false the node answers no logs,
 * so the chain membership sync cannot recover the inbound block. Returns what
 * the check left (`checks` checks run, one by default): whether the join is counting (observed), kept, and which
 * timers are armed, then the same after the join ends.
 */
export async function runJoinCheckWithLostEvent(
    h: MathPeerTestHarness,
    options: {
        deadlineOffsetSeconds: number;
        isLogServed: boolean;
        isPinUnreadable?: boolean;
        /** Every pinned read fails: the sync sets the pin, then the post-sync read at it gets no answer. */
        isPostSyncReadFailing?: boolean;
        checks?: number;
    }
) {
    const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
    const blinded = options.isLogServed
        ? undefined
        : await h.rpcStub.hideChainLogs(joiner.index);
    if (options.isPinUnreadable) {
        // the pin is the block before the JOIN's; the node holds no state there
        const [joinLog] = (
            await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(h.channelId)
            )
        ).slice(-1);
        await fundForGas(
            h.getPeer(joiner.index === 0 ? 1 : 0).p2pInstance.chainSigner,
            randomAddress()
        );
        await h.execOnHost(
            joiner,
            (sm, args) =>
                sm.membershipService.observePendingSetChangedAt(args.pin),
            { pin: joinLog.blockNumber - 1 }
        );
        await h
            .control(joiner)
            .stub.stubFailChainReads(
                "getPendingParticipants",
                Number.MAX_SAFE_INTEGER,
                {
                    atOrBelowBlock: joinLog.blockNumber - 1
                }
            )
            .request();
    }
    if (options.isPostSyncReadFailing)
        await h
            .control(joiner)
            .stub.stubFailChainReads(
                "getPendingParticipants",
                Number.MAX_SAFE_INTEGER,
                { pinnedOnly: true }
            )
            .request();
    const chainTime = (await Clock.getBlockchainTime()).timestamp;
    const stub = h.control(joiner).stub;
    await stub.stubRecordPendingReadRechecks().request();
    try {
        const result = await h.execOnHost(
            joiner,
            async (sm, args) => {
                const forceJoin = sm.storage.forceJoin;
                const service = sm.channelJoinService;
                const staged = forceJoin.getJoin()!;
                const join = forceJoin.startJoin(
                    staged.submissionHeight,
                    args.chainTime + args.deadlineOffsetSeconds
                );
                const failedReadsOf = () =>
                    Reflect.get(service, "failedReads") as number;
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
                    for (let i = 0; i < args.checks; i++)
                        await Reflect.apply(
                            Reflect.get(service, "checkJoin"),
                            service,
                            []
                        );
                    const checked = stateOf();
                    const failedReads = failedReadsOf();
                    // the join ends through its status leaving PENDING_PARTICIPANT
                    sm.membershipService.dropMembership();
                    return { checked, failedReads, ended: stateOf() };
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
            delays: await stub.getPendingReadRecheckDelays().request(),
            recheckMaxDelayMs: await stub
                .getChainReadRecheckMaxDelayMs()
                .request()
        };
    } finally {
        await stub.restorePendingReadRecheckRecording().request();
        await blinded?.restore();
        if (options.isPinUnreadable || options.isPostSyncReadFailing)
            await h.control(joiner).stub.restoreChainReadFailures().request();
    }
}
