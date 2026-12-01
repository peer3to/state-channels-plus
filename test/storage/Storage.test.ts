import * as factory from "../factory";
import { QueueAdmissionFixture } from "../fixtures/QueueAdmissionFixture";
import Storage from "@/storage";
import { expect } from "chai";
import { describe, it } from "mocha";

describe("Storage participant union", () => {
    it("unions overlapping snapshots and canonicalizes addresses without storing a result", () => {
        const f = new QueueAdmissionFixture();
        const previous = factory.stateSnapshot({
            snapshotData: {
                ...factory.snapshotData(),
                participants: [
                    f.wallets[0].address,
                    f.wallets[1].address.toLowerCase()
                ]
            }
        });
        const resulting = factory.stateSnapshot({
            snapshotData: {
                ...factory.snapshotData(),
                participants: [f.wallets[1].address, f.wallets[2].address]
            }
        });
        const storage = new Storage();
        expect(
            storage.getParticipantsUnionFromSnapshots(previous, resulting)
        ).to.deep.equal([
            f.wallets[0].address,
            f.wallets[1].address,
            f.wallets[2].address
        ]);
        expect(
            storage.stateSnapshots.getStateSnapshotByHash(resulting.hash)
        ).to.equal(undefined);
    });

    it("preserves both sides of disjoint membership changes", () => {
        const f = new QueueAdmissionFixture();
        const previous = factory.stateSnapshot({
            snapshotData: {
                ...factory.snapshotData(),
                participants: [f.wallets[0].address]
            }
        });
        const resulting = factory.stateSnapshot({
            snapshotData: {
                ...factory.snapshotData(),
                participants: [f.wallets[1].address]
            }
        });
        expect(
            new Storage().getParticipantsUnionFromSnapshots(previous, resulting)
        ).to.deep.equal([f.wallets[0].address, f.wallets[1].address]);
    });

    it("accepts an absent previous snapshot", () => {
        const f = new QueueAdmissionFixture();
        const resulting = factory.stateSnapshot({
            snapshotData: {
                ...factory.snapshotData(),
                participants: [f.wallets[1].address]
            }
        });
        expect(
            new Storage().getParticipantsUnionFromSnapshots(
                undefined,
                resulting
            )
        ).to.deep.equal([f.wallets[1].address]);
    });

    it("accepts an absent resulting snapshot", () => {
        const f = new QueueAdmissionFixture();
        const previous = factory.stateSnapshot({
            snapshotData: {
                ...factory.snapshotData(),
                participants: [f.wallets[0].address]
            }
        });
        expect(
            new Storage().getParticipantsUnionFromSnapshots(previous, undefined)
        ).to.deep.equal([f.wallets[0].address]);
    });

    it("returns an empty union for absent or empty snapshots", () => {
        const storage = new Storage();
        const empty = factory.stateSnapshot({
            snapshotData: { ...factory.snapshotData(), participants: [] }
        });
        expect(
            storage.getParticipantsUnionFromSnapshots(undefined, undefined)
        ).to.deep.equal([]);
        expect(
            storage.getParticipantsUnionFromSnapshots(empty, empty)
        ).to.deep.equal([]);
    });
});

describe("Storage snapshots", () => {
    it("modifying retrieved snapshot doesn't affect stored snapshot", () => {
        const { stateSnapshots } = new Storage();
        const snapshot = factory.stateSnapshot({
            snapshotData: factory.snapshotData()
        });
        stateSnapshots.storeStateSnapshot(snapshot);

        const read = stateSnapshots.getStateSnapshotByHash(snapshot.hash)!;
        read.snapshotData.latestInboundMessageBlockHash = factory.hash();

        expect(
            stateSnapshots.getStateSnapshotByHash(snapshot.hash)!.toStruct()
        ).to.deep.equal(snapshot.toStruct());
    });
});
