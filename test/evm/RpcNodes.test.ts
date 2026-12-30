import { getReconnectDelayMs } from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import {
    assertBlockEventsComeFromNodeSockets,
    assertCloseAnswersReadQueuedInSameTurn,
    assertCloseAnswersReadSentAfterAnAnswer,
    assertCloseAnswersTransactionWaitHeadRead,
    assertCloseDestroysAfterBoundOnUnansweredRead,
    assertCloseDestroysAtOnceWithNothingInFlight,
    assertCloseRejectsReadWaitingForNodeAtOnce,
    assertLaterReadIsAnsweredWithTheFirstOverStalledHeads,
    assertStalledReadPassesANodeSilentOnItsBlockNumber,
    assertStalledReadPassesANodeThatRefusesItsBlockNumber,
    assertChainIdAskedOncePerConnection,
    assertChainIdAskedOnlyByNodeSockets,
    assertConnectingNodeWakesAWaitingRead,
    assertDestroyAfterLogSubscriptionStaysQuiet,
    assertDestroyDuringPendingAttemptStaysQuiet,
    assertFailedLogPageAnsweredForRetry,
    assertFirstNodeUnlistedErrorFailsReadOver,
    assertGasEstimateSeesPendingBlock,
    assertManagedNonceEstimateFallsBackToLatest,
    assertPendingOnlyRevertFallsBackToLatest,
    assertPendingNodeFaultReportsLatestRevert,
    assertRevertAtBothBlocksRejects,
    assertHeartbeatErrorAnswerKeepsNode,
    assertInvalidLogWindowRejectsStartup,
    assertInvalidSecretOpensNoNode,
    assertLogsComeOnceFromNodeSockets,
    assertLogsFailOverToNextNodeSocket,
    assertLogsBelowRememberedBlocksNotDelivered,
    assertLogsResubscribedOnReconnectedNodeSocket,
    assertLogUnsubscribeLeavesNoRequest,
    assertLogPagesReadInAscendingWindows,
    assertMalformedEndpointRejectsStartupQuietly,
    assertOneWarningPerOutageOfEveryNode,
    assertDestroyRejectsInFlightRead,
    assertDestroyRejectsWaitingRead,
    assertNodeOnAnotherChainRefused,
    assertSilentNodeMarkedDeadAndReadFailsOver,
    assertServingNodeHeadClearedWhenItsSocketEnds,
    assertServingNodeHeadIgnoresOtherNodesPushes,
    assertServingNodeHeadIsItsOwnPushedHead,
    assertServingNodeHeadNotKeptAcrossAServingNodeSwitch,
    assertStopReconnectingRejectsWaitingRead,
    assertStartupDoesNotWaitForASilentNode,
    assertTransactionFailsOverAfterFirstNodeForwardedIt,
    assertTransactionWaitResolvesAfterReconnect,
    assertDestroyFailsHeldRequest,
    assertHeldRequestAnsweredAfterRestore,
    assertNeverConnectedNodeFailsAtOnce,
    assertInternalErrorWithRevertDataIsFinal,
    assertNodeInternalErrorAnsweredOnSecondPass,
    assertNodeInternalErrorFailsCallOver,
    assertNumberedBlockMissingBelowHeadFailsOver,
    assertOutOfGasIsFinal,
    assertOutOfGasUnlistedIsNoAnswer,
    assertPrunedStateOfEveryNodeEndsAfterThreePasses,
    assertHeaderNotFoundFailsReadOver,
    assertOtherServerErrorOfEveryNodeEndsAfterThreePasses,
    assertTryLaterFailsReadOver,
    assertUnknownBlockFailsReadOver,
    assertNodeInternalErrorWithoutConnectedNextNodeEndsAfterThreePasses,
    assertNodeInternalErrorOfEveryNodeEndsAfterThreePasses,
    assertMissingLatestBlockFailsOver,
    assertMissingLatestBlockOfEveryNodeEndsAfterThreePasses,
    assertMissingLatestBlockOfEveryNodeAnsweredOnSecondPass,
    assertMissingNumberedBlockIsAnswer,
    assertBlockMissingOnNodeWithNoHeadFailsOverBelowAnotherNodesHead,
    assertBlockMissingOnNodeWithNoHeadAboveEveryHeadIsAnswer,
    assertInternalErrorIsTheCauseOverMissingLatestBlock,
    assertReadFailsOverWhenNodeDropsMidRequest,
    assertReadAtLatestIsNotWaitedFor,
    assertReadEndsAfterFourBlockTimesWithoutANodeAtItsBlock,
    assertWaitCapCountsFromTheFirstWait,
    assertWaitingReadWokenByLowerHeadWaitsAgainWithOneWarning,
    assertReadPinnedByBlockNumberObjectSkipsNodeBehind,
    assertReadSkipsNodeBehindItsBlock,
    assertReadWaitsForANodeToReachItsBlock,
    assertDestroyRejectsReadWaitingForABlock,
    assertHeadWaitIsFourBlockTimesWhenItStarts,
    assertPassesWaitTheBlockTimeOfEachWait,
    assertSimultaneousStalledReadsPassASilentNode,
    assertStalledHeadStreamReadIsAnsweredFromBlockNumbers,
    assertEveryLogWindowChecksItsFirstBlockState,
    assertLogPageOverPrunedStateIsNotHandedOverWithItsLogs,
    assertLogPageOverPrunedStateIsNotNoLogs,
    assertLogQueryByBlockHashOrTagIsSentWithoutAStateRead,
    assertLogReadFailsOverToNodeHoldingTheState,
    assertLogReadOverStateNoNodeHoldsNamesArchiveState,
    assertLogsPastEveryNodesHeadAreNotNoLogs,
    assertReadsFailOverToNextNode,
    assertRefusedNodeKeepsReconnecting,
    assertReopenedSocketHandedToWatchers,
    assertRpcNodesProviderFailsWithoutReachableNode,
    assertStartupFailsWithoutReachableNode,
    assertStartupWithOneUnreachableNode,
    assertStopReconnectingLeavesNodeDown,
    assertTransactionFailsOverToNextNode,
    assertTransactionHeldUntilANodeReconnects,
    assertTransactionInternalErrorIsFinal,
    assertTransactionServerErrorIsFinal,
    assertTransactionSentToFirstNodeOnly,
    assertUnsubscribeAnsweredAfterDestroyStaysQuiet,
    assertUnsubscribeErrorAnswerStaysQuiet
} from "@test/fixtures/node/RpcNodesFixture";
import { expect } from "chai";

describe("RpcNodeProvider", () => {
    it("doubles the reconnect delay from 250 ms up to a 5 s bound", () => {
        expect(
            [0, 1, 2, 3, 4, 5, 6, 40].map((failedAttempts) =>
                getReconnectDelayMs(failedAttempts)
            )
        ).to.deep.equal([250, 500, 1000, 2000, 4000, 5000, 5000, 5000]);
    });

    it("answers a request held while its node is cut once the node is back", async () => {
        await assertHeldRequestAnsweredAfterRestore();
    });

    it("hands every reopened socket to its watchers as reopened", async () => {
        await assertReopenedSocketHandedToWatchers();
    });

    it("fails requests at once while its node has never connected", async () => {
        await assertNeverConnectedNodeFailsAtOnce();
    });

    it("keeps reconnecting a node that refused its first connection", async () => {
        await assertRefusedNodeKeepsReconnecting();
    });

    it("never reconnects after stopReconnecting", async () => {
        await assertStopReconnectingLeavesNodeDown();
    });

    it("fails a request held for a reconnect when destroyed", async () => {
        await assertDestroyFailsHeldRequest();
    });

    it("logs nothing and leaves no unhandled rejection when destroyed during a connection attempt", async () => {
        await assertDestroyDuringPendingAttemptStaysQuiet();
    });

    it("keeps a node whose heartbeat is answered with an error", async () => {
        await assertHeartbeatErrorAnswerKeepsNode();
    });

    it("refuses a node that serves another chain than the first connected node", async () => {
        await assertNodeOnAnotherChainRefused();
    });

    it("asks its node for the chain id once per connection and knows it while the node is down", async () => {
        await assertChainIdAskedOncePerConnection();
    });
});

describe("MultiRpcProvider", () => {
    it("sends a transaction to the first node only while it is connected", async () => {
        await assertTransactionSentToFirstNodeOnly();
    });

    it("fails a transaction over to the next node while the first is cut", async () => {
        await assertTransactionFailsOverToNextNode();
    });

    it("holds a transaction while no node is connected and sends it once one reconnects", async () => {
        await assertTransactionHeldUntilANodeReconnects();
    });

    it("answers reads through the next node while the first is cut", async () => {
        await assertReadsFailOverToNextNode();
    });

    it("estimates gas at the pending block, for a call valid only after the latest block's second", async () => {
        await assertGasEstimateSeesPendingBlock();
    });

    it("estimates at the latest block when only the pending block reverts the call", async () => {
        await assertPendingOnlyRevertFallsBackToLatest();
    });

    it("estimates at the latest block with the sender's managed nonce while its own transaction is unsealed", async () => {
        await assertManagedNonceEstimateFallsBackToLatest();
    });

    it("rejects an estimate the latest block also reverts, with the pending block's revert", async () => {
        await assertRevertAtBothBlocksRejects();
    });

    it("rejects with the latest block's revert when the node cannot build its pending block for the estimate", async () => {
        await assertPendingNodeFaultReportsLatestRevert();
    });

    it("fails a read over to the next node when the first drops mid-request", async () => {
        await assertReadFailsOverWhenNodeDropsMidRequest();
    });

    it("marks a node whose socket stops answering as dead and fails the read over", async () => {
        await assertSilentNodeMarkedDeadAndReadFailsOver();
    });

    it("fails a transaction over to the next node when the first drops after forwarding it", async () => {
        await assertTransactionFailsOverAfterFirstNodeForwardedIt();
    });

    it("resolves a transaction wait from a node socket's block event after a reconnect", async () => {
        await assertTransactionWaitResolvesAfterReconnect();
    });

    it("rejects a read in flight when destroyed", async () => {
        await assertDestroyRejectsInFlightRead();
    });

    it("rejects a read waiting for a node when destroyed", async () => {
        await assertDestroyRejectsWaitingRead();
    });

    it("rejects a read waiting for a node when reconnects stop", async () => {
        await assertStopReconnectingRejectsWaitingRead();
    });

    it("answers a transaction wait's head read in flight before closing, with no unhandled rejection", async () => {
        await assertCloseAnswersTransactionWaitHeadRead();
    });

    it("answers a read ethers queued in the same turn before closing, with no unhandled rejection", async () => {
        await assertCloseAnswersReadQueuedInSameTurn();
    });

    it("answers a read sent after an earlier answer before closing", async () => {
        await assertCloseAnswersReadSentAfterAnAnswer();
    });

    it("closes at once when no request is in flight", async () => {
        await assertCloseDestroysAtOnceWithNothingInFlight();
    });

    it("closes at once when a read waits for a node, rejecting it", async () => {
        await assertCloseRejectsReadWaitingForNodeAtOnce();
    });

    it("closes after its bound when a node never answers a read, rejecting it", async () => {
        await assertCloseDestroysAfterBoundOnUnansweredRead();
    });

    it("asks the next node when the first node answers a read with an error no rule names", async () => {
        await assertFirstNodeUnlistedErrorFailsReadOver();
    });

    it("fails a call over to the next node when the first answers with its internal error", async () => {
        await assertNodeInternalErrorFailsCallOver();
    });

    it("rejects a call with a ChainReadFailedError after three passes when every node answers with its internal error", async () => {
        await assertNodeInternalErrorOfEveryNodeEndsAfterThreePasses();
    });

    it("answers a call on the second pass when every node first answers with its internal error", async () => {
        await assertNodeInternalErrorAnsweredOnSecondPass();
    });

    it("rejects a read at a block whose state every node discarded with a ChainReadFailedError after three passes", async () => {
        await assertPrunedStateOfEveryNodeEndsAfterThreePasses();
    });

    it("passes out of gas, which the chain lists, to the caller as the chain's answer without a second pass or node", async () => {
        await assertOutOfGasIsFinal();
    });

    it("fails a call that runs out of gas over to the next node while no node lists that message", async () => {
        await assertOutOfGasUnlistedIsNoAnswer();
    });

    it("fails a read over to the next node when the first answers -32000 header not found", async () => {
        await assertHeaderNotFoundFailsReadOver();
    });

    it("fails a read over to the next node when the first answers -32005 limit exceeded", async () => {
        await assertTryLaterFailsReadOver(-32005, "limit exceeded");
    });

    it("fails a read over to the next node when the first answers -32002 resource unavailable", async () => {
        await assertTryLaterFailsReadOver(-32002, "resource unavailable");
    });

    it("asks every node again for three passes when each answers a read with another -32000 answer, then passes that answer to the caller", async () => {
        await assertOtherServerErrorOfEveryNodeEndsAfterThreePasses();
    });

    it("passes a node's -32000 answer to a transaction to the caller without asking the next node", async () => {
        await assertTransactionServerErrorIsFinal();
    });

    it("fails a read over to the next node when the first answers with an unknown block", async () => {
        await assertUnknownBlockFailsReadOver();
    });

    it("fails a block read by number over to the next node when the first answers null at or below its pushed head", async () => {
        await assertNumberedBlockMissingBelowHeadFailsOver();
    });

    it("skips a node whose pushed head has not reached the block a read is pinned to", async () => {
        await assertReadSkipsNodeBehindItsBlock();
    });

    it("skips a node behind the block of a read pinned by an EIP-1898 block number", async () => {
        await assertReadPinnedByBlockNumberObjectSkipsNodeBehind();
    });

    it("holds a read pinned to a block no node reached with one warning, and answers it once a head reaches the block", async () => {
        await assertReadWaitsForANodeToReachItsBlock();
    });

    it("waits again with the one warning when a head below its block wakes it, and answers once a head reaches the block", async () => {
        await assertWaitingReadWokenByLowerHeadWaitsAgainWithOneWarning();
    });

    it("counts the cap of a waiting read from its first wait, not from a head below its block", async () => {
        await assertWaitCapCountsFromTheFirstWait();
    });

    it("ends a read pinned to a block no node reaches with a ChainReadFailedError after four block times", async () => {
        await assertReadEndsAfterFourBlockTimesWithoutANodeAtItsBlock();
    });

    it("waits between a read's passes the block time given when it waits, not the one the provider was made with", async () => {
        await assertPassesWaitTheBlockTimeOfEachWait();
    });

    it("answers a read pinned past every node's stalled head stream once its wait ends, asking each node its block number once", async () => {
        await assertStalledHeadStreamReadIsAnsweredFromBlockNumbers();
    });

    it("answers a later read pinned to the same block with the first one's answer over stalled head streams, before its own wait ends", async () => {
        await assertLaterReadIsAnsweredWithTheFirstOverStalledHeads();
    });

    it("answers a read over stalled head streams from the second node when the first refuses its block number", async () => {
        await assertStalledReadPassesANodeThatRefusesItsBlockNumber();
    });

    it("answers a read over stalled head streams from the second node without waiting for a first that is silent on its block number", async () => {
        await assertStalledReadPassesANodeSilentOnItsBlockNumber();
    });

    it("answers two reads sent together over stalled head streams from the second node, neither waiting for a first that is silent on its block number", async () => {
        await assertSimultaneousStalledReadsPassASilentNode();
    });

    it("ends a read pinned to a block no node reaches after four of the block times given when its wait starts", async () => {
        await assertHeadWaitIsFourBlockTimesWhenItStarts();
    });

    it("rejects a read waiting for a node to reach its block when destroyed", async () => {
        await assertDestroyRejectsReadWaitingForABlock();
    });

    it("wakes a read waiting for a node to reach its block when a node connects, and asks that node", async () => {
        await assertConnectingNodeWakesAWaitingRead();
    });

    it("never answers a log read past every node's head with no logs", async () => {
        await assertLogsPastEveryNodesHeadAreNotNoLogs();
    });

    it("reads logs from the next node when the first holds no state for the window's first block", async () => {
        await assertLogReadFailsOverToNodeHoldingTheState();
    });

    it("ends a log read over state no node holds in the typed error that names archive state", async () => {
        await assertLogReadOverStateNoNodeHoldsNamesArchiveState();
    });

    it("sends a log query by block hash or by tag to a node without a state read", async () => {
        await assertLogQueryByBlockHashOrTagIsSentWithoutAStateRead();
    });

    it("sends a read at the latest block to a node without waiting for a head", async () => {
        await assertReadAtLatestIsNotWaitedFor();
    });

    it("passes a transaction's internal error to the caller without sending it to the next node", async () => {
        await assertTransactionInternalErrorIsFinal();
    });

    it("passes an internal error carrying revert data to the caller without failing over", async () => {
        await assertInternalErrorWithRevertDataIsFinal();
    });

    it("rejects a call with a ChainReadFailedError after three passes over the one connected node", async () => {
        await assertNodeInternalErrorWithoutConnectedNextNodeEndsAfterThreePasses();
    });

    it("fails a latest block read over to the next node when the first answers with no block", async () => {
        await assertMissingLatestBlockFailsOver();
    });

    it("answers a latest block read on a second pass when every node first answers with no block", async () => {
        await assertMissingLatestBlockOfEveryNodeAnsweredOnSecondPass();
    });

    it("rejects a latest block read with a ChainReadFailedError when every node answers with no block in three passes", async () => {
        await assertMissingLatestBlockOfEveryNodeEndsAfterThreePasses();
    });

    it("rejects a latest block read with the internal error as the cause when the other node answers with no block", async () => {
        await assertInternalErrorIsTheCauseOverMissingLatestBlock();
    });

    it("answers a block read by an unmined number with no block when no node's head is known", async () => {
        await assertMissingNumberedBlockIsAnswer();
    });

    it("fails a block read over to the next node when the first, with no head known, answers no block at or below another node's pushed head", async () => {
        await assertBlockMissingOnNodeWithNoHeadFailsOverBelowAnotherNodesHead();
    });

    it("answers a block read with no block from a node with no head known when the number is above every node's pushed head", async () => {
        await assertBlockMissingOnNodeWithNoHeadAboveEveryHeadIsAnswer();
    });

    it("warns once per outage of every node and again after a reconnect", async () => {
        await assertOneWarningPerOutageOfEveryNode();
    });

    it("rejects startup over a malformed endpoint before any node opens and without its secret", async () => {
        await assertMalformedEndpointRejectsStartupQuietly();
    });

    it("rejects startup over an invalid signer secret without opening a node", async () => {
        await assertInvalidSecretOpensNoNode();
    });

    it("rejects startup over a log window that is not a positive integer without opening a node", async () => {
        await assertInvalidLogWindowRejectsStartup();
    });

    it("relays each new block once, with its timestamp, from the node sockets without polling", async () => {
        await assertBlockEventsComeFromNodeSockets();
    });

    it("knows the serving node's head only once its own socket pushed one", async () => {
        await assertServingNodeHeadIsItsOwnPushedHead();
    });

    it("forgets the serving node's head when its socket ends and until the reopened one pushes", async () => {
        await assertServingNodeHeadClearedWhenItsSocketEnds();
    });

    it("does not take a head another node pushed for the serving node's", async () => {
        await assertServingNodeHeadIgnoresOtherNodesPushes();
    });

    it("does not keep the old serving node's head after the next node serves", async () => {
        await assertServingNodeHeadNotKeptAcrossAServingNodeSwitch();
    });

    it("relays each matching log once from the node sockets", async () => {
        await assertLogsComeOnceFromNodeSockets();
    });

    it("keeps relaying logs through the next node socket after the first drops", async () => {
        await assertLogsFailOverToNextNodeSocket();
    });

    it("subscribes a reconnected node socket again and relays its logs once", async () => {
        await assertLogsResubscribedOnReconnectedNodeSocket();
    });

    it("does not relay a log 128 or more blocks below the highest relayed log", async () => {
        await assertLogsBelowRememberedBlocksNotDelivered();
    });

    it("leaves no unhandled rejection when destroyed right after a log subscription", async () => {
        await assertDestroyAfterLogSubscriptionStaysQuiet();
    });

    it("unsubscribes every node socket when the last log listener goes", async () => {
        await assertLogUnsubscribeLeavesNoRequest();
    });

    it("leaves no unhandled rejection when a node socket's unsubscribe is answered after destroy", async () => {
        await assertUnsubscribeAnsweredAfterDestroyStaysQuiet();
    });

    it("leaves no unhandled rejection and keeps reading when a node answers an unsubscribe with an error", async () => {
        await assertUnsubscribeErrorAnswerStaysQuiet();
    });

    it("starts the runtime chain context while one of its nodes is unreachable", async () => {
        await assertStartupWithOneUnreachableNode();
    });

    it("fails runtime startup when no node is reachable and names every node", async () => {
        await assertStartupFailsWithoutReachableNode();
    });

    it("rejects the exported chain access startup when no node is reachable and destroys every node", async () => {
        await assertRpcNodesProviderFailsWithoutReachableNode();
    });

    it("starts the runtime chain context without waiting for a silent node", async () => {
        await assertStartupDoesNotWaitForASilentNode();
    });

    it("asks no node for the chain id beyond each node socket's own detection", async () => {
        await assertChainIdAskedOnlyByNodeSockets();
    });
});

describe("readLogPages", () => {
    it("reads logs in ascending windows and hands each window over before reading the next", async () => {
        await assertLogPagesReadInAscendingWindows();
    });

    it("answers a window as failed, not as empty, when the node holds no state for its first block", async () => {
        await assertLogPageOverPrunedStateIsNotNoLogs();
    });

    it("checks the state of every window's first block, not only the first window's", async () => {
        await assertEveryLogWindowChecksItsFirstBlockState();
    });

    it("hands over no page of logs from a node that holds no state for the window's first block", async () => {
        await assertLogPageOverPrunedStateIsNotHandedOverWithItsLogs();
    });

    it("answers the failed window so a retry reads only from there", async () => {
        await assertFailedLogPageAnsweredForRetry();
    });
});
