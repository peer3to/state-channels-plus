import { TransportType } from "@/transport/TransportType";
import { Status } from "@/types";
import { Codec, Type, sleep } from "@/utils";
import { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { withSpentLowerDeposit } from "@test/fixtures/SpentDepositStaging";
import {
    MathTestSession as TestSession,
    resolveTestTimeConfig
} from "@test/harness";
import {
    DEPLOYED_VALUE_MATH_HARNESS_DEPLOYMENT,
    OPENING_DATA_MATH_HARNESS_DEPLOYMENT
} from "@test/harness/core/defaultMathHarnessDeployment";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import { decodeMathState, encodeMathState } from "@test/utils/mathHarnessAbi";
import { waitFor } from "@test/utils/waitFor";
import { DeployedValueMathConsumerFacet__factory } from "@typechain-types";
import { expect } from "chai";
import { ethers } from "ethers";

describe("E2E: lobby matching", function () {
    it("matches two authenticated peers, derives one ID, and opens one channel", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-matching-topic");
        const before = await Promise.all(
            h.peers.map((peer) =>
                h.control(peer).query.getChannelId().request()
            )
        );
        expect(before).to.deep.equal([ethers.ZeroHash, ethers.ZeroHash]);
        const transactionCountsBefore = await Promise.all(
            h.peers.map((peer) => h.provider.getTransactionCount(peer.address))
        );

        // Both attempts are read while the terms exchange is parked.
        let attempts: Array<{
            peerAddress: string;
            channelId: string;
            attemptNonce: string;
            localOpeningSignatureIssued: boolean;
        }> = [];
        await h.rpcStub.withHeldNegotiationReplies(
            [0, 1],
            "exchangeTerms",
            async () => {
                await h.network.joinLobby([0, 1], topic);
                await waitFor(
                    async () => {
                        const values = await Promise.all(
                            h.peers.map((peer) =>
                                h
                                    .control(peer)
                                    .query.getNegotiationAttempt()
                                    .request()
                            )
                        );
                        if (values.every(Boolean)) {
                            attempts = values.filter(
                                (value): value is NonNullable<typeof value> =>
                                    !!value
                            );
                            return true;
                        }
                        return false;
                    },
                    h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    }),
                    200
                );
            }
        );

        let channelIds: string[] = [];
        await waitFor(
            async () => {
                channelIds = await Promise.all(
                    h.peers.map((peer) =>
                        h.control(peer).query.getChannelId().request()
                    )
                );
                return (
                    channelIds[0] !== ethers.ZeroHash &&
                    channelIds[0] === channelIds[1]
                );
            },
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
            200
        );
        expect(channelIds[0]).to.equal(channelIds[1]);
        expect(channelIds[0]).not.to.equal(ethers.ZeroHash);

        await waitFor(
            () =>
                h
                    .control(h.peers[0])
                    .query.isChannelOpen(channelIds[0])
                    .request(),
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
            50
        );
        const registry = await h
            .control(h.peers[0])
            .query.getOpenChannelIds()
            .request();
        expect(registry).to.include(channelIds[0]);
        expect(new Set(registry).size).to.equal(registry.length);
        expect(attempts).to.have.length(2);
        const lowerIndex = h.network.lobbyRoleIndices()[0];
        let transactionCountsAfter: number[] = [];
        const higherIndex = 1 - lowerIndex;
        await waitFor(
            async () => {
                transactionCountsAfter = await Promise.all(
                    h.peers.map((peer) =>
                        h.provider.getTransactionCount(peer.address)
                    )
                );
                return (
                    transactionCountsAfter[higherIndex] ===
                    transactionCountsBefore[higherIndex] + 1
                );
            },
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
            200
        );
        expect(transactionCountsAfter[higherIndex]).to.equal(
            transactionCountsBefore[higherIndex] + 1
        );
        expect(transactionCountsAfter[lowerIndex]).to.equal(
            transactionCountsBefore[lowerIndex]
        );

        await waitFor(
            async () => {
                const statuses = await Promise.all(
                    h.peers.map((peer) =>
                        h.control(peer).query.getStatus().request()
                    )
                );
                return statuses.every(
                    (status) => status === Status.PARTICIPATING
                );
            },
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
            200
        );
        await waitFor(
            async () => {
                const availability = await Promise.all(
                    h.peers.map((peer) =>
                        h.control(peer).query.getLobbyAvailability().request()
                    )
                );
                return availability.every(({ topic }) => topic === undefined);
            },
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
            200
        );

        await h.transition.advanceState({ count: 1 });
        // block one, the first produced block after genesis block zero
        await h.assert.sync.blockHeight({ expectedHeight: 1 });
    });

    it("opens a channel whose genesis depends on opening data both peers derive, and both sign its first block", async function () {
        // a standalone harness: its consumer folds the opening data into the genesis
        const h = new MathPeerTestHarness(OPENING_DATA_MATH_HARNESS_DEPLOYMENT);
        try {
            await h.setup(2, {
                autoConnect: false,
                customRpcManifest: {
                    module: `${__dirname}/../fixtures/customRpc/OpeningDataRpcManifest.ts`
                }
            });
            const openingTimeoutMs = h.event.protocolEventTimeoutMs({
                withFirstBlockGrace: true
            });

            await h.network.joinLobby(
                [0, 1],
                ethers.id("e2e-lobby-opening-data")
            );
            await waitFor(
                async () => {
                    const statuses = await Promise.all(
                        h.peers.map((peer) =>
                            h.control(peer).query.getStatus().request()
                        )
                    );
                    return statuses.every(
                        (status) => status === Status.PARTICIPATING
                    );
                },
                openingTimeoutMs,
                200
            );

            const channelIds = await Promise.all(
                h.peers.map((peer) =>
                    h.control(peer).query.getChannelId().request()
                )
            );
            expect(channelIds[0]).to.equal(channelIds[1]);
            const { forkId, snapshotData } =
                await h.channelManager.getStateSnapshot(channelIds[0]);
            // the recorded genesis is the one of the opening's own joins and data, not of empty data
            const [opened] = await h.channelManager.queryFilter(
                h.channelManager.filters.ChannelOpened(channelIds[0])
            );
            const [deposited] = await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(channelIds[0])
            );
            const joins = deposited.args.messageBlock.messages.map((message) =>
                Codec.decode(message.data, Type.JoinChannel)
            );
            const genesisHashOf = async (openingData: string) =>
                ethers.keccak256(
                    await h.channelManager.openChannelGenesis(
                        joins,
                        openingData
                    )
                );
            expect(joins).to.have.length(2);
            expect(await genesisHashOf(opened.args.openingData)).to.equal(
                snapshotData.stateMachineStateHash
            );
            expect(await genesisHashOf("0x")).to.not.equal(
                snapshotData.stateMachineStateHash
            );
            for (const peer of h.peers) {
                const { query } = h.control(peer);
                expect(await query.getForkId().request()).to.equal(forkId);
                expect(
                    await query.getLiveStateMachineStateHash().request()
                ).to.equal(snapshotData.stateMachineStateHash);
            }

            await h.transition.advanceState({ count: 1 });
            await h.assert.sync.blockHeight({ expectedHeight: 1 });
            await waitFor(
                async () => {
                    const tips = await Promise.all(
                        h.peers.map((peer) =>
                            h.control(peer).query.getSyncTip(forkId).request()
                        )
                    );
                    return tips.every(
                        (tip) => tip?.height === 1 && tip.signatures === 2
                    );
                },
                h.event.protocolEventTimeoutMs(),
                200
            );
        } finally {
            await h.cleanup();
        }
    });

    it("opens a channel whose genesis hook reads an immutable and a stored value: both peers derive it with the immutable and with zero for the storage", async function () {
        const h = new MathPeerTestHarness(
            DEPLOYED_VALUE_MATH_HARNESS_DEPLOYMENT
        );
        try {
            await h.setup(2, { autoConnect: false });
            await h.network.joinLobby(
                [0, 1],
                ethers.id("e2e-lobby-deployed-value")
            );
            await waitFor(
                async () => {
                    const statuses = await Promise.all(
                        h.peers.map((peer) =>
                            h.control(peer).query.getStatus().request()
                        )
                    );
                    return statuses.every(
                        (status) => status === Status.PARTICIPATING
                    );
                },
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );

            const channelId = await h
                .control(h.getPeer(0))
                .query.getChannelId()
                .request();
            const { snapshotData } =
                await h.channelManager.getStateSnapshot(channelId);
            const [deposited] = await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(channelId)
            );
            const joins = deposited.args.messageBlock.messages.map((message) =>
                Codec.decode(message.data, Type.JoinChannel)
            );
            expect(joins).to.have.length(2);

            // on chain the hook reads both values
            const consumer = DeployedValueMathConsumerFacet__factory.connect(
                await h.channelManager.facetAddressForSelector(
                    DeployedValueMathConsumerFacet__factory.createInterface().getFunction(
                        "fixedNumber"
                    ).selector
                ),
                h.provider
            );
            const fixedNumber = await consumer.fixedNumber();
            const storedNumber = await consumer.storedNumber();
            expect(fixedNumber).to.not.equal(0n);
            expect(storedNumber).to.not.equal(0n);
            const onChainGenesis = decodeMathState(
                await consumer.openChannelGenesis(joins, "0x")
            );
            expect(onChainGenesis.number).to.equal(fixedNumber + storedNumber);

            // the peers' genesis holds the immutable and no stored value
            const derivedHash = ethers.keccak256(
                encodeMathState({ ...onChainGenesis, number: fixedNumber })
            );
            expect(snapshotData.stateMachineStateHash).to.equal(derivedHash);
            for (const peer of h.peers) {
                expect(
                    await h
                        .control(peer)
                        .query.getLiveStateMachineStateHash()
                        .request()
                ).to.equal(derivedHash);
            }
        } finally {
            await h.cleanup();
        }
    });

    it("suspends a matched peer whose deposit the genesis hook rejects, without a rematch, and then opens with another peer", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-genesis-rejects-terms");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const lower = h.control(h.getPeer(lowerIndex)).query;
        const higher = h.control(h.getPeer(higherIndex)).query;
        const lowerAddress = h.getPeer(lowerIndex).address;
        const higherAddress = h.getPeer(higherIndex).address;
        const openingTimeoutMs = h.event.protocolEventTimeoutMs({
            withFirstBlockGrace: true
        });
        // earlier tests of this slot leave channels of the same accounts open
        const openBefore = {
            lower: await lower.getOpenChannelIdsOf(lowerAddress).request(),
            higher: await lower.getOpenChannelIdsOf(higherAddress).request()
        };

        // the Math genesis hook reverts on the overflowing sum of the deposits
        await Promise.all([
            h.network.joinLobby([lowerIndex], topic),
            h.network.joinLobby(
                [higherIndex],
                topic,
                ethers.MaxUint256.toString()
            )
        ]);
        await waitFor(
            () => lower.isSuspended(higherAddress).request(),
            openingTimeoutMs,
            200
        );
        expect(await lower.isBlacklisted(higherAddress).request()).to.equal(
            false
        );
        expect(await higher.isBlacklisted(lowerAddress).request()).to.equal(
            false
        );
        expect(
            await lower.getOpenChannelIdsOf(lowerAddress).request()
        ).to.have.members(openBefore.lower);

        // both stay in the lobby, so only the suspension keeps them apart
        await h.network.joinLobby([2], topic);
        const third = h.control(h.getPeer(2)).query;
        await waitFor(
            async () => {
                const statuses = await Promise.all([
                    lower.getStatus().request(),
                    third.getStatus().request()
                ]);
                return statuses.every(
                    (status) => status === Status.PARTICIPATING
                );
            },
            openingTimeoutMs,
            200
        );
        const channelId = await lower.getChannelId().request();
        expect(await third.getChannelId().request()).to.equal(channelId);
        expect(
            await lower.getOpenChannelIdsOf(lowerAddress).request()
        ).to.have.members([...openBefore.lower, channelId]);
        expect(
            await lower.getOpenChannelIdsOf(higherAddress).request()
        ).to.have.members(openBefore.higher);

        // the strike is the lost first match; a second match would be
        // rejected too and add another
        await h.assert.rpc.peerStruckWithoutBlacklist({
            observer: h.getPeer(higherIndex),
            target: h.getPeer(lowerIndex)
        });
        await h.network.leaveLobby([higherIndex], topic);
    });

    it("keeps two caller-supplied lobby topics isolated", async function () {
        const h = TestSession.getHarness();
        await h.setup(4, { autoConnect: false });
        const firstTopic = ethers.id("e2e-lobby-isolation-first");
        const secondTopic = ethers.id("e2e-lobby-isolation-second");

        // The pairings are read while the terms exchanges are parked.
        let firstPeer: { peerAddress: string } | null = null;
        let thirdPeer: { peerAddress: string } | null = null;
        await h.rpcStub.withHeldNegotiationReplies(
            h.peers.map((peer) => peer.index),
            "exchangeTerms",
            async () => {
                await Promise.all([
                    h.network.joinLobby([0, 1], firstTopic),
                    h.network.joinLobby([2, 3], secondTopic)
                ]);
                await waitFor(
                    async () => {
                        firstPeer = await h
                            .control(h.peers[0])
                            .query.getNegotiationAttempt()
                            .request();
                        thirdPeer = await h
                            .control(h.peers[2])
                            .query.getNegotiationAttempt()
                            .request();
                        return firstPeer !== null && thirdPeer !== null;
                    },
                    h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    }),
                    200
                );
            }
        );
        expect(firstPeer!.peerAddress.toLowerCase()).to.equal(
            h.peers[1].address.toLowerCase()
        );
        expect(thirdPeer!.peerAddress.toLowerCase()).to.equal(
            h.peers[3].address.toLowerCase()
        );

        let ids: string[] = [];
        await waitFor(
            async () => {
                ids = await Promise.all(
                    h.peers.map((peer) =>
                        h.control(peer).query.getChannelId().request()
                    )
                );
                return ids.every((id) => id !== ethers.ZeroHash);
            },
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
            200
        );

        expect(ids[0]).to.equal(ids[1]);
        expect(ids[2]).to.equal(ids[3]);
        expect(ids[0]).not.to.equal(ids[2]);
    });

    it("converges four peers on one topic into two exclusive pairs", async function () {
        const h = TestSession.getHarness();
        await h.setup(4, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-four-peer-convergence");

        await h.network.joinLobby([0, 1, 2, 3], topic);

        let ids: string[] = [];
        await waitFor(
            async () => {
                ids = await Promise.all(
                    h.peers.map((peer) =>
                        h.control(peer).query.getChannelId().request()
                    )
                );
                return ids.every((id) => id !== ethers.ZeroHash);
            },
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
            200
        );

        const uniqueIds = [...new Set(ids)];
        expect(uniqueIds).to.have.length(2);
        for (const id of uniqueIds) {
            expect(ids.filter((candidate) => candidate === id)).to.have.length(
                2
            );
        }

        await Promise.all(
            uniqueIds.map((id) =>
                waitFor(
                    () =>
                        h.control(h.peers[0]).query.isChannelOpen(id).request(),
                    h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    }),
                    50
                )
            )
        );
        const registry = await h
            .control(h.peers[0])
            .query.getOpenChannelIds()
            .request();
        expect(uniqueIds.every((id) => registry.includes(id))).to.equal(true);
        for (let observer = 0; observer < h.peers.length; observer += 1) {
            for (let target = 0; target < h.peers.length; target += 1) {
                if (observer === target) continue;
                expect(
                    await h
                        .control(h.peers[observer])
                        .query.isBlacklisted(h.peers[target].address)
                        .request(),
                    `peer ${observer} must not blacklist honest peer ${target}`
                ).to.equal(false);
            }
        }
    });

    it("suspends a repeatedly silent picker at the retry bound and pairs with another peer on the same topic", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-silent-pick-recovery");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const releaseReply = await h.rpcStub.holdLobbyReply(lowerIndex, "pick");
        const restoreDurations = await Promise.all(
            [0, 1, 2].map((index) =>
                h.rpcStub.overrideLobbyRoleDuration(index, 20_000)
            )
        );

        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: h.peers[higherIndex],
                target: h.peers[lowerIndex]
            });

            // One strike keeps the silent peer selectable, so the selector
            // keeps picking it until the third silence suspends it for the
            // session. The third peer joins only after that, so the pairing
            // below is the suspension's consequence and not a race with it.
            await waitFor(
                () =>
                    h
                        .control(h.peers[higherIndex])
                        .query.isSuspended(h.peers[lowerIndex].address)
                        .request(),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }) *
                    2,
                200
            );
            expect(
                await h
                    .control(h.peers[higherIndex])
                    .query.isBlacklisted(h.peers[lowerIndex].address)
                    .request()
            ).to.equal(false);
            await h.network.joinLobby([2], topic);
            const recoveredChannelId =
                await h.rpc.recoveredPairingChannelIdWait(higherIndex, 2);
            expect(recoveredChannelId).not.to.equal(ethers.ZeroHash);
            await waitFor(
                () =>
                    h
                        .control(h.peers[2])
                        .query.isChannelOpen(recoveredChannelId)
                        .request(),
                h.event.protocolEventTimeoutMs({
                    withFirstBlockGrace: true
                }),
                50
            );
        } finally {
            await releaseReply();
            await h.network.leaveLobby([0, 1, 2], topic);
            await Promise.all(restoreDurations.map((restore) => restore()));
        }
    });

    it("matches a peer whose runtime started while its RPC node served a stale head once the node recovers", async function () {
        const h = TestSession.getHarness();
        const stalled = 2;
        await h.setup(2, {
            autoConnect: false,
            rpcNodeProxiesByPeer: { [stalled]: 1 },
            // each peer keeps its own Clock: inline peers share one process Clock
            configOverrides: { RUN_SDK_IN_THREAD: true }
        });
        const { agreementTime } = resolveTestTimeConfig();
        const [proxy] = await h.startRpcNodeProxies(stalled);
        // the stalled peer's node stops at the current head, which then ages
        // well past the agreement window before the peer's runtime starts
        const resume = proxy.stallHead(await h.provider.getBlockNumber());
        await sleep(agreementTime * 3 * 1000);
        await h.createPeer(stalled, h.signerFor(slotAccountIndex(stalled)));
        const clockGap = async () =>
            (await h
                .control(h.peers[0])
                .query.getClockTimeInSeconds()
                .request()) -
            (await h
                .control(h.peers[stalled])
                .query.getClockTimeInSeconds()
                .request());
        expect(await clockGap()).to.be.greaterThan(agreementTime);

        resume();
        await waitFor(
            async () => Math.abs(await clockGap()) <= 1,
            h.event.protocolEventTimeoutMs(),
            200
        );
        const topic = ethers.id("e2e-lobby-stalled-start");
        await h.network.joinLobby([0, stalled], topic);
        const channelId = await h.rpc.recoveredPairingChannelIdWait(0, stalled);
        expect(channelId).not.to.equal(ethers.ZeroHash);
        await waitFor(
            () =>
                h
                    .control(h.peers[stalled])
                    .query.isChannelOpen(channelId)
                    .request(),
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
            50
        );
        expect(
            await h
                .control(h.peers[0])
                .query.isSuspended(h.peers[stalled].address)
                .request()
        ).to.equal(false);
    });

    it("treats final profile loss during selection as neutral and retries immediately", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-final-profile-loss");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const releaseReply = await h.rpcStub.holdLobbyReply(lowerIndex, "pick");
        let replyReleased = false;
        const restoreDurations = await Promise.all(
            [0, 1, 2].map((index) =>
                h.rpcStub.overrideLobbyRoleDuration(index, 20_000)
            )
        );

        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await waitFor(
                async () =>
                    (
                        await h
                            .control(h.peers[higherIndex])
                            .query.getLobbyAvailability()
                            .request()
                    ).inFlight,
                h.event.protocolEventTimeoutMs(),
                200
            );
            await h.network.blacklistAndDisconnectPeer(lowerIndex);
            await waitFor(
                async () =>
                    !(
                        await h
                            .control(h.peers[higherIndex])
                            .query.getLobbyAvailability()
                            .request()
                    ).inFlight,
                h.event.protocolEventTimeoutMs(),
                200
            );
            expect(
                // Re-enable higher→lower before releasing the held reply so
                // late cleanup is tested without the harness isolation ban.
                await h
                    .control(h.peers[higherIndex])
                    .network.unblacklistPeerByAddress(
                        h.peers[lowerIndex].address
                    )
                    .request()
            ).to.equal(true);
            expect(
                await h
                    .control(h.peers[higherIndex])
                    .query.isBlacklisted(h.peers[lowerIndex].address)
                    .request()
            ).to.equal(false);
            await releaseReply();
            replyReleased = true;
            await h.network.leaveLobby([lowerIndex], topic);

            await h.network.joinLobby([2], topic);
            const recoveredChannelId =
                await h.rpc.recoveredPairingChannelIdWait(higherIndex, 2);
            expect(recoveredChannelId).not.to.equal(ethers.ZeroHash);
            await waitFor(
                () =>
                    h
                        .control(h.peers[2])
                        .query.isChannelOpen(recoveredChannelId)
                        .request(),
                h.event.protocolEventTimeoutMs({
                    withFirstBlockGrace: true
                }),
                50
            );
        } finally {
            if (!replyReleased) await releaseReply();
            await h.network.leaveLobby([higherIndex, 2], topic);
            await Promise.all(restoreDurations.map((restore) => restore()));
        }
    });

    it("strikes both sides after commitment silence and lets the same pair rematch", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-silent-commit-recovery");
        const [advertiserIndex, selectorIndex] = h.network.lobbyRoleIndices();
        const releaseReply = await h.rpcStub.holdLobbyReply(
            advertiserIndex,
            "commit"
        );
        const restoreDurations = await Promise.all(
            [0, 1, 2].map((index) =>
                h.rpcStub.overrideLobbyRoleDuration(index, 20_000)
            )
        );

        try {
            await h.network.joinLobby([advertiserIndex, selectorIndex], topic);
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: h.peers[advertiserIndex],
                target: h.peers[selectorIndex]
            });
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: h.peers[selectorIndex],
                target: h.peers[advertiserIndex]
            });
            // The held reply parks every commit, including the rematch's;
            // releasing it lets the pair's next commitment through.
            await releaseReply();
            // One strike is below the bound, so both peers keep the topic,
            // reconnect, and are free to pair again: the next attempt opens.
            await waitFor(
                async () => {
                    const channelIds = await Promise.all(
                        [advertiserIndex, selectorIndex].map((index) =>
                            h
                                .control(h.peers[index])
                                .query.getChannelId()
                                .request()
                        )
                    );
                    return (
                        channelIds[0] !== ethers.ZeroHash &&
                        channelIds[0] === channelIds[1] &&
                        (await h
                            .control(h.peers[advertiserIndex])
                            .query.isChannelOpen(channelIds[0])
                            .request())
                    );
                },
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );
            expect(
                await Promise.all(
                    [advertiserIndex, selectorIndex].map((index) =>
                        h
                            .control(h.peers[index])
                            .query.isBlacklisted(
                                h.peers[
                                    index === advertiserIndex
                                        ? selectorIndex
                                        : advertiserIndex
                                ].address
                            )
                            .request()
                    )
                )
            ).to.deep.equal([false, false]);
        } finally {
            await releaseReply();
            await h.network.leaveLobby([0, 1, 2], topic);
            await Promise.all(restoreDurations.map((restore) => restore()));
        }
    });

    it("excludes both sides when the advertiser bound fires before the selector bound", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-advertiser-bound-first");
        const [advertiserIndex, selectorIndex] = h.network.lobbyRoleIndices();
        const releaseReply = await h.rpcStub.holdLobbyReply(
            advertiserIndex,
            "commit"
        );
        // The selector's own commit timeout never fires: its exclusion can only
        // come from the commit rejecting when the advertiser closes the
        // transport at its reservation bound.
        const selectorTimeout = await h.rpcStub.holdScheduledTasks(
            selectorIndex,
            "rpcRequest:lobbyMatchingService.commit"
        );
        const restoreDurations = await Promise.all(
            [0, 1, 2].map((index) =>
                h.rpcStub.overrideLobbyRoleDuration(index, 20_000)
            )
        );

        try {
            await h.network.joinLobby([advertiserIndex, selectorIndex], topic);
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: h.peers[advertiserIndex],
                target: h.peers[selectorIndex]
            });
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: h.peers[selectorIndex],
                target: h.peers[advertiserIndex],
                pollMs: 50
            });
            // One strike leaves the pair free to match again, so a second
            // commit timeout may already be held by the time the first is read.
            expect(await selectorTimeout.heldCount()).to.be.at.least(1);
            await releaseReply();
            expect(
                await h
                    .control(h.peers[selectorIndex])
                    .query.getNegotiationAttempt()
                    .request()
            ).to.equal(null);
        } finally {
            await selectorTimeout.release(false);
            await h.network.leaveLobby([0, 1, 2], topic);
            await Promise.all(restoreDurations.map((restore) => restore()));
        }
    });

    it("excludes both sides when the selector bound fires before the advertiser bound", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-selector-bound-first");
        const [advertiserIndex, selectorIndex] = h.network.lobbyRoleIndices();
        const releaseReply = await h.rpcStub.holdLobbyReply(
            advertiserIndex,
            "commit"
        );
        // The advertiser's reservation bound is held, so the selector's commit
        // timeout fires first and closes the transport. The reservation must
        // survive that loss and exclude when its bound is released.
        const advertiserExpiry = await h.rpcStub.holdScheduledTasks(
            advertiserIndex,
            "lobby advertiser reservation expiry"
        );
        const restoreDurations = await Promise.all(
            [0, 1, 2].map((index) =>
                h.rpcStub.overrideLobbyRoleDuration(index, 20_000)
            )
        );

        try {
            await h.network.joinLobby([advertiserIndex, selectorIndex], topic);
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: h.peers[selectorIndex],
                target: h.peers[advertiserIndex]
            });
            expect(await advertiserExpiry.heldCount()).to.equal(1);
            expect(
                await h
                    .control(h.peers[advertiserIndex])
                    .query.getStrikes(h.peers[selectorIndex].address)
                    .request()
            ).to.equal(0);
            await advertiserExpiry.release(true);
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: h.peers[advertiserIndex],
                target: h.peers[selectorIndex],
                pollMs: 50
            });
            await releaseReply();
            expect(
                await h
                    .control(h.peers[selectorIndex])
                    .query.getNegotiationAttempt()
                    .request()
            ).to.equal(null);
        } finally {
            await advertiserExpiry.release(false);
            await h.network.leaveLobby([0, 1, 2], topic);
            await Promise.all(restoreDurations.map((restore) => restore()));
        }
    });

    it("keeps a pending selection intact through a successful transport upgrade", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-transport-upgrade");
        const [advertiserIndex, selectorIndex] = h.network.lobbyRoleIndices();
        const releasePick = await h.rpcStub.holdLobbyReply(
            advertiserIndex,
            "pick"
        );
        // Keep the deliberately held pick pending while the real transport
        // upgrades. RPC-expiry liability is covered by the bound-order cases.
        const pickTimeout = await h.rpcStub.holdScheduledTasks(
            selectorIndex,
            "rpcRequest:lobbyMatchingService.pick"
        );
        const restoreDurations = await Promise.all(
            [0, 1].map((index) =>
                h.rpcStub.overrideLobbyRoleDuration(index, 20_000)
            )
        );

        try {
            await h.network.joinLobby([advertiserIndex, selectorIndex], topic);
            await waitFor(
                async () =>
                    (
                        await h
                            .control(h.peers[selectorIndex])
                            .query.getLobbyAvailability()
                            .request()
                    ).inFlight,
                h.event.protocolEventTimeoutMs(),
                200
            );

            await h.execOnHost(
                h.peers[selectorIndex],
                async (stateManager, args) => {
                    const profile =
                        stateManager.p2pManager.profileManager.getProfileByEvmAddress(
                            args.peerAddress
                        );
                    if (!profile?.transport) {
                        throw new Error("Selected peer transport is missing");
                    }
                    await stateManager.p2pManager.localRpc.webRTCSetupService.initiateWebRTC(
                        profile.transport
                    );
                },
                { peerAddress: h.peers[advertiserIndex].address },
                {
                    timeoutMs: h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    })
                }
            );
            await waitFor(
                async () =>
                    (await h
                        .control(h.peers[selectorIndex])
                        .query.getPreferredTransportType(
                            h.peers[advertiserIndex].address
                        )
                        .request()) === TransportType.WEBRTC,
                h.event.protocolEventTimeoutMs(),
                200
            );

            expect(
                (
                    await h
                        .control(h.peers[selectorIndex])
                        .query.getLobbyAvailability()
                        .request()
                ).inFlight
            ).to.equal(true);
            expect(
                await h
                    .control(h.peers[selectorIndex])
                    .query.isBlacklisted(h.peers[advertiserIndex].address)
                    .request()
            ).to.equal(false);

            expect(await pickTimeout.heldCount()).to.equal(1);
            await releasePick();
            let channelId = ethers.ZeroHash;
            await waitFor(
                async () => {
                    channelId = await h
                        .control(h.peers[selectorIndex])
                        .query.getChannelId()
                        .request();
                    return channelId !== ethers.ZeroHash;
                },
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );
            await waitFor(
                () =>
                    h
                        .control(h.peers[selectorIndex])
                        .query.isChannelOpen(channelId)
                        .request(),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                50
            );
        } finally {
            await releasePick();
            await pickTimeout.release(false);
            await h.network.leaveLobby([0, 1], topic);
            await Promise.all(restoreDurations.map((restore) => restore()));
        }
    });

    it("keeps the committed pair intact when transport upgrade completes during negotiation handoff", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-post-commit-transport-upgrade");
        const releaseMatched = await Promise.all(
            [0, 1].map((index) => h.rpcStub.holdMatchedNegotiation(index))
        );

        try {
            await h.network.joinLobby([0, 1], topic);
            await waitFor(
                async () => {
                    const [heldCounts, availability] = await Promise.all([
                        Promise.all(
                            h.peers.map((peer) =>
                                h
                                    .control(peer)
                                    .stub.getHeldMatchedNegotiationCount()
                                    .request()
                            )
                        ),
                        Promise.all(
                            h.peers.map((peer) =>
                                h
                                    .control(peer)
                                    .query.getLobbyAvailability()
                                    .request()
                            )
                        )
                    ]);
                    return (
                        heldCounts.every((count) => count === 1) &&
                        availability.every((value) => !value.matching)
                    );
                },
                h.event.protocolEventTimeoutMs(),
                200
            );

            await h.execOnHost(
                h.peers[0],
                async (stateManager, args) => {
                    const profile =
                        stateManager.p2pManager.profileManager.getProfileByEvmAddress(
                            args.peerAddress
                        );
                    if (!profile?.transport) {
                        throw new Error("Committed peer transport is missing");
                    }
                    await stateManager.p2pManager.localRpc.webRTCSetupService.initiateWebRTC(
                        profile.transport
                    );
                },
                { peerAddress: h.peers[1].address },
                {
                    timeoutMs: h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    })
                }
            );
            await waitFor(
                async () =>
                    (
                        await Promise.all(
                            h.peers.map((peer, index) =>
                                h
                                    .control(peer)
                                    .query.getPreferredTransportType(
                                        h.peers[1 - index].address
                                    )
                                    .request()
                            )
                        )
                    ).every((type) => type === TransportType.WEBRTC),
                h.event.protocolEventTimeoutMs(),
                200
            );
            // The replacement joins the connection set the commitment
            // promoted, not only the handoff.
            for (const [index, peer] of h.peers.entries()) {
                expect(
                    await h.execOnHost(
                        peer,
                        (stateManager, args) => {
                            const transport =
                                stateManager.p2pManager.profileManager.getTransportByEvmAddress(
                                    args.peerAddress
                                );
                            return (
                                !!transport &&
                                stateManager.p2pManager.openConnections.includes(
                                    transport
                                )
                            );
                        },
                        { peerAddress: h.peers[1 - index].address }
                    )
                ).to.equal(true);
            }
            expect(
                await Promise.all([
                    h
                        .control(h.peers[0])
                        .query.isBlacklisted(h.peers[1].address)
                        .request(),
                    h
                        .control(h.peers[1])
                        .query.isBlacklisted(h.peers[0].address)
                        .request()
                ])
            ).to.deep.equal([false, false]);

            await Promise.all(releaseMatched.map((release) => release()));
            let channelIds = [ethers.ZeroHash, ethers.ZeroHash];
            await waitFor(
                async () => {
                    channelIds = await Promise.all(
                        h.peers.map((peer) =>
                            h.control(peer).query.getChannelId().request()
                        )
                    );
                    return (
                        channelIds[0] !== ethers.ZeroHash &&
                        channelIds[0] === channelIds[1]
                    );
                },
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );
            await waitFor(
                () =>
                    h
                        .control(h.peers[0])
                        .query.isChannelOpen(channelIds[0])
                        .request(),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                50
            );
            const openChannelIds = await h
                .control(h.peers[0])
                .query.getOpenChannelIds()
                .request();
            expect(
                openChannelIds.filter(
                    (openChannelId: string) => openChannelId === channelIds[0]
                )
            ).to.have.length(1);
            expect(
                await Promise.all([
                    h
                        .control(h.peers[0])
                        .query.isBlacklisted(h.peers[1].address)
                        .request(),
                    h
                        .control(h.peers[1])
                        .query.isBlacklisted(h.peers[0].address)
                        .request()
                ])
            ).to.deep.equal([false, false]);
        } finally {
            await Promise.all(releaseMatched.map((release) => release()));
            await h.network.leaveLobby([0, 1], topic);
        }
    });

    it("promotes the committed peer into the connection set at commitment and drops it when the negotiation fails", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-promotion-at-commitment");
        const connectedPeers = async () =>
            (
                await Promise.all(
                    h.peers.map((peer) =>
                        h
                            .control(peer)
                            .query.getConnectedPeerAddresses()
                            .request()
                    )
                )
            ).map((addresses) => [...new Set(addresses)]);
        const release = await h.network.joinLobbyHeldAtHandoff([0, 1], topic);
        try {
            // Negotiation has not started and no channel exists: the
            // broadcast set already holds the committed peer.
            expect(await connectedPeers()).to.deep.equal([
                [h.peers[1].address],
                [h.peers[0].address]
            ]);
            expect(
                await Promise.all(
                    h.peers.map((peer) =>
                        h.control(peer).query.getChannelId().request()
                    )
                )
            ).to.deep.equal([ethers.ZeroHash, ethers.ZeroHash]);

            // The left joins end on the failed negotiation without a
            // rematch, and the release closes the promoted transports.
            expect(
                await h.network.leaveLobbyAtHeldHandoff([0, 1], topic, release)
            ).to.deep.equal([true, true]);
            await TestSession.settleDetached();
            expect(await connectedPeers()).to.deep.equal([[], []]);
        } finally {
            await release();
        }
    });

    it("delivers block #1 of a lobby-opened channel over P2P before the lobby session ends", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-first-block-over-p2p");
        // The open is reported but `completeLobby` waits: the channel runs
        // on the connection set the commitment built.
        const releases = await Promise.all(
            [0, 1].map((index) => h.rpcStub.holdLobbyCompletion(index))
        );
        try {
            await h.network.joinLobby([0, 1], topic);
            await waitFor(
                async () => {
                    const statuses = await Promise.all(
                        h.peers.map((peer) =>
                            h.control(peer).query.getStatus().request()
                        )
                    );
                    return statuses.every(
                        (status) => status === Status.PARTICIPATING
                    );
                },
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );

            // The lobby session has not ended: `completeLobby` is held.
            expect(
                (
                    await Promise.all(
                        h.peers.map((peer) =>
                            h
                                .control(peer)
                                .query.getLobbyAvailability()
                                .request()
                        )
                    )
                ).every(({ topic }) => topic !== undefined)
            ).to.equal(true);

            await h.transition.advanceState({ count: 1 });
            // block one, the first produced block after genesis block zero
            await h.assert.sync.blockHeight({ expectedHeight: 1 });
            // A block that only reached the peer through the chain fallback
            // had its author post calldata first.
            expect(
                h.peers.map(
                    (peer) => peer.eventSpies.onPostingCalldata?.callCount
                )
            ).to.deep.equal([0, 0]);
            expect(
                await Promise.all(releases.map((release) => release()))
            ).to.deep.equal([1, 1]);
            // The released joins complete the lobby and end the session.
            await TestSession.settleDetached();
            expect(
                (
                    await Promise.all(
                        h.peers.map((peer) =>
                            h
                                .control(peer)
                                .query.getLobbyAvailability()
                                .request()
                        )
                    )
                ).map(({ topic }) => topic)
            ).to.deep.equal([undefined, undefined]);
        } finally {
            await Promise.all(releases.map((release) => release()));
        }
    });

    it("keeps a reservation unchanged under stale, duplicate, malformed, and wrong-peer RPCs", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-raw-rpc-validation");
        const [advertiserIndex, selectorIndex] = h.network.lobbyRoleIndices();
        const releaseCommit = await h.rpcStub.holdLobbyReply(
            advertiserIndex,
            "commit"
        );
        const restoreDurations = await Promise.all(
            [0, 1, 2].map((index) =>
                h.rpcStub.overrideLobbyRoleDuration(index, 20_000)
            )
        );

        try {
            await h.network.joinLobby([advertiserIndex, selectorIndex], topic);
            let advertiserAvailability: {
                role: string;
                roleEpoch: number;
                reserved: boolean;
            } | null = null;
            await waitFor(
                async () => {
                    advertiserAvailability = await h
                        .control(h.peers[advertiserIndex])
                        .query.getLobbyAvailability()
                        .request();
                    return advertiserAvailability.reserved;
                },
                h.event.protocolEventTimeoutMs(),
                200
            );
            await h.network.joinLobby([2], topic);
            await waitFor(
                async () =>
                    (
                        await h
                            .control(h.peers[2])
                            .query.getLobbyAvailability()
                            .request()
                    ).role !== "none",
                h.event.protocolEventTimeoutMs(),
                200
            );

            await h.execOnHost(
                h.peers[advertiserIndex],
                async (stateManager, args) =>
                    stateManager.eventHandler.onStateSnapshotUpdated(
                        args.channelId,
                        args.snapshot
                    ),
                {
                    channelId: ethers.id("stale-closed-channel"),
                    snapshot: {
                        snapshotData: {
                            originForkId: ethers.ZeroHash,
                            stateMachineStateHash: ethers.ZeroHash,
                            participants: [],
                            latestInboundMessageBlockHash: ethers.ZeroHash,
                            latestInboundMessageBlockHeight: 0,
                            latestOutboundMessageBlockHash: ethers.ZeroHash,
                            latestOutboundMessageBlockHeight: 0,
                            totalDeposits: { amount: 0, data: "0x" },
                            totalWithdrawals: { amount: 0, data: "0x" }
                        },
                        forkId: ethers.ZeroHash,
                        blockHeight: 0,
                        timestamp: 0
                    }
                }
            );
            expect(
                await h
                    .control(h.peers[advertiserIndex])
                    .query.getStatus()
                    .request()
            ).to.equal(Status.DISCOVERING);
            expect(
                await h
                    .control(h.peers[advertiserIndex])
                    .query.getOpenConnectionCount()
                    .request()
            ).to.equal(0);

            const validNonce = `0x${"91".repeat(32)}`;
            const validChallenge = `0x${"92".repeat(32)}`;
            await h.byzantine.sendRawLobbyRpc(
                selectorIndex,
                advertiserIndex,
                "advertise",
                [topic, "advertiser", 0, true]
            );
            await h.byzantine.sendRawLobbyRpc(
                selectorIndex,
                advertiserIndex,
                "pick",
                [
                    topic,
                    validNonce,
                    advertiserAvailability!.roleEpoch,
                    validChallenge
                ]
            );
            await h.byzantine.sendRawLobbyRpc(
                selectorIndex,
                advertiserIndex,
                "commit",
                [
                    topic,
                    validNonce,
                    advertiserAvailability!.roleEpoch,
                    "0x12",
                    "0x34"
                ]
            );
            await h.byzantine.sendRawLobbyRpc(2, advertiserIndex, "commit", [
                topic,
                validNonce,
                advertiserAvailability!.roleEpoch,
                validChallenge,
                `0x${"93".repeat(32)}`
            ]);
            await new Promise((resolve) => setTimeout(resolve, 50));

            const after = await h
                .control(h.peers[advertiserIndex])
                .query.getLobbyAvailability()
                .request();
            expect(after.reserved).to.equal(true);
            expect(after.role).to.equal("advertiser");
            expect(
                await h
                    .control(h.peers[advertiserIndex])
                    .query.isBlacklisted(h.peers[selectorIndex].address)
                    .request()
            ).to.equal(false);
        } finally {
            await releaseCommit();
            await h.network.leaveLobby([0, 1, 2], topic);
            await Promise.all(restoreDurations.map((restore) => restore()));
        }
    });

    it("queues early negotiation while matched initialization and ID selection are held", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-deferred-negotiation");
        const higherIndex = h.network.lobbyRoleIndices()[1];
        const releaseMatched =
            await h.rpcStub.holdMatchedNegotiation(higherIndex);
        const releaseSetChannelId =
            await h.rpcStub.holdSetChannelId(higherIndex);

        try {
            await h.network.joinLobby([0, 1], topic);
            await waitFor(
                async () =>
                    (await h
                        .control(h.peers[higherIndex])
                        .stub.getHeldMatchedNegotiationCount()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs(),
                200
            );
            expect(
                await h
                    .control(h.peers[higherIndex])
                    .query.getChannelId()
                    .request()
            ).to.equal(ethers.ZeroHash);

            await releaseMatched();
            await waitFor(
                async () =>
                    (await h
                        .control(h.peers[higherIndex])
                        .stub.getHeldSetChannelIdCount()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs(),
                200
            );
            expect(
                await h
                    .control(h.peers[higherIndex])
                    .query.getChannelId()
                    .request()
            ).to.equal(ethers.ZeroHash);

            await releaseSetChannelId();
            let channelId = ethers.ZeroHash;
            await waitFor(
                async () => {
                    channelId = await h
                        .control(h.peers[higherIndex])
                        .query.getChannelId()
                        .request();
                    return channelId !== ethers.ZeroHash;
                },
                h.event.protocolEventTimeoutMs(),
                200
            );
            await waitFor(
                () =>
                    h
                        .control(h.peers[higherIndex])
                        .query.isChannelOpen(channelId)
                        .request(),
                h.event.protocolEventTimeoutMs({
                    withFirstBlockGrace: true
                }),
                50
            );
        } finally {
            await releaseMatched();
            await releaseSetChannelId();
            await h.network.leaveLobby([0, 1], topic);
        }
    });

    it("defers the advertiser's first negotiation request that reaches the selector before its commit acknowledgement: one channel opens and neither side blacklists the other", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-terms-before-commit-ack");
        const [advertiserIndex, selectorIndex] = h.network.lobbyRoleIndices();
        const advertiser = h.control(h.peers[advertiserIndex]);
        await advertiser.stub.delayCommitReplyUntilNegotiation().request();

        try {
            await h.network.joinLobby([advertiserIndex, selectorIndex], topic);
            let ids: string[] = [];
            await waitFor(
                async () => {
                    ids = await Promise.all(
                        h.peers.map((peer) =>
                            h.control(peer).query.getChannelId().request()
                        )
                    );
                    return ids.every((id) => id !== ethers.ZeroHash);
                },
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );
            expect(ids[0]).to.equal(ids[1]);
            await waitFor(
                () =>
                    h
                        .control(h.peers[selectorIndex])
                        .query.isChannelOpen(ids[0])
                        .request(),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                50
            );
            for (const [observer, target] of [
                [advertiserIndex, selectorIndex],
                [selectorIndex, advertiserIndex]
            ]) {
                expect(
                    await h
                        .control(h.peers[observer])
                        .query.isBlacklisted(h.peers[target].address)
                        .request(),
                    `peer ${observer} must not blacklist peer ${target}`
                ).to.equal(false);
            }
        } finally {
            await advertiser.stub.releaseLobbyReply().request();
        }
    });

    it("blacklists a third peer's negotiation request that reaches the selector while its commit is in flight: the pair still opens one channel without it", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-third-peer-during-commit");
        const [advertiserIndex, selectorIndex] = h.network.lobbyRoleIndices();
        const thirdIndex = 2;
        const selector = h.control(h.peers[selectorIndex]);
        const third = h.peers[thirdIndex];
        // The commit stays in flight until the test releases it: the reply
        // is parked and neither side's agreement bound fires.
        const releaseCommit = await h.rpcStub.holdLobbyReply(
            advertiserIndex,
            "commit"
        );
        const selectorTimeout = await h.rpcStub.holdScheduledTasks(
            selectorIndex,
            "rpcRequest:lobbyMatchingService.commit"
        );
        const advertiserExpiry = await h.rpcStub.holdScheduledTasks(
            advertiserIndex,
            "lobby advertiser reservation expiry"
        );
        const restoreDurations = await Promise.all(
            [0, 1, 2].map((index) =>
                h.rpcStub.overrideLobbyRoleDuration(index, 20_000)
            )
        );

        try {
            await h.network.joinLobby([advertiserIndex, selectorIndex], topic);
            await waitFor(
                async () => (await selectorTimeout.heldCount()) === 1,
                h.event.protocolEventTimeoutMs(),
                100
            );
            await h.network.joinLobby([thirdIndex], topic);
            await waitFor(
                async () =>
                    !(await selector.query
                        .isTransportClosed(third.address)
                        .request()) &&
                    !(await h
                        .control(third)
                        .query.isTransportClosed(h.peers[selectorIndex].address)
                        .request()),
                h.event.protocolEventTimeoutMs(),
                100
            );

            await h.byzantine.sendRawNegotiationRpc(
                thirdIndex,
                selectorIndex,
                "exchangeTerms",
                [
                    `0x${"a1".repeat(32)}`,
                    `0x${"a2".repeat(32)}`,
                    `0x${"a3".repeat(32)}`,
                    "0x"
                ]
            );
            // A deferred request waits two agreement windows before it is
            // refused; a refusal inside one window was never deferred.
            await waitFor(
                () => selector.query.isBlacklisted(third.address).request(),
                resolveTestTimeConfig(h.options.timeConfig).agreementTime *
                    1000,
                50
            );
            expect(
                (await selector.query.getLobbyAvailability().request())
                    .inFlight,
                "the selector's commit is still in flight"
            ).to.equal(true);
            expect(await selectorTimeout.heldCount()).to.equal(1);
            expect(
                await selector.query.getNegotiationAttempt().request()
            ).to.equal(null);

            await releaseCommit();
            let ids: string[] = [];
            await waitFor(
                async () => {
                    ids = await Promise.all(
                        [advertiserIndex, selectorIndex].map((index) =>
                            h
                                .control(h.peers[index])
                                .query.getChannelId()
                                .request()
                        )
                    );
                    return (
                        ids[0] !== ethers.ZeroHash &&
                        ids[0] === ids[1] &&
                        (await selector.query.isChannelOpen(ids[0]).request())
                    );
                },
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );
            expect(
                await h.control(third).query.getChannelId().request()
            ).to.equal(ethers.ZeroHash);
            expect(
                await selector.query
                    .isBlacklisted(h.peers[advertiserIndex].address)
                    .request()
            ).to.equal(false);
        } finally {
            await releaseCommit();
            await selectorTimeout.release(false);
            await advertiserExpiry.release(false);
            await h.network.leaveLobby([0, 1, 2], topic);
            await Promise.all(restoreDurations.map((restore) => restore()));
        }
    });

    it("refuses the advertiser's deferred negotiation request when the selector's commit is rejected: the request expires, the selector blacklists the advertiser, and no channel opens", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id(
            "e2e-lobby-deferred-request-after-rejected-commit"
        );
        const [advertiserIndex, selectorIndex] = h.network.lobbyRoleIndices();
        const selector = h.control(h.peers[selectorIndex]);
        const advertiserAddress = h.peers[advertiserIndex].address;
        // The advertiser's commit reply is parked and then rejected without
        // running the endpoint. Its reservation bound and the selector's
        // commit timeout are held, so only that reply settles the commit.
        const rejectCommit = await h.rpcStub.holdLobbyReply(
            advertiserIndex,
            "commit",
            true
        );
        const selectorTimeout = await h.rpcStub.holdScheduledTasks(
            selectorIndex,
            "rpcRequest:lobbyMatchingService.commit"
        );
        const advertiserExpiry = await h.rpcStub.holdScheduledTasks(
            advertiserIndex,
            "lobby advertiser reservation expiry"
        );
        const restoreDurations = await Promise.all(
            [advertiserIndex, selectorIndex].map((index) =>
                h.rpcStub.overrideLobbyRoleDuration(index, 20_000)
            )
        );

        try {
            await h.network.joinLobby([advertiserIndex, selectorIndex], topic);
            await waitFor(
                async () => (await selectorTimeout.heldCount()) === 1,
                h.event.protocolEventTimeoutMs(),
                100
            );
            // Sent before the reply on the same transport, so the selector
            // reads it while its commit is in flight and defers it.
            await h.byzantine.sendRawNegotiationRpc(
                advertiserIndex,
                selectorIndex,
                "exchangeTerms",
                [
                    `0x${"b1".repeat(32)}`,
                    `0x${"b2".repeat(32)}`,
                    `0x${"b3".repeat(32)}`,
                    "0x"
                ]
            );
            await rejectCommit();
            await waitFor(
                async () =>
                    !(await selector.query.getLobbyAvailability().request())
                        .inFlight,
                h.event.protocolEventTimeoutMs(),
                50
            );
            expect(
                await selector.query.isBlacklisted(advertiserAddress).request(),
                "the request was deferred, not refused on arrival"
            ).to.equal(false);

            await waitFor(
                () => selector.query.isBlacklisted(advertiserAddress).request(),
                h.event.protocolEventTimeoutMs(),
                100
            );
            expect(
                await selector.query.getNegotiationAttempt().request()
            ).to.equal(null);
            for (const peer of h.peers) {
                expect(
                    await h.control(peer).query.getChannelId().request()
                ).to.equal(ethers.ZeroHash);
            }
        } finally {
            await rejectCommit();
            await selectorTimeout.release(false);
            await advertiserExpiry.release(false);
            await h.network.leaveLobby([advertiserIndex, selectorIndex], topic);
            await Promise.all(restoreDurations.map((restore) => restore()));
        }
    });

    it("rematches and opens one channel after the counterparty disconnects while the higher peer is still selecting the channel", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-disconnect-during-selection");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const thirdIndex = 2;
        const higher = h.control(h.peers[higherIndex]);
        const third = h.control(h.peers[thirdIndex]);
        // The higher peer's first listener removal after setup is the one
        // its channel selection awaits once the lower peer's terms validate.
        const releaseRemoval =
            await h.rpcStub.holdEventListenerRemoval(higherIndex);

        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await waitFor(
                async () =>
                    (await higher.stub
                        .getHeldEventListenerRemovalCount()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );
            const deadAttempt = await higher.query
                .getNegotiationAttempt()
                .request();
            if (!deadAttempt) expect.fail("negotiation attempt is gone");
            expect(deadAttempt.peerAddress).to.equal(
                h.peers[lowerIndex].address
            );
            expect(await higher.query.getChannelId().request()).to.equal(
                deadAttempt.channelId
            );

            // step 1 - the counterparty drops while the selection is parked
            await h.network.blacklistAndDisconnectPeer(lowerIndex);
            await waitFor(
                async () =>
                    (await higher.query.getNegotiationAttempt().request()) ===
                    null,
                h.event.protocolEventTimeoutMs(),
                100
            );
            expect(await higher.query.getChannelId().request()).to.equal(
                ethers.ZeroHash
            );
            await h.network.leaveLobby([lowerIndex], topic);

            // step 2 - the new pair selects its channel; the parked selection
            // resumes before either side handles the opening proposal
            let newChannelId = ethers.ZeroHash;
            await h.rpcStub.withHeldNegotiationReplies(
                [higherIndex, thirdIndex],
                "openProposal",
                async () => {
                    await h.network.joinLobby([thirdIndex], topic);
                    await waitFor(
                        async () =>
                            (
                                await Promise.all(
                                    [higher, third].map((peer) =>
                                        peer.stub
                                            .getHeldNegotiationReplyCount()
                                            .request()
                                    )
                                )
                            ).reduce((sum, count) => sum + count, 0) === 1,
                        h.event.protocolEventTimeoutMs({
                            withFirstBlockGrace: true
                        }),
                        200
                    );
                    const attempt = await higher.query
                        .getNegotiationAttempt()
                        .request();
                    if (!attempt) expect.fail("new negotiation is gone");
                    expect(attempt.peerAddress).to.equal(
                        h.peers[thirdIndex].address
                    );
                    expect(attempt.channelId).not.to.equal(
                        deadAttempt.channelId
                    );
                    newChannelId = attempt.channelId;
                    expect(
                        await higher.query.getChannelId().request()
                    ).to.equal(newChannelId);
                    expect(await releaseRemoval()).to.equal(1);
                }
            );

            // step 3 - the new pair opens exactly the channel it negotiated,
            // and the higher peer's listener observes that opening
            await waitFor(
                () => third.query.isChannelOpen(newChannelId).request(),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                50
            );
            await waitFor(
                async () =>
                    (
                        await Promise.all(
                            [higher, third].map((peer) =>
                                peer.query.getStatus().request()
                            )
                        )
                    ).every((status) => status === Status.PARTICIPATING),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );
            expect(
                await Promise.all(
                    [higher, third].map((peer) =>
                        peer.query.getChannelId().request()
                    )
                )
            ).to.deep.equal([newChannelId, newChannelId]);
            expect(
                await third.query.isChannelOpen(deadAttempt.channelId).request()
            ).to.equal(false);
            const registry = await third.query.getOpenChannelIds().request();
            expect(registry).to.include(newChannelId);
            expect(registry).not.to.include(deadAttempt.channelId);
            expect(
                await higher.query
                    .isBlacklisted(h.peers[thirdIndex].address)
                    .request()
            ).to.equal(false);
            expect(
                await third.query
                    .isBlacklisted(h.peers[higherIndex].address)
                    .request()
            ).to.equal(false);
        } finally {
            await releaseRemoval();
            await h.network.leaveLobby([0, 1, 2], topic);
        }
    });

    it("leaves the lobby topic at handoff so the matched pair stops redialing non-selected peers during negotiation", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-redial-until-complete");
        await Promise.all(
            h.peers.map((peer) =>
                h.control(peer).stub.countInitHandshakeCalls().request()
            )
        );
        const releases = await Promise.all(
            h.peers.map((peer) => h.rpcStub.holdMatchedNegotiation(peer.index))
        );
        const joins = h.peers.map((peer) =>
            peer.p2pInstance.p2pSigner.joinLobby(topic)
        );

        try {
            let matchedIndices: number[] = [];
            await waitFor(
                async () => {
                    const held = await Promise.all(
                        h.peers.map((peer) =>
                            h
                                .control(peer)
                                .stub.getHeldMatchedNegotiationCount()
                                .request()
                        )
                    );
                    matchedIndices = held
                        .map((count, index) => ({ count, index }))
                        .filter(({ count }) => count === 1)
                        .map(({ index }) => index);
                    return matchedIndices.length === 2;
                },
                h.event.protocolEventTimeoutMs(),
                200
            );
            const unmatchedIndex = [0, 1, 2].find(
                (index) => !matchedIndices.includes(index)
            )!;
            // The matched pair left the lobby topic before cutting the
            // non-selected peer, so neither of them redials it during the
            // negotiation. A peer still in the lobby may reconnect once more
            // and is closed again without penalty.
            const handoffCounts = await Promise.all(
                h.peers.map((peer) =>
                    h.control(peer).stub.getInitHandshakeCallCount().request()
                )
            );
            await sleep(600);
            expect(
                await Promise.all(
                    h.peers.map((peer) =>
                        h
                            .control(peer)
                            .stub.getInitHandshakeCallCount()
                            .request()
                    )
                )
            ).to.deep.equal(handoffCounts);
            expect(
                await Promise.all(
                    matchedIndices.map((index) =>
                        h
                            .control(h.peers[index])
                            .query.isBlacklisted(
                                h.peers[unmatchedIndex].address
                            )
                            .request()
                    )
                )
            ).to.deep.equal([false, false]);
            const heldDuringNegotiation = await Promise.all(
                h.peers.map((peer) =>
                    h
                        .control(peer)
                        .stub.getHeldMatchedNegotiationCount()
                        .request()
                )
            );
            expect(
                matchedIndices.map((index) => heldDuringNegotiation[index])
            ).to.deep.equal([1, 1]);
            expect(heldDuringNegotiation[unmatchedIndex]).to.equal(0);

            await Promise.all(matchedIndices.map((index) => releases[index]()));
            await Promise.all(matchedIndices.map((index) => joins[index]));
            await h.peers[unmatchedIndex].p2pInstance.p2pSigner.leaveLobby(
                topic
            );
            await joins[unmatchedIndex];
            const openedChannelIds = await Promise.all(
                matchedIndices.map((index) =>
                    h.control(h.peers[index]).query.getChannelId().request()
                )
            );
            expect(openedChannelIds[0]).to.equal(openedChannelIds[1]);
            expect(openedChannelIds[0]).not.to.equal(ethers.ZeroHash);
            expect(
                await h
                    .control(h.peers[matchedIndices[0]])
                    .query.isChannelOpen(openedChannelIds[0])
                    .request()
            ).to.equal(true);
        } finally {
            await Promise.all(releases.map((release) => release()));
            await Promise.all(
                h.peers.map((peer) =>
                    peer.p2pInstance.p2pSigner.leaveLobby(topic)
                )
            );
            await Promise.allSettled(joins);
        }
    });

    it("leaves the targeted lobby topic at handoff so the matched pair stops redialing non-selected peers during negotiation", async function () {
        const h = TestSession.getHarness();
        await h.setup(3, { autoConnect: false });
        const channelId = ethers.id("e2e-targeted-redial-until-release");
        await Promise.all(
            h.peers.map((peer) =>
                h.control(peer).stub.countInitHandshakeCalls().request()
            )
        );
        const releases = await Promise.all(
            h.peers.map((peer) =>
                h.rpcStub.holdMatchedNegotiation(peer.index, true)
            )
        );
        const connects = h.peers.map((peer) =>
            peer.p2pInstance.p2pSigner.connectToChannel(channelId, {
                autoOpen: true
            })
        );

        try {
            let matchedIndices: number[] = [];
            await waitFor(
                async () => {
                    const held = await Promise.all(
                        h.peers.map((peer) =>
                            h
                                .control(peer)
                                .stub.getHeldMatchedNegotiationCount()
                                .request()
                        )
                    );
                    matchedIndices = held
                        .map((count, index) => ({ count, index }))
                        .filter(({ count }) => count === 1)
                        .map(({ index }) => index);
                    return matchedIndices.length === 2;
                },
                h.event.protocolEventTimeoutMs(),
                200
            );
            const unmatchedIndex = [0, 1, 2].find(
                (index) => !matchedIndices.includes(index)
            )!;
            // The matched pair left the targeted lobby topic before cutting
            // the non-selected peer, so neither of them redials it during the
            // negotiation. A peer still in the lobby may reconnect once more
            // and is closed again without penalty.
            const handoffCounts = await Promise.all(
                h.peers.map((peer) =>
                    h.control(peer).stub.getInitHandshakeCallCount().request()
                )
            );
            await sleep(600);
            expect(
                await Promise.all(
                    h.peers.map((peer) =>
                        h
                            .control(peer)
                            .stub.getInitHandshakeCallCount()
                            .request()
                    )
                )
            ).to.deep.equal(handoffCounts);
            expect(
                await Promise.all(
                    matchedIndices.map((index) =>
                        h
                            .control(h.peers[index])
                            .query.isBlacklisted(
                                h.peers[unmatchedIndex].address
                            )
                            .request()
                    )
                )
            ).to.deep.equal([false, false]);
            const heldDuringNegotiation = await Promise.all(
                h.peers.map((peer) =>
                    h
                        .control(peer)
                        .stub.getHeldMatchedNegotiationCount()
                        .request()
                )
            );
            expect(
                matchedIndices.map((index) => heldDuringNegotiation[index])
            ).to.deep.equal([1, 1]);
            expect(heldDuringNegotiation[unmatchedIndex]).to.equal(0);

            await Promise.all(matchedIndices.map((index) => releases[index]()));
            expect(
                await Promise.all(
                    matchedIndices.map((index) => connects[index])
                )
            ).to.deep.equal([false, false]);
            expect(
                await h.peers[
                    unmatchedIndex
                ].p2pInstance.p2pSigner.cancelConnectToChannel(channelId)
            ).to.equal(true);
            expect(await connects[unmatchedIndex]).to.equal(false);
        } finally {
            await Promise.all(releases.map((release) => release()));
            await Promise.all(
                h.peers.map((peer) =>
                    peer.p2pInstance.p2pSigner.cancelConnectToChannel(channelId)
                )
            );
            await Promise.allSettled(connects);
        }
    });

    it("treats a remote negotiation abort as a lobby exit, not a fault", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-negotiation-abort");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        let rematchReleases: (() => Promise<number>)[] = [];

        try {
            // Both attempts exist while the terms exchange is parked, so the
            // abort lands on a live commitment.
            await h.rpcStub.withHeldNegotiationReplies(
                [lowerIndex, higherIndex],
                "exchangeTerms",
                async () => {
                    await h.network.joinLobby([lowerIndex, higherIndex], topic);
                    await waitFor(
                        async () =>
                            !!(await h
                                .control(h.peers[higherIndex])
                                .query.getNegotiationAttempt()
                                .request()),
                        h.event.protocolEventTimeoutMs({
                            withFirstBlockGrace: true
                        }),
                        200
                    );
                    const commitment = await h
                        .control(h.peers[higherIndex])
                        .query.getNegotiationAttempt()
                        .request();
                    if (!commitment) {
                        throw new Error("Negotiation attempt is gone");
                    }
                    // Both peers stay in the lobby and re-match after the
                    // abort. Park the re-match before it creates an attempt,
                    // so the cleared attempt stays observable and the parked
                    // terms exchange cannot fail a second attempt.
                    rematchReleases = await Promise.all(
                        [lowerIndex, higherIndex].map((index) =>
                            h.rpcStub.holdMatchedNegotiation(index)
                        )
                    );
                    await h.byzantine.sendRawNegotiationRpc(
                        lowerIndex,
                        higherIndex,
                        "abort",
                        [
                            commitment.attemptNonce,
                            commitment.selectorChallenge,
                            commitment.advertiserChallenge,
                            "peer left the negotiation"
                        ]
                    );
                    await waitFor(
                        async () =>
                            (await h
                                .control(h.peers[higherIndex])
                                .query.getNegotiationAttempt()
                                .request()) === null,
                        h.event.protocolEventTimeoutMs(),
                        100
                    );
                    expect(
                        await h
                            .control(h.peers[higherIndex])
                            .query.isBlacklisted(h.peers[lowerIndex].address)
                            .request()
                    ).to.equal(false);
                    // A polite abort is neither a verdict nor a strike.
                    expect(
                        await h
                            .control(h.peers[higherIndex])
                            .query.getStrikes(h.peers[lowerIndex].address)
                            .request()
                    ).to.equal(0);
                }
            );
        } finally {
            await Promise.all(rematchReleases.map((release) => release()));
            await h.network.leaveLobby([lowerIndex, higherIndex], topic);
        }
    });

    it("ends a lobby join left during the negotiation handoff instead of rematching", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-leave-during-handoff");
        const release = await h.network.joinLobbyHeldAtHandoff([0, 1], topic);
        try {
            // both joins settle on their failed negotiation without a rematch,
            // so both leaves report true and neither peer opens a channel
            expect(
                await h.network.leaveLobbyAtHeldHandoff([0, 1], topic, release)
            ).to.deep.equal([true, true]);
            await TestSession.settleDetached();
            for (const peer of h.peers) {
                expect(
                    (
                        await h
                            .control(peer)
                            .query.getLobbyAvailability()
                            .request()
                    ).topic
                ).to.equal(undefined);
                expect(
                    await h.control(peer).query.getChannelId().request()
                ).to.equal(ethers.ZeroHash);
            }
        } finally {
            await release();
        }
    });

    it("keeps a signed attempt observing the chain after a remote abort and opens on the observed submission", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-signed-abort-observation");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const lower = h.peers[lowerIndex];
        const higher = h.peers[higherIndex];
        const higherAttempt = () =>
            h.control(higher).query.getNegotiationAttempt().request();

        // The higher peer signs the opening and parks its submission, so the
        // abort lands on an attempt that already carries a local signature.
        await h.control(higher).stub.stubHoldOpeningSubmission().request();
        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await waitFor(
                async () =>
                    (await h
                        .control(higher)
                        .stub.getHeldOpeningSubmissionCount()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                100
            );
            const signed = await higherAttempt();
            if (!signed) throw new Error("Negotiation attempt is gone");
            expect(signed.localOpeningSignatureIssued).to.equal(true);

            await h.byzantine.sendRawNegotiationRpc(
                lowerIndex,
                higherIndex,
                "abort",
                [
                    signed.attemptNonce,
                    signed.selectorChallenge,
                    signed.advertiserChallenge,
                    "peer left the negotiation"
                ]
            );
            await waitFor(
                () =>
                    h
                        .control(higher)
                        .query.isTransportClosed(lower.address)
                        .request(),
                h.event.protocolEventTimeoutMs(),
                100
            );
            // A polite abort closes the pipe with no strike and no verdict,
            // and the signed attempt stays to observe the chain.
            expect(await higherAttempt()).not.to.equal(null);
            expect(
                await h
                    .control(higher)
                    .query.getStrikes(lower.address)
                    .request()
            ).to.equal(0);
            expect(
                await h
                    .control(higher)
                    .query.isBlacklisted(lower.address)
                    .request()
            ).to.equal(false);
            // The lower peer lost its committed partner mid-negotiation: one
            // strike, and its own signed attempt keeps observing too.
            // Its socket-close notification is independent of the higher peer's.
            await waitFor(
                () =>
                    h
                        .control(lower)
                        .query.isTransportClosed(higher.address)
                        .request(),
                h.event.protocolEventTimeoutMs(),
                100
            );
            expect(
                await h
                    .control(lower)
                    .query.getStrikes(higher.address)
                    .request()
            ).to.equal(1);

            await h.control(higher).stub.releaseOpeningSubmission().request();
            await waitFor(
                async () =>
                    (
                        await Promise.all(
                            [lower, higher].map((peer) =>
                                h
                                    .control(peer)
                                    .query.isChannelOpen(signed.channelId)
                                    .request()
                            )
                        )
                    ).every(Boolean),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }) *
                    2,
                100
            );
        } finally {
            await h.control(higher).stub.restoreOpeningSubmission().request();
            await h.network.leaveLobby([lowerIndex, higherIndex], topic);
        }
    });

    it("rejects retained opening signatures submitted on chain after the SDK expired the opening terms", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-expired-opening-submission");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const lowerStub = h.control(h.peers[lowerIndex]).stub;
        const higher = h.control(h.peers[higherIndex]);
        const higherAttempt = () =>
            higher.query.getNegotiationAttempt().request();

        // Time is the test input: the lower proposer's terms expire a few
        // seconds after it signs them, instead of the full opening window.
        await lowerStub.stubShortOpeningDeadline(6).request();
        // Six seconds is below the receiver's minimum remaining window, so
        // the higher peer lowers that minimum for this one proposal and the
        // test stays within the global timeout.
        await higher.stub.stubLowerOpeningMinimumWindow(1).request();
        // The higher peer co-signs and keeps both signatures, but parks the
        // submission until the terms have expired.
        await higher.stub.stubHoldOpeningSubmission().request();
        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await waitFor(
                async () =>
                    (await higher.stub
                        .getHeldOpeningSubmissionCount()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            );
            const signed = await higherAttempt();
            if (!signed) expect.fail("negotiation attempt is gone");
            expect(signed.localOpeningSignatureIssued).to.equal(true);

            // The SDK's own expiry observation ends the signed attempt once
            // the deadline has passed without an open.
            await waitFor(
                async () =>
                    (await higherAttempt())?.attemptNonce !==
                    signed.attemptNonce,
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            );
            // The peer clocks only estimate chain time, so the retained
            // signatures are submitted once the chain itself is past the
            // deadline.
            const deadline = await lowerStub
                .getShortOpeningDeadline()
                .request();
            if (deadline === null) expect.fail("terms were not shortened");
            await h.event.waitForChainTimeAfter(deadline);

            await higher.stub.releaseOpeningSubmission().request();
            let rejections: string[] = [];
            await waitFor(
                async () =>
                    (rejections = await higher.stub
                        .getOpeningSubmissionRejections()
                        .request()).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(rejections).to.deep.equal([
                "RaceConditionOpenChannelExpired"
            ]);
            expect(
                await higher.query.isChannelOpen(signed.channelId).request()
            ).to.equal(false);
        } finally {
            await higher.stub.restoreOpeningSubmission().request();
            await h.network.leaveLobby([lowerIndex, higherIndex], topic);
        }
    });

    it("closes the peer without a strike and rematches after the expiry check when a live attempt's own opening is mined after the deadline", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-late-mined-opening");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const lowerAddress = h.peers[lowerIndex].address;
        const lower = h.control(h.peers[lowerIndex]);
        const higher = h.control(h.peers[higherIndex]);
        const peers = [lower, higher];
        const expiryTask = "opening payload expiry observation";
        const higherAttempt = () =>
            higher.query.getNegotiationAttempt().request();

        // The lower proposer's terms expire a few seconds after it signs
        // them, and the higher peer accepts that short window once.
        await lower.stub.stubShortOpeningDeadline(6).request();
        await higher.stub.stubLowerOpeningMinimumWindow(1).request();
        // The higher peer co-signs, then parks its own submission.
        await higher.stub.stubHoldOpeningSubmission().request();
        // Both expiry observations are held, so the signed attempts stay
        // current while the submission is mined after the deadline.
        await lower.stub.stubHoldScheduledTasks(expiryTask).request();
        await higher.stub.stubHoldScheduledTasks(expiryTask).request();
        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await waitFor(
                async () =>
                    (await higher.stub
                        .getHeldOpeningSubmissionCount()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            );
            const signed = await higherAttempt();
            if (!signed) expect.fail("negotiation attempt is gone");
            expect(signed.localOpeningSignatureIssued).to.equal(true);

            const deadline = await lower.stub
                .getShortOpeningDeadline()
                .request();
            if (deadline === null) expect.fail("terms were not shortened");
            await h.event.waitForChainTimeAfter(deadline);
            // The attempt is still live when its own submission goes out.
            expect((await higherAttempt())?.attemptNonce).to.equal(
                signed.attemptNonce
            );

            await higher.stub.releaseOpeningSubmission().request();
            let rejections: string[] = [];
            await waitFor(
                async () =>
                    (rejections = await higher.stub
                        .getOpeningSubmissionRejections()
                        .request()).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(rejections).to.deep.equal([
                "RaceConditionOpenChannelExpired"
            ]);
            // The failed receipt closes the peer; the attempt waits for its
            // expiry check, which is held.
            await waitFor(
                async () =>
                    !(
                        await higher.query.getConnectedPeerAddresses().request()
                    ).includes(lowerAddress),
                h.event.protocolEventTimeoutMs()
            );
            expect((await higherAttempt())?.attemptNonce).to.equal(
                signed.attemptNonce
            );
            expect(
                await higher.query.isChannelOpen(signed.channelId).request()
            ).to.equal(false);
            // The receipt failure is not the lower peer's fault: no strike
            // and no blacklist.
            expect(
                await higher.query.getStrikes(lowerAddress).request()
            ).to.equal(0);
            expect(
                await higher.query.isBlacklisted(lowerAddress).request()
            ).to.equal(false);

            // Each peer's expiry check ends its signed attempt, so both peers
            // match again on the same topic and open a fresh channel.
            await higher.stub
                .restoreHeldScheduledTasks(expiryTask, true)
                .request();
            await lower.stub
                .restoreHeldScheduledTasks(expiryTask, true)
                .request();
            let channelIds: string[] = [];
            await waitFor(
                async () => {
                    channelIds = await Promise.all(
                        peers.map((peer) => peer.query.getChannelId().request())
                    );
                    return (
                        channelIds[0] !== ethers.ZeroHash &&
                        channelIds[0] !== signed.channelId &&
                        channelIds[0] === channelIds[1]
                    );
                },
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }) *
                    2
            );
            await waitFor(
                async () =>
                    (
                        await Promise.all(
                            peers.map((peer) =>
                                peer.query
                                    .isChannelOpen(channelIds[0])
                                    .request()
                            )
                        )
                    ).every(Boolean),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            );
            // The reverted receipt is logged and retried, not rethrown: no
            // detached error (settleDetached throws on one), so the runtime
            // stays alive.
            await TestSession.settleDetached();
        } finally {
            await higher.stub.restoreOpeningSubmission().request();
            await higher.stub
                .restoreHeldScheduledTasks(expiryTask, false)
                .request();
            await lower.stub
                .restoreHeldScheduledTasks(expiryTask, false)
                .request();
            await h.network.leaveLobby([lowerIndex, higherIndex], topic);
        }
    });

    it("sends no opening whose simulation reverts, closes the peer without a strike, and rematches", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-simulated-opening-revert");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const lowerAddress = h.peers[lowerIndex].address;
        const lower = h.control(h.peers[lowerIndex]);
        const higher = h.control(h.peers[higherIndex]);
        const peers = [lower, higher];
        const expiryTask = "opening payload expiry observation";
        const higherAttempt = () =>
            higher.query.getNegotiationAttempt().request();

        // Expired terms make `open` revert without a peer at fault. The higher
        // peer parks the simulation of its own opening until the deadline has
        // passed on a live attempt.
        await lower.stub.stubShortOpeningDeadline(6).request();
        await higher.stub.stubLowerOpeningMinimumWindow(1).request();
        await higher.stub.stubHoldOpeningSubmission("simulate").request();
        await lower.stub.stubHoldScheduledTasks(expiryTask).request();
        await higher.stub.stubHoldScheduledTasks(expiryTask).request();
        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await waitFor(
                async () =>
                    (await higher.stub
                        .getHeldOpeningSubmissionCount()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            );
            const signed = await higherAttempt();
            if (!signed) expect.fail("negotiation attempt is gone");
            const deadline = await lower.stub
                .getShortOpeningDeadline()
                .request();
            if (deadline === null) expect.fail("terms were not shortened");
            await h.event.waitForChainTimeAfter(deadline);

            await higher.stub.releaseOpeningSubmission().request();
            // The simulation reverts and ends the attempt; nothing was sent.
            await waitFor(
                async () =>
                    (await higherAttempt())?.attemptNonce !==
                    signed.attemptNonce,
                h.event.protocolEventTimeoutMs()
            );
            expect(
                await higher.stub.getOpeningSubmissionRejections().request()
            ).to.deep.equal(["RaceConditionOpenChannelExpired"]);
            expect(
                await higher.stub.getOpeningTransactionsSent().request()
            ).to.equal(0);
            expect(
                await higher.query.getStrikes(lowerAddress).request()
            ).to.equal(0);
            expect(
                await higher.query.isBlacklisted(lowerAddress).request()
            ).to.equal(false);

            // The lower peer's held check ends its own signed attempt, so both
            // peers match again and open a fresh channel with one sent
            // opening.
            await higher.stub
                .restoreHeldScheduledTasks(expiryTask, false)
                .request();
            await lower.stub
                .restoreHeldScheduledTasks(expiryTask, true)
                .request();
            let channelIds: string[] = [];
            await waitFor(
                async () => {
                    channelIds = await Promise.all(
                        peers.map((peer) => peer.query.getChannelId().request())
                    );
                    return (
                        channelIds[0] !== ethers.ZeroHash &&
                        channelIds[0] !== signed.channelId &&
                        channelIds[0] === channelIds[1]
                    );
                },
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }) *
                    2
            );
            await waitFor(
                async () =>
                    (
                        await Promise.all(
                            peers.map((peer) =>
                                peer.query
                                    .isChannelOpen(channelIds[0])
                                    .request()
                            )
                        )
                    ).every(Boolean),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            );
            expect(
                await higher.stub.getOpeningTransactionsSent().request()
            ).to.equal(1);
            await TestSession.settleDetached();
        } finally {
            await higher.stub.restoreOpeningSubmission().request();
            await higher.stub
                .restoreHeldScheduledTasks(expiryTask, false)
                .request();
            await lower.stub
                .restoreHeldScheduledTasks(expiryTask, true)
                .request();
            await h.network.leaveLobby([lowerIndex, higherIndex], topic);
        }
    });

    it("sends no opening after the peer spent its deposit, and rejects that peer for the session", async function () {
        await withSpentLowerDeposit(
            "simulate",
            async ({ higher, lowerAddress, timeoutMs }) => {
                await waitFor(
                    () => higher.query.isSuspended(lowerAddress).request(),
                    timeoutMs
                );
                expect(
                    await higher.stub.getOpeningSubmissionRejections().request()
                ).to.deep.equal(["ErrorJoinChannelAtomicFailure"]);
                expect(
                    await higher.stub.getOpeningTransactionsSent().request()
                ).to.equal(0);
                expect(
                    await higher.query.isBlacklisted(lowerAddress).request()
                ).to.equal(false);
            }
        );
    });

    it("blacklists a peer that spent its deposit after the simulation, once the opening fails on chain", async function () {
        await withSpentLowerDeposit(
            "send",
            async ({ higher, lowerAddress, timeoutMs }) => {
                await waitFor(
                    () => higher.query.isBlacklisted(lowerAddress).request(),
                    timeoutMs
                );
                expect(
                    await higher.stub.getOpeningTransactionsSent().request()
                ).to.equal(1);
                await waitFor(
                    async () =>
                        (
                            await higher.stub
                                .getOpeningSubmissionRejections()
                                .request()
                        ).length > 0,
                    timeoutMs
                );
                expect(
                    await higher.stub.getOpeningSubmissionRejections().request()
                ).to.deep.equal(["ErrorJoinChannelAtomicFailure"]);
            }
        );
    });

    it("completes on the opening that a blacklisted peer funds and sends again after it failed", async function () {
        await withSpentLowerDeposit(
            "send",
            async ({
                higher,
                lowerAddress,
                timeoutMs,
                restoreDepositAndResendOpening
            }) => {
                await waitFor(
                    () => higher.query.isBlacklisted(lowerAddress).request(),
                    timeoutMs
                );
                const kept = await higher.query
                    .getNegotiationAttempt()
                    .request();
                if (!kept) expect.fail("the failed opening ended the attempt");

                await restoreDepositAndResendOpening();
                // The attempt ends on the observed opening and the runtime
                // stays on the channel that holds its deposit.
                await waitFor(
                    async () =>
                        (await higher.query
                            .getNegotiationAttempt()
                            .request()) === null,
                    timeoutMs
                );
                expect(
                    await higher.query.isChannelOpen(kept.channelId).request()
                ).to.equal(true);
                expect(await higher.query.getChannelId().request()).to.equal(
                    kept.channelId
                );
                expect(
                    await higher.stub.getOpeningTransactionsSent().request()
                ).to.equal(1);
            }
        );
    });

    it("excludes a proposer whose opening deadline leaves less than the minimum window, without submitting", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const topic = ethers.id("e2e-lobby-too-close-opening-deadline");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const lower = h.peers[lowerIndex];
        const lowerStub = h.control(lower).stub;
        const higher = h.control(h.peers[higherIndex]);

        // The lower proposer's terms leave 10 seconds, below the receiver's
        // 30-second minimum.
        await lowerStub.stubShortOpeningDeadline(10).request();
        // Any opening submission by the higher peer would be parked and
        // counted here.
        await higher.stub.stubHoldOpeningSubmission().request();
        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await waitFor(
                () => higher.query.isBlacklisted(lower.address).request(),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            );
            expect(
                await lowerStub.getShortOpeningDeadline().request()
            ).not.to.equal(null);

            expect(
                await higher.stub.getHeldOpeningSubmissionCount().request()
            ).to.equal(0);
            expect(
                await higher.stub.getOpeningSubmissionRejections().request()
            ).to.deep.equal([]);
            // The lower peer signed its own proposal, so its attempt keeps
            // observing the chain until that deadline expires; only then does
            // leaving the lobby end its join.
            await waitFor(
                async () =>
                    (await h
                        .control(lower)
                        .query.getNegotiationAttempt()
                        .request()) === null,
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            );
        } finally {
            await higher.stub.restoreOpeningSubmission().request();
            await h.network.leaveLobby([lowerIndex, higherIndex], topic);
        }
    });

    it("retries a targeted connect on the same runtime after a remote abort", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, { autoConnect: false });
        const channelId = ethers.id("e2e-targeted-retry-after-abort");
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const lower = h.peers[lowerIndex];
        const higher = h.peers[higherIndex];
        const pair = [lower, higher];
        const releases = await Promise.all(
            [lowerIndex, higherIndex].map((index) =>
                h.rpcStub.holdNegotiationReply(index, "exchangeTerms")
            )
        );
        const connects = pair.map((peer) =>
            peer.p2pInstance.p2pSigner.connectToChannel(channelId, {
                autoOpen: true
            })
        );
        let retries: Promise<boolean>[] = [];

        try {
            await waitFor(
                async () =>
                    (
                        await Promise.all(
                            pair.map((peer) =>
                                h
                                    .control(peer)
                                    .query.getNegotiationAttempt()
                                    .request()
                            )
                        )
                    ).every((attempt) => attempt !== null),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true }),
                200
            );
            const commitment = await h
                .control(higher)
                .query.getNegotiationAttempt()
                .request();
            if (!commitment) throw new Error("Negotiation attempt is gone");
            await h.byzantine.sendRawNegotiationRpc(
                lowerIndex,
                higherIndex,
                "abort",
                [
                    commitment.attemptNonce,
                    commitment.selectorChallenge,
                    commitment.advertiserChallenge,
                    "peer left the negotiation"
                ]
            );
            // Both targeted calls end without a verdict or a strike on either
            // side: the aborted peer treats the abort as a lobby exit, the
            // aborting peer lost its committed partner in a targeted attempt.
            expect(await Promise.all(connects)).to.deep.equal([false, false]);
            expect(
                await Promise.all([
                    h.control(higher).query.getStrikes(lower.address).request(),
                    h.control(lower).query.getStrikes(higher.address).request()
                ])
            ).to.deep.equal([0, 0]);
            expect(
                await Promise.all([
                    h
                        .control(higher)
                        .query.isBlacklisted(lower.address)
                        .request(),
                    h
                        .control(lower)
                        .query.isBlacklisted(higher.address)
                        .request()
                ])
            ).to.deep.equal([false, false]);

            await Promise.all(releases.map((release) => release()));
            // The same runtime asks for the same channel again and opens it.
            retries = pair.map((peer) =>
                peer.p2pInstance.p2pSigner.connectToChannel(channelId, {
                    autoOpen: true
                })
            );
            expect(await Promise.all(retries)).to.deep.equal([true, true]);
            expect(
                await Promise.all(
                    pair.map((peer) =>
                        h.control(peer).query.isChannelOpen(channelId).request()
                    )
                )
            ).to.deep.equal([true, true]);
        } finally {
            await Promise.all(releases.map((release) => release()));
            await Promise.all(
                pair.map((peer) =>
                    peer.p2pInstance.p2pSigner.cancelConnectToChannel(channelId)
                )
            );
            await Promise.allSettled([...connects, ...retries]);
        }
    });
});
