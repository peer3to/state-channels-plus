import { isSnapshotPostDue } from "@/stateManager/snapshotUpdate/sizeTrigger";
import { expect } from "chai";

describe("sizeTrigger", function () {
    describe("isSnapshotPostDue", function () {
        it("two hops one byte above half the upload cap -> due", function () {
            expect(
                isSnapshotPostDue({ hopCount: 2, encodedHopBytes: 513 }, 1_024n)
            ).to.equal(true);
        });

        it("two hops at exactly half the upload cap -> not due", function () {
            expect(
                isSnapshotPostDue({ hopCount: 2, encodedHopBytes: 512 }, 1_024n)
            ).to.equal(false);
        });

        it("one hop one byte above half the upload cap -> due: the hop count does not matter", function () {
            expect(
                isSnapshotPostDue({ hopCount: 1, encodedHopBytes: 513 }, 1_024n)
            ).to.equal(true);
        });

        it("one hop at exactly half the upload cap -> not due", function () {
            expect(
                isSnapshotPostDue({ hopCount: 1, encodedHopBytes: 512 }, 1_024n)
            ).to.equal(false);
        });

        it("no hop -> not due", function () {
            expect(
                isSnapshotPostDue({ hopCount: 0, encodedHopBytes: 0 }, 0n)
            ).to.equal(false);
        });
    });
});
