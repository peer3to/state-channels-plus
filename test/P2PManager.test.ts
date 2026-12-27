import { deriveNegotiatedChannel } from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationHelpers";
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { TransportType } from "@/transport";
import { Status } from "@/types";
import { channelIdToTargetedJoinTopic } from "@/utils";

import {
    assertLateSyncResultAfterAbortChangesNothing,
    assertObserverConnectRejectsOnEnd,
    INITIAL_SYNC_RETRY_TASK,
    passInitialSyncDeadline,
    withFreshInitialSyncObserver,
    withHeldParticipantCheck,
    withPeerlessInitialSyncObserver
} from "@test/fixtures/AbortDuringInitialSyncStaging";
import {
    INITIAL_SYNC_DEADLINE_TASK,
    type SpectateSyncSettle
} from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { PARTICIPANT_READ_FAILURE } from "@test/fixtures/customRpc/p2pManagerProbe/P2PManagerProbeService";
import { runHandshakeFailure } from "@test/fixtures/HandshakeFailureStaging";
import { withObserverOfSyncingParticipant } from "@test/fixtures/MilestoneSyncStaging";
import { P2PManagerFixture } from "@test/fixtures/P2PManagerFixture";
import { clientRootFor } from "@test/fixtures/RuntimeRootObservation";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers, Wallet } from "ethers";

const TRANSPORTS_CLOSED_AFTER_CUT = {
    closed: [true, true],
    socketsClosed: [true, true],
    framesSent: 0,
    dispatches: 0,
    openConnections: 0
};

describe("P2PManager", function () {
    let fixture: P2PManagerFixture | undefined;

    beforeEach(async function () {
        fixture = new P2PManagerFixture();
        await fixture.setup();
    });

    afterEach(async function () {
        await fixture?.cleanup();
        fixture = undefined;
    });

    it("prefers a transport address over its registered profile address", async function () {
        const profileAddress = Wallet.createRandom().address;
        const transportAddress = Wallet.createRandom().address;
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeConnectedPeerPrecedence(
                profileAddress,
                transportAddress
            )
            .request();
        expect(result).to.include(transportAddress);
        expect(result).not.to.include(profileAddress);
    });

    it("applies the frame-size, response, envelope, and service gates in order", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeDispatchHead()
            .request();

        expect(result).to.deep.equal({
            oversizedDisconnected: true,
            oversizedBlacklisted: true,
            exactLimitAccepted: true,
            malformedDisconnected: true,
            malformedBlacklisted: true,
            unknownServiceDisconnected: true,
            unknownServiceBlacklisted: true,
            responseClassifiedBeforeDispatch: true
        });
    });

    it("accepts an exact-limit multibyte frame and rejects the first byte over", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeFrameByteBoundaries()
            .request();

        expect(result).to.deep.equal({
            multibyteExactAccepted: true,
            multibyteOverDisconnected: true,
            multibyteOverBlacklisted: true,
            validJsonInvalidEnvelopeDisconnected: true,
            validJsonInvalidEnvelopeBlacklisted: true
        });
    });

    it("keeps valid dispatches and disconnects false or throwing service dispatches", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeDispatchOutcomes()
            .request();

        expect(result).to.deep.equal({
            validMethodStayedConnected: true,
            validMethodCalls: 1,
            unknownMethodDisconnected: true,
            unknownMethodBlacklisted: true,
            throwingServiceDisconnected: true,
            throwingServiceBlacklisted: false
        });
    });

    it("settles success, remote-error, default-error, and synchronous-send requests once", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeRequestSettlement()
            .request();

        expect(result).to.deep.equal({
            successValue: "accepted",
            remoteError: "remote failed",
            defaultRemoteError: "RPC request failed on the peer",
            sendError: "send failed",
            pendingCount: 0,
            timerCount: 0
        });
    });

    it("uses the agreement-time default or an explicit request timeout and releases both timers", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeTimeoutSelection()
            .request();

        expect(result.defaultOutcome).to.contain("timed out after 20ms");
        expect(result.explicitOutcome).to.contain("timed out after 7ms");
        expect(result.pendingCount).to.equal(0);
        expect(result.timerCount).to.equal(0);
    });

    it("settles the response-timeout race exactly once in both orders", async function () {
        const responseFirst = await fixture!
            .control()
            .p2pManagerProbe.probeResponseTimeoutRace(true)
            .request();
        const timeoutFirst = await fixture!
            .control()
            .p2pManagerProbe.probeResponseTimeoutRace(false)
            .request();

        expect(responseFirst.firstOutcome).to.equal("response");
        expect(timeoutFirst.firstOutcome).to.contain("timed out after 20ms");
        expect(responseFirst.connectionPresent).to.equal(true);
        expect(timeoutFirst.connectionPresent).to.equal(true);
        expect(responseFirst.pendingCount).to.equal(0);
        expect(timeoutFirst.pendingCount).to.equal(0);
        expect(responseFirst.timerCount).to.equal(0);
        expect(timeoutFirst.timerCount).to.equal(0);
    });

    it("settles the remote-error-timeout race exactly once in both orders", async function () {
        const errorFirst = await fixture!
            .control()
            .p2pManagerProbe.probeRemoteErrorTimeoutRace(true)
            .request();
        const timeoutFirst = await fixture!
            .control()
            .p2pManagerProbe.probeRemoteErrorTimeoutRace(false)
            .request();

        expect(errorFirst.firstOutcome).to.equal("remote error");
        expect(timeoutFirst.firstOutcome).to.contain("timed out after 20ms");
        expect(errorFirst.pendingCount).to.equal(0);
        expect(timeoutFirst.pendingCount).to.equal(0);
        expect(errorFirst.timerCount).to.equal(0);
        expect(timeoutFirst.timerCount).to.equal(0);
    });

    it("settles the response-remote-error race exactly once in both orders", async function () {
        const responseFirst = await fixture!
            .control()
            .p2pManagerProbe.probeResponseRemoteErrorRace(true)
            .request();
        const errorFirst = await fixture!
            .control()
            .p2pManagerProbe.probeResponseRemoteErrorRace(false)
            .request();

        expect(responseFirst.firstOutcome).to.equal("response");
        expect(errorFirst.firstOutcome).to.equal("remote error");
        expect(responseFirst.connectionPresent).to.equal(true);
        expect(errorFirst.connectionPresent).to.equal(true);
        expect(responseFirst.pendingCount).to.equal(0);
        expect(errorFirst.pendingCount).to.equal(0);
        expect(responseFirst.timerCount).to.equal(0);
        expect(errorFirst.timerCount).to.equal(0);
    });

    it("settles the response-disconnect race exactly once in both orders", async function () {
        const responseFirst = await fixture!
            .control()
            .p2pManagerProbe.probeResponseDisconnectRace(true)
            .request();
        const disconnectFirst = await fixture!
            .control()
            .p2pManagerProbe.probeResponseDisconnectRace(false)
            .request();

        expect(responseFirst.firstOutcome).to.equal("response");
        expect(disconnectFirst.firstOutcome).to.equal(
            "Peer disconnected before RPC response arrived"
        );
        expect(responseFirst.connectionPresent).to.equal(false);
        expect(disconnectFirst.connectionPresent).to.equal(false);
        expect(responseFirst.pendingCount).to.equal(0);
        expect(disconnectFirst.pendingCount).to.equal(0);
        expect(responseFirst.timerCount).to.equal(0);
        expect(disconnectFirst.timerCount).to.equal(0);
    });

    it("settles the remote-error-disconnect race exactly once in both orders", async function () {
        const errorFirst = await fixture!
            .control()
            .p2pManagerProbe.probeRemoteErrorDisconnectRace(true)
            .request();
        const disconnectFirst = await fixture!
            .control()
            .p2pManagerProbe.probeRemoteErrorDisconnectRace(false)
            .request();

        expect(errorFirst.firstOutcome).to.equal("remote error");
        expect(disconnectFirst.firstOutcome).to.equal(
            "Peer disconnected before RPC response arrived"
        );
        expect(errorFirst.pendingCount).to.equal(0);
        expect(disconnectFirst.pendingCount).to.equal(0);
        expect(errorFirst.timerCount).to.equal(0);
        expect(disconnectFirst.timerCount).to.equal(0);
    });

    it("settles the timeout-disconnect race exactly once in both orders", async function () {
        const timeoutFirst = await fixture!
            .control()
            .p2pManagerProbe.probeTimeoutDisconnectRace(true)
            .request();
        const disconnectFirst = await fixture!
            .control()
            .p2pManagerProbe.probeTimeoutDisconnectRace(false)
            .request();

        expect(timeoutFirst.firstOutcome).to.contain("timed out after 15ms");
        expect(disconnectFirst.firstOutcome).to.equal(
            "Peer disconnected before RPC response arrived"
        );
        expect(timeoutFirst.pendingCount).to.equal(0);
        expect(disconnectFirst.pendingCount).to.equal(0);
        expect(timeoutFirst.timerCount).to.equal(0);
        expect(disconnectFirst.timerCount).to.equal(0);
    });

    it("uses distinct request IDs and settles concurrent responses once", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeConcurrentSettlement()
            .request();

        expect(result.firstRequestId).to.not.equal(result.secondRequestId);
        expect(result.firstValue).to.equal("first");
        expect(result.secondValue).to.equal("second");
        expect(result.racedValue).to.equal("winner");
        expect(result.pendingCount).to.equal(0);
        expect(result.timerCount).to.equal(0);
    });

    it("closes later unpromoted transports and Holepunch after an earlier close fails", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeDisposalFailure()
            .request();
        expect(result).to.deep.equal({
            message: "first transport close failed",
            failedTransportReleased: true,
            firstCloseCalls: 1,
            secondCloseCalls: 1,
            secondClosed: true,
            holepunchDisposed: true,
            samePromise: true
        });
    });

    it("rejects and releases every pending request during disposal", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeDisposal()
            .request();

        expect(result.outcomes).to.deep.equal([
            "Peer disconnected before RPC response arrived",
            "Peer disconnected before RPC response arrived"
        ]);
        expect(result.samePromise).to.equal(true);
        expect(result.pendingCount).to.equal(0);
        expect(result.timerCount).to.equal(0);
    });

    it("cleans pending state and retains peer identity when transport close throws", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeDisconnectCleanup(fixture!.address(1))
            .request();

        expect(result.closeCalls).to.equal(1);
        expect(result.connectionRemoved).to.equal(true);
        expect(result.profileTransportRetained).to.equal(true);
        expect(result.pendingError).to.equal(
            "Peer disconnected before RPC response arrived"
        );
        expect(result.pendingCount).to.equal(0);
        expect(result.timerCount).to.equal(0);
    });

    it("original transport retirement keeps its pending request pending on the replacement, whose reply settles it", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeTransportRetirement(fixture!.address(1))
            .request();

        expect(result.isOldRequestPendingOnReplacement).to.equal(true);
        expect(result.oldRequestValue).to.equal("old-settled-by-replacement");
        expect(result.oldConnectionRemoved).to.equal(true);
        expect(result.replacementConnected).to.equal(true);
        expect(result.replacementValue).to.equal("replacement-live");
        expect(result.pendingCount).to.equal(0);
        expect(result.timerCount).to.equal(0);
    });

    it("reports no disconnection when the remote retires the original transport while the replacement stays live, and one when the last transport closes", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeRemoteRetirement(fixture!.address(1))
            .request();

        expect(result).to.deep.equal({
            hookCallsAfterRemoteRetirement: 0,
            hookCallsAfterLastClose: 1
        });
    });

    it("unrelated peer cannot settle pending request", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeForeignResponse(
                fixture!.address(0),
                fixture!.address(1)
            )
            .request();

        expect(result).to.deep.equal({
            foreignBlacklisted: true,
            foreignDisconnected: true,
            intendedValue: "intended"
        });
    });

    it("routes a response by peer address before retirement and ignores duplicates", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeRequestRegistry(fixture!.address(1))
            .request();

        expect(result.replacementValue).to.equal("replacement");
        expect(result.unknownResponseIgnored).to.equal(true);
        expect(result.duplicateResponseIgnored).to.equal(true);
        expect(result.pendingDisconnectErrors).to.deep.equal([
            "Peer disconnected before RPC response arrived",
            "Peer disconnected before RPC response arrived"
        ]);
        expect(result.pendingCount).to.equal(0);
        expect(result.timerCount).to.equal(0);
    });

    it("deduplicates connections, broadcasts once, blacklists peers, and reports known addresses", async function () {
        const missingAddress = Wallet.createRandom().address;
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeLifecycle(
                fixture!.address(0),
                fixture!.address(1),
                missingAddress
            )
            .request();

        expect(result.broadcastCounts).to.deep.equal([1, 1, 1]);
        expect(result.duplicateAddCount).to.equal(1);
        expect(result.disconnectedCount).to.equal(2);
        expect(result.blacklistByTransport).to.equal(true);
        expect(result.blacklistByAddress).to.equal(true);
        expect(result.blacklistByStaleTransportAddress).to.equal(true);
        expect(result.staleAndCurrentDisconnected).to.equal(true);
        expect(result.missingAddressRecorded).to.equal(true);
        expect(result.connectedPeers).to.deep.equal([
            fixture!.address(0),
            fixture!.address(1)
        ]);
    });

    it("blacklists and disconnects every peer in a bulk penalty", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeBulkPenalty(
                fixture!.address(0),
                fixture!.address(1)
            )
            .request();

        expect(result.blacklisted).to.deep.equal([true, true]);
        expect(result.disconnected).to.deep.equal([true, true]);
    });

    it("uses profile fallback, deduplicates addresses, and omits unknown peers", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeConnectedPeerFallback(fixture!.address(1))
            .request();

        expect(result.connectedPeers).to.deep.equal([fixture!.address(1)]);
    });

    it("reports each change of the connection set with its transport types, leaves out a peerless transport, and reports nothing for a repeated add or close", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeConnectionsChanged(
                fixture!.address(0),
                fixture!.address(1)
            )
            .request();

        const holepunch = {
            peerAddress: fixture!.address(0),
            transportType: TransportType.HOLEPUNCH
        };
        const webRtc = {
            peerAddress: fixture!.address(1),
            transportType: TransportType.WEBRTC
        };
        expect(result.snapshots).to.deep.equal([
            [holepunch],
            // the peerless transport joined the set but is left out
            [holepunch],
            [holepunch, webRtc],
            [webRtc],
            // the unexpected close of the WebRTC transport
            []
        ]);
        expect(result.openConnections).to.deep.equal([]);
    });

    it("ignores a completed handshake with no registered transport", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeMissingHandshake(
                Wallet.createRandom().address
            )
            .request();

        expect(result.connected).to.equal(false);
        expect(result.hookCount).to.equal(0);
    });

    it("does not promote a transport that closed before handshake dispatch", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeClosedHandshake(fixture!.address(1))
            .request();

        expect(result.connected).to.equal(false);
        expect(result.hookCount).to.equal(0);
    });

    it("does not promote a late handshake after manager disposal", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeDisposedHandshake(fixture!.address(1))
            .request();

        expect(result.connected).to.equal(false);
        expect(result.hookCount).to.equal(0);
    });

    it("closes a Holepunch connection and a WebRTC channel arriving after the network cut, which send and dispatch nothing (worker)", async function () {
        await fixture!.cleanup();
        fixture = new P2PManagerFixture();
        await fixture.setup({ isolatedPeers: true });
        expect(
            await fixture
                .control()
                .p2pManagerProbe.probeTransportsAfterCut()
                .request()
        ).to.deep.equal(TRANSPORTS_CLOSED_AFTER_CUT);
    });

    it("creates no Holepunch swarm and joins no topic for a discovery join after the network cut (worker)", async function () {
        await fixture!.cleanup();
        fixture = new P2PManagerFixture();
        await fixture.setup({ isolatedPeers: true });
        expect(
            await fixture
                .control()
                .p2pManagerProbe.probeHolepunchJoinAfterCut()
                .request()
        ).to.deep.equal({
            swarmBeforeCut: false,
            swarmAfterJoin: false,
            joinedTopics: []
        });
    });

    it("creates no Holepunch swarm when the network cut lands while the first join loads the swarm module (worker)", async function () {
        await fixture!.cleanup();
        fixture = new P2PManagerFixture();
        await fixture.setup({ isolatedPeers: true });
        expect(
            await fixture
                .control()
                .p2pManagerProbe.probeHolepunchCutDuringSwarmLoad()
                .request()
        ).to.deep.equal({ swarmBeforeJoin: false, swarmAfterJoin: false });
    });

    it("retires a replaced handshake transport and keeps one live connection", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeReplacementHandshake(fixture!.address(1))
            .request();

        expect(result.connectedCount).to.equal(1);
        expect(result.replacementConnected).to.equal(true);
        expect(result.hookCount).to.equal(2);
    });

    it("emits profile loss only after the last live transport closes", async function () {
        const result = await fixture!
            .control()
            .p2pManagerProbe.probeProfileDisconnectLifecycle(
                fixture!.address(1)
            )
            .request();

        expect(result).to.deep.equal({
            unauthenticatedFinalCount: 1,
            authenticatedRebindCount: 1,
            upgradeCountBeforeFinal: 0,
            fallbackWasPromoted: true,
            upgradeFinalCount: 1,
            repeatedCloseCount: 1,
            unsubscribeCount: 0
        });
    });

    describe("targeted connect host composition", function () {
        const addObserver = async () => {
            const h = fixture!.getHarness();
            const observerIndex = h.peers.length;
            await h.createPeer(
                observerIndex,
                h.signerFor(slotAccountIndex(observerIndex))
            );
            return h.getPeer(observerIndex);
        };

        it("initial handshake starts one channel-load sync and reaches SYNCED", async function () {
            const h = fixture!.getHarness();
            await h.lifecycle.openChannelForParticipants([0, 1]);
            await h.network.joinSelectedKey([0, 1], String(h.channelId));
            const observer = await addObserver();
            const restore = await h.rpcStub.recordSpectateSync(observer.index, {
                forward: true
            });
            try {
                expect(
                    await observer.p2pInstance.p2pSigner.connectToChannel(
                        h.channelId
                    )
                ).to.equal(true);
                expect(
                    await h.rpcStub.spectateSyncCallCount(observer.index)
                ).to.equal(1);
                expect(
                    await h.control(observer).query.getStatus().request()
                ).to.equal(Status.SYNCED);
            } finally {
                await restore();
            }
        });

        it("normal post-open discovery reaches channel participants", async function () {
            const h = fixture!.getHarness();
            await h.lifecycle.openChannelForParticipants([0, 1]);
            await h.network.joinSelectedKey([0, 1], String(h.channelId));
            const observer = await addObserver();
            const restore = await h.rpcStub.recordSpectateSync(observer.index, {
                forward: true
            });
            try {
                expect(
                    await observer.p2pInstance.p2pSigner.connectToChannel(
                        h.channelId
                    )
                ).to.equal(true);
                const [source] = await h.rpcStub.spectateSyncTargetsWait(
                    observer.index,
                    1
                );
                expect(
                    h.peers
                        .slice(0, 2)
                        .map((peer) => peer.address.toLowerCase())
                ).to.include(source.toLowerCase());
                expect(
                    await h.query.getConnectionCount(observer.index)
                ).to.be.greaterThan(0);
            } finally {
                await restore();
            }
        });

        it("provider open event switches targeted matching to raw channel discovery", async function () {
            const h = fixture!.getHarness();
            const target = ethers.keccak256(
                ethers.AbiCoder.defaultAbiCoder().encode(
                    ["string"],
                    [h.options.channelId]
                )
            );
            const observers = [await addObserver(), await addObserver()];
            const releases = await Promise.all(
                observers.map((peer) =>
                    h.rpcStub.holdOpenedStatusRefresh(peer.index, "second")
                )
            );
            const connects = observers.map((peer) =>
                peer.p2pInstance.p2pSigner.connectToChannel(target, {
                    autoOpen: true
                })
            );
            try {
                await waitFor(
                    async () =>
                        (
                            await Promise.all(
                                observers.map((peer) =>
                                    h
                                        .control(peer)
                                        .stub.getHeldOpenedStatusRefreshCount()
                                        .request()
                                )
                            )
                        ).every((count) => count === 1),
                    h.event.protocolEventTimeoutMs()
                );
                const preOpenAvailability = await Promise.all(
                    observers.map((peer) =>
                        h.control(peer).query.getLobbyAvailability().request()
                    )
                );
                expect(
                    preOpenAvailability.every(
                        ({ topic }) =>
                            topic === channelIdToTargetedJoinTopic(target)
                    )
                ).to.equal(true);
                const opening = h.lifecycle.openChannelForParticipants([0, 1]);
                await waitFor(
                    () =>
                        h
                            .control(h.getPeer(0))
                            .query.isChannelOpen(target)
                            .request(),
                    h.event.protocolEventTimeoutMs()
                );
                await h.network.joinSelectedKey([0, 1], target);
                await Promise.all(releases.map((release) => release()));
                await opening;
                expect(await Promise.all(connects)).to.deep.equal([true, true]);
                const postOpenAvailability = await Promise.all(
                    observers.map((peer) =>
                        h.control(peer).query.getLobbyAvailability().request()
                    )
                );
                expect(
                    postOpenAvailability.every(
                        ({ matching, topic }) =>
                            !matching && topic === undefined
                    )
                ).to.equal(true);
            } finally {
                await Promise.all(releases.map((release) => release()));
            }
        });

        it("unopened target without autoOpen leaves raw and matching discovery untouched", async function () {
            const h = fixture!.getHarness();
            const target = Wallet.createRandom().privateKey;
            expect(
                await h
                    .getPeer(0)
                    .p2pInstance.p2pSigner.connectToChannel(target)
            ).to.equal(false);
            expect(
                await h
                    .control(h.getPeer(0))
                    .query.getLobbyAvailability()
                    .request()
            ).to.include({ matching: false });
        });

        it("autoOpen of an unopened negotiated ID returns false without matching", async function () {
            const h = fixture!.getHarness();
            const { channelId: target } = deriveNegotiatedChannel({
                peerAddress: Wallet.createRandom().address,
                attemptNonce: ethers.id("closed-lobby-match"),
                selectorAddress: Wallet.createRandom().address,
                advertiserAddress: Wallet.createRandom().address,
                selectorChallenge: ethers.id("selector"),
                advertiserChallenge: ethers.id("advertiser")
            });
            expect(
                await h
                    .getPeer(0)
                    .p2pInstance.p2pSigner.connectToChannel(target, {
                        autoOpen: true
                    })
            ).to.equal(false);
            expect(
                await h
                    .control(h.getPeer(0))
                    .query.getLobbyAvailability()
                    .request()
            ).to.include({ matching: false });
        });

        it("targeted matching keeps the selected channel without entering DISCOVERING", async function () {
            const h = fixture!.getHarness();
            const target = Wallet.createRandom().privateKey;
            const signer = h.getPeer(0).p2pInstance.p2pSigner;
            const pending = signer.connectToChannel(target, {
                autoOpen: true,
                timeoutMs: 2_000
            });
            await waitFor(async () => {
                const availability = await h
                    .control(h.getPeer(0))
                    .query.getLobbyAvailability()
                    .request();
                return availability.matching;
            });
            expect(
                await h.control(h.getPeer(0)).query.getChannelId().request()
            ).to.equal(target);
            expect(
                await h.control(h.getPeer(0)).query.getStatus().request()
            ).to.equal(Status.NOT_OPENED);
            expect(
                await h
                    .control(h.getPeer(0))
                    .query.getLobbyAvailability()
                    .request()
            ).to.include({
                matching: true,
                topic: channelIdToTargetedJoinTopic(target)
            });
            expect(await signer.cancelConnectToChannel(target)).to.equal(true);
            expect(await pending).to.equal(false);
        });

        it("targeted matching probe settles after the derived topic is joined", async function () {
            const h = fixture!.getHarness();
            const target = Wallet.createRandom().privateKey;
            const signer = h.getPeer(0).p2pInstance.p2pSigner;
            const pending = signer.connectToChannel(target, {
                autoOpen: true
            });
            await waitFor(async () => {
                const availability = await h
                    .control(h.getPeer(0))
                    .query.getLobbyAvailability()
                    .request();
                return (
                    availability.matching &&
                    availability.topic === channelIdToTargetedJoinTopic(target)
                );
            }, h.event.protocolEventTimeoutMs());
            expect(await signer.cancelConnectToChannel(target)).to.equal(true);
            expect(await pending).to.equal(false);
        });

        it("a cancel during the target's opened-status read ends the connect before matching starts", async function () {
            const h = fixture!.getHarness();
            const target = Wallet.createRandom().privateKey;
            const peer = h.getPeer(0);
            const signer = peer.p2pInstance.p2pSigner;
            const release = await h.rpcStub.holdOpenedStatusRefresh(
                peer.index,
                "first"
            );
            try {
                // the timeout only bounds a connect whose cancel was lost
                const pending = signer.connectToChannel(target, {
                    autoOpen: true,
                    timeoutMs: h.event.protocolEventTimeoutMs()
                });
                await waitFor(
                    async () =>
                        (await h
                            .control(peer)
                            .stub.getHeldOpenedStatusRefreshCount()
                            .request()) === 1
                );
                expect(await signer.cancelConnectToChannel(target)).to.equal(
                    true
                );
                await release();
                expect(await pending).to.equal(false);
                const availability = await h
                    .control(peer)
                    .query.getLobbyAvailability()
                    .request();
                expect(availability).to.include({
                    matching: false,
                    topicJoined: false
                });
                expect(availability.topic).to.equal(undefined);
            } finally {
                await release();
            }
        });

        it("unsigned targeted failure retains the target and blacklists neither peer", async function () {
            const h = fixture!.getHarness();
            const target = Wallet.createRandom().privateKey;
            await Promise.all(
                [0, 1].map((index) =>
                    h.rpcStub.failNextMatchedNegotiation(index)
                )
            );
            expect(
                await Promise.all(
                    h.peers.map((peer) =>
                        peer.p2pInstance.p2pSigner.connectToChannel(target, {
                            autoOpen: true
                        })
                    )
                )
            ).to.deep.equal([false, false]);
            expect(
                await Promise.all(
                    h.peers.map((peer) =>
                        h.control(peer).query.getChannelId().request()
                    )
                )
            ).to.deep.equal([target, target]);
            // Neither peer blacklisted the other.
            expect(
                await Promise.all([
                    h
                        .control(h.getPeer(0))
                        .query.isBlacklisted(h.getPeer(1).address)
                        .request(),
                    h
                        .control(h.getPeer(1))
                        .query.isBlacklisted(h.getPeer(0).address)
                        .request()
                ])
            ).to.deep.equal([false, false]);
        });

        it("explicit same-ID retry creates a fresh matcher and negotiation attempt", async function () {
            const h = fixture!.getHarness();
            const target = Wallet.createRandom().privateKey;
            await Promise.all(
                [0, 1].map((index) =>
                    h.rpcStub.failNextMatchedNegotiation(index)
                )
            );
            expect(
                await Promise.all(
                    h.peers.map((peer) =>
                        peer.p2pInstance.p2pSigner.connectToChannel(target, {
                            autoOpen: true
                        })
                    )
                )
            ).to.deep.equal([false, false]);
            const freshIndex = h.peers.length;
            await h.createPeer(
                freshIndex,
                h.signerFor(slotAccountIndex(freshIndex))
            );
            const fresh = h.getPeer(freshIndex);
            expect(
                await Promise.all([
                    h
                        .getPeer(0)
                        .p2pInstance.p2pSigner.connectToChannel(target, {
                            autoOpen: true
                        }),
                    fresh.p2pInstance.p2pSigner.connectToChannel(target, {
                        autoOpen: true
                    })
                ])
            ).to.deep.equal([true, true]);
        });

        it("fatal initial sync closes its root and rejects later same-channel client calls", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await h.lifecycle.openChannelForParticipants([0, 1]);
            await h.network.joinSelectedKey([0, 1], String(h.channelId));
            const observerIndex = h.peers.length;
            await h.createPeer(
                observerIndex,
                h.signerFor(slotAccountIndex(observerIndex))
            );
            const observer = h.getPeer(observerIndex);
            const host = clientRootFor(
                observer.p2pInstance
            ).p2pRuntimeHostRemoteRoot!;
            const releases = await Promise.all(
                [0, 1].map((index) => h.rpcStub.holdSpectateResponses(index))
            );
            try {
                expect(
                    await observer.p2pInstance.p2pSigner.connectToChannel(
                        h.channelId
                    )
                ).to.equal(false);
                await waitFor(
                    () => host.isClosed,
                    h.event.protocolEventTimeoutMs()
                );
                await expect(
                    observer.p2pInstance.p2pSigner.connectToChannel(h.channelId)
                ).to.be.rejected;
            } finally {
                await Promise.all(releases.map((release) => release()));
            }
        });

        it("observer initial sync request to a participant that never answers times out after two agreement windows and fails the initial sync at once, with no other participant asked", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withFreshInitialSyncObserver(h, async (observer) => {
                const observerIndex = observer.index;
                const releases = await Promise.all(
                    [0, 1].map((index) =>
                        h.rpcStub.holdSpectateResponses(index)
                    )
                );
                // the initial-sync deadline is as long as the request: it
                // must not end the sync first
                const deadline = await h.rpcStub.holdScheduledTasks(
                    observerIndex,
                    INITIAL_SYNC_DEADLINE_TASK
                );
                // The result is parked until it is read: it aborts the host.
                const restoreSyncRecorder = await h.rpcStub.recordSpectateSync(
                    observerIndex,
                    { forward: true, holdResults: true }
                );
                let isRecorderRestored = false;
                try {
                    const connect =
                        observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        );
                    let settle: SpectateSyncSettle | undefined;
                    await waitFor(async () => {
                        settle = (
                            await h.rpcStub.spectateSyncSettles(observerIndex)
                        ).find((entry) => entry.callNumber === 1);
                        return settle !== undefined;
                    }, h.event.protocolEventTimeoutMs());
                    expect(settle!.result.verdict).to.equal(
                        SyncVerdict.Suspected
                    );
                    // The request got the two-window default (one window is 2s).
                    expect(settle!.requestTimeoutMs).to.equal(2 * 2 * 1000);
                    // It ran into that timeout: a one-window bound ends before 3s.
                    expect(
                        settle!.settledAt - settle!.startedAt
                    ).to.be.greaterThan(1.5 * 2 * 1000);
                    expect(
                        await h.rpcStub.spectateSyncCallCount(observerIndex)
                    ).to.equal(1);
                    await deadline.release(false);
                    await restoreSyncRecorder();
                    isRecorderRestored = true;
                    expect(await connect).to.equal(false);
                } finally {
                    if (!isRecorderRestored) await restoreSyncRecorder();
                    await Promise.all(releases.map((release) => release()));
                }
            });
        });

        it("observer asks its only, still-syncing participant again one agreement time after each answer and aborts at its one deadline of two agreement times, that participant kept", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withObserverOfSyncingParticipant(
                h,
                async ({ observer, responder }) => {
                    const observerIndex = observer.index;
                    const { query } = h.control(observer);
                    const restoreSyncRecorder =
                        await h.rpcStub.recordSpectateSync(observerIndex, {
                            forward: true
                        });
                    const schedules =
                        await h.rpcStub.recordScheduledTasks(observerIndex);
                    // held until the re-asks were read
                    const deadline = await h.rpcStub.holdScheduledTasks(
                        observerIndex,
                        INITIAL_SYNC_DEADLINE_TASK
                    );
                    const releaseDisposal =
                        await h.rpcStub.holdRuntimeDisposal(observerIndex);
                    let isDeadlineRun = false;
                    try {
                        const connect =
                            observer.p2pInstance.p2pSigner.connectToChannel(
                                h.channelId
                            );
                        const retryDelays = async () =>
                            (await schedules.tasks())
                                .filter(
                                    (task) =>
                                        task.taskName ===
                                        INITIAL_SYNC_RETRY_TASK
                                )
                                .map((task) => task.delayMs);
                        await waitFor(
                            async () => (await retryDelays()).length >= 2,
                            h.event.protocolEventTimeoutMs()
                        );
                        // from the answer's end: at most one agreement time
                        for (const delayMs of await retryDelays())
                            expect(delayMs).to.be.within(1000, 2 * 1000);
                        const settles =
                            await h.rpcStub.spectateSyncSettles(observerIndex);
                        expect(settles.length).to.be.at.least(2);
                        for (const { result } of settles)
                            expect(result.verdict).to.equal(
                                SyncVerdict.ResponderSyncing
                            );
                        // no answer armed another deadline
                        expect(await deadline.heldCount()).to.equal(1);
                        expect(
                            await query
                                .isConnectedTo(responder.address)
                                .request()
                        ).to.equal(true);
                        expect(
                            await query.getStrikes(responder.address).request()
                        ).to.equal(0);
                        expect(
                            observer.eventSpies.onAbort?.called ?? false
                        ).to.equal(false);

                        isDeadlineRun = true;
                        expect(await deadline.runHeld()).to.deep.equal({
                            ran: 1,
                            errors: []
                        });
                        await h.event.waitForPeers(
                            "onAbort",
                            [observerIndex],
                            1
                        );
                        expect(
                            await query
                                .isBlacklisted(responder.address)
                                .request()
                        ).to.equal(false);
                        await schedules.restore();
                        await restoreSyncRecorder();
                        await releaseDisposal();
                        expect(await connect).to.equal(false);
                        expect(
                            h.event.getEventCallCount(
                                observerIndex,
                                "onSetState"
                            )
                        ).to.equal(0);
                    } finally {
                        if (!isDeadlineRun) {
                            await deadline.release(false);
                            await schedules.restore();
                            await restoreSyncRecorder();
                            await releaseDisposal();
                        }
                    }
                }
            );
        });

        it("a synced observer that loses a participant's connection and gets it back starts no second initial sync", async function () {
            const h = fixture!.getHarness();
            await withFreshInitialSyncObserver(h, async (observer) => {
                const restoreSyncRecorder = await h.rpcStub.recordSpectateSync(
                    observer.index,
                    { forward: true }
                );
                try {
                    expect(
                        await observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        )
                    ).to.equal(true);
                    const syncs = await h.rpcStub.spectateSyncCallCount(
                        observer.index
                    );
                    expect(syncs).to.equal(1);
                    const participant = h.getPeer(0);
                    for (const [from, to] of [
                        [observer, participant],
                        [participant, observer]
                    ])
                        await h
                            .control(from)
                            .network.blacklistAndDisconnectPeerByAddress(
                                to.address
                            )
                            .request();
                    await h.network.restorePairDiscovery(
                        observer.index,
                        participant.index
                    );
                    await h.rpc.waitForHandshakeCompleted(
                        observer.index,
                        participant.address
                    );
                    await waitFor(
                        () =>
                            h
                                .control(observer)
                                .query.isConnectedTo(participant.address)
                                .request(),
                        h.event.protocolEventTimeoutMs()
                    );
                    expect(
                        await h.rpcStub.spectateSyncCallCount(observer.index)
                    ).to.equal(1);
                    expect(
                        await h.control(observer).query.getStatus().request()
                    ).to.equal(Status.SYNCED);
                } finally {
                    await restoreSyncRecorder();
                }
            });
        });

        it("no peer connects to an observer of an open channel within two agreement times → it aborts once, with no sync deadline started and nobody blacklisted", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withPeerlessInitialSyncObserver(
                h,
                async ({
                    observer,
                    connectionDeadline,
                    connectionDelaysMs,
                    deadlineDelaysMs
                }) => {
                    const connect =
                        observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        );
                    await waitFor(
                        async () =>
                            (await connectionDeadline.heldCount()) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    expect(await connectionDelaysMs()).to.deep.equal([
                        2 * 2 * 1000
                    ]);
                    expect(
                        observer.eventSpies.onAbort?.called ?? false
                    ).to.equal(false);

                    expect(await connectionDeadline.runHeld()).to.deep.equal({
                        ran: 1,
                        errors: []
                    });
                    await h.event.waitForPeers("onAbort", [observer.index], 1);
                    expect(await connect).to.equal(false);
                    expect(await deadlineDelaysMs()).to.deep.equal([]);
                    expect(observer.eventSpies.onAbort?.callCount).to.equal(1);
                    const { query } = h.control(observer);
                    for (const index of [0, 1])
                        expect(
                            await query
                                .isBlacklisted(h.getPeer(index).address)
                                .request()
                        ).to.equal(false);
                }
            );
        });

        it("the first peer connects to an observer of an open channel before its connection deadline → that deadline is cancelled, a fresh sync deadline of two agreement times starts once, and the observer syncs before it", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withPeerlessInitialSyncObserver(
                h,
                async ({
                    observer,
                    connectPeer,
                    connectionDeadline,
                    deadline,
                    deadlineDelaysMs
                }) => {
                    const connect =
                        observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        );
                    await waitFor(
                        async () =>
                            (await connectionDeadline.heldCount()) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    expect(await deadlineDelaysMs()).to.deep.equal([]);

                    // the sync cannot settle while the check is held: only
                    // the connection ends the connection deadline
                    const { stub } = h.control(observer);
                    await stub.holdParticipantCheck().request();
                    await connectPeer(0);
                    await waitFor(
                        async () =>
                            (await stub
                                .getHeldParticipantCheckCount()
                                .request()) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    expect(await connectionDeadline.cancelledCount()).to.equal(
                        1
                    );
                    expect(await deadlineDelaysMs()).to.deep.equal([
                        2 * 2 * 1000
                    ]);
                    expect(await deadline.cancelledCount()).to.equal(0);
                    await stub.releaseParticipantCheck("chain").request();
                    expect(await connect).to.equal(true);
                    expect(await deadline.cancelledCount()).to.equal(1);
                    expect(
                        await h.control(observer).query.getStatus().request()
                    ).to.equal(Status.SYNCED);
                }
            );
        });

        it("a second peer connects to an observer whose first peer is still checked → the deadline of the first connection stays the only one; it passes, the first peer's check ends, and the observer aborts without a check of the second", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withPeerlessInitialSyncObserver(
                h,
                async ({
                    observer,
                    connectPeer,
                    deadline,
                    deadlineDelaysMs
                }) => {
                    const { stub } = h.control(observer);
                    await stub.holdParticipantCheck().request();
                    const connect =
                        observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        );
                    await h.event.waitUntilPeerStatus(
                        observer.index,
                        Status.OPENED
                    );
                    await connectPeer(0);
                    // the first peer's check runs, so its deadline does too
                    await waitFor(
                        async () =>
                            (await stub
                                .getHeldParticipantCheckCount()
                                .request()) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    await connectPeer(1);
                    expect(await deadlineDelaysMs()).to.deep.equal([
                        2 * 2 * 1000
                    ]);
                    expect(await deadline.cancelledCount()).to.equal(0);
                    expect(await deadline.runHeld()).to.deep.equal({
                        ran: 1,
                        errors: []
                    });
                    expect(
                        observer.eventSpies.onAbort?.called ?? false
                    ).to.equal(false);
                    await stub
                        .releaseOneParticipantCheck("notParticipant")
                        .request();
                    await h.event.waitForPeers("onAbort", [observer.index], 1);
                    expect(await connect).to.equal(false);
                    expect(
                        await stub.getHeldParticipantCheckCount().request()
                    ).to.equal(1);
                    await stub.releaseParticipantCheck("chain").request();
                }
            );
        });

        it("a peer connected before the observer sees the channel open → the deadline starts at the opening, before its discovery join ends", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withPeerlessInitialSyncObserver(
                h,
                async ({
                    observer,
                    connectPeer,
                    connectionDelaysMs,
                    deadline,
                    deadlineDelaysMs
                }) => {
                    await h.network.joinSelectedKey(
                        [observer.index],
                        String(h.channelId)
                    );
                    await connectPeer(0);
                    expect(
                        await h.control(observer).query.getStatus().request()
                    ).to.equal(Status.NOT_OPENED);
                    expect(await deadlineDelaysMs()).to.deep.equal([]);
                    // held to the runtime's end: only the opening can start it
                    await h
                        .control(observer)
                        .stub.stubHoldDiscoveryJoin(0)
                        .request();
                    const connect =
                        observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        );
                    // it ends with the runtime, after this body
                    void connect.catch(() => undefined);
                    await waitFor(
                        async () => (await deadline.heldCount()) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    expect(await deadlineDelaysMs()).to.deep.equal([
                        2 * 2 * 1000
                    ]);
                    expect(await connectionDelaysMs()).to.deep.equal([]);
                    expect(await deadline.runHeld()).to.deep.equal({
                        ran: 1,
                        errors: []
                    });
                    await h.event.waitForPeers("onAbort", [observer.index], 1);
                }
            );
        });

        it("the initial-sync deadline passes while a participant check runs → the check ends first; its answer starts no sync and the observer aborts", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withFreshInitialSyncObserver(h, async (observer) => {
                const { stub } = h.control(observer);
                await h.rpcStub.recordSpectateSync(observer.index, {
                    forward: true
                });
                await withHeldParticipantCheck(
                    h,
                    observer,
                    async ({ elapseDeadline, releaseChecks }) => {
                        await elapseDeadline();
                        expect(
                            observer.eventSpies.onAbort?.called ?? false
                        ).to.equal(false);
                        await releaseChecks("chain");
                        await h.event.waitForPeers(
                            "onAbort",
                            [observer.index],
                            1
                        );
                        expect(
                            await stub.getSpectateSyncCallCount().request()
                        ).to.equal(0);
                    }
                );
            });
        });

        it("the initial-sync deadline passes while a sync runs and the sync is verified after it → the observer is SYNCED and does not abort", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withFreshInitialSyncObserver(h, async (observer) => {
                const { stub } = h.control(observer);
                await stub.stubHoldSpectateSyncApplication().request();
                const outcome = await passInitialSyncDeadline(h, observer, {
                    isSyncHeld: async () =>
                        (await stub
                            .getHeldSpectateSyncApplicationCount()
                            .request()) === 1,
                    releaseSync: () =>
                        stub.restoreHoldSpectateSyncApplication().request()
                });
                expect(outcome).to.deep.equal({
                    connected: true,
                    status: Status.SYNCED,
                    isAborted: false,
                    syncCount: 1
                });
            });
        });

        it("the initial-sync deadline passes while a sync runs and its participant answers it is still syncing → the observer aborts without another ask", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withObserverOfSyncingParticipant(
                h,
                async ({ observer, responder }) => {
                    const { stub } = h.control(responder);
                    await stub.holdSpectateResponses().request();
                    const outcome = await passInitialSyncDeadline(h, observer, {
                        isSyncHeld: async () =>
                            (await stub
                                .getHeldSpectateResponseCount()
                                .request()) === 1,
                        releaseSync: () =>
                            stub.releaseSpectateResponses().request()
                    });
                    expect(outcome.connected).to.equal(false);
                    expect(outcome.isAborted).to.equal(true);
                    expect(outcome.syncCount).to.equal(1);
                }
            );
        });

        it("observer checks and asks one participant at a time: the second participant's check starts only after the first one's ended, and then it syncs", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withFreshInitialSyncObserver(h, async (observer) => {
                const { stub, query } = h.control(observer);
                await withHeldParticipantCheck(
                    h,
                    observer,
                    async ({ connect, checkCount, releaseChecks }) => {
                        await waitFor(
                            async () =>
                                (
                                    await query
                                        .getConnectedPeerAddresses()
                                        .request()
                                ).length === 2,
                            h.event.protocolEventTimeoutMs()
                        );
                        expect(
                            await checkCount(),
                            "both are connected, one is checked"
                        ).to.equal(1);
                        expect(
                            await stub
                                .releaseOneParticipantCheck("notParticipant")
                                .request()
                        ).to.equal(true);
                        await waitFor(
                            async () => (await checkCount()) === 2,
                            h.event.protocolEventTimeoutMs()
                        );
                        expect(await query.getStatus().request()).to.equal(
                            Status.OPENED
                        );
                        await releaseChecks("chain");
                        expect(await connect).to.equal(true);
                        expect(await query.getStatus().request()).to.equal(
                            Status.SYNCED
                        );
                    }
                );
            });
        });

        it("observer does not ask a participant whose connection closed during its check; with nobody left it aborts at its deadline", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withFreshInitialSyncObserver(h, async (observer) => {
                const { network, query, stub } = h.control(observer);
                await h.rpcStub.recordSpectateSync(observer.index, {
                    forward: true
                });
                await withHeldParticipantCheck(
                    h,
                    observer,
                    async ({ elapseDeadline, releaseChecks }) => {
                        for (const peer of h.peers.slice(0, 2))
                            await network
                                .blacklistAndDisconnectPeerByAddress(
                                    peer.address
                                )
                                .request();
                        await waitFor(
                            async () =>
                                (
                                    await query
                                        .getConnectedPeerAddresses()
                                        .request()
                                ).length === 0,
                            h.event.protocolEventTimeoutMs()
                        );
                        await releaseChecks("chain");
                        expect(await query.getStatus().request()).to.equal(
                            Status.OPENED
                        );
                        expect(
                            observer.eventSpies.onAbort?.called ?? false
                        ).to.equal(false);
                        await elapseDeadline();
                        await h.event.waitForPeers(
                            "onAbort",
                            [observer.index],
                            1
                        );
                        expect(
                            await stub.getSpectateSyncCallCount().request()
                        ).to.equal(0);
                    }
                );
            });
        });

        it("observer connect resolves true when chain genesis lands before any participant handshake", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withFreshInitialSyncObserver(h, async (observer) => {
                const observerIndex = observer.index;
                // No participant handshake can start, so the only way the wait can
                // settle is the chain genesis applied through the real event path.
                await Promise.all(
                    h.peers.map((peer) =>
                        h
                            .control(peer)
                            .stub.stubBlockHandshakeAndRecordSpectateGuard()
                            .request()
                    )
                );
                const restoreSyncRecorder = await h.rpcStub.recordSpectateSync(
                    observerIndex,
                    { forward: true }
                );
                try {
                    const connect =
                        observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        );
                    await h.event.waitUntilPeerStatus(
                        observerIndex,
                        Status.OPENED
                    );
                    expect(
                        await h.lifecycle.applyChannelOpenedEvent(observerIndex)
                    ).to.equal(true);
                    expect(await connect).to.equal(true);
                    expect(
                        await h.control(observer).query.getStatus().request()
                    ).to.equal(Status.SYNCED);
                    expect(
                        await h.rpcStub.spectateSyncCallCount(observerIndex)
                    ).to.equal(0);
                    expect(
                        await h.execOnHost(observer, async (sm) =>
                            Boolean(sm.isDisposed)
                        )
                    ).to.equal(false);
                } finally {
                    await restoreSyncRecorder();
                    await Promise.all(
                        h.peers.map((peer) =>
                            h
                                .control(peer)
                                .stub.restoreBlockedHandshake()
                                .request()
                        )
                    );
                }
            });
        });

        it("observer cancels the initial deadline when chain genesis settles the wait and stays synced if it still runs", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withFreshInitialSyncObserver(h, async (observer) => {
                const observerIndex = observer.index;
                const { stub } = h.control(observer);
                // the first connected peer stays unasked
                await stub.holdParticipantCheck().request();
                const deadline = await h.rpcStub.holdScheduledTasks(
                    observerIndex,
                    INITIAL_SYNC_DEADLINE_TASK
                );
                let isDeadlineRun = false;
                try {
                    const connect =
                        observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        );
                    await waitFor(
                        async () => (await deadline.heldCount()) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    await h.lifecycle.applyChannelOpenedEvent(observerIndex);
                    expect(await connect).to.equal(true);
                    // The settle cancelled the deadline.
                    expect(await deadline.cancelledCount()).to.equal(1);
                    // A deadline that still runs after the settle must not abort.
                    isDeadlineRun = true;
                    expect(await deadline.runHeld()).to.deep.equal({
                        ran: 1,
                        errors: []
                    });
                    expect(
                        await h.control(observer).query.getStatus().request()
                    ).to.equal(Status.SYNCED);
                    expect(
                        await h.execOnHost(observer, async (sm) =>
                            Boolean(sm.isDisposed)
                        )
                    ).to.equal(false);
                } finally {
                    if (!isDeadlineRun) await deadline.release(false);
                    await stub.releaseParticipantCheck("chain").request();
                }
            });
        });

        it("chain genesis syncs an observer before any peer connects → its connection deadline is cancelled, a late run of it does not abort, and connect succeeds", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withPeerlessInitialSyncObserver(
                h,
                async ({ observer, connectionDeadline, deadlineDelaysMs }) => {
                    const connect =
                        observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        );
                    await waitFor(
                        async () =>
                            (await connectionDeadline.heldCount()) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    await h.lifecycle.applyChannelOpenedEvent(observer.index);
                    expect(await connect).to.equal(true);
                    expect(await connectionDeadline.cancelledCount()).to.equal(
                        1
                    );
                    expect(await connectionDeadline.runHeld()).to.deep.equal({
                        ran: 1,
                        errors: []
                    });
                    expect(await deadlineDelaysMs()).to.deep.equal([]);
                    expect(
                        observer.eventSpies.onAbort?.called ?? false
                    ).to.equal(false);
                    expect(
                        await h.control(observer).query.getStatus().request()
                    ).to.equal(Status.SYNCED);
                }
            );
        });

        it("observer ignores a late failed sync result once chain genesis already synced it", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            await withFreshInitialSyncObserver(h, async (observer) => {
                const observerIndex = observer.index;
                // Participants accept the handshake but never answer the sync
                // request, so the observer's request times out after two
                // agreement windows. Genesis from the chain lands first.
                const releases = await Promise.all(
                    [0, 1].map((index) =>
                        h.rpcStub.holdSpectateResponses(index)
                    )
                );
                const restoreSyncRecorder = await h.rpcStub.recordSpectateSync(
                    observerIndex,
                    { forward: true }
                );
                try {
                    const connect =
                        observer.p2pInstance.p2pSigner.connectToChannel(
                            h.channelId
                        );
                    await waitFor(
                        async () =>
                            (await h.rpcStub.spectateSyncCallCount(
                                observerIndex
                            )) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    await h.lifecycle.applyChannelOpenedEvent(observerIndex);
                    expect(await connect).to.equal(true);
                    // The held request runs into its two-window timeout; its
                    // result is handled in the same turn it settles.
                    let settle: SpectateSyncSettle | undefined;
                    await waitFor(async () => {
                        settle = (
                            await h.rpcStub.spectateSyncSettles(observerIndex)
                        ).find((entry) => entry.callNumber === 1);
                        return settle !== undefined;
                    }, h.event.protocolEventTimeoutMs());
                    expect(settle!.result.verdict).to.equal(
                        SyncVerdict.Suspected
                    );
                    expect(
                        await h.control(observer).query.getStatus().request()
                    ).to.equal(Status.SYNCED);
                    expect(
                        await h.execOnHost(observer, async (sm) =>
                            Boolean(sm.isDisposed)
                        )
                    ).to.equal(false);
                } finally {
                    await restoreSyncRecorder();
                    await Promise.all(releases.map((release) => release()));
                }
            });
        });

        it("observer connect rejects with RootDisposedError when the runtime aborts while the initial wait is armed", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            try {
                await assertObserverConnectRejectsOnEnd(h, {
                    // Settled by the abort, well inside the two-window deadline.
                    settledWithinMs: 2 * 2 * 1000,
                    // participants never answer the handshake, so the connect
                    // waits for its first peer
                    stage: async () => {
                        await Promise.all(
                            h.peers.map((peer) =>
                                h
                                    .control(peer)
                                    .stub.stubBlockHandshakeAndRecordSpectateGuard()
                                    .request()
                            )
                        );
                    }
                });
            } finally {
                await Promise.all(
                    h.peers
                        .filter((peer) => peer.index !== h.peers.length - 1)
                        .map((peer) =>
                            h
                                .control(peer)
                                .stub.restoreBlockedHandshake()
                                .request()
                        )
                );
            }
        });

        it("observer connect rejects with RootDisposedError when the runtime is disposed while the initial wait is armed, and the frozen connect does not hold the disposal", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            const h = fixture.getHarness();
            try {
                await assertObserverConnectRejectsOnEnd(h, {
                    end: "dispose",
                    settledWithinMs: 2 * 2 * 1000,
                    // participants never answer the handshake, so the connect
                    // waits for its first peer
                    stage: async () => {
                        await Promise.all(
                            h.peers.map((peer) =>
                                h
                                    .control(peer)
                                    .stub.stubBlockHandshakeAndRecordSpectateGuard()
                                    .request()
                            )
                        );
                    }
                });
            } finally {
                await Promise.all(
                    h.peers
                        .filter((peer) => peer.index !== h.peers.length - 1)
                        .map((peer) =>
                            h
                                .control(peer)
                                .stub.restoreBlockedHandshake()
                                .request()
                        )
                );
            }
        });

        it("observer connect rejects with RootDisposedError when the runtime aborts during the discovery join", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            // the join is held until the cut, so the abort lands while the
            // connect handler is still inside it and the rejection comes from
            // the closed port, not from the held join
            await assertObserverConnectRejectsOnEnd(fixture.getHarness(), {
                settledWithinMs: 3000,
                stage: (observer) =>
                    fixture!
                        .getHarness()
                        .control(observer)
                        .stub.stubHoldDiscoveryJoin(0)
                        .request()
                        .then(() => undefined)
            });
        });

        it("observer connect rejects with RootDisposedError when the runtime is disposed during the discovery join, and the join that resumes after the cut does not hold the disposal", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            // the join resumes 200 ms after the cut, past the root's release
            // of the discovery sessions, while the worker drains; a session
            // it opened would hold the worker past the drain bound
            await assertObserverConnectRejectsOnEnd(fixture.getHarness(), {
                end: "dispose",
                settledWithinMs: 2 * 2 * 1000,
                stage: (observer) =>
                    fixture!
                        .getHarness()
                        .control(observer)
                        .stub.stubHoldDiscoveryJoin(200)
                        .request()
                        .then(() => undefined)
            });
        });

        it("observer connect rejects with RootDisposedError when the runtime aborts during the pre-join chain read", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            // connect reads the opened status twice before it joins discovery;
            // parking the second read lets the abort land between OPENED and
            // the join, and the timer frees the read after the abort
            const holdMs = 1000;
            await assertObserverConnectRejectsOnEnd(fixture.getHarness(), {
                settledWithinMs: 2 * 2 * 1000,
                stage: (observer) =>
                    fixture!
                        .getHarness()
                        .control(observer)
                        .stub.holdOpenedStatusRefresh("second", holdMs)
                        .request()
                        .then(() => undefined)
            });
        });

        it("a late sync success after the abort changes nothing", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            await assertLateSyncResultAfterAbortChangesNothing(
                fixture.getHarness(),
                "success"
            );
        });

        it("a late sync failure after the abort changes nothing", async function () {
            await fixture!.cleanup();
            fixture = new P2PManagerFixture();
            await fixture.setup({
                timeConfig: {
                    agreementTime: 2,
                    p2pTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: 2
                }
            });
            await assertLateSyncResultAfterAbortChangesNothing(
                fixture.getHarness(),
                "failure"
            );
        });
    });
});

// the closed chain provider's refusal of a chain read: ethers' own when the
// read starts after the close, the RPC node provider's when it was already
// waiting for its node connection; a light client asks for the state's proof
// or its watch, and refuses a read its own shutdown cut off
const CLOSED_PROVIDER_CHAIN_READ =
    /^((RPC node )?provider destroyed; cancelled request \(operation="(eth_call|state_getReadProof|lightClient_watchStorage)", code=UNSUPPORTED_OPERATION,|Light client shut down before the read finished$)/;
// the same refusal of the head read that applying a sync response starts with
const CLOSED_PROVIDER_HEAD_READ =
    /^(RPC node )?provider destroyed; cancelled request \(operation="eth_blockNumber", code=UNSUPPORTED_OPERATION,/;

/**
 * The handshake's participant read failed once on the closed provider. The
 * same close can also end a background read of the light client.
 */
function expectOneParticipantReadFailure(hostErrors: Error[]) {
    const messages = hostErrors.map(({ message }) => message);
    expect(
        messages.filter((message) =>
            message.startsWith(PARTICIPANT_READ_FAILURE)
        )
    ).to.have.length(1);
    for (const message of messages)
        expect(message.replace(PARTICIPANT_READ_FAILURE, "")).to.match(
            CLOSED_PROVIDER_CHAIN_READ
        );
}

describe("P2PManager handshake chain failures", function () {
    it("reports a failed participant read after an OPENED handshake to the runtime's top-level error handling, with no connection hook", async function () {
        const result = await runHandshakeFailure("read");

        expectOneParticipantReadFailure(result.hostErrors);
        expect(result.hookCount).to.equal(0);
        expect(result.aborted).to.equal(false);
    });

    it("a participant read that fails after the initial sync's deadline passed → its failure is reported, then the initial sync aborts, with no connection hook", async function () {
        const result = await runHandshakeFailure("late read");

        expectOneParticipantReadFailure(result.hostErrors);
        expect(result.hookCount).to.equal(0);
        expect(result.aborted).to.equal(true);
    });

    it("reports a throwing sync after an OPENED handshake to the runtime's top-level error handling, with no connection hook", async function () {
        const result = await runHandshakeFailure("sync");

        expect(result.hostErrors).to.have.length(1);
        expect(result.hostErrors[0].message).to.match(
            CLOSED_PROVIDER_HEAD_READ
        );
        expect(result.hookCount).to.equal(0);
        expect(result.aborted).to.equal(false);
    });

    it("drops a participant read that fails during runtime teardown: no error, no connection hook", async function () {
        const result = await runHandshakeFailure("teardown");

        expect(result.hostErrors).to.deep.equal([]);
        expect(result.hookCount).to.equal(0);
        expect(result.aborted).to.equal(true);
    });
});
