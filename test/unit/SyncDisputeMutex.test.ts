import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Codec, Type } from "@/utils";
import {
    committedSnapshotHash,
    latestHeight
} from "@test/fixtures/MilestoneSyncStaging";
import { openSelfRemovalDispute } from "@test/fixtures/PinnedSyncStaging";
import {
    deliverLiveBlock,
    detachedSyncOutcome,
    latestHeightAsBlockWork,
    parkSyncReplayAfter,
    stageParticipantBehindUnfinalizedTail,
    stampOfSentTransaction,
    startDetachedSync
} from "@test/fixtures/SyncDisputeMutexStaging";
import { stageSpectatorBehindUnfinalizedTail } from "@test/fixtures/SyncReplayBaseStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// A sync dry-runs its tail on a detached proof and holds no lock across its
// blocks: live work and the dispute game run between them on the canonical
// view, which the sync changes only in its one merge.
describe("Unit: sync dry run between live work and the dispute game", function () {
    it("a live block, an external read and an application transaction's stamp run between two blocks of a sync's dry run on the canonical view, which holds none of the replayed blocks; the sync then merges to the tip", async function () {
        const h = TestSession.getHarness();
        const { forkId, spectator, responder, tip } =
            await stageSpectatorBehindUnfinalizedTail(h, {
                finalBlocksWhileCutOff: 0
            });
        const base = await latestHeight(h, spectator, forkId);
        // premise - the replay carries two blocks: base + 1 and the tip
        expect(tip).to.equal(base + 2);
        const parked = await parkSyncReplayAfter(h, spectator, 1);
        try {
            await startDetachedSync(h, spectator, responder, forkId, tip);
            await parked.waitUntilParked();
            // the replayed block is only in the detached proof
            expect(
                await latestHeightAsBlockWork(h, spectator, forkId)
            ).to.equal(base);
            expect(await latestHeight(h, spectator, forkId)).to.equal(base);
            expect(
                await stampOfSentTransaction(h, spectator),
                "stamped between the sync's blocks"
            ).to.deep.equal([{ forkId, transactionCnt: base + 1 }]);

            await deliverLiveBlock(h, spectator, responder, forkId, base + 1);
            expect(
                await latestHeightAsBlockWork(h, spectator, forkId)
            ).to.equal(base + 1);
            expect(await parked.replayedBlocks()).to.equal(1);
        } finally {
            await parked.release();
        }
        expect(
            await detachedSyncOutcome(h, spectator, responder)
        ).to.deep.equal({
            verdict: SyncVerdict.Verified,
            error: null,
            rejections: [],
            blacklisted: false,
            latestHeight: tip
        });
    });

    it("a dispute that lands during a spectator's sync and that only the dry run's next block finds → the spectator aborts, nothing of the proof reaches its view, and the responder gets no verdict", async function () {
        const h = TestSession.getHarness();
        const { forkId, spectator, responder, tip } =
            await stageSpectatorBehindUnfinalizedTail(h, {
                finalBlocksWhileCutOff: 0
            });
        const base = await latestHeight(h, spectator, forkId);
        expect(tip).to.equal(base + 2);
        // no dispute event and no calldata post of the disputed fork reaches
        // the spectator before the dry run's second block
        await h.rpcStub.holdDisputeCommittedEvents(spectator.index, {
            passFirst: false
        });
        await h
            .control(spectator)
            .stub.stubHoldCalldataPostedEvents()
            .request();
        // the aborting spectator keeps its control reachable until it is read
        const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
            spectator.index
        );
        try {
            const parked = await parkSyncReplayAfter(h, spectator, 1);
            try {
                await startDetachedSync(h, spectator, responder, forkId, tip);
                await parked.waitUntilParked();
                await openSelfRemovalDispute(h);
                expect(
                    spectator.eventSpies.onAbort?.called ?? false,
                    "premise - the spectator does not know the dispute yet"
                ).to.equal(false);
            } finally {
                await parked.release();
            }
            expect(
                await detachedSyncOutcome(h, spectator, responder)
            ).to.deep.equal({
                verdict: SyncVerdict.Aborted,
                error: null,
                rejections: [],
                blacklisted: false,
                latestHeight: base
            });
            await h.event.waitForPeers("onAbort", [spectator.index], 1);
            expect(
                await parked.replayedBlocks(),
                "the second block reached the pipeline's dispute check"
            ).to.equal(2);
        } finally {
            await releaseDisposal();
        }
    });

    it("a dispute event during a spectator's sync aborts the spectator between two blocks of the dry run, which starts no later block; nothing of the proof reaches its view and the responder gets no verdict", async function () {
        const h = TestSession.getHarness();
        const { forkId, spectator, responder, tip } =
            await stageSpectatorBehindUnfinalizedTail(h, {
                finalBlocksWhileCutOff: 0
            });
        const base = await latestHeight(h, spectator, forkId);
        expect(tip).to.equal(base + 2);
        const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
            spectator.index
        );
        try {
            const parked = await parkSyncReplayAfter(h, spectator, 1);
            try {
                await startDetachedSync(h, spectator, responder, forkId, tip);
                await parked.waitUntilParked();
                await openSelfRemovalDispute(h);
                // the dispute's event does not wait for the sync
                await h.event.waitForPeers("onAbort", [spectator.index], 1);
            } finally {
                await parked.release();
            }
            expect(
                await detachedSyncOutcome(h, spectator, responder)
            ).to.deep.equal({
                verdict: SyncVerdict.Aborted,
                error: null,
                rejections: [],
                blacklisted: false,
                latestHeight: base
            });
            expect(
                await parked.replayedBlocks(),
                "no later block entered the pipeline"
            ).to.equal(1);
        } finally {
            await releaseDisposal();
        }
    });

    it("a participant disputes while its sync's dry run is in flight → the dispute does not wait for the sync and is built from the canonical view without the replayed block; the sync then takes nothing into the frozen proof and gives the responder no verdict", async function () {
        const h = TestSession.getHarness();
        const { forkId, requester, responder, head } =
            await stageParticipantBehindUnfinalizedTail(h);
        const uploads = await h.rpcStub.recordDisputeSubmissions(
            requester.index
        );
        const parked = await parkSyncReplayAfter(h, requester, 1);
        try {
            await startDetachedSync(h, requester, responder, forkId, head + 1);
            await parked.waitUntilParked();
            expect(
                await h
                    .control(requester)
                    .dispute.startSelfRemovalDispute(forkId)
                    .request()
            ).to.equal(true);
            const [upload] = await uploads.submissions();
            expect(
                Codec.decode(upload.encodedDispute, Type.Dispute).input
                    .latestStateSnapshotHash,
                "the dispute's latest state is the canonical head"
            ).to.equal(await committedSnapshotHash(h, requester, forkId, head));
        } finally {
            await parked.release();
        }
        expect(
            await detachedSyncOutcome(h, requester, responder)
        ).to.deep.equal({
            verdict: SyncVerdict.Abstained,
            error: null,
            rejections: [],
            blacklisted: false,
            latestHeight: head
        });
        await uploads.restore();
    });
});
