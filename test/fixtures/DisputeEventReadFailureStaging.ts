// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import {
    holdReductions,
    postSpamDispute
} from "./DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";

/**
 * A spam dispute is on the chain and peer 0 has handled its live event. The
 * dispute event is handled again at peer 0 while the handler's window read
 * (`isKillPeriodExpired`) gets no answer `failures` times. Returns how the
 * handler ended, the delay of each wait before a new read (and which were
 * warnings), the window reads that failed and that answered, and how many
 * times it cleared the fork's queued blocks, which it does once it acts on
 * the window.
 */
export const handleDisputeEventWithFailingWindowRead = async (
    h: MathPeerTestHarness,
    failures: number
) => {
    await h.lifecycle.start(3, 0);
    // the window stays as staged
    await holdReductions(h);
    await postSpamDispute(h, 1);
    const peer = h.getPeer(0);
    await h.event.settleContractEvents(peer.index);
    return await h.execOnHost(
        peer,
        async (sm, args) => {
            const handler = sm.eventHandler;
            const contract = sm.stateChannelManagerContract;
            const [log] = await contract.queryFilter(
                contract.filters.DisputeCommitted(sm.channelId)
            );
            const { stub } = sm.p2pManager.localRpc;
            stub.stubFailChainReads("isKillPeriodExpired", args.failures);
            // record-only: each line still reaches the logger. The first
            // wait is a warning, the later ones are debug lines.
            const handlerLogger = Reflect.get(handler, "logger");
            const queueLogger = Reflect.get(sm.blockQueueManager, "logger");
            const warn = handlerLogger.warn.bind(handlerLogger);
            const debug = handlerLogger.debug.bind(handlerLogger);
            const verbose = queueLogger.verbose.bind(queueLogger);
            const waits: number[] = [];
            const warnedWaits: number[] = [];
            let clearedForks = 0;
            const delayOf = (meta: unknown) =>
                typeof meta === "object" &&
                meta !== null &&
                "delayMs" in meta &&
                typeof meta.delayMs === "number"
                    ? meta.delayMs
                    : undefined;
            handlerLogger.warn = (...warnArgs: Parameters<typeof warn>) => {
                const delayMs = delayOf(warnArgs[1]);
                if (delayMs !== undefined) {
                    waits.push(delayMs);
                    warnedWaits.push(delayMs);
                }
                return warn(...warnArgs);
            };
            handlerLogger.debug = (...debugArgs: Parameters<typeof debug>) => {
                const delayMs = delayOf(debugArgs[1]);
                if (delayMs !== undefined) waits.push(delayMs);
                return debug(...debugArgs);
            };
            queueLogger.verbose = (
                ...verboseArgs: Parameters<typeof verbose>
            ) => {
                if (
                    verboseArgs[0] === "Cleared queued blocks for disputed fork"
                )
                    clearedForks += 1;
                return verbose(...verboseArgs);
            };
            try {
                const ended = await handler
                    .onDisputeCommitted(
                        sm.channelId,
                        log.args.disputeConfirmation,
                        Number(log.args.disputeCreationTimestamp),
                        log.args.isFinal,
                        Number(log.args.windowCreationTimestamp),
                        { blockNumber: log.blockNumber, logIndex: log.index }
                    )
                    .then(
                        () => "returned" as const,
                        () => "threw" as const
                    );
                return {
                    ended,
                    waits,
                    warnedWaits,
                    clearedForks,
                    read: stub.getChainReadObservation()
                };
            } finally {
                handlerLogger.warn = warn;
                handlerLogger.debug = debug;
                queueLogger.verbose = verbose;
                stub.restoreChainReadFailures();
            }
        },
        { failures }
    );
};
