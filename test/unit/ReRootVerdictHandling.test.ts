import { ReRootVerdict } from "@/stateProof/types";
import { Status } from "@/types";
import { postAnchorWithReRootVerdict } from "@test/fixtures/ReRootVerdictStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// What a node does with the verdict of the re-root to a new chain anchor.
// The re-root runs as usual; its reported verdict is set by the harness.
// A behind verdict starts a sync: see the SpectateSyncProofStart tests.
describe("Unit: EventHandler re-root verdict handling", function () {
    it("a conflict at a participant → its fatal error aborts the runtime, never as an unhandled rejection", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 3);

        const outcome = await postAnchorWithReRootVerdict(
            h,
            2,
            ReRootVerdict.Conflict,
            "abort"
        );

        expect(outcome.isAborted).to.equal(true);
    });

    it("a conflict at a spectator → it warns only: no abort, still SYNCED", async function () {
        const h = TestSession.getHarness();
        const spectator = await h.scenario.syncSpectator();

        const outcome = await postAnchorWithReRootVerdict(
            h,
            spectator.index,
            ReRootVerdict.Conflict,
            "reRooted"
        );

        expect(outcome).to.deep.equal({
            isAborted: false,
            status: Status.SYNCED
        });
    });

    it("an undecided re-root at a participant → no action: no abort, still a participant", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 3);
        const statusBefore = await h
            .control(h.getPeer(2))
            .query.getStatus()
            .request();

        const outcome = await postAnchorWithReRootVerdict(
            h,
            2,
            ReRootVerdict.Undecided,
            "reRooted"
        );

        expect(outcome).to.deep.equal({
            isAborted: false,
            status: statusBefore
        });
    });
});
