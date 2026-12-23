import { Block } from "@/models";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Codec, Type } from "@/utils";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

/**
 * E2E Tests for Fork Dispute Detection
 *
 * Maps to: src/rpc/network/services/isForkDisputedService/IsForkDisputedService.ts
 *          src/rpc/network/services/isForkDisputedService/IsForkDisputedRpcMethods.ts
 *
 * Tests the fork dispute acknowledgment mechanism and peer disconnection logic.
 */
describe("E2E: Is Fork Disputed", function () {
    describe("Dispute Acknowledgment Broadcasting", function () {
        it("should broadcast acknowledgment request and receive responses from all peers", async function () {
            const h = TestSession.getHarness();
            await h.scenario.activeChannelWithDispute({
                numPeers: 3,
                numBlocks: 2,
                byzantinePeer: 1
            });

            await h.rpc.requestDisputeAcknowledgment({ peerIndex: 0 });
            await h.assert.rpc.allPeersAcknowledgedDispute({
                requestingPeer: 0,
                excludePeers: [1]
            });
        });

        it("should ignore duplicate dispute acknowledgment requests", async function () {
            const h = TestSession.getHarness();
            await h.scenario.activeChannelWithDispute({
                numPeers: 3,
                numBlocks: 2,
                byzantinePeer: 1
            });
            await h.rpc.requestDisputeAcknowledgment({ peerIndex: 0 });
            await h.assert.rpc.allPeersAcknowledgedDispute({
                requestingPeer: 0,
                excludePeers: [1]
            });
            await h.assert.rpc.duplicateDisputeRequestIgnored({ peerIndex: 0 });
            await h.assert.rpc.allPeersAcknowledgedDispute({
                requestingPeer: 0,
                excludePeers: [1]
            });
        });

        it("should disconnect peer sending duplicate acknowledgment requests", async function () {
            const h = TestSession.getHarness();
            await h.scenario.activeChannelWithDispute({
                numPeers: 3,
                numBlocks: 2,
                byzantinePeer: 1
            });
            // Peer 0 receives a dispute-ack request from peer 2 for the
            // genuinely disputed fork and acknowledges it.
            await h.rpc.sendDisputeAckRequest({ fromPeer: 2, toPeer: 0 });
            await h.assert.rpc.firstAcknowledgmentRecorded({
                respondingPeer: 0,
                requestingPeer: 2
            });
            // A second request for the same already-acknowledged fork is a
            // protocol violation -> peer 0 disconnects the requester.
            await h.rpc.sendDisputeAckRequest({ fromPeer: 2, toPeer: 0 });
            await h.assert.rpc.peerDisconnectedFrom({
                peerIndex: 0,
                expectedFinalCount: 0
            });
            expect(
                await h
                    .control(h.getPeer(0))
                    .query.isBlacklisted(h.getPeer(2).address)
                    .request()
            ).to.equal(true);
        });

        it("should strike non-responding peers after acknowledgment timeout and let them reconnect", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            await h.rpc.requestFakeDisputeWithSpiedDisconnect({
                requestingPeer: 0
            });
            // Silence within the window is not proven misbehaviour: each
            // silent peer takes one strike, no verdict, and may reconnect.
            for (const index of [1, 2]) {
                await h.assert.rpc.peerStruckWithoutBlacklist({
                    observer: h.getPeer(0),
                    target: h.getPeer(index)
                });
            }
            for (const index of [1, 2]) {
                await h.rpc.waitForHandshakeCompleted(
                    0,
                    h.getPeer(index).address
                );
            }
        });
    });

    describe("Byzantine Peer Detection", function () {
        it("a block a peer builds on an acknowledged disputed fork waits in the paused queue: the peer stays connected, no blacklist", async function () {
            const h = TestSession.getHarness();
            await h.scenario.activeChannelWithDispute({
                numPeers: 3,
                numBlocks: 2,
                byzantinePeer: 1
            });
            await h.rpc.requestDisputeAcknowledgment({ peerIndex: 0 });
            await h.assert.rpc.allPeersAcknowledgedDispute({
                requestingPeer: 0,
                excludePeers: [1]
            });
            const builder = h.getPeer(2);
            const { encodedBlock } =
                await h.byzantine.craftInvalidTransitionBlock(0, {
                    offenderIndex: builder.index
                });
            const observer = h.control(h.getPeer(0)).query;
            await h
                .control(h.getPeer(0))
                .transition.ingestBlockConfirmation(encodedBlock, {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: builder.address
                })
                .request();
            const { hash: blockHash } = Block.fromBlockConfirmation(
                Codec.decode(encodedBlock, Type.BlockConfirmation)
            );
            expect(await observer.isBlockQueued(blockHash).request()).to.equal(
                true
            );
            expect(
                await observer.isConnectedTo(builder.address).request()
            ).to.equal(true);
            expect(
                await observer.isBlacklisted(builder.address).request()
            ).to.equal(false);
        });

        it("a request for a fork the responder does not yet see as disputed closes with a counted retry, not a blacklist", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            h.event.resetEventSpies();
            // the responder cannot tell a fork its own chain view lags on
            // from one that is not disputed at all
            const fakeForkId = await h.rpc.sendFakeDisputeRequest({
                fromPeer: 0,
                toPeer: 1
            });
            await h.assert.rpc.peerDisconnectedFrom({
                peerIndex: 1,
                expectedFinalCount: 1
            });
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: h.getPeer(1),
                target: h.getPeer(0)
            });
            // nothing recorded -> a later real request is no duplicate
            expect(
                await h
                    .control(h.getPeer(1))
                    .handshake.didIAcknowledgeDisputedFork(
                        h.getPeer(0).address,
                        fakeForkId
                    )
                    .request()
            ).to.equal(false);
        });

        it("a responder asks the chain, not its local diamond, about a fork it does not see as disputed and closes with a counted retry, not a blacklist", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            h.event.resetEventSpies();
            const reads = await h.chainReads.observe(1, "isForkDisputed");

            await h.rpc.sendFakeDisputeRequest({
                fromPeer: 0,
                toPeer: 1
            });
            await h.assert.rpc.peerDisconnectedFrom({
                peerIndex: 1,
                expectedFinalCount: 1
            });
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: h.getPeer(1),
                target: h.getPeer(0)
            });

            const { local, chain } = await reads.observation();
            await reads.restore();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([false]);
        });

        it("should run stubbed RPC method via createRPCMethods wrapper", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(2, 2);

            const restore = await h.rpcStub.stubRecordDisputeAckRequest(1);

            await h.rpc.sendFakeDisputeRequest({ fromPeer: 0, toPeer: 1 });

            expect(await h.rpcStub.wasDisputeAckRequestCalled(1)).to.equal(
                true
            );

            await restore();
        });
    });
});
