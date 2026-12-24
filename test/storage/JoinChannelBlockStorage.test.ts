import * as factory from "../factory";
import { MessageBlockStorage } from "@/storage/MessageBlockStorage";
import { Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { ethers } from "hardhat";
import { describe, it, beforeEach } from "mocha";
describe("MessageBlockStorage - inbound blocks", () => {
    let storage: MessageBlockStorage;
    let mockMessageBlock: MessageBlockStruct;
    let mockBlockHash: Hash;

    beforeEach(() => {
        storage = new MessageBlockStorage();
        mockMessageBlock = {
            previousBlockHash: ethers.ZeroHash,
            blockHeight: 0n,
            messages: [],
            totalBalance: {
                amount: 0n,
                data: "0x"
            },
            timestamp: 0n
        };
        mockBlockHash = ethers.keccak256(
            Codec.encode(mockMessageBlock, Type.MessageBlock)
        );
    });

    describe("store()", () => {
        it("stores block with computed hash", () => {
            const hash = storage.store(mockMessageBlock);
            expect(hash).to.equal(mockBlockHash);

            const storedBlock = storage.getMessageBlock(hash);
            expect(storedBlock).to.equal(mockMessageBlock);
        });

        it("respects provided hash override", () => {
            const customHash = factory.hash();
            const hash = storage.store(mockMessageBlock, {
                hash: customHash
            });

            expect(hash).to.equal(customHash);
            expect(storage.getMessageBlock(customHash)).to.equal(
                mockMessageBlock
            );
        });

        it("ignores metadata on duplicate store", () => {
            const hash1 = storage.store(mockMessageBlock);
            const hash2 = storage.store(mockMessageBlock);
            expect(hash1).to.equal(hash2);
        });
    });

    describe("read operations", () => {
        beforeEach(() => {
            storage.store(mockMessageBlock);
        });

        it("returns undefined for unknown hashes", () => {
            const randomHash = factory.hash();
            expect(storage.getMessageBlock(randomHash)).to.be.undefined;
        });

        it("retrieves ordered entries in range", () => {
            const secondBlock = {
                ...mockMessageBlock,
                previousBlockHash: mockBlockHash,
                blockHeight: 1n
            };
            const secondHash = storage.store(secondBlock);

            const blocks = storage.getMessageBlocksInRange({
                upperBlockHash: secondHash,
                lowerBlockHash: mockMessageBlock.previousBlockHash as Hash
            });
            expect(blocks).to.have.length(2);
            expect(blocks[0]).to.deep.equal(mockMessageBlock);
            expect(blocks[1]).to.deep.equal(secondBlock);
        });
    });

    describe("tolerant range reads", () => {
        // a chain 0..3 where block 2 was never stored, so the head sits above a
        // hole - exactly what a missed InboundMessagesProcessed log leaves
        let hash0: Hash;
        let hash1: Hash;
        let hash2: Hash;
        let hash3: Hash;
        let block1: MessageBlockStruct;
        let block2: MessageBlockStruct;
        let block3: MessageBlockStruct;

        beforeEach(() => {
            hash0 = storage.store(mockMessageBlock);
            block1 = {
                ...mockMessageBlock,
                previousBlockHash: hash0,
                blockHeight: 1n
            };
            hash1 = storage.store(block1);
            block2 = {
                ...mockMessageBlock,
                previousBlockHash: hash1,
                blockHeight: 2n
            };
            hash2 = hash(Codec.encode(block2, Type.MessageBlock));
            block3 = {
                ...mockMessageBlock,
                previousBlockHash: hash2,
                blockHeight: 3n
            };
            hash3 = storage.store(block3);
        });

        it("complete range → blocks oldest-first, no missingBlockHash", () => {
            const run = storage.tryGetMessageBlocksInRange({
                upperBlockHash: hash1,
                lowerBlockHash: mockMessageBlock.previousBlockHash as Hash
            });
            expect(run.missingBlockHash).to.be.undefined;
            expect(run.blocks).to.deep.equal([mockMessageBlock, block1]);
        });

        it("gap mid-range → blocks stop at the gap, missingBlockHash is the unheld hash", () => {
            const run = storage.tryGetMessageBlocksInRange({
                upperBlockHash: hash3,
                lowerBlockHash: mockMessageBlock.previousBlockHash as Hash
            });
            expect(run.missingBlockHash).to.equal(hash2);
            // only the part above the hole can be proven
            expect(run.blocks).to.deep.equal([block3]);
        });

        it("unheld upperBlockHash → empty blocks, missingBlockHash is it", () => {
            const run = storage.tryGetMessageBlocksInRange({
                upperBlockHash: hash2,
                lowerBlockHash: hash1
            });
            expect(run.missingBlockHash).to.equal(hash2);
            expect(run.blocks).to.deep.equal([]);
        });

        it("upperBlockHash = ZeroHash → empty run, no gap (honest pre-genesis anchor)", () => {
            const run = storage.tryGetMessageBlocksInRange({
                upperBlockHash: ethers.ZeroHash,
                lowerBlockHash: ethers.ZeroHash
            });
            expect(run.blocks).to.deep.equal([]);
            expect(run.missingBlockHash).to.be.undefined;
        });

        it("zero upper bound cannot satisfy a nonzero lower bound", () => {
            const run = storage.tryGetMessageBlocksInRange({
                upperBlockHash: ethers.ZeroHash,
                lowerBlockHash: hash1
            });
            expect(run.blocks).to.deep.equal([]);
            expect(run.missingBlockHash).to.equal(hash1);
        });

        it("a walk that reaches zero before the nonzero lower bound is incomplete", () => {
            const unrelatedLowerHash = factory.hash();
            const run = storage.tryGetMessageBlocksInRange({
                upperBlockHash: hash1,
                lowerBlockHash: unrelatedLowerHash
            });
            expect(run.blocks).to.deep.equal([mockMessageBlock, block1]);
            expect(run.missingBlockHash).to.equal(unrelatedLowerHash);
        });

        it("empty store → empty run, no gap", () => {
            const empty = new MessageBlockStorage();
            const run = empty.tryGetMessageBlocksInRange();
            expect(run.blocks).to.deep.equal([]);
            expect(run.missingBlockHash).to.be.undefined;
        });

        it("the strict read still throws the same message on that gap", () => {
            expect(() =>
                storage.getMessageBlocksInRange({
                    upperBlockHash: hash3,
                    lowerBlockHash: mockMessageBlock.previousBlockHash as Hash
                })
            ).to.throw(`Block hash ${hash2} not found in storage`);
        });
    });

    describe("tip tracking", () => {
        // a linked chain at heights 0..3, built from the zero hash
        let chain: MessageBlockStruct[];
        let chainHashes: Hash[];

        beforeEach(() => {
            chain = factory.linkedMessageBlocks(4, ethers.ZeroHash);
            chainHashes = chain.map((block) =>
                hash(Codec.encode(block, Type.MessageBlock))
            );
        });

        it("a higher block above an unheld gap moves the tip, and a read from that tip reports the missing block", () => {
            storage.store(chain[0]);
            storage.store(chain[1]);

            // block 2 never arrives, so block 3 sits above a gap
            storage.store(chain[3]);

            expect(storage.headNotBehind(ethers.ZeroHash, 0)).to.deep.equal({
                hash: chainHashes[3],
                height: 3
            });
            const run = storage.tryGetMessageBlocksInRange();
            expect(run.blocks).to.deep.equal([chain[3]]);
            expect(run.missingBlockHash).to.equal(chainHashes[2]);
        });

        it("an equal-height block replaces the tip", () => {
            storage.store(chain[0]);
            const competingBlock = factory.messageBlock({
                previousBlockHash: ethers.ZeroHash,
                blockHeight: 0n,
                // a different block at the same height
                timestamp: BigInt(chain[0].timestamp) + 1n
            });

            const competingHash = storage.store(competingBlock);

            expect(competingHash).to.not.equal(chainHashes[0]);
            expect(storage.headNotBehind(ethers.ZeroHash, 0)).to.deep.equal({
                hash: competingHash,
                height: 0
            });
        });

        it("a justPersist store of a higher block leaves the tip", () => {
            storage.store(chain[0]);

            storage.store(chain[1], { justPersist: true });

            expect(storage.getMessageBlock(chainHashes[1])).to.deep.equal(
                chain[1]
            );
            expect(storage.headNotBehind(ethers.ZeroHash, 0)).to.deep.equal({
                hash: chainHashes[0],
                height: 0
            });
        });

        it("a block whose predecessor is not held, stored into an empty store, becomes the tip", () => {
            // blocks 0 and 1 never arrive
            storage.store(chain[2]);

            expect(storage.headNotBehind(ethers.ZeroHash, 0)).to.deep.equal({
                hash: chainHashes[2],
                height: 2
            });
            const run = storage.tryGetMessageBlocksInRange();
            expect(run.blocks).to.deep.equal([chain[2]]);
            expect(run.missingBlockHash).to.equal(chainHashes[1]);
        });

        it("a later direct store of a held block keeps its first content and moves the tip", () => {
            storage.store(chain[0]);
            // held as proof material only, so the tip stays at block 0
            storage.store(chain[1], { justPersist: true });
            // a later delivery of the same hash with different content
            const laterContent = factory.messageBlock({
                previousBlockHash: chainHashes[0],
                blockHeight: 1n,
                timestamp: BigInt(chain[1].timestamp) + 1n
            });

            const storedHash = storage.store(laterContent, {
                hash: chainHashes[1]
            });

            expect(storedHash).to.equal(chainHashes[1]);
            expect(storage.getMessageBlock(chainHashes[1])).to.deep.equal(
                chain[1]
            );
            expect(storage.headNotBehind(ethers.ZeroHash, 0)).to.deep.equal({
                hash: chainHashes[1],
                height: 1
            });
        });

        describe("headNotBehind", () => {
            it("an empty store returns the snapshot head at height 0", () => {
                const snapshotHash = factory.hash();

                const head = storage.headNotBehind(snapshotHash, 0);

                expect(head).to.deep.equal({ hash: snapshotHash, height: 0 });
            });

            it("a tip below the snapshot returns the snapshot head", () => {
                storage.store(chain[0]);
                storage.store(chain[1]);

                const head = storage.headNotBehind(chainHashes[2], 2);

                expect(head).to.deep.equal({ hash: chainHashes[2], height: 2 });
            });

            it("a tip at the snapshot height with a different hash returns the tip", () => {
                storage.store(chain[0]);
                storage.store(chain[1]);
                const snapshotHash = factory.hash();

                const head = storage.headNotBehind(snapshotHash, 1);

                expect(head).to.deep.equal({ hash: chainHashes[1], height: 1 });
            });

            it("a tip above the snapshot returns the tip", () => {
                storage.store(chain[0]);
                storage.store(chain[1]);
                storage.store(chain[2]);

                const head = storage.headNotBehind(chainHashes[1], 1);

                expect(head).to.deep.equal({ hash: chainHashes[2], height: 2 });
            });
        });
    });

    describe("latest block helpers", () => {
        it("tracks the highest block height even when stored out of order", () => {
            const genesisHash = storage.store(mockMessageBlock);

            const middleBlock = {
                ...mockMessageBlock,
                previousBlockHash: genesisHash,
                blockHeight: 3n,
                timestamp: 5n
            };
            const middleHash = hash(
                Codec.encode(middleBlock, Type.MessageBlock)
            );

            const highestBlock = {
                ...mockMessageBlock,
                previousBlockHash: middleHash,
                blockHeight: 5n,
                timestamp: 10n
            };
            const highestHash = storage.store(highestBlock);

            storage.store(middleBlock);

            expect(storage.getMessageBlock(highestHash)).to.deep.equal(
                highestBlock
            );
            expect(storage.headNotBehind(ethers.ZeroHash, 0)).to.deep.equal({
                hash: highestHash,
                height: 5
            });
        });
    });
});
