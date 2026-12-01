import * as factory from "../factory";
import { Block } from "@/models";
import { deepCopyProxy } from "@/utils";
import { expect } from "chai";
import { ethers } from "hardhat";
import { describe, it } from "mocha";

const sig = () => ethers.hexlify(ethers.randomBytes(65));

/** A store of blocks that yields them one at a time. */
class YieldingBlocks {
    constructor(private readonly blocks: Block[]) {}

    public get(height: number): Block | undefined {
        return this.blocks.find((block) => block.height === height);
    }

    public delete(height: number): void {
        this.blocks.splice(
            this.blocks.findIndex((block) => block.height === height),
            1
        );
    }

    public *walk(): Generator<Block> {
        for (let index = 0; index < this.blocks.length; index++)
            yield this.blocks[index];
    }
}

const signatureCount = (store: YieldingBlocks, height: number): number =>
    store.get(height)!.confirmationSignatures.size;

function proxiedBlocks(heights: number[]): YieldingBlocks {
    const forkId = factory.hash();
    return deepCopyProxy(
        new YieldingBlocks(
            heights.map((height) => factory.blockAt(forkId, height))
        )
    );
}

describe("deepCopyProxy over a method that yields its results", () => {
    it("the first yielded block is mutated → the stored block does not change", () => {
        const store = proxiedBlocks([0]);
        const storedSignatureCount = signatureCount(store, 0);

        const [yieldedBlock] = store.walk();
        yieldedBlock.expandSignatures([sig(), sig()]);

        expect(yieldedBlock.confirmationSignatures.size).to.equal(
            storedSignatureCount + 2
        );
        expect(signatureCount(store, 0)).to.equal(storedSignatureCount);
    });

    it("a block is deleted after the walk started → the walk does not yield it", () => {
        const store = proxiedBlocks([0, 1, 2]);

        const iterator = store.walk();
        const first = iterator.next().value!;
        store.delete(1);
        const remainingHeights = [...iterator].map((block) => block.height);

        expect(first.height).to.equal(0);
        expect(remainingHeights).to.deep.equal([2]);
    });

    it("the second yielded block is mutated → the stored block does not change", () => {
        const store = proxiedBlocks([0, 1]);
        const storedSignatureCount = signatureCount(store, 1);

        const [, secondYielded] = store.walk();
        secondYielded.expandSignatures([sig(), sig()]);

        expect(secondYielded.height).to.equal(1);
        expect(signatureCount(store, 1)).to.equal(storedSignatureCount);
    });

    it("the caller breaks out of the walk → the walk is finished", () => {
        const store = proxiedBlocks([0, 1, 2]);

        const iterator = store.walk();
        for (const _block of iterator) {
            break;
        }

        // blocks at heights 1 and 2 remain, but the closed walk yields none
        expect(iterator.next()).to.deep.equal({
            value: undefined,
            done: true
        });
    });

    it("nothing is stored → nothing is yielded", () => {
        const store = proxiedBlocks([]);

        expect([...store.walk()]).to.deep.equal([]);
    });
});
