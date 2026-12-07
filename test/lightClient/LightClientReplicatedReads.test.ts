// @distributed-requires: lightClient
import { assertLightClientSlotNode } from "@test/fixtures/lightClient/LightClientFollowWire";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

/**
 * Participants with the light client on over a peer3 slot node that serves
 * the light client endpoints, with every read the light client answers also
 * asked of the node at the same block: a dispute's replicated-state reads
 * decide as the chain does.
 */
describe("Light client replicated reads on a peer3 node", function () {
    before(function () {
        assertLightClientSlotNode();
    });

    it("reduces an invalid state transition dispute as the chain does, with no compared read differing from the node's", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            configOverrides: { LIGHT_CLIENT_COMPARE_READS: true }
        });
        const forkId = h.activeForkId!;
        for (const peer of h.peers)
            await h
                .control(peer)
                .stub.stubRecordChainCallBlocks([
                    "getBlockCallDataCommitment",
                    "hasInvalidTimestamp"
                ])
                .request();
        const nextPeer = await h.query.getNextPeerToWrite();
        await h.byzantine.submitInvalidStateTransitionBlock(nextPeer.index);
        await h.assert.dispute.initiatedAndCommitedWait({
            initiatedWithAuditingData: false
        });
        const resolved = await h.dispute.resolveDisputeWait({ forkId });

        await h.assert.storage.honestPeersStoredNoDisputeFraudProofs();
        await h.assert.dispute.auditorsAgree(resolved.newForkId);
        expect(await h.query.onChainSlashedParticipants()).to.include(
            nextPeer.address
        );
        const calls = (
            await Promise.all(
                h.peers.map(async (peer) => {
                    const stub = h.control(peer).stub;
                    const recorded = await stub.getChainCallBlocks().request();
                    await stub.restoreChainCallBlocks().request();
                    return recorded;
                })
            )
        ).flat();
        for (const name of [
            "getBlockCallDataCommitment",
            "hasInvalidTimestamp"
        ])
            expect(
                calls.filter(([called]) => called === name).length,
                name
            ).to.be.greaterThan(0);
        // a read the node answers at a block number is the endpoint's word:
        // it is legitimate only when the chain moved past that block first,
        // so the light client had accepted a later block when it was sent
        for (const [name, block, provenBlock] of calls)
            if (!(typeof block === "object" && block && "blockHash" in block))
                expect(
                    provenBlock !== null && BigInt(String(block)) < provenBlock,
                    `${name} forwarded at ${JSON.stringify(block)}, proven block ${provenBlock}`
                ).to.equal(true);
        // the rest were compares at the block's hash
        for (const name of [
            "getBlockCallDataCommitment",
            "hasInvalidTimestamp"
        ])
            expect(
                calls.filter(
                    ([called, block]) =>
                        called === name &&
                        typeof block === "object" &&
                        block !== null &&
                        "blockHash" in block
                ).length,
                `${name} compared at a block hash`
            ).to.be.greaterThan(0);
        const counts = await Promise.all(
            h.peers.map((peer) =>
                h.control(peer).lightClient.getCounts().request()
            )
        );
        // premise: every peer's chain access is the light client's, and it compared reads
        expect(counts.map((count) => count !== null)).to.deep.equal(
            h.peers.map(() => true)
        );
        expect(
            counts.map((count) => count!.readComparisons.matched > 0)
        ).to.deep.equal(h.peers.map(() => true));
        expect(
            counts.map((count) => count!.readComparisons.differed)
        ).to.deep.equal(h.peers.map(() => 0));
    });
});
