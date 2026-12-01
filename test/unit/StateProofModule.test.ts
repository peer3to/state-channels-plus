import { storedProof } from "@test/factory";
import {
    heldFinalPoint,
    installStoredProof,
    proveFinalPointWith,
    pruneLeftForkView,
    readFinalPointHeights,
    stageOwnFinalPoint,
    waitForConstructionStart
} from "@test/fixtures/StateProofModuleStaging";
import { queueHeldReRoot } from "@test/fixtures/StoredProofStaging";
import { stageAnchoredHistory } from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("Unit: StateProofModule", function () {
    describe("own final points", function () {
        it("stored hops below and above the mirrored anchor → every hop point is listed, below the anchor too", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor } = await stageAnchoredHistory(h, {
                blocksAfter: 1
            });
            await waitForConstructionStart(h, 0, anchor.blockHeight);
            // the anchor is block 2: two hops at or below it, two above
            await installStoredProof(h, 0, storedProof(forkId, 4));

            const { all } = await readFinalPointHeights(h, 0);

            expect(all).to.deep.equal([1, 2, 3, 4]);
        });

        it("stored hops below and above the mirrored anchor → only the points above the anchor are provable", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor } = await stageAnchoredHistory(h, {
                blocksAfter: 1
            });
            await waitForConstructionStart(h, 0, anchor.blockHeight);
            await installStoredProof(h, 0, storedProof(forkId, 4));

            const { provable } = await readFinalPointHeights(h, 0);

            expect(provable).to.deep.equal([3, 4]);
        });

        it("a re-root waits in the write queue → the held final point is answered without it", async function () {
            const h = TestSession.getHarness();
            await stageOwnFinalPoint(h);
            const staged = await queueHeldReRoot(h, 0);

            const held = await heldFinalPoint(h, 0);
            await staged.release();

            expect(held).to.deep.equal(staged.before.finalized);
        });

        it("a stored proof without hops → no held final point", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(2, 0);
            await installStoredProof(h, 0, storedProof(h.activeForkId!, 0));

            expect(await heldFinalPoint(h, 0)).to.equal(null);
        });
    });

    describe("proof of one final point", function () {
        it("the stored proof has a point at the height → its own hop proves it, no other record is read", async function () {
            const h = TestSession.getHarness();
            const own = await stageOwnFinalPoint(h);

            const outcome = await proveFinalPointWith(h, 0, {
                height: own.height,
                ownHops: "kept",
                otherRecords: []
            });

            expect(outcome).to.deep.equal({
                otherReads: 0,
                provedHash: own.hash
            });
        });

        it("the stored proof has a point at the height that does not prove from the anchor → no proof, no other record is read", async function () {
            const h = TestSession.getHarness();
            const own = await stageOwnFinalPoint(h);

            const outcome = await proveFinalPointWith(h, 0, {
                height: own.height,
                ownHops: "unproven",
                otherRecords: ["real"]
            });

            expect(outcome).to.deep.equal({ otherReads: 0, provedHash: null });
        });

        it("the stored proof has no point at the height and the first other record there does not prove it → the next record's hops prove it", async function () {
            const h = TestSession.getHarness();
            const own = await stageOwnFinalPoint(h);

            const outcome = await proveFinalPointWith(h, 0, {
                height: own.height,
                ownHops: "none",
                otherRecords: ["unproven", "real"]
            });

            expect(outcome).to.deep.equal({
                otherReads: 1,
                provedHash: own.hash
            });
        });

        it("the height is the mirrored anchor's → no proof, no other record is read", async function () {
            const h = TestSession.getHarness();
            const { anchor } = await stageAnchoredHistory(h, {
                blocksAfter: 1
            });
            await waitForConstructionStart(h, 0, anchor.blockHeight);

            const outcome = await proveFinalPointWith(h, 0, {
                height: anchor.blockHeight,
                ownHops: "kept",
                otherRecords: ["real"]
            });

            expect(outcome).to.deep.equal({ otherReads: 0, provedHash: null });
        });
    });

    it("pruning off, a left fork is released → released, its history is kept", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 2);
        await h.control(h.getPeer(0)).stub.setHistoryPruning(false).request();

        const view = await pruneLeftForkView(h, 0);

        expect(view.isReleased).to.equal(true);
        expect(view.blockHeightsAfter).to.deep.equal(view.blockHeightsBefore);
        expect(view.blockHeightsBefore, "premise: held blocks").to.include(0);
    });
});
