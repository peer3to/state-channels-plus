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
        const readCounts = () =>
            Promise.all(
                h.peers.map((peer) =>
                    h.control(peer).lightClient.getCounts().request()
                )
            );
        const countsBefore = await readCounts();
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
        const callsOfPeers = await Promise.all(
            h.peers.map(async (peer) => {
                const stub = h.control(peer).stub;
                const recorded = await stub.getChainCallBlocks().request();
                await stub.restoreChainCallBlocks().request();
                return recorded;
            })
        );
        // a compare names its block's hash: the light client answered that read
        const isCompare = ([, block]: (typeof callsOfPeers)[number][number]) =>
            typeof block === "object" && block !== null && "blockHash" in block;
        for (const name of [
            "getBlockCallDataCommitment",
            "hasInvalidTimestamp"
        ])
            expect(
                callsOfPeers
                    .flat()
                    .filter((call) => call[0].includes(name) && isCompare(call))
                    .length,
                `${name} answered by the light client`
            ).to.be.greaterThan(0);
        const counts = await readCounts();
        // premise: every peer's chain access is the light client's, and it compared reads
        expect(counts.map((count) => count !== null)).to.deep.equal(
            h.peers.map(() => true)
        );
        // any other call is a read the light client left to a node for storage
        // no push holds, at the latest state and never at an older block
        callsOfPeers.forEach((calls, index) => {
            const forwarded = calls.filter((call) => !isCompare(call));
            for (const [names, block] of forwarded)
                expect(block, `${names.join()} forwarded`).to.equal("latest");
            expect(
                forwarded.length,
                `calls peer ${index} left to a node`
            ).to.be.at.most(
                (counts[index]!.leftToNodesFor.missingSlots ?? 0) -
                    (countsBefore[index]!.leftToNodesFor.missingSlots ?? 0)
            );
        });
        expect(
            counts.map((count) => count!.readComparisons.matched > 0)
        ).to.deep.equal(h.peers.map(() => true));
        expect(
            counts.map((count) => count!.readComparisons.differed)
        ).to.deep.equal(h.peers.map(() => 0));
    });
});
