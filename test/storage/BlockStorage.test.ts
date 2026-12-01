import * as factory from "../factory";
import { Block } from "@/models";
import Storage from "@/storage";
import { BlockStorage } from "@/storage/BlockStorage";
import { Hash, ForkId, BlockHeight } from "@/types/types";
import {
    BlockConfirmationStruct,
    SignedBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { ethers } from "hardhat";
import { describe, it, beforeEach } from "mocha";

const sig = () => ethers.hexlify(ethers.randomBytes(65));

describe("BlockStorage", () => {
    let storage: BlockStorage;
    let mockSignedBlock: SignedBlockStruct;
    let mockBlockConfirmation: BlockConfirmationStruct;
    let mockBlock: Block;
    let mockBlockHash: Hash;
    let mockForkId: ForkId;
    let mockHeight: BlockHeight;

    beforeEach(() => {
        storage = new BlockStorage();

        mockSignedBlock = factory.signedBlock();
        mockBlockConfirmation = factory.blockConfirmation({
            signedBlock: mockSignedBlock
        });
        mockBlock = Block.fromBlockConfirmation(mockBlockConfirmation);
        mockBlockHash = mockBlock.hash;

        const { forkId, height } = mockBlock.coordinates;
        mockForkId = forkId;
        mockHeight = height;
    });

    it("sets a zero timestamp through the hash overload", () => {
        storage.storeBlock(mockBlock);
        expect(storage.setOnChainTimestamp(mockBlockHash, 0)).to.equal(true);
        expect(
            storage.getBlock(mockForkId, mockHeight)?.onChainTimestamp
        ).to.equal(0);
    });
    it("sets a timestamp through the coordinate overload", () => {
        storage.storeBlock(mockBlock);
        expect(
            storage.setOnChainTimestamp(mockForkId, mockHeight, 17)
        ).to.equal(true);
        expect(storage.getBlock(mockBlockHash)?.onChainTimestamp).to.equal(17);
    });
    it("returns false for absent timestamp targets in both overloads", () => {
        expect(storage.setOnChainTimestamp(mockBlockHash, 17)).to.equal(false);
        expect(
            storage.setOnChainTimestamp(mockForkId, mockHeight, 17)
        ).to.equal(false);
    });
    it("updates the timestamp through explicit storage keys", () => {
        const hash = ethers.id("override-storage-key");
        const coordinates = {
            forkId: ethers.id("override-fork"),
            height: mockHeight + 1
        };
        storage.storeBlock(mockBlock, { hash, coordinates });
        expect(
            storage.setOnChainTimestamp(
                coordinates.forkId,
                coordinates.height,
                0
            )
        ).to.equal(true);
        expect(storage.getBlock(hash)?.onChainTimestamp).to.equal(0);
    });

    it("mergeFrom preserves a defined timestamp when the incoming copy has none", () => {
        const block = Block.fromBlockConfirmation(mockBlockConfirmation, 17);
        block.mergeFrom(Block.fromBlockConfirmation(mockBlockConfirmation));
        expect(block.onChainTimestamp).to.equal(17);
        expect([...block.confirmationSignatures]).to.deep.equal([
            ...new Set(mockBlockConfirmation.signatures)
        ]);
    });

    it("mergeFrom accepts a zero timestamp from the incoming copy", () => {
        const block = Block.fromBlockConfirmation(mockBlockConfirmation, 17);
        block.mergeFrom(Block.fromBlockConfirmation(mockBlockConfirmation, 0));
        expect(block.onChainTimestamp).to.equal(0);
    });

    it("duplicate storage insertion keeps time when the incoming copy has none", () => {
        storage.storeBlock(
            Block.fromBlockConfirmation(mockBlockConfirmation, 17)
        );
        storage.storeBlock(Block.fromBlockConfirmation(mockBlockConfirmation));
        expect(storage.getBlock(mockBlockHash)?.onChainTimestamp).to.equal(17);
    });

    describe("CREATE - storeBlockConfirmation()", () => {
        it("should merge signatures with deduplication on duplicate insert", () => {
            // Create shared and unique signatures
            const sharedSignature = sig();
            const uniqueSignature1 = sig();
            const uniqueSignature2 = sig();

            // First block confirmation with shared + unique signature
            const firstBlockConfirmation = {
                ...mockBlockConfirmation,
                signatures: [sharedSignature, uniqueSignature1]
            };

            const hash1 = storage.storeBlock(
                Block.fromBlockConfirmation(firstBlockConfirmation)
            );

            // Second block confirmation with same shared signature + different unique signature
            const secondBlockConfirmation = {
                ...mockBlockConfirmation,
                signatures: [sharedSignature, uniqueSignature2]
            };

            const hash2 = storage.storeBlock(
                Block.fromBlockConfirmation(secondBlockConfirmation),
                { hash: mockBlockHash }
            );

            // Should return same hash
            expect(hash1).to.equal(hash2);

            const stored = storage.getBlock(hash1!);

            // Should have 3 unique signatures (shared signature not duplicated)
            expect(stored?.confirmationSignatures.size).to.equal(3);
            expect(stored?.confirmationSignatures).to.deep.equal(
                new Set([sharedSignature, uniqueSignature1, uniqueSignature2])
            );
        });

        it("should overwrite on-chain timestamp on duplicate insert", () => {
            storage.storeBlock(
                Block.fromBlockConfirmation(mockBlockConfirmation, 20)
            );

            storage.storeBlock(
                Block.fromBlockConfirmation(mockBlockConfirmation, 30),
                { hash: mockBlockHash }
            );

            expect(storage.getBlock(mockBlockHash)?.onChainTimestamp).to.equal(
                30
            );
        });

        it("should insert block confirmation with auto-computed keys", () => {
            const block = Block.fromBlockConfirmation(mockBlockConfirmation);
            const hash = storage.storeBlock(block);

            const stored = storage.getBlock(hash!);
            expect(stored).to.equal(block);
        });

        it("should insert block confirmation with provided keys", () => {
            const block = Block.fromBlockConfirmation(mockBlockConfirmation);
            const hash = storage.storeBlock(block, {
                coordinates: { forkId: mockForkId, height: mockHeight }
            });

            const stored = storage.getBlock(hash!);
            const storedByCoords = storage.getBlock(mockForkId, mockHeight);
            expect(stored).to.equal(block);
            expect(storedByCoords).to.equal(block);
        });
    });

    describe("READ - getBlockEntry()", () => {
        beforeEach(() => {
            const block = Block.fromBlockConfirmation(mockBlockConfirmation);
            storage.storeBlock(block, {
                coordinates: { forkId: mockForkId, height: mockHeight }
            });
        });

        it("should get block by hash", () => {
            const result = storage.getBlock(mockBlockHash);
            expect(result?.equals(mockBlock)).to.be.true;
        });

        it("should get block by coordinates", () => {
            const result = storage.getBlock(mockForkId, mockHeight);
            expect(result?.equals(mockBlock)).to.be.true;
        });

        it("should return undefined for non-existent blocks", () => {
            expect(storage.getBlock(ethers.hexlify(ethers.randomBytes(32)))).to
                .be.undefined;
            expect(storage.getBlock("nonexistent", 999)).to.be.undefined;
        });

        it("should maintain consistency between lookups", () => {
            const byHash = storage.getBlock(mockBlockHash);
            const byCoords = storage.getBlock(mockForkId, mockHeight);
            expect(byHash).to.equal(byCoords); // Same object reference
        });
    });

    describe("DELETE - deleteBlock()", () => {
        beforeEach(() => {
            storage.storeBlock(mockBlock);
        });

        it("should delete by hash", () => {
            expect(storage.deleteBlock(mockBlockHash)).to.be.true;
            expect(storage.getBlock(mockBlockHash)).to.be.undefined;
            expect(storage.getBlock(mockForkId, mockHeight)).to.be.undefined;
        });

        it("should delete by coordinates", () => {
            expect(storage.deleteBlock(mockForkId, mockHeight)).to.be.true;
            expect(storage.getBlock(mockBlockHash)).to.be.undefined;
            expect(storage.getBlock(mockForkId, mockHeight)).to.be.undefined;
        });

        it("should return false when deleting non-existent blocks", () => {
            expect(storage.deleteBlock("nonexistent")).to.be.false;
            expect(storage.deleteBlock("nonexistent", 999)).to.be.false;
        });
    });

    describe("DeepCopyProxy - Reference Isolation", () => {
        let storageWithProxy: Storage;

        beforeEach(() => {
            storageWithProxy = new Storage();
        });

        it("altering object inside storage (adding signatures) doesn't affect original object", () => {
            // Create a blockConfirmation with initial signatures
            const originalBlockConfirmation = factory.blockConfirmation({
                signedBlock: mockSignedBlock,
                signatures: [sig(), sig(), sig()]
            });
            const originalSignatureCount =
                originalBlockConfirmation.signatures.length;

            // Store the first blockConfirmation
            const hash1 = storageWithProxy.blocks.storeBlock(
                Block.fromBlockConfirmation(originalBlockConfirmation)
            );

            // Create another blockConfirmation with additional signatures (same hash)
            const secondBlockConfirmation = factory.blockConfirmation({
                signedBlock: mockSignedBlock,
                signatures: [sig(), sig()]
            });

            // Store the second blockConfirmation - this should merge signatures in storage
            const hash2 = storageWithProxy.blocks.storeBlock(
                Block.fromBlockConfirmation(secondBlockConfirmation),
                { hash: hash1 }
            );

            expect(hash1).to.equal(hash2);

            // The original blockConfirmation object should NOT be affected
            expect(originalBlockConfirmation.signatures).to.have.lengthOf(
                originalSignatureCount
            );

            // But the stored blockConfirmation should have merged signatures
            const storedBlock = storageWithProxy.blocks.getBlock(mockBlockHash);
            expect(storedBlock?.confirmationSignatures.size).to.be.greaterThan(
                originalSignatureCount
            );
        });

        it("altering object outside storage doesn't affect object inside storage", () => {
            // Store a blockConfirmation
            const originalBlockConfirmation = factory.blockConfirmation({
                signedBlock: mockSignedBlock,
                signatures: [sig(), sig()]
            });

            storageWithProxy.blocks.storeBlock(
                Block.fromBlockConfirmation(originalBlockConfirmation),
                { hash: mockBlockHash }
            );

            // Read the blockConfirmation from storage
            const retrievedBlock1 =
                storageWithProxy.blocks.getBlock(mockBlockHash);
            const originalStoredSignatureCount =
                retrievedBlock1?.confirmationSignatures.size || 0;

            // Modify the retrieved object
            retrievedBlock1?.expandSignatures([sig(), sig()]);

            // Read again from storage
            const retrievedBlock2 =
                storageWithProxy.blocks.getBlock(mockBlockHash);

            // The storage should not have been affected by our modifications
            expect(retrievedBlock2?.confirmationSignatures.size).to.equal(
                originalStoredSignatureCount
            );
            expect(retrievedBlock1).to.not.equal(retrievedBlock2);
        });
    });

    describe("Different blocks at the same coordinates", () => {
        let otherBlock: Block;

        beforeEach(() => {
            otherBlock = factory.blockAt(mockForkId, mockHeight);
            storage.storeBlock(mockBlock);
            storage.storeBlock(otherBlock);
        });

        it("the second one is found by its hash, the first one keeps the coordinates", () => {
            expect(storage.getBlock(otherBlock.hash)).to.equal(otherBlock);
            expect(storage.getBlock(mockForkId, mockHeight)).to.equal(
                mockBlock
            );
        });

        it("the second one is deleted -> the first one is still found by its hash and at the coordinates", () => {
            expect(storage.deleteBlock(otherBlock.hash)).to.equal(true);

            expect(storage.getBlock(otherBlock.hash)).to.equal(undefined);
            expect(storage.getBlock(mockBlockHash)).to.equal(mockBlock);
            expect(storage.getBlock(mockForkId, mockHeight)).to.equal(
                mockBlock
            );
        });
    });

    describe("Same block stored again", () => {
        describe("Different blocks with same hash but different coordinates", () => {
            it("should return hash when storing block with same hash but different coordinates", () => {
                // Store first block
                storage.storeBlock(
                    Block.fromBlockConfirmation(mockBlockConfirmation)
                );

                // Create block with same hash but different coordinates
                const differentCoordinates = {
                    forkId: "different",
                    height: 999
                };
                const result = storage.storeBlock(
                    Block.fromBlockConfirmation(mockBlockConfirmation),
                    {
                        coordinates: differentCoordinates
                    }
                );

                expect(result).to.equal(mockBlockHash);
            });
        });

        describe("Reference equality", () => {
            it("should maintain reference equality between hash and coordinates maps", () => {
                // Store a block
                const hash = storage.storeBlock(
                    Block.fromBlockConfirmation(mockBlockConfirmation)
                );

                // Get the block by coordinates
                const blockByCoords = storage.getBlock(mockForkId, mockHeight);
                expect(blockByCoords?.equals(mockBlock)).to.be.true;

                // Change the block by coordinates (add signature)
                const newSignature = sig();
                storage
                    .getBlock(mockForkId, mockHeight)!
                    .expandSignatures([newSignature]);

                // Get that block by hash
                const blockByHash = storage.getBlock(hash!);

                // Assert that the changes are also applied on the by-hash block
                expect(blockByHash?.confirmationSignatures.has(newSignature)).to
                    .be.true;
                expect(blockByCoords?.confirmationSignatures.has(newSignature))
                    .to.be.true;

                // Verify they are the same object reference
                expect(blockByHash).to.equal(blockByCoords);
            });
        });
    });
});
