import { pinnedBlockOf } from "@/evm/p2pRuntime/rpcNodes/MultiRpcProvider";
import { Status } from "@/types";
import { stageRemovedWhileAway } from "@test/fixtures/RemovedWhileAwayStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/**
 * Sites that read the chain and used to take a read that got no answer for a
 * verdict: the channel select, the removal check of a peer that was away, the
 * open negotiation. A read with no answer is no verdict: the site undoes what
 * it set, asks again, or ends without blaming the peer.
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
        expect(
            await validation().getChannelSubscriptionCounts().request()
        ).to.deep.equal([0]);
        // the key and listener were undone: this select is not a no-op
        await validation().restoreChannelListener().request();
        expect(
            await validation().getChannelSubscriptionCounts().request()
        ).to.deep.equal([1]);
    });

    it("a removal check whose chain read got no answer reads again, and ends nothing while the chain still lists the signer", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        const peer = h.getPeer(0);
        const stub = h.control(peer).stub;
        await stub.recordMembershipEndChecks().request();
        // the check's first chain read gets no answer
        await stub.failNextSignerOnChainReads(1).request();

        // a snapshot that lists no one and that the peer never installed
        await h.execOnHost(peer, async (sm) => {
            const emptyBalance = { amount: 0n, data: "0x" };
            await sm.leaveChannelService["dropIfRemovedWhileAway"]({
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
            });
        });

        // the recheck read again and the chain listed the signer
        await waitFor(
            async () =>
                (await stub.getMembershipEndChecks().request())
                    .signerOnChainAnswers.length === 1,
            h.event.protocolEventTimeoutMs()
        );
        const checks = await stub.getMembershipEndChecks().request();
        expect(checks.signerOnChainAnswers).to.deep.equal([true]);
        expect(checks.dropCount).to.equal(0);
        expect(await h.control(peer).query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
    });

    it("a peer removed by a snapshot it never installed, whose first removal check read got no answer, reads again, finds the chain no longer lists it and leaves", async function () {
        const h = TestSession.getHarness();
        const { pausedIndex, releaseLogs } = await stageRemovedWhileAway(h);
        const paused = h.getPeer(pausedIndex);
        const stub = h.control(paused).stub;
        await stub.recordMembershipEndChecks().request();
        await stub.failNextSignerOnChainReads(1).request();

        await releaseLogs([
            "DisputeCommitted",
            "DisputeCommittedWithAuditingData"
        ]);
        await releaseLogs();

        await h.event.waitUntilLeftChannel(pausedIndex);
        const checks = await stub.getMembershipEndChecks().request();
        // the read that got no answer is no verdict; the read after it is
        expect(checks.signerOnChainAnswers).to.include(false);
        expect(checks.signerOnChainAnswers).to.not.include(true);
        expect(checks.dropCount).to.be.greaterThan(0);
        expect(
            h.event.getEventCallCount(pausedIndex, "onLeftChannel")
        ).to.equal(1);
        expect(await h.control(paused).query.getStatus().request()).to.equal(
            Status.SYNCED
        );
    });

    it("an open negotiation whose own channel select read got no answer ends without blaming the counterparty: it is not blacklisted and the pair opens one channel", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-chain-read-site-open-negotiation");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const lower = h.control(h.peers[lowerIndex]);
        const higher = h.control(h.peers[higherIndex]);
        // the lower peer's channel select reads the head once and fails
        await h.chainReads.failNextHeadRead(lowerIndex);

        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);

            await waitFor(
                async () =>
                    (
                        await Promise.all(
                            [lower, higher].map((peer) =>
                                peer.query.getStatus().request()
                            )
                        )
                    ).every((status) => status === Status.PARTICIPATING),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );
            expect(
                await lower.query
                    .isBlacklisted(h.peers[higherIndex].address)
                    .request()
            ).to.equal(false);
            expect(
                await higher.query
                    .isBlacklisted(h.peers[lowerIndex].address)
                    .request()
            ).to.equal(false);
        } finally {
            await h.network.leaveLobby([lowerIndex, higherIndex], topic);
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
