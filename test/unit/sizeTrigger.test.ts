import {
    isSnapshotPostDue,
    isSnapshotPoster
} from "@/stateManager/snapshotUpdate/sizeTrigger";
import * as factory from "@test/factory";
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

        it("one hop far above half the upload cap -> not due: the next final point brings one hop back", function () {
            expect(
                isSnapshotPostDue(
                    { hopCount: 1, encodedHopBytes: 30_000 },
                    1_024n
                )
            ).to.equal(false);
        });

        it("no hop -> not due", function () {
            expect(
                isSnapshotPostDue({ hopCount: 0, encodedHopBytes: 0 }, 0n)
            ).to.equal(false);
        });
    });

    describe("isSnapshotPoster", function () {
        it("the participant at the final height modulo the participant count -> poster", function () {
            const participants = [
                factory.randomAddress(),
                factory.randomAddress(),
                factory.randomAddress()
            ];

            expect(isSnapshotPoster(participants, 7, participants[1])).to.equal(
                true
            );
        });

        it("another participant -> not poster", function () {
            const participants = [
                factory.randomAddress(),
                factory.randomAddress(),
                factory.randomAddress()
            ];

            expect(isSnapshotPoster(participants, 7, participants[0])).to.equal(
                false
            );
        });

        it("no participant -> nobody posts", function () {
            expect(isSnapshotPoster([], 7, factory.randomAddress())).to.equal(
                false
            );
        });
    });
});
