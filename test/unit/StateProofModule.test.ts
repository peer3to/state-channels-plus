import { hash, storedProof } from "@test/factory";
import {
    assertRandomHistoryProof,
    StagedHistory
} from "@test/fixtures/MinimalProofStaging";
import {
    heldFinalPoint,
    installStoredProof,
    proveFinalPointWith,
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
            const signers = h.peers.map((peer) => peer.signer);
            await installStoredProof(
                h,
                0,
                await storedProof(forkId, 4, 0, signers)
            );

            const { all } = await readFinalPointHeights(h, 0);

            expect(all).to.deep.equal([1, 2, 3, 4]);
        });

        it("stored hops below and above the mirrored anchor → only the points above the anchor are provable", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor } = await stageAnchoredHistory(h, {
                blocksAfter: 1
            });
            await waitForConstructionStart(h, 0, anchor.blockHeight);
            const signers = h.peers.map((peer) => peer.signer);
            await installStoredProof(
                h,
                0,
                await storedProof(forkId, 4, 0, signers)
            );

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
            const signers = h.peers.map((peer) => peer.signer);
            await installStoredProof(
                h,
                0,
                await storedProof(h.activeForkId!, 0, 0, signers)
            );

            expect(await heldFinalPoint(h, 0)).to.equal(null);
        });
    });

    describe("proof of one final point", function () {
        it("the stored proof has a point at the height → its own hop proves it", async function () {
            const h = TestSession.getHarness();
            const own = await stageOwnFinalPoint(h);

            const outcome = await proveFinalPointWith(h, 0, {
                height: own.height,
                ownHops: "kept"
            });

            expect(outcome).to.equal(own.hash);
        });

        it("the stored proof has a point at the height that does not prove from the anchor → no proof", async function () {
            const h = TestSession.getHarness();
            const own = await stageOwnFinalPoint(h);

            const outcome = await proveFinalPointWith(h, 0, {
                height: own.height,
                ownHops: "unproven"
            });

            expect(outcome).to.equal(null);
        });

        it("the stored proof has no point at the height → no proof", async function () {
            const h = TestSession.getHarness();
            const own = await stageOwnFinalPoint(h);

            const outcome = await proveFinalPointWith(h, 0, {
                height: own.height,
                ownHops: "none"
            });

            expect(outcome).to.equal(null);
        });

        it("the height is the mirrored anchor's → no proof", async function () {
            const h = TestSession.getHarness();
            const { anchor } = await stageAnchoredHistory(h, {
                blocksAfter: 1
            });
            await waitForConstructionStart(h, 0, anchor.blockHeight);

            const outcome = await proveFinalPointWith(h, 0, {
                height: anchor.blockHeight,
                ownHops: "kept"
            });

            expect(outcome).to.equal(null);
        });
    });

    describe("minimal stored proof", function () {
        it("a block appended that is final, with no advance call → the stored proof advances by itself to it", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.append({ members: "ABC" });
            await history.append({ members: "ABC" });

            expect(await history.hops()).to.deep.equal(["1 ABC"]);
        });

        it("a signature that makes the tail block final, with no advance call → the stored proof advances by itself to it", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([{ members: "ABC" }]);
            await history.append({ members: "ABC", signers: "AB" });
            expect(await history.hops(), "premise").to.deep.equal(["0 ABC"]);

            await history.sign(1, "C");

            expect(await history.hops()).to.deep.equal(["1 ABC"]);
        });

        it("a block that makes the head below it final is appended → a read right after the append sees the new final point: the advance needs no replay", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([{ members: "ABC" }]);
            await history.append({ members: "ABC", signers: "AB" });
            expect(await history.hops(), "premise").to.deep.equal(["0 ABC"]);

            // C's block is C's vote on block 1, the head it replaces
            const finalHeight = await history.appendThenReadFinalHeight({
                members: "ABC",
                signers: "C"
            });

            expect(finalHeight).to.equal(1);
        });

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
            await history.appendAll(
                [
                    { members: "ABCD", joins: "D" },
                    { members: "ABC", signers: "DABC" },
                    { members: "ABC" }
                ],
                "held without messages"
            );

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
            const before = (await storedProofView(h, 0))!.encoded;

            await history.advance();

            expect((await storedProofView(h, 0))!.encoded).to.equal(before);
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

        it("block 0 keeps the genesis snapshot data → the next block is appended above it at height 1, and the head is the state after that block", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAll([
                { members: "ABC", signers: "A", unchanged: true },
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

        it("block 0 keeps the genesis snapshot data and is final → the next blocks are appended above the final point, and an advance moves the final point and the final proof past it", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.append({ members: "ABC", unchanged: true });
            await history.advance();
            expect(await history.hops(), "premise").to.deep.equal(["0 ABC"]);

            await history.appendAll([
                { members: "ABC" },
                { members: "ABC", signers: "A" }
            ]);
            await history.advance();

            expect(await history.head()).to.deep.equal({
                finalizedHeight: 1,
                tail: ["2 A"],
                latestHeight: 2,
                latestState: "state at 2"
            });
            expect(await history.provenHeight()).to.equal(1);
        });

        it("a tail block whose snapshot is not held during an advance → the build fails: nothing is written, the stored proof stays and the failure is logged", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAll([
                { members: "ABC" },
                { members: "ABC" },
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "B" }
            ]);
            await history.advance(); // final point 1, tail 2 and 3
            const before = (await storedProofView(h, 0))!.encoded;
            await history.forgetSnapshotOf(2);
            const stub = h.control(h.getPeer(0)).stub;
            await stub.observeStoredProofUpdateFailures().request();

            try {
                await history.advance();

                expect((await storedProofView(h, 0))!.encoded).to.equal(before);
                expect(
                    await stub.getStoredProofUpdateFailures().request()
                ).to.deep.equal([
                    {
                        error: `Cannot build a state proof for fork ${h.activeForkId}: missing the snapshot of the tail block at height 2`
                    }
                ]);
            } finally {
                await stub.restoreStoredProofUpdateFailures().request();
            }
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

        it("a signature on the final block → kept in the last hop's run: the exit hop it now covers is dropped", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "AB" }
            ]);
            expect(await history.hops(), "premise").to.deep.equal([
                "1 ABC",
                "3 AB"
            ]);

            const isAdded = await history.sign(3, "C");

            expect(isAdded).to.equal(true);
            expect(await history.hops()).to.deep.equal(["3 ABC"]);
        });

        it("a signature on the final block of a one-hop proof → the last hop's run is cut to the final block", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "AB" },
                { members: "ABC", signers: "C" }
            ]);
            expect(await history.hops(), "premise").to.deep.equal([
                "1 AB, 2 C"
            ]);

            const isAdded = await history.sign(1, "C");

            expect(isAdded).to.equal(true);
            expect(await history.hops()).to.deep.equal(["1 ABC"]);
        });

        it("a signature on the hop block of an earlier hop → kept in that hop's run: the exit hop it now covers is dropped", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "A", signers: "BA" },
                { members: "A" },
                { members: "A" }
            ]);
            expect(await history.hops(), "premise").to.deep.equal([
                "1 ABC",
                "3 AB",
                "5 A"
            ]);

            const isAdded = await history.sign(3, "C");

            expect(isAdded).to.equal(true);
            expect(await history.hops()).to.deep.equal(["3 ABC", "5 A"]);
        });

        it("a late signature on the final block while the compaction an earlier signature queued runs → kept in the last hop's run: the exit hop it now covers is dropped", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "A", signers: "CBA" },
                { members: "A" },
                { members: "A" }
            ]);
            expect(await history.hops(), "premise").to.deep.equal([
                "1 ABC",
                "3 A"
            ]);

            const { isFirstAdded, isLateAdded } =
                await history.signDuringCompaction(3, "B", "C");

            expect(isFirstAdded).to.equal(true);
            expect(isLateAdded).to.equal(true);
            expect(await history.hops()).to.deep.equal(["3 ABC"]);
        });

        it("a signature on the hop block of an earlier hop while an advance runs → kept in that hop's run: the exit hop it now covers is dropped", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "AB" }
            ]);
            expect(await history.hops(), "premise").to.deep.equal([
                "1 ABC",
                "3 AB"
            ]);

            const isAdded = await history.signDuringAdvance(
                [{ members: "A", signers: "BA" }, { members: "A" }],
                3,
                "C"
            );

            expect(isAdded).to.equal(true);
            // B's leave block 4 is still needed: A alone is no threshold of
            // the members A and B after block 3
            expect(await history.hops()).to.deep.equal([
                "3 ABC",
                "4 AB",
                "5 A"
            ]);
        });

        it("a signature on a block below the final block → the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC", signers: "AB" },
                { members: "ABC" },
                { members: "ABC", signers: "A" }
            ]);
            const before = await storedProofView(h, 0);

            const isAdded = await history.sign(0, "C");

            expect(before!.finalized.height).to.equal(1);
            expect(isAdded).to.equal(false);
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

        it("a block appended with a snapshot it does not commit, or with a state that snapshot does not commit → refused, the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.append({ members: "ABC", signers: "A" });
            await history.stage({ members: "ABC", signers: "A" });
            const before = await storedProofView(h, 0);

            const withOtherSnapshot = await history.appendToTail(1, {
                snapshot: 0,
                state: 0
            });
            const withOtherState = await history.appendToTail(1, { state: 0 });

            expect(withOtherSnapshot).to.equal(false);
            expect(withOtherState).to.equal(false);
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

            await history.appendDuringAdvance(
                { members: "ABC" },
                { members: "ABC", signers: "A" }
            );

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

            // no hop proves the anchor: the block at it stays in front of the tail
            expect(await history.head()).to.deep.equal({
                finalizedHeight: 1,
                tail: ["1 A", "2 A"],
                latestHeight: 2,
                latestState: "state at 2"
            });
        });

        it("the state of a block of the fork is installed, below, at or above the head → the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAll([
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "B" }
            ]);
            await history.stage({ members: "ABC" });
            await history.stage({ members: "ABC" });
            const before = await storedProofView(h, 0);

            await history.install(0);
            await history.install(1);
            await history.install(3);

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

        it("the genesis is installed again as opened later, before any block → the proof restarts there", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.reopen(30);

            expect(await history.headDelay()).to.equal(30);
        });

        it("the genesis is installed again as opened later, above a block → the stored proof does not change", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.append({ members: "ABC", signers: "A" });
            const before = await storedProofView(h, 0);

            await history.reopen(30);

            expect(await storedProofView(h, 0)).to.deep.equal(before);
        });

        it("a proof through the head is requested while an advance runs, and a block is appended before it is built → it ends at that block", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            const headHeight = await history.headOfProofBuiltDuringAdvance(
                { members: "ABC" },
                { members: "ABC", signers: "A" }
            );

            expect(headHeight).to.equal(1);
        });
    });

    describe("held points", function () {
        it("blocks are appended above a final point that does not move → only the final point (the genesis) and the head keep a state; the blocks between keep their block and snapshot", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAll([
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "B" },
                { members: "ABC", signers: "C" }
            ]);

            expect(await history.heldPoints()).to.deep.equal([
                "genesis snapshot state",
                "0 block snapshot",
                "1 block snapshot",
                "2 block snapshot state"
            ]);
        });

        it("an advance from the genesis anchor → below the final point only the genesis is held, with its state: it is the anchor", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAll([
                { members: "ABC" },
                { members: "ABC", signers: "A" },
                { members: "ABC" },
                { members: "ABC", signers: "A" }
            ]);

            await history.advance();

            expect(await history.heldPoints()).to.deep.equal([
                "genesis snapshot state",
                "2 block snapshot state",
                "3 block snapshot state"
            ]);
        });

        it("an exit hop stays below the final point → its block and snapshot are held, its state is not", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "AB" },
                { members: "AB", signers: "A" }
            ]);

            expect(await history.heldPoints()).to.deep.equal([
                "genesis snapshot state",
                "1 block snapshot",
                "3 block snapshot state",
                "4 block snapshot state"
            ]);
        });

        it("a re-root at a tail block → nothing between the genesis and the anchor is held, and the genesis state is gone", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "A" }
            ]);

            await history.reRoot(1);

            expect(await history.heldPoints()).to.deep.equal([
                "genesis snapshot",
                "1 block snapshot state",
                "2 block snapshot state"
            ]);
        });
    });

    describe("reads", function () {
        it("the snapshot at a height → that of the genesis, the final point, a tail block or the head; none below the final point or above the head", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC" },
                { members: "ABC", signers: "A" },
                { members: "ABC", signers: "A" }
            ]);

            expect(
                await history.snapshotHeightsAt([-1, 0, 1, 2, 3, 4])
            ).to.deep.equal([-1, null, 1, 2, 3, null]);
        });

        it("the block below a height → the genesis below height 0, the held block, else nothing", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC" },
                { members: "ABC", signers: "A" }
            ]);

            expect(await history.readBelow([0, 1, 2, 3, 4])).to.deep.equal([
                "genesis",
                "nothing",
                "block 1",
                "block 2",
                "nothing"
            ]);
        });

        it("the participants before and after a tail block → the members of both snapshots, also when the resulting one is named", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAll([
                { members: "ABCD", signers: "A", joins: "D" },
                { members: "ABD", signers: "A" },
                { members: "AB", signers: "A" }
            ]);

            expect(await history.unionAt(0)).to.equal("ABCD");
            expect(await history.unionAt(1)).to.equal("ABCD");
            expect(await history.unionAt(2)).to.equal("ABD");
            expect(await history.unionAt(2, true)).to.equal("ABD");
        });

        it("the participants before and after the final block, the block below it gone → the signers of the hop that proves it stand in", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB", signers: "A" }
            ]);

            expect(await history.snapshotHeightsAt([0])).to.deep.equal([null]);
            expect(await history.unionAt(1)).to.equal("ABC");
        });

        it("the executed blocks → the tail and the hop runs from the head down", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC" },
                { members: "ABC", signers: "A" }
            ]);

            expect(await history.executedBlocks()).to.deep.equal([
                "2 A",
                "1 ABC"
            ]);
        });

        it("a point → known when held or below the final point; not above the head, at a held block that commits another, or on an unknown fork", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "AB", signers: "A" }
            ]);
            await history.stage({ members: "AB" });

            expect(await history.knowsPoint(0), "below").to.equal(true);
            expect(await history.knowsPoint(1), "hop").to.equal(true);
            expect(await history.knowsPoint(2), "final").to.equal(true);
            expect(await history.knowsPoint(3), "head").to.equal(true);
            expect(await history.knowsPoint(4), "above").to.equal(false);
            expect(
                await history.knowsForeignPoint(0),
                "another point below the final point"
            ).to.equal(true);
            expect(
                await history.knowsForeignPoint(1),
                "another point at a hop below the final point"
            ).to.equal(false);
            expect(
                await history.knowsForeignPoint(2),
                "another point at the final point"
            ).to.equal(false);
            expect(
                await history.knowsForeignPoint(3),
                "another point at the head"
            ).to.equal(false);
            expect(
                await history.knowsForeignPoint(0, hash()),
                "a point of an unknown fork"
            ).to.equal(false);
        });
    });

    describe("first blocks of the own proof", function () {
        it("a join and two exits below the final point → the snapshot each milestone's first block commits is in the stored proof", async function () {
            const history = await StagedHistory.start(TestSession.getHarness());

            await history.appendAndAdvance([
                { members: "ABCD", joins: "D" },
                { members: "ABC", signers: "DABC" },
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "AB", signers: "A" }
            ]);

            const firstBlocks = await history.firstBlocksOfOwnProof();
            expect(firstBlocks.length).to.be.greaterThan(2);
            expect(
                firstBlocks.filter((first) => first.includes("not"))
            ).to.deep.equal([]);
        });
    });
});
