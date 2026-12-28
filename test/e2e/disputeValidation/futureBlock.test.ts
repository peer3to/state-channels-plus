import { Codec, Type } from "@/utils";
import { MathTestSession as TestSession } from "@test/harness";
import { ethers } from "ethers";

// Specific protocol-gap regression: an attacker authors a block H beyond the honest
// peers' tip and suppresses its broadcast, then files a self-removal dispute whose
// stateProof references the un-broadcast block. Honest peers must NOT fast-forward
// their local fork to incorporate that block just because they see it inside a
// dispute commitment — otherwise the attacker can move state forward unilaterally.

describe("E2E: dispute validation / futureBlock", function () {
    // TODO(#353): the test BODY passes, but the afterEach hits the known
    // product teardown bug `onStateSnapshotUpdated: unknown snapshot while
    // status=4` (EventHandler.apply) — the self-removed peer (status=4) receives
    // an unknown snapshot after resolution. Same class as the deferred
    // E2E-Spectate case4 teardown; not a harness-conversion issue.
    it("dispute.input.stateProof references block above honest peers' tip → dispute commits but honest peers stay at their pre-dispute height", async function () {
        const h = TestSession.getHarness();

        await h.lifecycle.start(4, 3, {
            timeConfig: {
                p2pTime: 1,
                agreementTime: 6,
                chainFallbackTime: 2,
                evidenceTime: 6
            }
        });

        const forkId = h.activeForkId!;

        // Suppress peer 3's outbound block broadcast; it must not time out
        // the next writer, whose block it never receives
        await h.byzantine.stubBroadcast(3);
        await h.rpcStub.suppressTimeoutCheck(3);
        h.contextApi.markMaliciousPeer({ maliciousPeerIndex: 3 });

        await h.transition.peerWrite({ peer: 3, waitForPeers: [3] });

        // Verify the asymmetric storage state: peer 3 has block 4,
        // honest peers still at block 3 (blocks 1-3 follow block zero).
        const peer3Height = await h
            .control(h.getPeer(3))
            .query.getLatestBlockHeight(forkId)
            .request();
        if (peer3Height !== 4) {
            throw new Error(
                `expected peer 3 to have height 4 after suppressed write, got ${peer3Height}`
            );
        }
        for (const honestIndex of [0, 1, 2]) {
            const honestHeight = await h
                .control(h.getPeer(honestIndex))
                .query.getLatestBlockHeight(forkId)
                .request();
            if (honestHeight !== null && honestHeight > 3) {
                throw new Error(
                    `expected honest peer ${honestIndex} at height == 3, got ${honestHeight} (broadcast suppression failed)`
                );
            }
        }
        h.event.resetEventSpies();

        // Peer 3 files a self-removal dispute. the lastest block in the state proof is block 4.
        // The self-removal is set before construction, so the dispute's
        // output hash covers it.
        await h.control(h.getPeer(3)).dispute.setForceExit(true).request();
        await h.tamper.postTamperedDispute(3, (dispute) => {
            if (
                dispute.input.timeout.participant !== ethers.ZeroAddress ||
                dispute.input.onChainSlashes.length !== 0 ||
                dispute.input.selfRemovals.length === 0
            )
                throw new Error(
                    "expected a self-removal dispute without a timeout or slashes"
                );
        });

        // confirm the latest block in the state proof is block 4
        const tampered = h.context.tamperedDisputes.at(-1)!;
        const proofTop = await h
            .control(h.getPeer(0))
            .query.getStateProofTopBlockHeight(
                Codec.encode(
                    tampered.input.stateProof,
                    Type.StateProof
                ) as string
            )
            .request();
        if (!proofTop.hasBlock || proofTop.height !== 4) {
            throw new Error(
                `dispute state proof must reference block 4 (got hasBlock=${
                    proofTop.hasBlock
                }, height=${proofTop.height ?? "n/a"})`
            );
        }

        await h.assert.dispute.committedWait({
            peersIndices: [0, 1, 2],
            expectedCount: 1
        });

        // confirm other peers did not modify their local state forward, their tip is at block height 3
        for (const honestIndex of [0, 1, 2]) {
            const latestHeight = await h
                .control(h.getPeer(honestIndex))
                .query.getLatestBlockHeight(forkId)
                .request();
            if (latestHeight === null) {
                throw new Error(
                    `peer ${honestIndex} has no latest block on the original fork`
                );
            }
            if (latestHeight > 3) {
                throw new Error(
                    `peer ${honestIndex} fast-forwarded on original fork: height ${latestHeight} > 3 — height-above attack succeeded (PROTOCOL GAP)`
                );
            }
        }

        await h.dispute.resolveDisputeWait({
            forkId,
            assertMaliciousRemoved: false
        });
    });
});
