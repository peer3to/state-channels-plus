import * as factory from "../factory";
import { Block } from "@/models";
import { StateProofStorage } from "@/storage/StateProofStorage";
import { Hash, ForkId, BlockHeight } from "@/types/types";
import { deepCopyProxy } from "@/utils/DeepCopyProxy";
import {
    BlockConfirmationStruct,
    SignedBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { ethers } from "hardhat";
import { describe, it, beforeEach } from "mocha";

const sig = () => ethers.hexlify(ethers.randomBytes(65));

describe("StateProofStorage", () => {
    let storage: StateProofStorage;
    let mockSignedBlock: SignedBlockStruct;
    let mockBlockConfirmation: BlockConfirmationStruct;
    let mockBlock: Block;
    let mockBlockHash: Hash;
    let mockForkId: ForkId;
    let mockHeight: BlockHeight;

    beforeEach(() => {
        storage = new StateProofStorage();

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

    it("sets a zero timestamp by hash", () => {
        storage.storeBlock(mockBlock);
        storage.setOnChainTimestamp(mockBlockHash, 0);
        expect(
            storage.getBlock(mockForkId, mockHeight)?.onChainTimestamp
        ).to.equal(0);
    });

    it("sets a timestamp by hash, read through the coordinates", () => {
        storage.storeBlock(mockBlock);
        storage.setOnChainTimestamp(mockBlockHash, 17);
        expect(
            storage.getBlock(mockForkId, mockHeight)?.onChainTimestamp
        ).to.equal(17);
    });

    it("an absent timestamp target stores nothing", () => {
        storage.setOnChainTimestamp(mockBlockHash, 17);
        expect(storage.getBlock(mockBlockHash)).to.be.undefined;
    });

    it("mergeFrom preserves a defined timestamp when the incoming copy has none", () => {
        const signature = sig();
        const block = Block.fromBlockConfirmation(mockBlockConfirmation, 17);
        block.mergeFrom(
            Block.fromBlockConfirmation({
                ...mockBlockConfirmation,
                signatures: [signature]
            })
        );
        expect(block.onChainTimestamp).to.equal(17);
        expect([...block.confirmationSignatures]).to.deep.equal([signature]);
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

    describe("CREATE - storeBlock()", () => {
        it("should merge signatures with deduplication on duplicate insert", () => {
            const sharedSignature = sig();
            const uniqueSignature1 = sig();
            const uniqueSignature2 = sig();

            storage.storeBlock(
                Block.fromBlockConfirmation({
                    ...mockBlockConfirmation,
                    signatures: [sharedSignature, uniqueSignature1]
                })
            );
            storage.storeBlock(
                Block.fromBlockConfirmation({
                    ...mockBlockConfirmation,
                    signatures: [sharedSignature, uniqueSignature2]
                })
            );

            const stored = storage.getBlock(mockBlockHash);
            // 3 unique signatures (the shared one is not duplicated)
            expect(stored?.confirmationSignatures).to.deep.equal(
                new Set([sharedSignature, uniqueSignature1, uniqueSignature2])
            );
        });

        it("should overwrite on-chain timestamp on duplicate insert", () => {
            storage.storeBlock(
                Block.fromBlockConfirmation(mockBlockConfirmation, 20)
            );
            storage.storeBlock(
                Block.fromBlockConfirmation(mockBlockConfirmation, 30)
            );

            expect(storage.getBlock(mockBlockHash)?.onChainTimestamp).to.equal(
                30
            );
        });

        it("should store the block under its hash and its coordinates", () => {
            const block = Block.fromBlockConfirmation(mockBlockConfirmation);
            storage.storeBlock(block);

            expect(storage.getBlock(mockBlockHash)).to.equal(block);
            expect(storage.getBlock(mockForkId, mockHeight)).to.equal(block);
        });
    });

    describe("READ - getBlock() / getBlocks()", () => {
        beforeEach(() => {
            storage.storeBlock(
                Block.fromBlockConfirmation(mockBlockConfirmation)
            );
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

        it("getBlocks returns the retained blocks of the given hashes only", () => {
            const absent = ethers.hexlify(ethers.randomBytes(32)) as Hash;
            const blocks = storage.getBlocks([mockBlockHash, absent]);
            expect([...blocks.keys()]).to.deep.equal([mockBlockHash]);
            expect(blocks.get(mockBlockHash)?.equals(mockBlock)).to.be.true;
        });
    });

    describe("UPDATE - addSignatures()", () => {
        beforeEach(() => {
            storage.storeBlock(mockBlock);
        });

        it("should add a signature by hash, seen through the coordinates", () => {
            const newSig = sig();
            expect(storage.addSignatures(mockBlockHash, [newSig])).to.be.true;

            const block = storage.getBlock(mockForkId, mockHeight);
            expect(block?.allSignatures.has(newSig)).to.be.true;
        });

        it("should add nothing to a non-existent block", () => {
            expect(
                storage.addSignatures(
                    ethers.hexlify(ethers.randomBytes(32)) as Hash,
                    [sig()]
                )
            ).to.be.false;
        });

        it("should prevent duplicate signatures", () => {
            const newSig = sig();
            const expectedNumSignatures =
                mockBlock.confirmationSignatures.size + 1;

            expect(storage.addSignatures(mockBlockHash, [newSig])).to.be.true;
            expect(storage.addSignatures(mockBlockHash, [newSig])).to.be.false;
            expect(
                storage.getBlock(mockBlockHash)?.confirmationSignatures.size
            ).to.equal(expectedNumSignatures);
        });

        it("should allow multiple unique signatures", () => {
            const prevNumSignatures = mockBlock.confirmationSignatures.size;

            expect(storage.addSignatures(mockBlockHash, [sig(), sig(), sig()]))
                .to.be.true;
            expect(
                storage.getBlock(mockBlockHash)?.confirmationSignatures.size
            ).to.equal(prevNumSignatures + 3);
        });
    });

    describe("DELETE - deleteBlocks()", () => {
        beforeEach(() => {
            storage.storeBlock(mockBlock);
        });

        it("should delete from both lookups", () => {
            storage.deleteBlocks([mockBlockHash]);
            expect(storage.getBlock(mockBlockHash)).to.be.undefined;
            expect(storage.getBlock(mockForkId, mockHeight)).to.be.undefined;
        });

        it("should skip non-existent blocks", () => {
            storage.deleteBlocks([
                ethers.hexlify(ethers.randomBytes(32)) as Hash
            ]);
            expect(storage.getBlock(mockBlockHash)?.equals(mockBlock)).to.be
                .true;
        });
    });

    describe("PROOF - one stored representation per fork", () => {
        let next: Block;

        beforeEach(() => {
            next = factory.block({
                previousBlockHash: mockBlockHash,
                header: factory.transactionHeader({
                    forkId: mockForkId,
                    transactionCnt: mockHeight + 1
                })
            });
            storage.storeBlock(mockBlock);
            storage.storeBlock(next);
        });

        it("a fork not held has no proof, no tip and next height 0", () => {
            expect(storage.hasProof(mockForkId)).to.equal(false);
            expect(storage.getProof(mockForkId)).to.be.undefined;
            expect(storage.getLatestBlock(mockForkId)).to.be.undefined;
            expect(storage.getNextBlockHeight(mockForkId)).to.equal(0);
        });

        it("the tip is the last block of the last milestone", () => {
            storage.setProof({
                forkId: mockForkId,
                startSnapshotHash: mockBlock.stateSnapshotHash,
                milestones: [[mockBlockHash, next.hash]]
            });

            expect(storage.hasProof(mockForkId)).to.equal(true);
            expect(storage.getLatestBlock(mockForkId)).to.equal(
                storage.getBlock(next.hash)
            );
            expect(storage.getNextBlockHeight(mockForkId)).to.equal(
                mockHeight + 2
            );
        });

        it("deleteProof drops the record and keeps the blocks", () => {
            storage.setProof({
                forkId: mockForkId,
                startSnapshotHash: mockBlock.stateSnapshotHash,
                milestones: [[mockBlockHash]]
            });

            storage.deleteProof(mockForkId);
            expect(storage.hasProof(mockForkId)).to.equal(false);
            expect(storage.getBlock(mockBlockHash)?.equals(mockBlock)).to.be
                .true;
        });
    });

    describe("DeepCopyProxy - Reference Isolation", () => {
        let storageWithProxy: StateProofStorage;

        beforeEach(() => {
            // as the state-proof module keeps its store
            storageWithProxy = deepCopyProxy(new StateProofStorage());
        });

        it("altering object inside storage (adding signatures) doesn't affect original object", () => {
            const originalBlockConfirmation = factory.blockConfirmation({
                signedBlock: mockSignedBlock,
                signatures: [sig(), sig(), sig()]
            });
            const originalSignatureCount =
                originalBlockConfirmation.signatures.length;

            storageWithProxy.storeBlock(
                Block.fromBlockConfirmation(originalBlockConfirmation)
            );

            // same block, further signatures: merged in storage
            storageWithProxy.storeBlock(
                Block.fromBlockConfirmation(
                    factory.blockConfirmation({
                        signedBlock: mockSignedBlock,
                        signatures: [sig(), sig()]
                    })
                )
            );

            // The original blockConfirmation object should NOT be affected
            expect(originalBlockConfirmation.signatures).to.have.lengthOf(
                originalSignatureCount
            );

            // But the stored block should have merged signatures
            const storedBlock = storageWithProxy.getBlock(mockBlockHash);
            expect(storedBlock?.confirmationSignatures.size).to.be.greaterThan(
                originalSignatureCount
            );
        });

        it("altering object outside storage doesn't affect object inside storage", () => {
            storageWithProxy.storeBlock(
                Block.fromBlockConfirmation(
                    factory.blockConfirmation({
                        signedBlock: mockSignedBlock,
                        signatures: [sig(), sig()]
                    })
                )
            );

            const retrievedBlock1 = storageWithProxy.getBlock(mockBlockHash);
            const originalStoredSignatureCount =
                retrievedBlock1?.confirmationSignatures.size || 0;

            // Modify the retrieved object
            retrievedBlock1?.expandSignatures([sig(), sig()]);

            const retrievedBlock2 = storageWithProxy.getBlock(mockBlockHash);

            // The storage should not have been affected by our modifications
            expect(retrievedBlock2?.confirmationSignatures.size).to.equal(
                originalStoredSignatureCount
            );
            expect(retrievedBlock1).to.not.equal(retrievedBlock2);
        });
    });

    describe("CONFLICT DETECTION - storeBlock()", () => {
        it("should throw when storing a different block at the same coordinates", () => {
            storage.storeBlock(mockBlock);

            const differentBlock = factory.block({
                header: factory.transactionHeader({
                    forkId: mockForkId,
                    transactionCnt: mockHeight
                })
            });

            expect(() => storage.storeBlock(differentBlock)).to.throw(
                "conflicts with a retained block"
            );
            // the original block stays at those coordinates
            expect(storage.getBlock(mockForkId, mockHeight)?.equals(mockBlock))
                .to.be.true;
            expect(storage.getBlock(differentBlock.hash)).to.be.undefined;
        });

        it("should maintain reference equality between hash and coordinates maps", () => {
            storage.storeBlock(
                Block.fromBlockConfirmation(mockBlockConfirmation)
            );

            const blockByCoords = storage.getBlock(mockForkId, mockHeight);
            expect(blockByCoords?.equals(mockBlock)).to.be.true;

            const newSignature = sig();
            storage.addSignatures(mockBlockHash, [newSignature]);

            const blockByHash = storage.getBlock(mockBlockHash);
            expect(blockByHash?.confirmationSignatures.has(newSignature)).to.be
                .true;
            expect(blockByCoords?.confirmationSignatures.has(newSignature)).to
                .be.true;
            expect(blockByHash).to.equal(blockByCoords);
        });
    });
});
