// @spec-test-coverage-ignore: stored-tail staging; executable evidence belongs to the storedTail declarations
import * as factory from "../factory";
import { Block } from "@/models";
import type { ProofHead, ProvenHistory } from "@/types/disputes";
import type { Address } from "@/types/types";
import { ethers } from "ethers";

/** The name of a test signer, for example "alice". */
type SignerName = string;

export const ALICE = new ethers.Wallet(ethers.id("alice"));
export const BOB = new ethers.Wallet(ethers.id("bob"));
export const CHARLIE = new ethers.Wallet(ethers.id("charlie"));

/** Linked blocks at heights 1, 2, ..., one per author. */
export async function linkedBlocks(authors: ethers.Wallet[]): Promise<Block[]> {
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
export function historyWithRun(run: Block[]): ProvenHistory {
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

export function headWithTail(tail: Block[]): ProofHead {
    return {
        tail: tail.map((block) => block.blockConfirmationStruct),
        latestSnapshot: factory.stateSnapshot().toStruct(),
        encodedLatestState: factory.hexString(64)
    };
}

/** Each block of the last hop of `proven` as its height and signers. */
export function runOf(proven: ProvenHistory): string[] {
    return proven.hops.at(-1)!.milestone.blockConfirmations.map(describeBlock);
}

export function describeBlock(confirmation: ProofHead["tail"][number]): string {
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
