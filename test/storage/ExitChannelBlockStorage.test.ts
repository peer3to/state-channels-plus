import * as factory from "../factory";
import { MessageBlockStorage } from "@/storage/MessageBlockStorage";
import { Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { ethers } from "hardhat";
import { describe, it, beforeEach } from "mocha";
describe("MessageBlockStorage - outbound behavior", () => {
    let storage: MessageBlockStorage;
    let mockExitBlock: MessageBlockStruct;
    let mockBlockHash: Hash;

    beforeEach(() => {
        storage = new MessageBlockStorage();
        const baseBlock = factory.exitChannelBlock();
        mockExitBlock = {
            ...baseBlock,
            previousBlockHash: ethers.ZeroHash,
            blockHeight: 0n
        };
        mockBlockHash = ethers.keccak256(
            Codec.encode(mockExitBlock, Type.MessageBlock)
        );
    });

    describe("store()", () => {
        it("stores block with computed hash", () => {
            const hash = storage.store(mockExitBlock);
            expect(hash).to.equal(mockBlockHash);
            expect(storage.getMessageBlock(hash)).to.equal(mockExitBlock);
        });

        it("accepts provided hash", () => {
            const customHash = factory.hash();
            const hash = storage.store(mockExitBlock, { hash: customHash });
            expect(hash).to.equal(customHash);
        });

        it("ignores duplicate stores", () => {
            const hash1 = storage.store(mockExitBlock);
            const hash2 = storage.store(mockExitBlock);
            expect(hash1).to.equal(hash2);
        });
    });

    describe("read operations", () => {
        beforeEach(() => {
            storage.store(mockExitBlock);
        });

        it("returns undefined for unknown hashes", () => {
            const randomHash = factory.hash();
            expect(storage.getMessageBlock(randomHash)).to.be.undefined;
        });

        it("retrieves block by hash", () => {
            const block = storage.getMessageBlock(mockBlockHash);
            expect(block).to.equal(mockExitBlock);
        });

        it("returns ordered message blocks when iterating by range", () => {
            const nextBlock = {
                ...mockExitBlock,
                previousBlockHash: mockBlockHash,
                blockHeight: 1n
            };
            const nextHash = storage.store(nextBlock);

            const blocks = storage.getMessageBlocksInRange({
                upperBlockHash: nextHash,
                lowerBlockHash: mockExitBlock.previousBlockHash as Hash
            });
            expect(blocks).to.have.length(2);
            expect(blocks[1]).to.deep.equal(nextBlock);
        });
    });

    describe("latest block helpers", () => {
        it("returns the most recent block", () => {
            const baseHash = storage.store(mockExitBlock);

            const newerBlock = {
                ...mockExitBlock,
                previousBlockHash: baseHash,
                blockHeight: 2n
            };
            const newerHash = storage.store(newerBlock);

            const latest = storage.headNotBehind(ethers.ZeroHash, 0);
            expect(latest).to.deep.equal({ hash: newerHash, height: 2 });
            expect(storage.getMessageBlock(latest.hash)).to.deep.equal(
                newerBlock
            );
            expect(storage.getMessageBlocks()).to.deep.equal([
                mockExitBlock,
                newerBlock
            ]);
        });
    });
});
