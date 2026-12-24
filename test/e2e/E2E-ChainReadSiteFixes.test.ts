import { pinnedBlockOf } from "@/evm/p2pRuntime/rpcNodes/MultiRpcProvider";
import { recordHostErrors } from "@test/fixtures/BotConnectionFixesStaging";
import { CHAIN_READ_FAILED_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import { stageRemovedWhileAway } from "@test/fixtures/RemovedWhileAwayStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/**
 * Sites that read the chain and used to take a read that got no answer for a
 * verdict: the channel select, the removal check of a peer that was away, the
 * open negotiation. A read that no RPC provider answers is no verdict: the
 * channel select undoes what it set; the removal check and the open
 * negotiation fail fatally, blaming no peer.
 */
/**
 * Seconds of chain fallback time for a test that leaves its channel without
 * a block for longer than the default first-block timeout window.
 */
const IDLE_CHANNEL_FALLBACK_TIME = 60;

describe("E2E: chain read sites", function () {
    it("a channel select whose head read fails leaves no listener set: the next select of the channel subscribes it", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        const validation = () => h.control(h.getPeer(0)).validation;
        expect(
            await validation().getChannelSubscriptionCounts().request()
        ).to.deep.equal([1]);
        await validation().clearChannelListener().request();
        await h.chainReads.failNextHeadRead(0);

        const failure = await validation()
            .restoreChannelListener()
            .request()
            .then(
                () => undefined,
                (error: unknown) => error
            );

        expect(failure).to.be.instanceOf(Error);
        // a read no RPC provider answers is also reported as fatal
        await TestSession.expectFirstDetachedError({
            includes: CHAIN_READ_FAILED_MESSAGE,
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        expect(
            await validation().getChannelSubscriptionCounts().request()
        ).to.deep.equal([0]);
        // the key and listener were undone: this select is not a no-op
        await validation().restoreChannelListener().request();
        expect(
            await validation().getChannelSubscriptionCounts().request()
        ).to.deep.equal([1]);
    });

    it("a peer removed by a snapshot it never installed, whose removal check read no RPC provider answers, is fatal: the runtime's error funnel reports the chain read failure", async function () {
        const h = TestSession.getHarness();
        const { pausedIndex, releaseLogs } = await stageRemovedWhileAway(h);
        const paused = h.getPeer(pausedIndex);
        const hostErrors = recordHostErrors(paused);
        try {
            await h
                .control(paused)
                .stub.failNextSignerOnChainReads(1)
                .request();

            await releaseLogs([
                "DisputeCommitted",
                "DisputeCommittedWithAuditingData"
            ]);
            await releaseLogs();

            await waitFor(
                async () =>
                    hostErrors.errors.some((message) =>
                        message.includes("stubbed signer on chain read failure")
                    ),
                h.event.protocolEventTimeoutMs()
            );
        } finally {
            hostErrors.remove();
        }
    });

    it("an open negotiation whose own channel select read no RPC provider answers is fatal at that peer: the runtime's error funnel reports the chain read failure and neither peer blacklists the other", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-chain-read-site-open-negotiation");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const hostErrors = recordHostErrors(h.peers[lowerIndex]);
        // the lower peer's channel select reads the head once and fails
        await h.chainReads.failNextHeadRead(lowerIndex);

        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await waitFor(
                async () =>
                    hostErrors.errors.some((message) =>
                        message.includes("stubbed head read failure")
                    ),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            );
            for (const [index, other] of [
                [lowerIndex, higherIndex],
                [higherIndex, lowerIndex]
            ])
                expect(
                    await h
                        .control(h.peers[index])
                        .query.isBlacklisted(h.peers[other].address)
                        .request()
                ).to.equal(false);
        } finally {
            hostErrors.remove();
            // the application stops a runtime its error funnel reports, as
            // the lower peer's: its lobby join never ends otherwise
            await h.peers[lowerIndex].p2pInstance.dispose();
            await h.network.leaveLobby([higherIndex], topic);
        }
    });

    it("a peer whose first RPC node lags its own pushed head reads pinned blocks through the second node and takes a join's events: no event is dropped and the watermark follows", async function () {
        const h = TestSession.getHarness();
        const proxied = 2;
        await h.lifecycle.start(3, 0, {
            rpcNodeProxiesByPeer: { [proxied]: 2 },
            // the nodes serve the pinned reads and the events, not the light client
            rpcNodeProxiesWithoutLightClient: { [proxied]: [0, 1] },
            // the lag holds the channel idle past the default first-block window
            timeConfig: { chainFallbackTime: IDLE_CHANNEL_FALLBACK_TIME }
        });
        const [first, second] = h.getRpcNodeProxies(proxied);
        const validation = h.control(h.getPeer(proxied)).validation;
        const callsBefore = h.event.getEventCallCount(
            proxied,
            "onInboundMessagesProcessed"
        );
        // both nodes push a head, so the provider knows the first node's head
        const pushedBefore = [first, second].map(
            (proxy) => proxy.sentNotifications.length
        );
        await h.rpcStub.mineTransferBlock();
        await waitFor(() =>
            [first, second].every(
                (proxy, index) =>
                    proxy.sentNotifications.length > pushedBefore[index]
            )
        );
        await h.event.settleContractEvents(proxied);
        const lagHead =
            await h.channelManager.runner!.provider!.getBlockNumber();
        const pinnedPastLag = (proxy: typeof first) =>
            proxy.forwardedRequests.filter(
                ({ method, params }) =>
                    (Array.isArray(params)
                        ? (pinnedBlockOf(method, params) ?? -1)
                        : -1) > lagHead
            );
        // the first node stops pushing: its head, and the logs it streams, stay at the lag
        const held = first.holdNotifications("eth_subscription");
        try {
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(0).address
            });
            await h.event.settleContractEvents(proxied);
            const [log] = (
                await h.channelManager.queryFilter(
                    h.channelManager.filters.InboundMessagesProcessed(
                        h.channelId
                    )
                )
            ).slice(-1);

            await waitFor(
                async () =>
                    ((await validation.getEventWatermark().request()) ?? -1) >=
                    log.blockNumber
            );
            expect(
                h.event.getEventCallCount(proxied, "onInboundMessagesProcessed")
            ).to.equal(callsBefore + 1);
            // a read the runtime pins to the event's block, past the first node's head
            const participants = await h.execOnHost(
                h.getPeer(proxied),
                async (sm, { blockNumber }) =>
                    (
                        await sm.stateChannelManagerContract.getParticipants(
                            sm.channelId,
                            { blockTag: blockNumber }
                        )
                    ).length,
                { blockNumber: log.blockNumber }
            );
            expect(participants).to.be.greaterThan(0);
            // no read pinned past the lag went to the first node; the second served it
            expect(pinnedPastLag(first)).to.deep.equal([]);
            expect(pinnedPastLag(second)).not.to.deep.equal([]);
        } finally {
            held.release();
        }
    });
});
