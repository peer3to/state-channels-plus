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
            stub.stubRecordChainReadWaits();
            stub.stubRecordClearedForks();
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
                const waits = stub.getChainReadWaits();
                return {
                    ended,
                    waits: waits.map((wait) => wait.delayMs),
                    warnedWaits: waits
                        .filter((wait) => wait.isWarning)
                        .map((wait) => wait.delayMs),
                    clearedForks: stub.getClearedForks().length,
                    read: stub.getChainReadObservation()
                };
            } finally {
                stub.restoreChainReadWaitRecording();
                stub.restoreClearedForkRecording();
                stub.restoreChainReadFailures();
            }
        },
        { failures }
    );
};
