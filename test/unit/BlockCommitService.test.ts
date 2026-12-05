import { Status } from "@/types";
import type { Address } from "@/types/types";
import {
    assertCommitCachePreserved,
    assertRefusedAppendAborts,
    assertSpectatorCommit
} from "@test/fixtures/CommitEligibilityFixture";
import {
    observerSignsIngestedBlock,
    ownSignaturesOnBlockPostedOnChain
} from "@test/fixtures/CommitSigningStaging";
import { readTrackedJoin } from "@test/fixtures/ForceJoinCountingStaging";
import { blockSignersAt } from "@test/fixtures/LateSignatureStaging";
import {
    assertLeaverRelaysNothingAfterItsLeave,
    assertLeaverSignsNothingAfterItsLeave
} from "@test/fixtures/LeaverRelayFixture";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// shouldSignBlock is the commit step's sign/no-sign policy; its arms are
// observed through the commit itself: whether the committing peer's own
// signature is on its stored copy of the block.

describe("Unit: BlockCommitService", function () {
    it("a spectator commit persists state and calls success without signing or gossip", async () => {
        await assertSpectatorCommit(false);
    });
    it("a commit inserting the spectator promotes it and signs and gossips once", async () => {
        await assertSpectatorCommit(true);
    });

    it("a leaver relays its own leave block but nothing committed after it while its exit is pending", async () => {
        await assertLeaverRelaysNothingAfterItsLeave();
    });

    it("dispute replay with a historical union preserves current off-chain eligibility", async () => {
        await assertCommitCachePreserved();
    });

    it("the stored proof refuses an executed block → the commit throws, nothing is gossiped, the stored proof does not change and the runtime aborts", async () => {
        await assertRefusedAppendAborts();
    });

    describe("shouldSignBlock", function () {
        it("an ordinary block from a participant → signed", async function () {
            const h = TestSession.getHarness();

            const signed = await observerSignsIngestedBlock(h, {
                blacklistAuthor: false
            });

            expect(signed).to.equal(true);
        });

        it("a block authored by a blacklisted peer → not signed", async function () {
            const h = TestSession.getHarness();

            const signed = await observerSignsIngestedBlock(h, {
                blacklistAuthor: true
            });

            expect(signed).to.equal(false);
        });

        it("a SYNCED spectator → not signed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;
            const { peer: spectator } = await h.join.addSpectatorAuthoring({
                authoringPeerIndices: [0, 1, 2],
                minimumBlocks: 2,
                maximumBlocks: 20
            });
            const query = h.control(spectator).query;
            const height = (await query
                .getLatestBlockHeight(forkId)
                .request())!;

            const signers = await blockSignersAt(
                h,
                spectator.index,
                forkId,
                height
            );

            expect(await query.getStatus().request()).to.equal(Status.SYNCED);
            expect(
                signers.size,
                "premise: the spectator holds the block"
            ).to.be.greaterThan(0);
            expect(signers.has(spectator.address as Address)).to.equal(false);
        });

        it("a leaver with its exit pending, on the blocks after its leave block → outside their union, not signed", async () => {
            await assertLeaverSignsNothingAfterItsLeave();
        });

        it("a block posted on-chain → the next-to-write peer does not sign, others do", async function () {
            const h = TestSession.getHarness();

            const signed = await ownSignaturesOnBlockPostedOnChain(h);

            expect(signed).to.deep.equal({
                nextWriterSigned: false,
                otherSigned: true
            });
        });
    });

    describe("success → status promotion", function () {
        it("a PENDING joiner's first committed block includes it → PARTICIPATING and the recorded forceJoin height cleared", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(2, 0, {
                timeConfig: {
                    p2pTime: 2,
                    agreementTime: 4,
                    chainFallbackTime: 4,
                    evidenceTime: 6
                }
            });
            // The spawn is the slow, load-sensitive step; the bounded helper
            // keeps the participants authoring through it so only the join
            // RPCs and one automined transaction sit inside the final window.
            const { peer: joiner } = await h.join.addSpectatorAuthoring({
                authoringPeerIndices: [0, 1],
                minimumBlocks: 2,
                maximumBlocks: 20
            });
            await h.assert.sync.peersInSyncWait();
            await h.join.joinChannelWait({ joiner });

            // mid-point: joinChannel recorded the force-join height and the
            // peer is pending - this is what promotion must clear
            expect(
                await h
                    .control(h.getPeer(joiner.index))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PENDING_PARTICIPANT);
            expect(
                await readTrackedJoin(h, h.getPeer(joiner.index))
            ).to.not.equal(null);

            // the block including the join commits -> promotion; author until
            // it lands rather than assuming which block carries the join
            await h.transition.keepAuthoringUntil({
                until: async () =>
                    (await h
                        .control(h.getPeer(joiner.index))
                        .query.getStatus()
                        .request()) === Status.PARTICIPATING,
                waitForPeers: [0, 1],
                maximumBlocks: 20
            });

            expect(
                await h
                    .control(h.getPeer(joiner.index))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PARTICIPATING);
            expect(await readTrackedJoin(h, h.getPeer(joiner.index))).to.equal(
                null
            );
        });
    });
});
