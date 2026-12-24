import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status } from "@/types";
import { Codec, Type } from "@/utils";
import { committedDisputeLogs } from "@test/fixtures/DisputeWindowWorkflowStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import {
    openSelfRemovalDispute,
    reduceWindowOnChain
} from "@test/fixtures/PinnedSyncStaging";
import {
    stageDisputedForkServedToSync,
    stageOlderForkServedToSync,
    stageSlashRecordedAfterKillPeriod,
    stageSlashRetainedThroughThresholdFinal,
    stageSuccessorInstalledByFreshSpectator,
    stageSuccessorInstalledBySync
} from "@test/fixtures/RetainedSlashStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import type { DisputeConfirmationStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

// Right after a reduction installs the next fork, a retained on-chain slash
// record of a current participant starts the next dispute; with no such
// record the trigger has no work. A committed participant that installs the
// successor through a sync runs the same check; a spectator never disputes.
describe("Unit: post-reduction retained-slash trigger", function () {
    it("a reduction with no retained slash record installs the next fork and its trigger starts no dispute of it", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        await h.transition.advanceState({ count: 2 });
        await h.assert.sync.peersInSyncWait();
        const forkId = h.activeForkId!;
        const remaining = [h.getPeer(0), h.getPeer(2)];
        await openSelfRemovalDispute(h);
        await waitFor(
            async () => (await h.query.killPeriod(forkId)).isExpired,
            h.event.protocolEventTimeoutMs() * 2
        );
        await reduceWindowOnChain(h, 0, forkId);
        const successor = String(await h.query.reducedForkOnChain(forkId));
        await waitFor(
            async () =>
                (
                    await Promise.all(
                        remaining.map((peer) =>
                            h.control(peer).query.getForkId().request()
                        )
                    )
                ).every((id) => id === successor),
            h.event.protocolEventTimeoutMs()
        );
        // premise - the chain holds no slash record
        expect(
            await h
                .control(remaining[0])
                .query.getOnChainSlashedParticipants()
                .request()
        ).to.deep.equal([]);

        // the install started the trigger detached; run it to its end
        for (const peer of remaining)
            await h.execOnHost(
                peer,
                async (sm, args) => {
                    await sm.eventHandler.disputeIfSlashedParticipant(
                        args.forkId
                    );
                    return true;
                },
                { forkId: successor }
            );
        expect(await h.query.killPeriod(successor)).to.include({
            windowExists: false
        });
        for (const peer of remaining)
            expect(
                await h.control(peer).query.didIDispute(successor).request()
            ).to.equal(false);
    });

    it("a slash recorded after the kill period ended keeps its participant in the reduced successor → installing the successor starts exactly one dispute of it, which counts the slash and lands on chain", async function () {
        const h = TestSession.getHarness();
        const { successor, slashedIndex } =
            await stageSlashRecordedAfterKillPeriod(h);
        const disputer = h.getPeer(0);
        const slashed = h.getPeer(slashedIndex);
        // premise - the late record did not enter this reduction
        expect(
            await h.control(disputer).query.getParticipants().request()
        ).to.include(slashed.address);
        expect(await h.query.onChainSlashedParticipants()).to.deep.equal([
            slashed.address
        ]);

        const dispute = await waitForCommittedDisputeOf(
            h,
            disputer.index,
            disputer.address
        );
        expect(dispute.input.forkId).to.equal(successor);
        expect(dispute.input.onChainSlashes).to.deep.equal([slashed.address]);
        // the retained record is its reason: no timeout is claimed
        expect(dispute.input.timeout.participant).to.equal(ZeroAddress);
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, successor)
        ).to.have.length(1);
    });

    it("a slash recorded after a threshold-final upload keeps its participant in the successor → the final uploader installs the successor through the threshold-final completion and at once starts exactly one dispute of it, admitted inside the cooldown a non-final upload would have started, which counts the slash and lands on chain", async function () {
        const h = TestSession.getHarness();
        const { successor, slashedIndex, finalUploadTimestamp } =
            await stageSlashRetainedThroughThresholdFinal(h);
        const uploader = h.getPeer(0);
        const slashed = h.getPeer(slashedIndex);
        // premise - the late record did not enter the final dispute's output,
        // which removed the double signer slashed with it
        expect(
            await h.control(uploader).query.getParticipants().request()
        ).to.include(slashed.address);
        expect(await h.query.onChainSlashedParticipants()).to.deep.equal([
            h.getPeer(3).address,
            slashed.address
        ]);

        await waitFor(
            async () =>
                (
                    await h.channelManager.getWindowCommitments(
                        h.channelId,
                        successor
                    )
                ).length === 1,
            h.event.protocolEventTimeoutMs()
        );
        const [log] = (await committedDisputeLogs(h)).filter(
            (committed) => committed.forkId === successor
        );
        expect(log.disputer).to.equal(uploader.address);
        const dispute = await waitForCommittedDisputeOf(
            h,
            1,
            uploader.address,
            successor
        );
        expect(dispute.input.onChainSlashes).to.deep.equal([slashed.address]);
        // the retained record is its reason: no timeout is claimed
        expect(dispute.input.timeout.participant).to.equal(ZeroAddress);
        // the final upload started no cooldown: the follow-up lands inside
        // the one a non-final upload would have started
        const followUpTimestamp = (await h.provider.getBlock(log.blockNumber))!
            .timestamp;
        const evidenceTime = await h.execOnHost(
            uploader,
            (sm) => sm.timeConfig.evidenceTime
        );
        expect(followUpTimestamp - finalUploadTimestamp).to.be.lessThan(
            evidenceTime
        );
        expect(
            await h.control(uploader).query.didIDispute(successor).request()
        ).to.equal(true);
    });

    it("a slash recorded after the kill period ended keeps its participant in the successor → a participant that installs the successor through a sync starts exactly one dispute of it, which counts the slash and lands on chain", async function () {
        const h = TestSession.getHarness();
        const { successor, slashedIndex, syncerIndex, syncResult } =
            await stageSuccessorInstalledBySync(h);
        const syncer = h.getPeer(syncerIndex);
        const slashed = h.getPeer(slashedIndex);
        expect(syncResult.verdict).to.equal(SyncVerdict.Verified);
        expect(await h.control(syncer).query.getForkId().request()).to.equal(
            successor
        );
        // premise - the late record did not enter this reduction
        expect(
            await h.control(syncer).query.getParticipants().request()
        ).to.include(slashed.address);

        await waitFor(
            async () =>
                (
                    await h.channelManager.getWindowCommitments(
                        h.channelId,
                        successor
                    )
                ).length === 1,
            h.event.protocolEventTimeoutMs()
        );
        const observer = h.getPeer(0);
        await waitFor(
            async () =>
                observer.eventSpies
                    .onDisputeCommitted!.getCalls()
                    .some(
                        (call) =>
                            Codec.decode(
                                (call.args[1] as DisputeConfirmationStruct)
                                    .signedDispute.encodedDispute,
                                Type.Dispute
                            ).input.forkId === successor
                    ),
            h.event.protocolEventTimeoutMs()
        );
        const [dispute] = observer.eventSpies
            .onDisputeCommitted!.getCalls()
            .map((call) =>
                Codec.decode(
                    (call.args[1] as DisputeConfirmationStruct).signedDispute
                        .encodedDispute,
                    Type.Dispute
                )
            )
            .filter((committed) => committed.input.forkId === successor);
        expect(dispute.input.disputer).to.equal(syncer.address);
        expect(dispute.input.onChainSlashes).to.deep.equal([slashed.address]);
        // the retained record is its reason: no timeout is claimed
        expect(dispute.input.timeout.participant).to.equal(ZeroAddress);
        expect(
            (
                await h
                    .control(syncer)
                    .stub.getRecordedRetainedSlashChecks()
                    .request()
            ).map((check) => check.forkId)
        ).to.deep.equal([successor]);
    });

    it("a participant served a fork the chain already disputes while a retained slash record of one of its participants remains → the sync gives no verdict and installs nothing: no retained-slash check, no dispute", async function () {
        const h = TestSession.getHarness();
        const { forkId, successor, syncerIndex, synced } =
            await stageDisputedForkServedToSync(h);
        const control = h.control(h.getPeer(syncerIndex));
        expect(await h.query.killPeriod(successor)).to.include({
            windowExists: true
        });
        expect(synced).to.deep.include({
            synced: false,
            rejections: [],
            blacklisted: false
        });
        expect(await control.query.getForkId().request()).to.equal(forkId);
        expect(
            await control.stub.getRecordedRetainedSlashChecks().request()
        ).to.deep.equal([]);
        expect(await control.query.didIDispute(successor).request()).to.equal(
            false
        );
        expect(
            (await committedDisputeLogs(h))
                .filter((log) => log.forkId === successor)
                .map((log) => log.disputer)
        ).to.deep.equal([h.getPeer(0).address]);
    });

    it("a participant syncs the older fork after the chain reduced it to a successor that keeps a slashed participant → no retained-slash check, and nobody disputes the successor", async function () {
        const h = TestSession.getHarness();
        const { forkId, successor, slashedIndex, syncerIndex, synced } =
            await stageOlderForkServedToSync(h);
        const { query, stub } = h.control(h.getPeer(syncerIndex));
        // premise - the retained record names a participant of the successor
        expect(
            await h.control(h.getPeer(0)).query.getParticipants().request()
        ).to.include(h.getPeer(slashedIndex).address);
        expect(await h.query.onChainSlashedParticipants()).to.deep.equal([
            h.getPeer(slashedIndex).address
        ]);

        expect(synced.synced).to.equal(false);
        expect(await query.getForkId().request()).to.equal(forkId);
        expect(
            await stub.getRecordedRetainedSlashChecks().request()
        ).to.deep.equal([]);
        expect(await query.didIDispute(successor).request()).to.equal(false);
        expect(await h.query.killPeriod(successor)).to.include({
            windowExists: false
        });
    });

    it("a spectator that installs the successor through a sync while a retained slash record applies disputes nothing", async function () {
        const h = TestSession.getHarness();
        const { successor, slashedIndex, syncerIndex } =
            await stageSuccessorInstalledByFreshSpectator(h);
        const spectator = h.getPeer(syncerIndex);
        expect(await h.control(spectator).query.getForkId().request()).to.equal(
            successor
        );
        expect(await h.control(spectator).query.getStatus().request()).to.equal(
            Status.SYNCED
        );
        // premise - the record applies to a participant of the successor
        expect(
            await h.control(spectator).query.getParticipants().request()
        ).to.include(h.getPeer(slashedIndex).address);
        expect(await h.query.onChainSlashedParticipants()).to.deep.equal([
            h.getPeer(slashedIndex).address
        ]);

        // the install's check ends at the spectator's role
        const checks = () =>
            h
                .control(spectator)
                .stub.getRecordedRetainedSlashChecks()
                .request();
        await waitFor(
            async () => (await checks()).every((check) => check.isSettled),
            h.event.protocolEventTimeoutMs()
        );
        expect(await checks()).to.deep.equal([
            { forkId: successor, isSettled: true }
        ]);
        expect(
            await h.control(spectator).query.didIDispute(successor).request()
        ).to.equal(false);
        expect(await h.query.killPeriod(successor)).to.include({
            windowExists: false
        });
    });
});
