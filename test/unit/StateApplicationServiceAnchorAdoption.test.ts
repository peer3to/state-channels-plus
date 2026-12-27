import StateSnapshot from "@/models/StateSnapshot";
import { AnchorAdoption } from "@/stateManager/snapshotUpdate/StateApplicationService";
import { Status } from "@/types";
import type { Bytes } from "@/types/types";
import {
    aboveWithoutParticipant,
    adoptAnchorOnHost,
    assertExitBehindAnchorCompletes,
    stageSyncedSpectator
} from "@test/fixtures/AnchorAdoptionStaging";
import {
    stageInboundBlockedExit,
    stageLeaveAwaitingTurn
} from "@test/fixtures/BotConnectionFixesStaging";
import { deliverSnapshotEvent } from "@test/fixtures/ChainAheadStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { stageObservedPendingJoin } from "@test/fixtures/PendingJoinEligibilityStaging";
import { stageFinalBlocks } from "@test/fixtures/ProofOwnerStaging";
import { runtimeIsClosed } from "@test/fixtures/RuntimeRootObservation";
import {
    readProofState,
    readRetainedPoint,
    readTipEntry,
    stageLaggingParticipant,
    withLaterTimestamp
} from "@test/fixtures/StateProofModuleStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

// The status rule for an on-chain anchor the proof cannot follow: a
// participant fails fatally, a pending participant fails fatally when the
// chain holds its JOIN, and a spectator aborts at once, also on an anchor
// ahead of its tip. One exception: a participant whose
// exit a held block processed completes its leave on an anchor
// ahead of its tip that drops it.
describe("Unit: StateApplicationService anchor adoption", function () {
    it("a participant that cannot follow a conflicting on-chain anchor fails fatally and keeps its proof", async function () {
        const h = TestSession.getHarness();
        const { forkId, latestHeight } = await stageFinalBlocks(h, {
            postAnchor: false,
            finalBlocks: 0
        });
        const tip = await readRetainedPoint(h, 0, forkId, latestHeight);
        const before = await readProofState(h, 0, forkId);

        const result = await adoptAnchorOnHost(
            h,
            0,
            withLaterTimestamp(tip.encodedSnapshot)
        );

        expect(result.adoption).to.equal(null);
        expect(result.thrown).to.match(
            /is conflict for a participant or pending participant/
        );
        expect(await readProofState(h, 0, forkId)).to.deep.equal(before);
    });

    it("a participant behind a live on-chain anchor fails fatally and keeps its proof", async function () {
        const h = TestSession.getHarness();
        const { forkId, laggingIndex, sourceIndex } =
            await stageLaggingParticipant(h);
        const ahead = await readTipEntry(h, sourceIndex);
        const before = await readProofState(h, laggingIndex, forkId);

        const result = await adoptAnchorOnHost(
            h,
            laggingIndex,
            ahead.encodedSnapshot
        );

        expect(result.adoption).to.equal(null);
        expect(result.thrown).to.match(
            /is ahead for a participant or pending participant/
        );
        expect(await readProofState(h, laggingIndex, forkId)).to.deep.equal(
            before
        );
    });

    it("a pending participant whose JOIN the chain holds fails fatally on a conflicting anchor", async function () {
        const h = TestSession.getHarness();
        const joiner = await stageObservedPendingJoin(h, 2, async () => {
            await suppressTimeoutChecks(
                h,
                h.peers.map((peer) => peer.index)
            );
        });
        const forkId = h.activeForkId!;
        expect(await h.control(joiner).query.getStatus().request()).to.equal(
            Status.PENDING_PARTICIPANT
        );
        const latestHeight = Number(
            await h.control(joiner).query.getLatestBlockHeight(forkId).request()
        );
        const tip = await readRetainedPoint(
            h,
            joiner.index,
            forkId,
            latestHeight
        );
        const before = await readProofState(h, joiner.index, forkId);

        const result = await adoptAnchorOnHost(
            h,
            joiner.index,
            withLaterTimestamp(tip.encodedSnapshot)
        );

        expect(result.adoption).to.equal(null);
        expect(result.thrown).to.match(
            /is conflict for a participant or pending participant/
        );
        expect(await readProofState(h, joiner.index, forkId)).to.deep.equal(
            before
        );
    });

    it("a spectator aborts on an anchor that conflicts with its retained history", async function () {
        const h = TestSession.getHarness();
        const { spectatorIndex } = await stageSyncedSpectator(h, {
            isCutOff: false
        });
        const forkId = h.activeForkId!;
        const latestHeight = Number(
            await h
                .control(h.getPeer(spectatorIndex))
                .query.getLatestBlockHeight(forkId)
                .request()
        );
        const tip = await readRetainedPoint(
            h,
            spectatorIndex,
            forkId,
            latestHeight
        );

        // the reply can race the runtime's close after the abort
        const result = await adoptAnchorOnHost(
            h,
            spectatorIndex,
            withLaterTimestamp(tip.encodedSnapshot)
        ).catch((error: unknown) => ({
            adoption: null,
            thrown: String(error)
        }));

        await waitFor(
            () => runtimeIsClosed(h.getPeer(spectatorIndex).p2pInstance),
            h.event.protocolEventTimeoutMs()
        );
        expect(result.thrown ?? "", "not a fatal failure").to.not.match(
            /StateApplication - the on-chain anchor/
        );
        if (result.thrown === null)
            expect(result.adoption).to.equal(AnchorAdoption.Aborted);
    });

    it("a spectator aborts on an anchor ahead of the history its sync supplied", async function () {
        const h = TestSession.getHarness();
        const { spectatorIndex } = await stageSyncedSpectator(h, {
            isCutOff: true
        });
        const ahead = await readTipEntry(h, 0);

        // the reply can race the runtime's close after the abort
        const result = await adoptAnchorOnHost(
            h,
            spectatorIndex,
            ahead.encodedSnapshot
        ).catch((error: unknown) => ({
            adoption: null,
            thrown: String(error)
        }));

        await waitFor(
            () => runtimeIsClosed(h.getPeer(spectatorIndex).p2pInstance),
            h.event.protocolEventTimeoutMs()
        );
        expect(result.thrown ?? "", "not a fatal failure").to.not.match(
            /StateApplication - the on-chain anchor/
        );
        if (result.thrown === null)
            expect(result.adoption).to.equal(AnchorAdoption.Aborted);
    });

    it("a leaver holding its exit block adopts an anchor ahead of its tip that drops it with no fatal failure, keeps its proof, and its leave completes", async function () {
        await assertExitBehindAnchorCompletes(
            TestSession.getHarness(),
            "requested"
        );
    });

    it("a former participant whose leave completed on an anchor ahead of its tip gets the event of that same snapshot → it is an ordinary spectator behind the chain: it aborts, not fatal", async function () {
        const h = TestSession.getHarness();
        const { index } = await assertExitBehindAnchorCompletes(h, "requested");
        const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(index);
        try {
            const outcome = await deliverSnapshotEvent(
                h,
                index,
                String((await h.query.getOnChainStateSnapshot()).encode())
            );
            expect(outcome).to.include({ thrown: null, isAborted: true });
            expect(h.event.getEventCallCount(index, "onLeftChannel")).to.equal(
                1
            );
        } finally {
            await releaseDisposal();
        }
        await TestSession.settleDetached();
    });

    // the exit block establishes the exit, no leave request needed
    it("a leaver whose application wrote its exit on its own turn without leaveChannel() adopts an anchor ahead of its tip that drops it with no fatal failure, and its leave completes", async function () {
        await assertExitBehindAnchorCompletes(
            TestSession.getHarness(),
            "application"
        );
    });

    // the tail-limit self-removal counts as wanting to exit
    it("a leaver whose exit followed the tail-limit force exit adopts an anchor ahead of its tip that drops it with no fatal failure, and its leave completes", async function () {
        await assertExitBehindAnchorCompletes(
            TestSession.getHarness(),
            "forced"
        );
    });

    it("a participant whose requested leave has no exit block yet fails fatally on an anchor ahead of its tip that drops it", async function () {
        const h = TestSession.getHarness();
        const { leaver } = await stageLeaveAwaitingTurn(h);
        const forkId = h.activeForkId!;
        expect(
            await h.control(leaver).query.getLeaveChannelState().request(),
            "the leave awaits its turn"
        ).to.include({ isLeaveRequested: true, isExitBlockCommitted: false });
        const tip = await readTipEntry(h, leaver.index);
        const before = await readProofState(h, leaver.index, forkId);

        const result = await adoptAnchorOnHost(
            h,
            leaver.index,
            aboveWithoutParticipant(tip.encodedSnapshot, leaver.address)
        );

        expect(result.adoption).to.equal(null);
        expect(result.thrown).to.match(
            /is ahead for a participant or pending participant/
        );
        expect(await readProofState(h, leaver.index, forkId)).to.deep.equal(
            before
        );
    });

    it("a leaver holding its exit block fails fatally on a conflicting anchor that drops it", async function () {
        const h = TestSession.getHarness();
        const { leaver } = await stageInboundBlockedExit(h, {
            holdWatchdog: true
        });
        const forkId = h.activeForkId!;
        expect(
            await h.control(leaver).query.getLeaveChannelState().request(),
            "the exit block is held"
        ).to.include({ isLeaveRequested: true, isExitBlockCommitted: true });
        const tip = await readTipEntry(h, leaver.index);
        expect(
            StateSnapshot.decode(tip.encodedSnapshot as Bytes).snapshotData
                .participants,
            "the tip drops the leaver"
        ).to.not.include(leaver.address);
        const before = await readProofState(h, leaver.index, forkId);

        const result = await adoptAnchorOnHost(
            h,
            leaver.index,
            withLaterTimestamp(tip.encodedSnapshot)
        );

        expect(result.adoption).to.equal(null);
        expect(result.thrown).to.match(
            /is conflict for a participant or pending participant/
        );
        expect(await readProofState(h, leaver.index, forkId)).to.deep.equal(
            before
        );
    });
});
