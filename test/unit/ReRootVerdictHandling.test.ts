import { ReRootVerdict } from "@/stateProof/types";
import { Status } from "@/types";
import {
    postAnchorWithReRootVerdict,
    releaseHeldReRootVerdict,
    stageForkChangeDuringSpectatorReRoot,
    stageRemovalBeforeReRoot,
    stageRemovalDuringReRoot,
    stageSpectatorReductionDuringOtherForkReRoot
} from "@test/fixtures/ReRootVerdictStaging";
import { runtimeIsClosed } from "@test/fixtures/RuntimeRootObservation";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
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

    it("a conflict at a spectator → it aborts the channel: its status drops from SYNCED to OPENED and its runtime closes", async function () {
        const h = TestSession.getHarness();
        const spectator = await h.scenario.syncSpectator();

        const outcome = await postAnchorWithReRootVerdict(
            h,
            spectator.index,
            ReRootVerdict.Conflict,
            "abort"
        );

        expect(outcome.isAborted).to.equal(true);
        await waitFor(
            () => runtimeIsClosed(spectator.p2pInstance),
            h.event.protocolEventTimeoutMs()
        );
        expect(
            (spectator.eventSpies.onStatusChanged?.getCalls() ?? [])
                .map((call) => call.args)
                .at(-1)
        ).to.deep.equal([Status.SYNCED, Status.OPENED]);
    });

    it("a conflict at a spectator for a snapshot of another fork than the one it followed when the snapshot arrived, after it reduced to that fork during the re-root → no abort: it stays SYNCED on the reduced fork", async function () {
        const h = TestSession.getHarness();
        const { forkId, spectatorIndex, held } =
            await stageSpectatorReductionDuringOtherForkReRoot(h);
        // the snapshot arrived before the reduction, and the spectator now
        // follows the snapshot's fork: only the fork at the anchor tells
        // them apart
        expect(held.forkIdAtAnchor).to.equal(forkId);
        expect(held.anchorForkId).to.not.equal(forkId);
        expect(held.statusAtAnchor).to.equal(Status.SYNCED);
        expect(
            await h
                .control(h.getPeer(spectatorIndex))
                .query.getForkId()
                .request()
        ).to.equal(held.anchorForkId);

        const outcome = await releaseHeldReRootVerdict(h, spectatorIndex);

        expect(outcome).to.deep.equal({
            isAborted: false,
            status: Status.SYNCED
        });
    });

    it("a conflict at a spectator for a snapshot of its own fork, after the spectator moved to the next fork during the re-root → no abort: it stays SYNCED on the next fork", async function () {
        const h = TestSession.getHarness();
        const { forkId, spectatorIndex, held } =
            await stageForkChangeDuringSpectatorReRoot(h);
        expect(held.forkIdAtAnchor).to.equal(forkId);
        expect(held.anchorForkId).to.equal(forkId);
        expect(held.statusAtAnchor).to.equal(Status.SYNCED);
        expect(
            await h
                .control(h.getPeer(spectatorIndex))
                .query.getForkId()
                .request()
        ).to.not.equal(forkId);

        const outcome = await releaseHeldReRootVerdict(h, spectatorIndex);

        expect(outcome).to.deep.equal({
            isAborted: false,
            status: Status.SYNCED
        });
    });

    it("a conflict for the snapshot that removes a leaving participant, which turned SYNCED during the re-root → handled as the participant it was when the snapshot arrived: its removal ends the handling, no abort", async function () {
        const h = TestSession.getHarness();
        const { leaverIndex, held } = await stageRemovalDuringReRoot(h);
        // a participant when the snapshot arrived, on that snapshot's fork:
        // as a spectator it would abort
        expect(held.statusAtAnchor).to.equal(Status.PARTICIPATING);
        expect(held.anchorForkId).to.equal(held.forkIdAtAnchor);
        expect(
            await h.control(h.getPeer(leaverIndex)).query.getStatus().request()
        ).to.equal(Status.SYNCED);

        const outcome = await releaseHeldReRootVerdict(h, leaverIndex);

        expect(outcome).to.deep.equal({
            isAborted: false,
            status: Status.SYNCED
        });
    });

    it("a conflict for the snapshot that removes a leaving participant, which turned SYNCED after the snapshot arrived and before its re-root → handled as the participant it was when the snapshot arrived: its removal ends the handling, no abort", async function () {
        const h = TestSession.getHarness();
        const { leaverIndex, held } = await stageRemovalBeforeReRoot(h);
        // a participant when the snapshot arrived, already SYNCED when its
        // re-root started, on that snapshot's fork: as a spectator it would
        // abort
        expect(held.statusAtAnchor).to.equal(Status.PARTICIPATING);
        expect(held.statusAtReRoot).to.equal(Status.SYNCED);
        expect(held.anchorForkId).to.equal(held.forkIdAtAnchor);

        const outcome = await releaseHeldReRootVerdict(h, leaverIndex);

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
