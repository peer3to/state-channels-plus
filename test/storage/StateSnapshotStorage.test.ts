import { stateSnapshot as stateSnapshotFactory } from "../factory";
import StateSnapshot from "@/models/StateSnapshot";
import { StateSnapshotStorage } from "@/storage/StateSnapshotStorage";
import { expect } from "chai";
import { ethers } from "hardhat";
import { describe, it, beforeEach } from "mocha";

describe("StateSnapshotStorage", () => {
    let storage: StateSnapshotStorage;
    let stateSnapshot: StateSnapshot;
    let genesisStateSnapshot: StateSnapshot;

    beforeEach(() => {
        storage = new StateSnapshotStorage();

        stateSnapshot = stateSnapshotFactory();

        // Create genesis state snapshot (forkId === snapshotDataHash)
        const genesisSnapshot = stateSnapshotFactory();
        const genesisSnapshotStruct = genesisSnapshot.toStruct();
        genesisSnapshotStruct.forkId = genesisSnapshot.snapshotDataHash;
        genesisSnapshotStruct.blockHeight = 0n;
        genesisStateSnapshot = StateSnapshot.from(genesisSnapshotStruct);
    });

    describe("CREATE - storeStateSnapshot()", () => {
        describe("Auto-computed hash", () => {
            it("should store snapshot with computed hash", () => {
                const hash = storage.storeStateSnapshot(stateSnapshot);
                expect(hash).to.equal(stateSnapshot.hash);

                const stored = storage.getStateSnapshotByHash(hash);
                expect(stored?.toStruct()).to.deep.equal(
                    stateSnapshot.toStruct()
                );
            });

            it("should store genesis snapshot and auto-add to genesis mapping", () => {
                const hash = storage.storeStateSnapshot(genesisStateSnapshot);
                expect(hash).to.equal(genesisStateSnapshot.hash);

                // Should be stored in regular snapshot storage
                const stored = storage.getStateSnapshotByHash(hash);
                expect(stored?.toStruct()).to.deep.equal(
                    genesisStateSnapshot.toStruct()
                );

                // Should be  added to genesis mapping
                const genesisStored = storage.getGenesisSnapshotByForkId(
                    genesisStateSnapshot.forkID
                );
                expect(genesisStored?.toStruct()).to.deep.equal(
                    genesisStateSnapshot.toStruct()
                );
            });
        });
    });

    describe("READ operations", () => {
        beforeEach(() => {
            storage.storeStateSnapshot(stateSnapshot);
            storage.storeStateSnapshot(genesisStateSnapshot);
        });

        it("should get snapshot by hash", () => {
            const result = storage.getStateSnapshotByHash(stateSnapshot.hash);
            expect(result?.toStruct()).to.deep.equal(stateSnapshot.toStruct());
        });

        it("should return undefined for non-existent snapshot hash", () => {
            const nonExistentHash = ethers.hexlify(ethers.randomBytes(32));
            expect(storage.getStateSnapshotByHash(nonExistentHash)).to.be
                .undefined;
        });

        it("should get genesis snapshot by forkId", () => {
            const result = storage.getGenesisSnapshotByForkId(
                genesisStateSnapshot.forkID
            );
            expect(result?.toStruct()).to.deep.equal(
                genesisStateSnapshot.toStruct()
            );
        });

        it("should return undefined for non-existent genesis forkId", () => {
            const nonExistentForkId = ethers.hexlify(ethers.randomBytes(32));
            expect(storage.getGenesisSnapshotByForkId(nonExistentForkId)).to.be
                .undefined;
        });
    });

    describe("DELETE operations", () => {
        beforeEach(() => {
            storage.storeStateSnapshot(stateSnapshot);
            storage.storeStateSnapshot(genesisStateSnapshot);
        });

        it("deleteStateSnapshot removes a non-genesis snapshot", () => {
            storage.deleteStateSnapshot(stateSnapshot.hash);
            expect(storage.getStateSnapshotByHash(stateSnapshot.hash)).to.be
                .undefined;
        });

        it("deleteStateSnapshot keeps a fork's genesis", () => {
            storage.deleteStateSnapshot(genesisStateSnapshot.hash);
            expect(storage.getStateSnapshotByHash(genesisStateSnapshot.hash)).to
                .not.be.undefined;
            expect(
                storage.getGenesisSnapshotByForkId(genesisStateSnapshot.forkID)
            ).to.not.be.undefined;
        });

        it("deleteGenesis removes the genesis snapshot and its fork mapping", () => {
            storage.deleteGenesis(genesisStateSnapshot.forkID);
            expect(storage.getStateSnapshotByHash(genesisStateSnapshot.hash)).to
                .be.undefined;
            expect(
                storage.getGenesisSnapshotByForkId(genesisStateSnapshot.forkID)
            ).to.be.undefined;
        });

        it("deleting an unknown snapshot or genesis is a no-op", () => {
            storage.deleteStateSnapshot(ethers.hexlify(ethers.randomBytes(32)));
            storage.deleteGenesis(ethers.hexlify(ethers.randomBytes(32)));
            expect(storage.getStateSnapshotByHash(stateSnapshot.hash)).to.not.be
                .undefined;
        });
    });

    describe("Genesis snapshot logic", () => {
        it("should identify genesis snapshot correctly", () => {
            expect(genesisStateSnapshot.isGenesis).to.be.true;
            expect(stateSnapshot.isGenesis).to.be.false;
        });

        it("should not non-genesis snapshots in genesis mapping", () => {
            // Store non-genesis snapshot
            storage.storeStateSnapshot(stateSnapshot);

            // Should not be in genesis mapping
            const genesisStored = storage.getGenesisSnapshotByForkId(
                stateSnapshot.forkID
            );
            expect(genesisStored).to.be.undefined;
        });
    });
});
