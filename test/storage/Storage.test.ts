import * as factory from "../factory";
import { QueueAdmissionFixture } from "../fixtures/QueueAdmissionFixture";
import { getParticipantsUnion } from "@/utils/participantUtils";
import { expect } from "chai";
import { describe, it } from "mocha";

describe("Storage participant union", () => {
    it("unions overlapping snapshots and canonicalizes addresses", () => {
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
        expect(getParticipantsUnion(previous, resulting)).to.deep.equal([
            f.wallets[0].address,
            f.wallets[1].address,
            f.wallets[2].address
        ]);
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
        expect(getParticipantsUnion(previous, resulting)).to.deep.equal([
            f.wallets[0].address,
            f.wallets[1].address
        ]);
    });

    it("accepts an absent previous snapshot", () => {
        const f = new QueueAdmissionFixture();
        const resulting = factory.stateSnapshot({
            snapshotData: {
                ...factory.snapshotData(),
                participants: [f.wallets[1].address]
            }
        });
        expect(getParticipantsUnion(undefined, resulting)).to.deep.equal([
            f.wallets[1].address
        ]);
    });

    it("accepts an absent resulting snapshot", () => {
        const f = new QueueAdmissionFixture();
        const previous = factory.stateSnapshot({
            snapshotData: {
                ...factory.snapshotData(),
                participants: [f.wallets[0].address]
            }
        });
        expect(getParticipantsUnion(previous, undefined)).to.deep.equal([
            f.wallets[0].address
        ]);
    });

    it("returns an empty union for absent or empty snapshots", () => {
        const empty = factory.stateSnapshot({
            snapshotData: { ...factory.snapshotData(), participants: [] }
        });
        expect(getParticipantsUnion(undefined, undefined)).to.deep.equal([]);
        expect(getParticipantsUnion(empty, empty)).to.deep.equal([]);
    });
});
