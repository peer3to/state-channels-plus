import { compareAddresses } from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationHelpers";
import { RPC_GUARD_REJECTION_ERROR } from "@/rpc/Rpc";
import { Status } from "@/types";
import { isEngagedStatus } from "@/types/flags";
import type { Hash } from "@/types/types";
import type { RecordedLiveBlockDelivery } from "@test/fixtures/customRpc/harnessControl/services/stub/node/LiveBlockRetentionRecorder";
import {
    addObserverWithHeldInitialSync,
    openWithHeldFounderGenesis,
    readLiveBlockRetention,
    wrongForkBlock
} from "@test/fixtures/LiveBlockRetentionStaging";
import {
    connectOutsideLobby,
    lobbyPair,
    OPENING_WINDOW_SECONDS,
    readEarlyBlocks,
    sendEarlyBlock,
    stubOpeningThatNeverLands,
    waitForAttempt
} from "@test/fixtures/PendingOpeningStaging";
import { runtimeIsClosed } from "@test/fixtures/RuntimeRootObservation";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

describe("WaitForSyncStatusGuard", function () {
    it("a live block received during the initial sync is retained, starts no second sync, and is applied after SYNCED without a resend", async function () {
        const h = MathTestSession.getHarness();
        const { observer, forkId, heldHeight, release, spectateRequests } =
            await addObserverWithHeldInitialSync(h, "install");
        const participant = h.control(h.getPeer(0)).query;
        const query = h.control(observer).query;
        let live = heldHeight + 1;
        try {
            // the payload is fixed at heldHeight or below: this block reaches
            // the observer only as live gossip from the participants
            await h.transition.advanceState({ count: 1, waitForPeers: [0, 1] });
            live = Number(
                await participant.getLatestBlockHeight(forkId).request()
            );
            expect(live).to.equal(heldHeight + 1);
            await waitFor(async () =>
                (await readLiveBlockRetention(h, observer)).deliveries.some(
                    (delivery) => delivery.height === live
                )
            );
            const held = await readLiveBlockRetention(h, observer);
            expect(held.retainedCount).to.be.greaterThan(0);
            expect(
                held.deliveries.flatMap((delivery) => delivery.intakes)
            ).to.deep.equal([]);
            expect(
                isEngagedStatus(
                    await h.control(observer).query.getStatus().request()
                )
            ).to.equal(false);
            expect(await spectateRequests()).to.equal(1);
        } finally {
            await release();
        }

        await h.event.waitUntilPeerStatus(observer.index, Status.SYNCED);
        await waitFor(
            async () =>
                Number(await query.getLatestBlockHeight(forkId).request()) ===
                live,
            h.event.protocolEventTimeoutMs()
        );
        // the held sync went on and set SYNCED; the observer holds the
        // participants' block at the live height (blocks below its final
        // point are pruned)
        expect(await query.getBlockHashAt(forkId, live).request()).to.equal(
            await participant.getBlockHashAt(forkId, live).request()
        );
        const after = await readLiveBlockRetention(h, observer);
        const liveDeliveries = after.deliveries.filter(
            (delivery) => delivery.height === live
        );
        const firstIntake = liveDeliveries
            .flatMap((delivery) =>
                delivery.intakes.map((intake) => ({ delivery, intake }))
            )
            .sort((a, b) => a.intake.sequence - b.intake.sequence)[0];
        // the block first reached intake as a retained RPC released by the
        // guard once synced, not as a copy the participants sent again
        expect(firstIntake, "live block intake").to.not.be.undefined;
        expect(isEngagedStatus(firstIntake.delivery.arrivalStatus)).to.equal(
            false
        );
        expect(firstIntake.intake.run).to.equal(2);
        expect(isEngagedStatus(firstIntake.intake.status)).to.equal(true);
        expect(after.retainedCount).to.equal(0);
        expect(await spectateRequests()).to.equal(1);
        expect(
            Number(await participant.getLatestBlockHeight(forkId).request())
        ).to.equal(live);
        await MathTestSession.settleDetached();
    });

    it("a retained stale block and a retained wrong-fork block go through normal validation after SYNCED and are not applied", async function () {
        const h = MathTestSession.getHarness();
        const { observer, forkId, heldHeight, release } =
            await addObserverWithHeldInitialSync(h, "install");
        const sender = h.getPeer(1);
        const query = h.control(observer).query;
        const stale = await h
            .control(sender)
            .query.getLatestBlockBundle(forkId)
            .request();
        if (!stale) throw new Error("Expected the participant's latest block");
        expect(stale.height).to.equal(heldHeight);
        const wrongFork = await wrongForkBlock(h, sender, heldHeight + 1);
        try {
            for (const encoded of [
                stale.encodedBlockConfirmation,
                wrongFork.encoded
            ])
                await h
                    .control(sender)
                    .byzantine.sendBlockConfirmation(encoded, observer.address)
                    .request();
            await waitFor(
                async () =>
                    (await readLiveBlockRetention(h, observer)).retainedCount >=
                    2
            );
            const held = await readLiveBlockRetention(h, observer);
            expect(
                held.deliveries.flatMap((delivery) => delivery.intakes)
            ).to.deep.equal([]);
        } finally {
            await release();
        }

        await h.event.waitUntilPeerStatus(observer.index, Status.SYNCED);
        const sent = (deliveries: RecordedLiveBlockDelivery[]) =>
            deliveries.filter(
                (delivery) =>
                    (delivery.forkId === forkId &&
                        delivery.height === heldHeight) ||
                    delivery.forkId === wrongFork.forkId
            );
        await waitFor(
            async () =>
                sent((await readLiveBlockRetention(h, observer)).deliveries)
                    .filter((delivery) => delivery.runs > 1)
                    .every((delivery) => delivery.intakes.length > 0),
            h.event.protocolEventTimeoutMs()
        );
        const after = await readLiveBlockRetention(h, observer);
        const released = sent(after.deliveries).filter(
            (delivery) => delivery.runs > 1
        );
        // both explicit copies were retained and released into intake
        expect(
            released.some((delivery) => delivery.forkId === wrongFork.forkId)
        ).to.equal(true);
        expect(
            released.some((delivery) => delivery.blockHash === stale.hash)
        ).to.equal(true);
        for (const delivery of released)
            expect(isEngagedStatus(delivery.intakes[0].status)).to.equal(true);
        // neither changed the observer's state: the stale copy is a known
        // block, the wrong-fork block is never stored or adopted
        expect(
            Number(await query.getLatestBlockHeight(forkId).request())
        ).to.equal(heldHeight);
        expect(
            await query.getLatestBlockHeight(wrongFork.forkId).request()
        ).to.equal(null);
        expect(await query.getForkId().request()).to.equal(forkId);
        await MathTestSession.settleDetached();
    });

    it("an abort during the initial sync drops the retained live blocks without running them", async function () {
        const h = MathTestSession.getHarness();
        const { observer, forkId, heldHeight, release, spectateRequests } =
            await addObserverWithHeldInitialSync(h, "failingResponse");
        // keeps the control RPC reachable after the abort
        const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
            observer.index
        );
        try {
            try {
                await h.transition.advanceState({
                    count: 1,
                    waitForPeers: [0, 1]
                });
                await waitFor(async () =>
                    (await readLiveBlockRetention(h, observer)).deliveries.some(
                        (delivery) =>
                            delivery.forkId === forkId &&
                            delivery.height === heldHeight + 1
                    )
                );
                expect(
                    (await readLiveBlockRetention(h, observer)).retainedCount
                ).to.be.greaterThan(0);
            } finally {
                // the held sync answer fails: the initial sync aborts the runtime
                await release();
            }

            await h.event.waitForPeers("onAbort", [observer.index], 1);
            const after = await readLiveBlockRetention(h, observer);
            expect(after.retainedCount).to.equal(0);
            expect(after.deliveries.length).to.be.greaterThan(0);
            for (const delivery of after.deliveries) {
                expect(delivery.runs).to.equal(1);
                expect(delivery.intakes).to.deep.equal([]);
            }
            expect(await spectateRequests()).to.equal(1);
        } finally {
            await releaseDisposal();
        }
        await waitFor(
            () => runtimeIsClosed(observer.p2pInstance),
            h.event.protocolEventTimeoutMs()
        );
        // the aborted runtime's connect settles false
        await MathTestSession.settleDetached({
            expectedErrorIncludes: "connectToChannel failed"
        });
    });

    it("a retained block sent as a request gets no failure response while held and exactly one response after SYNCED", async function () {
        const h = MathTestSession.getHarness();
        const { observer, forkId, heldHeight, release } =
            await addObserverWithHeldInitialSync(h, "install");
        const sender = h.getPeer(1);
        const stale = await h
            .control(sender)
            .query.getLatestBlockBundle(forkId)
            .request();
        if (!stale) throw new Error("Expected the participant's latest block");
        expect(stale.height).to.equal(heldHeight);
        const requested = (deliveries: RecordedLiveBlockDelivery[]) =>
            deliveries.filter(
                (delivery) =>
                    delivery.request && delivery.blockHash === stale.hash
            );
        const outcome = h
            .control(sender)
            .byzantine.requestBlockConfirmation(
                stale.encodedBlockConfirmation,
                observer.address
            )
            .request();
        let settled = false;
        const markSettled = () => {
            settled = true;
        };
        void outcome.then(markSettled, markSettled);
        try {
            await waitFor(
                async () =>
                    requested(
                        (await readLiveBlockRetention(h, observer)).deliveries
                    ).length > 0
            );
            const held = await readLiveBlockRetention(h, observer);
            expect(held.retainedCount).to.be.greaterThan(0);
            const [delivery] = requested(held.deliveries);
            expect(delivery.runs).to.equal(1);
            expect(delivery.intakes).to.deep.equal([]);
            // the guard failed the request and retained it: no failure
            // response went back and the sender still waits
            expect(delivery.responses).to.deep.equal([]);
            expect(settled).to.equal(false);
            expect(
                isEngagedStatus(
                    await h.control(observer).query.getStatus().request()
                )
            ).to.equal(false);
        } finally {
            await release();
        }

        await h.event.waitUntilPeerStatus(observer.index, Status.SYNCED);
        // the sender's request settles with the response of the re-run
        expect(await outcome).to.deep.equal({ ok: true });
        const after = await readLiveBlockRetention(h, observer);
        const [delivery] = requested(after.deliveries);
        expect(requested(after.deliveries)).to.have.length(1);
        expect(delivery.runs).to.equal(2);
        expect(delivery.intakes.map((intake) => intake.run)).to.deep.equal([2]);
        expect(delivery.responses).to.deep.equal([{ ok: true }]);
        expect(
            after.deliveries
                .flatMap((recorded) => recorded.responses)
                .some(
                    (response) => response.error === RPC_GUARD_REJECTION_ERROR
                )
        ).to.equal(false);
        expect(after.retainedCount).to.equal(0);
        await MathTestSession.settleDetached();
    });

    it("a live block retained while a founder's genesis install is held is released by the direct move to PARTICIPATING and applied", async function () {
        const h = MathTestSession.getHarness();
        const { founder, forkId, release } =
            await openWithHeldFounderGenesis(h);
        const participant = h.control(h.getPeer(0)).query;
        const founderQuery = h.control(founder).query;
        let live = 0;
        try {
            await h.transition.advanceState({ count: 1, waitForPeers: [0, 1] });
            live = Number(
                await participant.getLatestBlockHeight(forkId).request()
            );
            // the first produced block of the channel, on the genesis block zero
            expect(live).to.equal(1);
            await waitFor(async () =>
                (await readLiveBlockRetention(h, founder)).deliveries.some(
                    (delivery) =>
                        delivery.forkId === forkId && delivery.height === live
                )
            );
            const held = await readLiveBlockRetention(h, founder);
            expect(held.retainedCount).to.be.greaterThan(0);
            expect(
                held.deliveries.flatMap((delivery) => delivery.intakes)
            ).to.deep.equal([]);
            expect(
                isEngagedStatus(await founderQuery.getStatus().request())
            ).to.equal(false);
        } finally {
            await release();
        }

        await h.event.waitUntilPeerStatus(founder.index, Status.PARTICIPATING);
        await waitFor(
            async () =>
                Number(
                    await founderQuery.getLatestBlockHeight(forkId).request()
                ) === live,
            h.event.protocolEventTimeoutMs()
        );
        const after = await readLiveBlockRetention(h, founder);
        const firstIntake = after.deliveries
            .filter(
                (delivery) =>
                    delivery.forkId === forkId && delivery.height === live
            )
            .flatMap((delivery) =>
                delivery.intakes.map((intake) => ({ delivery, intake }))
            )
            .sort((a, b) => a.intake.sequence - b.intake.sequence)[0];
        // the block first reached intake as the guard's re-run, released by
        // the genesis install moving the founder straight to PARTICIPATING
        expect(firstIntake, "live block intake").to.not.be.undefined;
        expect(isEngagedStatus(firstIntake.delivery.arrivalStatus)).to.equal(
            false
        );
        expect(firstIntake.intake.run).to.equal(2);
        expect(firstIntake.intake.status).to.equal(Status.PARTICIPATING);
        expect(after.retainedCount).to.equal(0);
        await MathTestSession.settleDetached();
    });

    describe("a block sent before this node observes the opening", function () {
        it("the opening never lands → the matched peer and an unmatched peer that sent blocks are both blacklisted and all their blocks are dropped", async function () {
            const h = MathTestSession.getHarness();
            await h.setup(3, { autoConnect: false });
            const { lower, higher: receiver } = lobbyPair(h);
            const outsider = h.getPeer(2);
            const senders = [lower, outsider];
            const topic = ethers.id("early-block-never-opened");
            await h
                .control(receiver)
                .stub.stubRecordLiveBlockRetention()
                .request();
            // a lobby negotiation admits no new peer: connected before it
            await connectOutsideLobby(h, outsider, receiver);
            const opening = await stubOpeningThatNeverLands(h);
            try {
                await h.network.joinLobby([lower.index, receiver.index], topic);
                await opening.waitUntilSigned();
                const { channelId } = await waitForAttempt(h, receiver);
                const hashes = [
                    await sendEarlyBlock(h, lower, receiver, channelId, 1),
                    await sendEarlyBlock(h, outsider, receiver, channelId, 1),
                    await sendEarlyBlock(h, lower, receiver, channelId, 2)
                ];
                expect(
                    await readEarlyBlocks(h, receiver, hashes, senders)
                ).to.deep.equal({
                    queued: [true, true, true],
                    intakes: [1, 1, 1],
                    retainedCount: 0,
                    blacklisted: [false, false]
                });

                await opening.expire();
                expect(
                    await readEarlyBlocks(h, receiver, hashes, senders)
                ).to.deep.equal({
                    queued: [false, false, false],
                    intakes: [1, 1, 1],
                    retainedCount: 0,
                    blacklisted: [true, true]
                });
            } finally {
                await opening.release();
                await h.network.leaveLobby(
                    [lower.index, receiver.index],
                    topic
                );
            }
        });

        it("the opening never lands and the runtime then opens another channel → the block does not run there", async function () {
            const h = MathTestSession.getHarness();
            await h.setup(3, { autoConnect: false });
            const { lower: sender, higher: receiver } = lobbyPair(h);
            const nextPeer = h.getPeer(2);
            const topic = ethers.id("early-block-previous-channel");
            const nextTopic = ethers.id("early-block-next-channel");
            await h
                .control(receiver)
                .stub.stubRecordLiveBlockRetention()
                .request();
            const opening = await stubOpeningThatNeverLands(h);
            let channelId: string;
            let hash: Hash;
            try {
                await h.network.joinLobby(
                    [sender.index, receiver.index],
                    topic
                );
                await opening.waitUntilSigned();
                ({ channelId } = await waitForAttempt(h, receiver));
                hash = await sendEarlyBlock(h, sender, receiver, channelId, 1);
                await opening.expire();
            } finally {
                await opening.release();
                await h.network.leaveLobby(
                    [sender.index, receiver.index],
                    topic
                );
            }

            await h.network.joinLobby(
                [receiver.index, nextPeer.index],
                nextTopic
            );
            await h.event.waitUntilPeerStatus(
                receiver.index,
                Status.PARTICIPATING
            );
            expect(
                await h.control(receiver).query.getChannelId().request()
            ).to.not.equal(channelId);
            // one intake: in the channel it was sent for
            expect(
                await readEarlyBlocks(h, receiver, [hash], [sender, nextPeer])
            ).to.deep.equal({
                queued: [false],
                intakes: [1],
                retainedCount: 0,
                blacklisted: [true, false]
            });
            await h.event.waitUntilPeerStatus(
                nextPeer.index,
                Status.PARTICIPATING
            );
        });

        it("a targeted channel is opened by another pair, and this node's own attempt expires on a chain view without that opening → the block stays queued and its sender gets no verdict; once this node observes the opening, it holds the block", async function () {
            const h = MathTestSession.getHarness();
            await h.setup(4, { autoConnect: false });
            // the first pair's opening never lands, the second pair's does
            const { lower, higher: receiver } = lobbyPair(h);
            const pair = h.peers
                .slice(2)
                .sort((a, b) => compareAddresses(a.address, b.address));
            const [sender] = pair;
            const channelId = ethers.id("targeted-opened-by-another-pair");
            const { query } = h.control(receiver);
            // a lobby negotiation admits no new peer: connected before it
            await connectOutsideLobby(h, sender, receiver);
            const connect = (peer: typeof receiver, autoOpen = true) =>
                peer.p2pInstance.p2pSigner.connectToChannel(channelId, {
                    autoOpen
                });
            const opening = await stubOpeningThatNeverLands(h);
            const lags: { release: () => Promise<boolean> }[] = [];
            try {
                const attempts = [lower, receiver].map((peer) => connect(peer));
                await opening.waitUntilSigned();
                await opening.waitUntilPastDeadline();
                for (const { index } of [lower, receiver])
                    lags.push(await h.rpcStub.lagChainView(index));

                expect(
                    await Promise.all(pair.map((peer) => connect(peer)))
                ).to.deep.equal([true, true]);
                for (const { index } of pair)
                    await h.rpcStub.suppressTimeoutCheck(index);
                await h.transition.submit(
                    sender,
                    (contract) => contract.add(1),
                    { waitForTurn: true, waitForSync: false }
                );
                const senderQuery = h.control(sender).query;
                const forkId = await senderQuery.getForkId().request();
                const hash = await senderQuery
                    .getBlockHashAt(forkId, 1)
                    .request();
                if (!hash) throw new Error("Expected the sender's block");
                await waitFor(() => query.isBlockQueued(hash).request());
                const isQueuedAndBlacklisted = () =>
                    Promise.all([
                        query.isBlockQueued(hash).request(),
                        query.isBlacklisted(sender.address).request()
                    ]);

                await opening.expire();
                expect(await Promise.all(attempts)).to.deep.equal([
                    false,
                    false
                ]);
                expect(await isQueuedAndBlacklisted()).to.deep.equal([
                    true,
                    false
                ]);

                for (const lag of lags.splice(0)) await lag.release();
                expect(await connect(receiver, false)).to.equal(true);
                await waitFor(
                    async () =>
                        (await query.getLatestBlockHash(forkId).request()) ===
                        hash,
                    h.event.protocolEventTimeoutMs()
                );
                expect(await isQueuedAndBlacklisted()).to.deep.equal([
                    false,
                    false
                ]);
            } finally {
                for (const lag of lags) await lag.release();
                await opening.release();
            }
        });

        it("the block arrives before this node selected the negotiated channel → it is dropped, never runs in the channel, and its sender gets no verdict", async function () {
            const h = MathTestSession.getHarness();
            await h.setup(2, { autoConnect: false });
            const { lower: receiver, higher: sender } = lobbyPair(h);
            const topic = ethers.id("early-block-before-selection");
            const { query, stub } = h.control(receiver);
            await stub.stubRecordLiveBlockRetention().request();
            const hash = await h.rpcStub.withHeldNegotiationReplies(
                [sender.index],
                "exchangeTerms",
                async () => {
                    await h.network.joinLobby(
                        [receiver.index, sender.index],
                        topic
                    );
                    const { channelId } = await waitForAttempt(h, receiver);
                    expect(await query.getChannelId().request()).to.equal(
                        ethers.ZeroHash
                    );
                    return sendEarlyBlock(h, sender, receiver, channelId, 1);
                }
            );
            await h.event.waitUntilPeerStatus(
                receiver.index,
                Status.PARTICIPATING
            );
            await h.event.waitUntilPeerStatus(
                sender.index,
                Status.PARTICIPATING
            );
            expect(
                await readEarlyBlocks(h, receiver, [hash], [sender])
            ).to.deep.equal({
                queued: [false],
                intakes: [0],
                retainedCount: 0,
                blacklisted: [false]
            });
        });

        it("the attempt ends before a deadline exists → the block is dropped and its sender gets no verdict", async function () {
            const h = MathTestSession.getHarness();
            await h.setup(2, { autoConnect: false });
            const { lower: sender, higher: receiver } = lobbyPair(h);
            const topic = ethers.id("early-block-attempt-ended");
            const { query, stub } = h.control(receiver);
            await stub.stubRecordLiveBlockRetention().request();
            // the sender signs its terms: only their expiry ends its attempt
            await h
                .control(sender)
                .stub.stubShortOpeningDeadline(OPENING_WINDOW_SECONDS)
                .request();
            await h.rpcStub.withHeldNegotiationReplies(
                [receiver.index],
                "openProposal",
                async () => {
                    await h.network.joinLobby(
                        [sender.index, receiver.index],
                        topic
                    );
                    const attempt = await waitForAttempt(h, receiver);
                    await waitFor(
                        async () =>
                            (await query.getChannelId().request()) ===
                            attempt.channelId
                    );
                    const hash = await sendEarlyBlock(
                        h,
                        sender,
                        receiver,
                        attempt.channelId,
                        1
                    );
                    expect(await query.isBlockQueued(hash).request()).to.equal(
                        true
                    );
                    await h.byzantine.sendRawNegotiationRpc(
                        sender.index,
                        receiver.index,
                        "abort",
                        [
                            attempt.attemptNonce,
                            attempt.selectorChallenge,
                            attempt.advertiserChallenge,
                            "peer left the negotiation"
                        ]
                    );
                    await waitFor(
                        async () =>
                            (await query.getNegotiationAttempt().request())
                                ?.attemptNonce !== attempt.attemptNonce
                    );
                    expect(
                        await readEarlyBlocks(h, receiver, [hash], [sender])
                    ).to.deep.equal({
                        queued: [false],
                        intakes: [1],
                        retainedCount: 0,
                        blacklisted: [false]
                    });
                }
            );
            await h.network.leaveLobby([sender.index, receiver.index], topic);
        });

        it("the opening is observed late → the block runs then, and its sender keeps its connection", async function () {
            const h = MathTestSession.getHarness();
            await h.setup(2, { autoConnect: false });
            // the lower address writes the first block
            const { lower: sender, higher: receiver } = lobbyPair(h);
            const topic = ethers.id("early-block-late-opening");
            const { query, stub } = h.control(receiver);
            await stub.stubRecordLiveBlockRetention().request();
            const releaseLogs = await h.rpcStub.holdContractLogs(
                receiver.index
            );
            await h.network.joinLobby([sender.index, receiver.index], topic);
            await h.event.waitUntilPeerStatus(
                sender.index,
                Status.PARTICIPATING
            );
            await h.rpcStub.suppressTimeoutCheck(sender.index);
            await h.transition.submit(sender, (contract) => contract.add(1), {
                waitForTurn: true,
                waitForSync: false
            });
            const forkId = await h.control(sender).query.getForkId().request();
            const hash = await h
                .control(sender)
                .query.getBlockHashAt(forkId, 1)
                .request();
            if (!hash) throw new Error("Expected the sender's block");
            await waitFor(() => query.isBlockQueued(hash).request());
            expect(await query.getStatus().request()).to.equal(
                Status.NOT_OPENED
            );

            expect(await releaseLogs()).to.deep.equal([]);
            await waitFor(
                async () =>
                    (await query.getLatestBlockHash(forkId).request()) === hash,
                h.event.protocolEventTimeoutMs()
            );
            expect(
                await readEarlyBlocks(h, receiver, [hash], [sender])
            ).to.deep.equal({
                queued: [false],
                intakes: [1],
                retainedCount: 0,
                blacklisted: [false]
            });
            expect(
                await query.isTransportClosed(sender.address).request()
            ).to.equal(false);
            await MathTestSession.settleDetached();
        });
    });
});
