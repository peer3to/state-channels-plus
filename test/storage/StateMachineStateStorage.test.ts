import { StateMachineStateStorage } from "@/storage/StateMachineStateStorage";
import { Hash, Bytes } from "@/types/types";
import { expect } from "chai";
import { ethers } from "hardhat";
import { describe, it, beforeEach } from "mocha";

describe("StateMachineStateStorage", () => {
    let storage: StateMachineStateStorage;
    let mockEncodedState: Bytes;
    let mockStateHash: Hash;

    beforeEach(() => {
        storage = new StateMachineStateStorage();
        mockEncodedState = ethers.hexlify(ethers.randomBytes(64));
        mockStateHash = ethers.keccak256(mockEncodedState);
    });

    describe("Basic operations", () => {
        it("should store state under its hash for its owner", () => {
            const hash = storage.retain(
                "fork-a",
                mockStateHash,
                mockEncodedState
            );
            expect(hash).to.equal(mockStateHash);

            const stored = storage.getStateMachineState(hash);
            expect(stored).to.equal(mockEncodedState);
        });

        it("should refuse a state that does not hash to the given hash", () => {
            const customHash = ethers.hexlify(ethers.randomBytes(32));
            expect(() =>
                storage.retain("fork-a", customHash, mockEncodedState)
            ).to.throw(`state does not hash to ${customHash}`);
            expect(storage.getStateMachineState(customHash)).to.be.undefined;
        });

        it("should get state by hash", () => {
            storage.retain("fork-a", mockStateHash, mockEncodedState);
            const result = storage.getStateMachineState(mockStateHash);
            expect(result).to.equal(mockEncodedState);
        });

        it("should return undefined for non-existent hash", () => {
            const nonExistentHash = ethers.hexlify(ethers.randomBytes(32));
            expect(storage.getStateMachineState(nonExistentHash)).to.be
                .undefined;
        });
    });

    describe("owners", () => {
        it("a state two owners retain stays when one releases it", () => {
            storage.retain("fork-a", mockStateHash, mockEncodedState);
            storage.retain("fork-b", mockStateHash, mockEncodedState);

            storage.release("fork-a", mockStateHash);
            expect(storage.getStateMachineState(mockStateHash)).to.equal(
                mockEncodedState
            );
        });

        it("the state goes with its last owner", () => {
            storage.retain("fork-a", mockStateHash, mockEncodedState);
            storage.retain("fork-b", mockStateHash, mockEncodedState);

            storage.release("fork-a", mockStateHash);
            storage.release("fork-b", mockStateHash);
            expect(storage.getStateMachineState(mockStateHash)).to.be.undefined;
        });

        it("releasing an owner that does not hold the state keeps it", () => {
            storage.retain("fork-a", mockStateHash, mockEncodedState);

            storage.release("fork-b", mockStateHash);
            expect(storage.getStateMachineState(mockStateHash)).to.equal(
                mockEncodedState
            );
        });
    });
});
