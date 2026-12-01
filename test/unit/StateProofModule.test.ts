import { hash, storedProof } from "@test/factory";
import {
    assertRandomHistoryProof,
    StagedHistory
} from "@test/fixtures/MinimalProofStaging";
import {
    heldFinalPoint,
    installStoredProof,
    proveFinalPointWith,
    pruneLeftForkView,
    readFinalPointHeights,
    stageOwnFinalPoint,
    waitForConstructionStart
} from "@test/fixtures/StateProofModuleStaging";
import {
    queueHeldReRoot,
    storedProofView
} from "@test/fixtures/StoredProofStaging";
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

    describe("minimal stored proof", function () {
        it("a join hop, then a final point above it → the join hop is gone", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABCD", joins: "D" }
            ]);
            expect(await history.hops()).to.deep.equal(["1 ABCD"]);

            await history.appendAndAdvance([{ members: "ABCD" }]);

            expect(await history.hops()).to.deep.equal(["2 ABCD"]);
        });

        it("an exit hop, then final points above it → the exit hop stays, the last hop is replaced", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "AB" }
            ]);

            expect(await history.hops()).to.deep.equal(["1 ABC", "3 AB"]);
        });

        it("a member that joins and exits inside one hop → that hop stays", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAll([
                { members: "ABCD", joins: "D" },
                { members: "ABC", signers: "DABC" },
                { members: "ABC" }
            ]);
            await history.advance();

            expect(await history.hops()).to.deep.equal(["1 ABCD", "2 ABC"]);
        });

        it("two join hops in a row, proven in one advance → both are gone", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAll([
                { members: "ABC" },
                { members: "ABCD", joins: "D" },
                { members: "ABCDE", joins: "E" },
                { members: "ABCDE" }
            ]);
            await history.advance();

            expect(await history.hops()).to.deep.equal(["3 ABCDE"]);
        });

        it("the leaver signed a block above its exit → the exit hop is gone and that signature is kept", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB", signers: "ABC" }
            ]);

            expect(await history.hops()).to.deep.equal(["2 ABC"]);
        });

        it("a run of a dropped hop holds a signature of no signer of the direct hop → the kept run drops it", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAndAdvance([
                { members: "ABCD", joins: "D" },
                { members: "ABC", signers: "DABC" },
                { members: "ABC", signers: "ABCDE" }
            ]);

            expect(await history.hops()).to.deep.equal(["2 ABCD"]);
        });

        it("a drop makes an earlier hop droppable → the pass runs again", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAll([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "ABD", joins: "D" },
                { members: "ABDC", joins: "C" }
            ]);
            await history.advance();

            expect(await history.hops()).to.deep.equal(["3 ABCD"]);
        });

        it("the JOINs a hop consumes are not held → the hop stays, until they are held", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.append({ members: "ABC" });
            await history.append(
                { members: "ABCD", joins: "D" },
                "mirrored only"
            );
            await history.installHops([1]);

            await history.appendAndAdvance([{ members: "ABCD" }]);
            const whileMissing = await history.hops();
            await history.holdJoinsOf(1);
            await history.appendAndAdvance([{ members: "ABCD" }]);

            expect(whileMissing).to.deep.equal(["1 ABCD", "2 ABCD"]);
            expect(await history.hops()).to.deep.equal(["3 ABCD"]);
        });

        it("the minimal form does not verify from the anchor → the proof advances without it", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            // the node counts no joiner for D's JOIN, the contract counts D
            await history.append(
                { members: "ABCD", joins: "D" },
                "held without messages"
            );
            await history.appendAll([
                { members: "ABC", signers: "DABC" },
                { members: "ABC" }
            ]);

            await history.advance();

            expect(await history.hops()).to.deep.equal([
                "0 ABCD",
                "1 ABCD",
                "2 ABC"
            ]);
            expect(await history.finalizedHeight()).to.equal(2);
        });

        it("a re-root inside a hop → the hop stays, cut to the signers from the new anchor", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB", signers: "ABC" }
            ]);

            await history.reRoot(1);

            expect(await history.hops()).to.deep.equal(["2 AB"]);
            expect(await history.finalizedHeight()).to.equal(2);
        });

        it("a re-root below a join hop that the next hop covers → the join hop is gone", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAll([
                { members: "ABC" },
                { members: "ABCD", joins: "D" },
                { members: "ABCD" }
            ]);
            await history.installHops([1, 2]);

            await history.reRoot(0);

            expect(await history.hops()).to.deep.equal(["2 ABCD"]);
        });

        it("an advance with no later final point → nothing is written", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC" },
                { members: "ABC" }
            ]);
            await h
                .control(h.getPeer(0))
                .stub.setHistoryPruning(true)
                .request();

            await history.advance();

            // a write prunes the blocks below the final point
            expect(await history.heldHeights()).to.deep.equal([0, 1, 2]);
        });

        it("joins and two exits → one hop per exit, and the last one", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABCD", joins: "D" },
                { members: "ABD", signers: "CABD" },
                { members: "ABDE", joins: "E" },
                { members: "ABDE" },
                { members: "ABE", signers: "DABE" },
                { members: "ABEF", joins: "F" },
                { members: "ABEF" }
            ]);

            expect(await history.hops()).to.deep.equal([
                "2 ABCD",
                "5 ABDE",
                "7 ABEF"
            ]);
        });

        it("a random history, seed 5 → the proof walks to the last final block, with at most one hop per exit plus one", async function () {
            await assertRandomHistoryProof(TestSession.getHarness(), 5);
        });

        it("a random history, seed 6 → the proof walks to the last final block, with at most one hop per exit plus one", async function () {
            await assertRandomHistoryProof(TestSession.getHarness(), 6);
        });

        it("a random history, seed 9 → the proof walks to the last final block, with at most one hop per exit plus one", async function () {
            await assertRandomHistoryProof(TestSession.getHarness(), 9);
        });
    });

    describe("tail and head", function () {
        it("an executed block is appended → it is the tail, and the head is the state after it", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAll([
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "B" }
            ]);

            expect(await history.head()).to.deep.equal({
                finalizedHeight: 0,
                tail: ["0 A", "1 B"],
                latestHeight: 1,
                latestState: "state at 1"
            });
            expect(await history.readHead()).to.deep.equal({
                nextHeight: 2,
                blockHeight: 1,
                state: "state at 1"
            });
        });

        it("an advance → the tail starts above the new final point, the head stays", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAll([
                { members: "ABC" },
                { members: "ABC" },
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "B" }
            ]);

            await history.advance();

            expect(await history.head()).to.deep.equal({
                finalizedHeight: 1,
                tail: ["2 A", "3 B"],
                latestHeight: 3,
                latestState: "state at 3"
            });
        });

        it("the run of the final point goes on into the tail → its blocks are stored in the tail only, and the hop proves with them", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAll([
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "B" },
                { members: "ABC", signers: "C" },
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "A" }
            ]);

            await history.advance();

            expect(await history.hops()).to.deep.equal(["1 B, 2 C, 3 A"]);
            expect(await history.storedRunHeights()).to.deep.equal([1]);
            expect((await history.head()).tail).to.deep.equal([
                "2 C",
                "3 A",
                "4 A"
            ]);
        });

        it("a late signature on a tail block → the next advance moves the final point", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC", signers: "AB" }
            ]);
            const before = await history.head();

            const isAdded = await history.sign(1, "C");
            await history.advance();

            expect(before.finalizedHeight).to.equal(0);
            expect(isAdded).to.equal(true);
            expect(await history.head()).to.deep.equal({
                finalizedHeight: 1,
                tail: [],
                latestHeight: 1,
                latestState: "state at 1"
            });
        });

        it("a signature on a block at or below the final point → the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC", signers: "AB" },
                { members: "ABC" },
                { members: "ABC", signers: "A" }
            ]);
            const before = await storedProofView(h, 0);

            const added = [
                await history.sign(0, "C"),
                await history.sign(1, "D")
            ];

            expect(before!.finalized.height).to.equal(1);
            expect(added).to.deep.equal([false, false]);
            expect(await storedProofView(h, 0)).to.deep.equal(before);
        });

        it("a block above the next height that links to the head → refused, the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.append({ members: "ABC", signers: "A" });
            await history.stage({ members: "ABC" });
            await history.stage({ members: "ABC" }, history.hashOf(0));
            const before = await storedProofView(h, 0);

            const isAppended = await history.appendToTail(2);

            expect(isAppended).to.equal(false);
            expect(await storedProofView(h, 0)).to.deep.equal(before);
        });

        it("a block at the next height that does not link to the head → refused, the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.append({ members: "ABC", signers: "A" });
            await history.stage({ members: "ABC" }, hash());
            const before = await storedProofView(h, 0);

            const isAppended = await history.appendToTail(1);

            expect(isAppended).to.equal(false);
            expect(await storedProofView(h, 0)).to.deep.equal(before);
        });

        it("a first block that does not link to the genesis → refused, the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.stage({ members: "ABC" }, hash());
            const before = await storedProofView(h, 0);

            const isAppended = await history.appendToTail(0);

            expect(isAppended).to.equal(false);
            expect(await storedProofView(h, 0)).to.deep.equal(before);
        });

        it("the same block appended again → refused, the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.stage({ members: "ABC", signers: "A" });
            const isFirstAppended = await history.appendToTail(0);
            const before = await storedProofView(h, 0);

            const isSecondAppended = await history.appendToTail(0);

            expect(isFirstAppended).to.equal(true);
            expect(isSecondAppended).to.equal(false);
            expect(await storedProofView(h, 0)).to.deep.equal(before);
        });

        it("a block appended while an advance runs → it stays above the new final point", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAll([{ members: "ABC" }]);

            await history.appendDuringAdvance({ members: "ABC", signers: "A" });

            expect(await history.head()).to.deep.equal({
                finalizedHeight: 0,
                tail: ["1 A"],
                latestHeight: 1,
                latestState: "state at 1"
            });
        });

        it("a re-root below the final point → the tail and the head stay", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB", signers: "ABC" },
                { members: "AB", signers: "A" }
            ]);

            await history.reRoot(1);

            expect(await history.head()).to.deep.equal({
                finalizedHeight: 2,
                tail: ["3 A"],
                latestHeight: 3,
                latestState: "state at 3"
            });
        });

        it("a re-root at a tail block → the proof restarts there, the tail above it and the head stay", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "A" }
            ]);

            await history.reRoot(1);

            expect(await history.head()).to.deep.equal({
                finalizedHeight: 1,
                tail: ["2 A"],
                latestHeight: 2,
                latestState: "state at 2"
            });
        });

        it("a state above the head is installed → the head is there without a tail, and the next block goes on it", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.append({ members: "ABC", signers: "A" });
            await history.stage({ members: "ABC" });
            await history.stage({ members: "ABC" });
            await history.stage({ members: "ABC", signers: "B" });

            await history.install(2);
            const installed = await history.head();
            const isAppended = await history.appendToTail(3);

            expect(installed).to.deep.equal({
                finalizedHeight: 0,
                tail: [],
                latestHeight: 2,
                latestState: "state at 2"
            });
            expect(isAppended).to.equal(true);
            expect((await history.head()).tail).to.deep.equal(["3 B"]);
        });

        it("a state at the head or below it is installed → the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAll([
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "B" }
            ]);
            const before = await storedProofView(h, 0);

            await history.install(1);
            await history.install(0);

            expect(await storedProofView(h, 0)).to.deep.equal(before);
        });

        it("the genesis of another fork is installed → the old tail is gone, the head is that genesis", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAll([
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "B" }
            ]);

            const forkId = await history.installReducedFork(1);

            expect(await history.head(forkId)).to.deep.equal({
                finalizedHeight: 0,
                tail: [],
                latestHeight: -1,
                latestState: "state at 1"
            });
            expect(await storedProofView(h, 0, h.activeForkId!)).to.equal(null);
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
