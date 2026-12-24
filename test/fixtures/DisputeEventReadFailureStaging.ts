// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import {
    holdReductions,
    postSpamDispute
} from "./DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";

/**
 * Posts a spam dispute and returns peer 0 once it handled the live event. Peer
 * 0 then holds every later log: the other peers answer the spam with disputes
 * of their own, and handling one of those would take the staged failing read.
 */
const handleSpamDisputeLive = async (h: MathPeerTestHarness) => {
    await postSpamDispute(h, 1);
    const peer = h.getPeer(0);
    await h.event.settleContractEvents(peer.index);
    await h.rpcStub.holdContractLogs(peer.index);
    await h.event.settleContractEvents(peer.index);
    return peer;
};

/**
 * A spam dispute is on the chain and peer 0 has handled its live event. The
 * dispute event is handled again at peer 0 while the handler's window read
 * (`isKillPeriodExpired`) gets no answer from any RPC provider once. Returns
 * how the handler ended, the window reads that failed and that answered,
 * and how many dispute acknowledgments it asked for, which it does first
 * once it acts on the window.
 */
export const handleDisputeEventWithFailingWindowRead = async (
    h: MathPeerTestHarness
) => {
    await h.lifecycle.start(3, 0);
    // the window stays as staged
    await holdReductions(h);
    const peer = await handleSpamDisputeLive(h);
    return await h.execOnHost(peer, async (sm) => {
        const handler = sm.eventHandler;
        const contract = sm.stateChannelManagerContract;
        const [log] = await contract.queryFilter(
            contract.filters.DisputeCommitted(sm.channelId)
        );
        const { stub } = sm.p2pManager.localRpc;
        stub.stubFailChainReads("isKillPeriodExpired", 1);
        const acknowledgment = sm.p2pManager.localRpc.isForkDisputedService;
        const request = acknowledgment.requestDisputeAcknowledgment;
        let acknowledgmentRequests = 0;
        acknowledgment.requestDisputeAcknowledgment = (...parameters) => {
            acknowledgmentRequests += 1;
            return request.apply(acknowledgment, parameters);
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
                    (error: unknown) =>
                        `threw: ${error instanceof Error ? error.message : String(error)}`
                );
            return {
                ended,
                acknowledgmentRequests,
                read: stub.getChainReadObservation()
            };
        } finally {
            acknowledgment.requestDisputeAcknowledgment = request;
            stub.restoreChainReadFailures();
        }
    });
};

/**
 * A spam dispute is on the chain and peer 0 has handled its live event.
 * The dispute event is handled again at peer 0 while the read of the window's
 * surviving commitments (`getDisputeWindows`), which decides whether the
 * dispute is kept and reported to the dispute update hook, fails once: with a
 * chain read no RPC provider answered, or with `isLocalFailure`, a plain
 * local error. Returns how the handler ended and the reads that failed and
 * that answered.
 */
export const persistDisputeWithFailingWindowsRead = async (
    h: MathPeerTestHarness,
    isLocalFailure: boolean
) => {
    await h.lifecycle.start(3, 0);
    // the window stays as staged
    await holdReductions(h);
    const peer = await handleSpamDisputeLive(h);
    return await h.execOnHost(
        peer,
        async (sm, { isLocalFailure }) => {
            const handler = sm.eventHandler;
            const contract = sm.stateChannelManagerContract;
            const [log] = await contract.queryFilter(
                contract.filters.DisputeCommitted(sm.channelId)
            );
            const { stub } = sm.p2pManager.localRpc;
            stub.stubFailChainReads("getDisputeWindows", 1, {
                isLocalFailure
            });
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
                        (error: unknown) =>
                            `threw: ${error instanceof Error ? error.message : String(error)}`
                    );
                return { ended, read: stub.getChainReadObservation() };
            } finally {
                stub.restoreChainReadFailures();
            }
        },
        { isLocalFailure }
    );
};
