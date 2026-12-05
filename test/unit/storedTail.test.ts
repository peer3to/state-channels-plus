import { Block } from "@/models";
import { toProvenHistory, toStoredProof } from "@/stateProof/storedTail";
import * as factory from "@test/factory";
import {
    ALICE,
    BOB,
    CHARLIE,
    describeBlock,
    headWithTail,
    historyWithRun,
    linkedBlocks,
    runOf
} from "@test/fixtures/StoredTailStaging";
import { expect } from "chai";

describe("Unit: stored tail", function () {
    it("the tail holds the run above the final block → the hop stores the final block alone", async function () {
        const run = await linkedBlocks([ALICE, BOB, CHARLIE]);

        const stored = toStoredProof(
            historyWithRun(run),
            headWithTail(run.slice(1))
        );

        expect(runOf(stored)).to.deep.equal(["1 alice"]);
        expect(stored.tail.map(describeBlock)).to.deep.equal([
            "2 bob",
            "3 charlie"
        ]);
    });

    it("the run holds a signature that the tail block lacks → the tail block gets it", async function () {
        const [final, next] = await linkedBlocks([ALICE, BOB]);
        const tailBlock = Block.fromSignedBlock(next.signedBlock);
        next.expandSignatures([await next.sign(CHARLIE)]);

        const stored = toStoredProof(
            historyWithRun([final, next]),
            headWithTail([tailBlock])
        );

        expect(stored.tail.map(describeBlock)).to.deep.equal(["2 bob charlie"]);
    });

    it("the tail holds part of the run → the hop keeps the rest, and the proven run is whole", async function () {
        const run = await linkedBlocks([ALICE, BOB, CHARLIE]);

        const stored = toStoredProof(
            historyWithRun(run),
            headWithTail([run[1]])
        );

        expect(runOf(stored)).to.deep.equal(["1 alice", "3 charlie"]);
        expect(runOf(toProvenHistory(stored))).to.deep.equal([
            "1 alice",
            "2 bob",
            "3 charlie"
        ]);
    });

    it("the tail goes on above the run → the proven run ends where it did", async function () {
        const run = await linkedBlocks([ALICE, BOB, CHARLIE]);

        const stored = toStoredProof(
            historyWithRun(run.slice(0, 2)),
            headWithTail(run.slice(1))
        );

        expect(runOf(toProvenHistory(stored))).to.deep.equal([
            "1 alice",
            "2 bob"
        ]);
    });

    it("a tail block of the run has a signature of no signer of the run → the proven run drops it", async function () {
        const [final, next] = await linkedBlocks([ALICE, BOB]);
        const signedLater = Block.fromBlockConfirmation(
            next.blockConfirmationStruct
        );
        signedLater.expandSignatures([await next.sign(CHARLIE)]);

        const stored = toStoredProof(
            historyWithRun([final, next]),
            headWithTail([signedLater])
        );

        expect(runOf(toProvenHistory(stored))).to.deep.equal([
            "1 alice",
            "2 bob"
        ]);
    });

    it("the tail is not linked to the final block → the run is stored and proven as it is", async function () {
        const run = await linkedBlocks([ALICE, BOB]);
        const [other] = await linkedBlocks([CHARLIE]);

        const stored = toStoredProof(
            historyWithRun(run),
            headWithTail([other])
        );

        expect(runOf(stored)).to.deep.equal(["1 alice", "2 bob"]);
        expect(runOf(toProvenHistory(stored))).to.deep.equal([
            "1 alice",
            "2 bob"
        ]);
        expect(stored.tail.map(describeBlock)).to.deep.equal(["1 charlie"]);
    });

    it("a history without hops → it is proven unchanged", async function () {
        const proven = factory.provenHistory(factory.hash(), 0);
        const tail = await linkedBlocks([ALICE]);

        const stored = toStoredProof(proven, headWithTail(tail));

        expect(toProvenHistory(stored)).to.deep.equal(proven);
    });
});
