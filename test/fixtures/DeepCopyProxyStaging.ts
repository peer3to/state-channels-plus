// @spec-test-coverage-ignore: deep-copy proxy staging; executable evidence belongs to the DeepCopyProxy declarations
import * as factory from "../factory";
import { Block } from "@/models";
import { deepCopyProxy } from "@/utils";
import { ethers } from "ethers";

export const sig = () => ethers.hexlify(ethers.randomBytes(65));

/** A store of blocks that yields them one at a time. */
export class YieldingBlocks {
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

export const signatureCount = (store: YieldingBlocks, height: number): number =>
    store.get(height)!.confirmationSignatures.size;

export function proxiedBlocks(heights: number[]): YieldingBlocks {
    const forkId = factory.hash();
    return deepCopyProxy(
        new YieldingBlocks(
            heights.map((height) => factory.blockAt(forkId, height))
        )
    );
}
