import { Block } from "@/models";
import { toProvenHistory, toStoredProof } from "@/stateProof/storedTail";
import type { ProofHead, ProvenHistory } from "@/types/disputes";
import type { Address } from "@/types/types";
import * as factory from "@test/factory";
import { expect } from "chai";
import { ethers } from "ethers";

/** The name of a test signer, for example "alice". */
type SignerName = string;

const ALICE = new ethers.Wallet(ethers.id("alice"));
const BOB = new ethers.Wallet(ethers.id("bob"));
const CHARLIE = new ethers.Wallet(ethers.id("charlie"));

/** Linked blocks at heights 1, 2, ..., one per author. */
async function linkedBlocks(authors: ethers.Wallet[]): Promise<Block[]> {
    const forkId = factory.hash();
    const blocks: Block[] = [];
    for (const author of authors) {
        const unsigned = factory.block({
            header: factory.transactionHeader({
                forkId,
                transactionCnt: blocks.length + 1,
                participant: author.address
            }),
            previousBlockHash: blocks.at(-1)?.hash ?? factory.hash()
        });
        blocks.push(await unsigned.signAsAuthor(author));
    }
    return blocks;
}

/** A history with one hop, whose run is `run`. */
function historyWithRun(run: Block[]): ProvenHistory {
    const proven = factory.provenHistory(run[0].forkId, 1);
    return {
        ...proven,
        hops: [
            {
                ...proven.hops[0],
                milestone: {
                    blockConfirmations: run.map(
                        (block) => block.blockConfirmationStruct
                    )
                }
            }
        ]
    };
}

function headWithTail(tail: Block[]): ProofHead {
    return {
        tail: tail.map((block) => block.blockConfirmationStruct),
        latestSnapshot: factory.stateSnapshot().toStruct(),
        encodedLatestState: factory.hexString(64)
    };
}

/** Each block of the last hop of `proven` as its height and signers. */
function runOf(proven: ProvenHistory): string[] {
    return proven.hops.at(-1)!.milestone.blockConfirmations.map(describeBlock);
}

function describeBlock(confirmation: ProofHead["tail"][number]): string {
    const block = Block.fromBlockConfirmation(confirmation);
    const names = new Map<Address, SignerName>([
        [ALICE.address, "alice"],
        [BOB.address, "bob"],
        [CHARLIE.address, "charlie"]
    ]);
    const signers = [...block.allSignerAddresses].map((signer) =>
        names.get(signer)
    );
    return `${block.height} ${signers.sort().join(" ")}`;
}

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
