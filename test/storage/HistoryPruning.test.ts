import { blockAt } from "../factory";
import Clock from "@/Clock";
import Storage from "@/storage";
import {
    heldBlockHeights,
    heldSnapshotHeights,
    heldStateHeights,
    storeForkHistory,
    storeNeverPrunedItems
} from "@test/fixtures/PruningStaging";
import { expect } from "chai";
import { ethers } from "hardhat";
import { before, describe, it } from "mocha";

describe("History pruning stores", () => {
    describe("BlockStorage", () => {
        it("getStateSnapshotHashes → the snapshot hashes of the fork's blocks, also of a second block at taken coordinates, not of another fork's", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 2);
            storeForkHistory(storage, 2);
            const other = blockAt(history.forkId, 1);
            storage.blocks.storeBlock(other);

            const hashes = storage.blocks.getStateSnapshotHashes(
                history.forkId
            );

            expect(hashes).to.have.members([
                history.snapshots[0].hash,
                history.snapshots[1].hash,
                other.stateSnapshotHash
            ]);
        });

        it("deleteFork → every block of the fork is gone, also a second one at taken coordinates, and another fork's blocks stay", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 3);
            const other = storeForkHistory(storage, 2);
            const conflicting = blockAt(history.forkId, 1);
            storage.blocks.storeBlock(conflicting);

            const deleted = storage.blocks.deleteFork(history.forkId);

            expect(deleted).to.have.members([
                ...history.snapshots.map((snapshot) => snapshot.hash),
                conflicting.stateSnapshotHash
            ]);
            expect(heldBlockHeights(storage, history.forkId, 3)).to.deep.equal(
                []
            );
            expect(storage.blocks.getBlock(conflicting.hash)).to.equal(
                undefined
            );
            expect(heldBlockHeights(storage, other.forkId, 2)).to.deep.equal([
                0, 1
            ]);
        });
    });

    describe("StateSnapshotStorage deletes", () => {
        it("deleteSnapshotsExcept the genesis, 2 and 3 → the fork's snapshots 0 and 1 are gone and their state hashes returned; the kept ones and another fork's snapshots stay", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 4);
            const other = storeForkHistory(storage, 2);

            const stateHashes = storage.stateSnapshots.deleteSnapshotsExcept(
                history.forkId,
                new Set([
                    history.genesis.hash,
                    history.snapshots[2].hash,
                    history.snapshots[3].hash
                ])
            );

            expect(stateHashes).to.have.members([
                history.stateHashes[0],
                history.stateHashes[1]
            ]);
            expect(heldSnapshotHeights(storage, history)).to.deep.equal([2, 3]);
            expect(
                storage.stateSnapshots.getStateSnapshotByHash(
                    history.genesis.hash
                )?.hash
            ).to.equal(history.genesis.hash);
            expect(heldSnapshotHeights(storage, other)).to.deep.equal([0, 1]);
        });

        it("deleteFork → every snapshot of the fork, its genesis too, is gone and their state hashes returned; another fork's snapshots stay", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 2);
            const other = storeForkHistory(storage, 2);

            const stateHashes = storage.stateSnapshots.deleteFork(
                history.forkId
            );

            expect(stateHashes).to.have.members([
                history.genesisStateHash,
                ...history.stateHashes
            ]);
            expect(heldSnapshotHeights(storage, history)).to.deep.equal([]);
            expect(
                storage.stateSnapshots.getGenesisSnapshotByForkId(
                    history.forkId
                )
            ).to.equal(undefined);
            expect(
                storage.stateSnapshots.getStateSnapshotByHash(
                    history.genesis.hash
                )
            ).to.equal(undefined);
            expect(heldSnapshotHeights(storage, other)).to.deep.equal([0, 1]);
        });

        it("getReferencedStateHashes with excluded snapshots → the state hashes of every other held snapshot, the genesis included", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 3);

            const referenced = storage.stateSnapshots.getReferencedStateHashes(
                new Set([history.snapshots[1].hash])
            );

            expect([...referenced]).to.have.members([
                history.genesisStateHash,
                history.stateHashes[0],
                history.stateHashes[2]
            ]);
        });
    });

    describe("StateMachineStateStorage deletes", () => {
        it("deleteStateMachineState → true and the state is gone; a second delete is false; other states stay", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 2);
            const [deletedHash, keptHash] = history.stateHashes;

            const first =
                storage.stateMachineStates.deleteStateMachineState(deletedHash);
            const second =
                storage.stateMachineStates.deleteStateMachineState(deletedHash);

            expect(first).to.equal(true);
            expect(second).to.equal(false);
            expect(
                storage.stateMachineStates.getStateMachineState(deletedHash)
            ).to.equal(undefined);
            expect(
                storage.stateMachineStates.getStateMachineState(keptHash)
            ).to.not.equal(undefined);
        });
    });

    describe("Storage.prunePoints", () => {
        it("points 1 (no state) and 3, 4 (with state) kept of points 0..4 → snapshots 0 and 2 and states 0..2 are gone, the fork genesis stays without its state, another fork stays", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 5);
            const other = storeForkHistory(storage, 2);
            storage.blocks.deleteFork(history.forkId);

            const pruned = storage.prunePoints(
                history.forkId,
                new Set([history.snapshots[3].hash, history.snapshots[4].hash]),
                new Set([history.snapshots[1].hash, history.snapshots[3].hash])
            );

            expect(pruned).to.deep.equal({ snapshotCount: 2, stateCount: 4 });
            expect(heldSnapshotHeights(storage, history)).to.deep.equal([
                1, 3, 4
            ]);
            expect(heldStateHeights(storage, history)).to.deep.equal([3, 4]);
            expect(
                storage.stateSnapshots.getGenesisSnapshotByForkId(
                    history.forkId
                )?.hash
            ).to.equal(history.genesis.hash);
            expect(
                storage.getGenesisStateMachineState(history.forkId)
            ).to.equal(undefined);
            expect(heldSnapshotHeights(storage, other)).to.deep.equal([0, 1]);
            expect(heldStateHeights(storage, other)).to.deep.equal([0, 1]);
        });

        it("the block of a dispute proof an audit replayed at point 1 → its snapshot and state stay, the others are gone", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 3);
            storage.blocks.deleteBlock(history.forkId, 0);
            storage.blocks.deleteBlock(history.forkId, 2);

            storage.prunePoints(history.forkId, new Set(), new Set());

            expect(heldSnapshotHeights(storage, history)).to.deep.equal([1]);
            expect(heldStateHeights(storage, history)).to.deep.equal([1]);
        });

        it("a deleted point whose state is also a kept point's → that state stays, the genesis state is gone", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 4, {
                sharedStateHeights: [2, 3]
            });
            storage.blocks.deleteFork(history.forkId);

            const pruned = storage.prunePoints(
                history.forkId,
                new Set([history.snapshots[3].hash]),
                new Set()
            );

            expect(pruned).to.deep.equal({ snapshotCount: 3, stateCount: 3 });
            expect(heldStateHeights(storage, history)).to.deep.equal([2, 3]);
        });

        it("a deleted point whose state is also the fork genesis state, the genesis kept with its state → the genesis state stays", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 3, {
                genesisStateHeights: [0]
            });
            storage.blocks.deleteFork(history.forkId);

            const pruned = storage.prunePoints(
                history.forkId,
                new Set([history.genesis.hash, history.snapshots[2].hash]),
                new Set()
            );

            expect(pruned).to.deep.equal({ snapshotCount: 2, stateCount: 1 });
            expect(
                storage.getGenesisStateMachineState(history.forkId)
            ).to.not.equal(undefined);
        });

        it("every point and the genesis kept with their states → nothing is deleted", () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 3);
            storage.blocks.deleteFork(history.forkId);

            const pruned = storage.prunePoints(
                history.forkId,
                new Set([
                    history.genesis.hash,
                    ...history.snapshots.map((snapshot) => snapshot.hash)
                ]),
                new Set()
            );

            expect(pruned).to.deep.equal({ snapshotCount: 0, stateCount: 0 });
            expect(heldStateHeights(storage, history)).to.deep.equal([0, 1, 2]);
        });
    });

    describe("Storage.pruneFork", () => {
        it("a left fork → its blocks, snapshots (the genesis too), and states are gone; a state the next fork's genesis also holds stays, and the next fork is untouched", () => {
            const storage = new Storage();
            const left = storeForkHistory(storage, 3);
            const reducedState =
                storage.stateMachineStates.getStateMachineState(
                    left.stateHashes[2]
                )!;
            const next = storeForkHistory(storage, 2, {
                genesisState: reducedState
            });

            const pruned = storage.pruneFork(left.forkId);

            expect(pruned).to.deep.equal({ snapshotCount: 4, stateCount: 3 });
            expect(heldBlockHeights(storage, left.forkId, 3)).to.deep.equal([]);
            expect(heldSnapshotHeights(storage, left)).to.deep.equal([]);
            expect(
                storage.stateSnapshots.getGenesisSnapshotByForkId(left.forkId)
            ).to.equal(undefined);
            expect(heldStateHeights(storage, left)).to.deep.equal([2]);
            expect(heldBlockHeights(storage, next.forkId, 2)).to.deep.equal([
                0, 1
            ]);
            expect(heldStateHeights(storage, next)).to.deep.equal([0, 1]);
            expect(storage.getGenesisStateMachineState(next.forkId)).to.equal(
                reducedState
            );
        });
    });
    describe("never pruned", function () {
        // a queue entry records its arrival time
        before(async () => {
            await Clock.init(ethers.provider);
        });

        it("prunePoints → the message blocks, the queue entry, the block calldata, the fraud proof, the proof evidence and the stored proof all stay", async () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 5);
            const read = await storeNeverPrunedItems(storage, history);
            storage.blocks.deleteFork(history.forkId);
            const before = read();
            expect(Object.values(before)).to.not.include(undefined);

            const pruned = storage.prunePoints(
                history.forkId,
                new Set(),
                new Set()
            );

            expect(pruned.snapshotCount, "the prune ran").to.equal(5);
            expect(read()).to.deep.equal(before);
        });

        it("pruneFork → the message blocks, the queue entry, the block calldata, the fraud proof, the proof evidence and the stored proof all stay", async () => {
            const storage = new Storage();
            const history = storeForkHistory(storage, 5);
            const read = await storeNeverPrunedItems(storage, history);
            const before = read();
            expect(Object.values(before)).to.not.include(undefined);

            const pruned = storage.pruneFork(history.forkId);

            expect(pruned.snapshotCount, "the prune ran").to.equal(6);
            expect(read()).to.deep.equal(before);
        });
    });
});
