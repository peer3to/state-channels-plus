import { DisputeFraudProofType } from "@/types/sol-enums";
import { Codec, Type } from "@/utils";
import {
    commitmentOf,
    committedDisputeLogs,
    lastMilestoneFirstBlock,
    latestProofBlock,
    storedStateHashAt
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { stageMissingParticipantSignature } from "@test/fixtures/LateSignatureStaging";
import {
    latestHeight,
    syncFromResponder
} from "@test/fixtures/MilestoneSyncStaging";
import {
    postJoinerBypassDispute,
    readDisputeKill,
    stageSeatedJoinerHistory
} from "@test/fixtures/OmittedInboundJoinerStaging";
import {
    forkEvidenceCount,
    heldHistoryAt,
    holdsForkGenesis,
    peerBlockHeights,
    postAnchorsPastMirroredClear,
    PRUNING_ON,
    stagePrunedChannelPastAnchor,
    stagePrunedRequesterBehindTail
} from "@test/fixtures/PruningStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

// the peer that prunes nothing: the hashes `heldHistoryAt` checks
const REFERENCE = 0;

/**
 * History pruning on (`PRUNE_HISTORY`): each peer deletes the history below
 * the chain anchor and the history its proven final hop skips. The stored
 * proof still serves synchronization, a dispute audit still judges honest
 * and side-chain disputes, and the reduction still finds its data.
 */
describe("E2E: history pruning", function () {
    it("past several final points and a chain anchor advance, every participant keeps only the anchor block below its final point, and a new spectator syncs from the pruned peers and follows the channel", async function () {
        const h = TestSession.getHarness();
        const { forkId, anchor } = await stagePrunedChannelPastAnchor(h, {
            peerCount: 3,
            blocksBefore: 3,
            blocksAfter: 3
        });
        for (const peer of h.peers) {
            const stored = (await storedProofView(h, peer.index, forkId))!;
            const heights = await peerBlockHeights(h, peer.index, forkId);
            expect(stored.anchor.hash).to.equal(String(anchor.hash));
            expect(
                heights.filter((height) => height < stored.finalized.height),
                `peer ${peer.index} keeps only the anchor block below its final point`
            ).to.deep.equal([stored.anchor.height]);
        }

        const { peer: spectator } = await h.join.addSpectatorAuthoring({
            authoringPeerIndices: [0, 1, 2],
            minimumBlocks: 2,
            maximumBlocks: 18
        });
        await h.assert.sync.peersInSyncWait();

        const synced = (await storedProofView(h, spectator.index, forkId))!;
        expect(synced.isStateHeld, "the spectator's final state").to.equal(
            true
        );
        expect(synced.finalized.height).to.be.greaterThan(0);
    });

    it("past several final points and a chain anchor advance, honest peers dispute an invalid transition: no auditor stores a counter, the dispute reduces to the next fork and every honest peer follows it; once the chain adopts snapshots of that fork, every honest peer deletes the left fork's history and the channel goes on", async function () {
        const h = TestSession.getHarness();
        const { forkId: leftForkId } = await stagePrunedChannelPastAnchor(h, {
            peerCount: 4,
            blocksBefore: 3,
            blocksAfter: 2
        });
        const maliciousPeerIndex = (await h.query.getNextPeerToWrite()).index;

        const { newForkId, honestPeerIndices } =
            await h.scenario.disputeWithReduction({ maliciousPeerIndex });
        await h.assert.snapshot.localSnapshotsChangedWait({
            expectedForkId: newForkId
        });

        for (const peerIndex of honestPeerIndices) {
            const peer = h.getPeer(peerIndex);
            expect(
                await h
                    .control(peer)
                    .query.getDisputeFraudProofTypes()
                    .request(),
                `peer ${peerIndex}'s counters`
            ).to.deep.equal([]);
            expect(
                String((await h.query.getLocalStateSnapshot(peer)).forkID),
                `peer ${peerIndex} follows the reduced fork`
            ).to.equal(String(newForkId));
        }

        await postAnchorsPastMirroredClear(h, newForkId, honestPeerIndices);
        for (const peerIndex of honestPeerIndices) {
            expect(
                await holdsForkGenesis(h, peerIndex, leftForkId),
                `peer ${peerIndex}'s left fork genesis`
            ).to.equal(false);
            expect(
                await peerBlockHeights(h, peerIndex, leftForkId),
                `peer ${peerIndex}'s blocks of the left fork`
            ).to.deep.equal([]);
        }
        await h.transition.advanceState({
            count: 1,
            waitForPeers: honestPeerIndices,
            waitForFinalization: true
        });
        await h.assert.sync.peersInSyncWait({ peerIndices: honestPeerIndices });
    });

    it("pruning on, the colluders' dispute that hops from the chain anchor above seated Charlie's final point without his JOIN is still killed by Charlie's DisputeFinalPointRegression, and exactly Alice and Bob are slashed", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h, {
            configOverrides: PRUNING_ON
        });
        const charlie = h.getPeer(history.charlieIndex);
        const stored = (await storedProofView(
            h,
            charlie.index,
            history.forkId
        ))!;
        const heights = await peerBlockHeights(
            h,
            charlie.index,
            history.forkId
        );
        expect(
            heights.filter((height) => height < stored.finalized.height),
            "Charlie keeps only the anchor block below his final point"
        ).to.deep.equal([stored.anchor.height]);

        const posted = await postJoinerBypassDispute(h, history);
        expect(posted.hopBlock.height).to.be.greaterThan(
            history.charlieFinal.blockHeight
        );

        await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
            disputeFraudProofType:
                DisputeFraudProofType.DisputeFinalPointRegression,
            peerIndices: [charlie.index]
        });
        await h.event.waitForPeers("onDisputeKilled", [charlie.index], 1, {
            mode: "atLeast"
        });
        const kill = await readDisputeKill(
            h,
            h.getPeer(history.aliceIndex).address
        );
        expect(kill.killer).to.equal(charlie.address);
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeFinalPointRegression
        ]);
        await h.assert.dispute.slashedOnChainExactly([
            h.getPeer(history.aliceIndex).address,
            h.getPeer(history.bobIndex).address
        ]);
    });

    it("pruning on, an auditor whose state at the disputer's final point is pruned (its own final point and latest state are later) stores no counter for that proof, sends no kill, and its own dispute upload lands on chain", async function () {
        const h = TestSession.getHarness();
        const { forkId, writer, silenced, height } =
            await stageMissingParticipantSignature(h, {
                configOverrides: PRUNING_ON
            });
        // the silenced peer holds every signature on the writer's block, so
        // that block is its final point; the writer lacks one and stays below
        await waitFor(
            async () =>
                (await storedProofView(h, silenced.index, forkId))?.finalized
                    .height === height,
            h.event.protocolEventTimeoutMs()
        );
        const writerFinal = (await storedProofView(h, writer.index, forkId))!
            .finalized;
        expect(writerFinal.height).to.be.lessThan(height);
        const baseStateHash = await storedStateHashAt(
            h,
            writer.index,
            forkId,
            writerFinal.height
        );
        expect(
            await h
                .control(silenced)
                .query.getStateMachineState(baseStateHash)
                .request(),
            "the auditor pruned the state at the writer's final point"
        ).to.equal(null);
        // the writer goes offline; the others author a block it never sees,
        // so the auditor's latest state is above the writer's
        await h.network.blacklistAndDisconnectPeer(writer.index);
        const online = h.peers
            .map((peer) => peer.index)
            .filter((index) => index !== writer.index);
        await h.transition.advanceState({
            count: 1,
            waitForPeers: online,
            waitForFinalization: false
        });
        const writerUploads = await h.rpcStub.recordDisputeSubmissions(
            writer.index,
            { forward: true }
        );
        const auditorUploads = await h.rpcStub.recordDisputeSubmissions(
            silenced.index,
            { forward: true }
        );
        const kills = await h.rpcStub.recordDisputeFraudProofApplies(
            silenced.index
        );

        await h.control(writer).dispute.setForceExit(true).request();
        await disputeOnHost(h, writer.index, forkId);
        const opening = Codec.decode(
            (await writerUploads.submissions())[0].encodedDispute,
            Type.Dispute
        );
        // premise - omitted auditing data: no posted state stands in for the base
        expect(opening.postedAuditingData).to.equal(false);
        expect(lastMilestoneFirstBlock(opening).height).to.equal(
            writerFinal.height
        );
        // the writer's dispute, then the auditor's own upload, are committed
        await h.assert.dispute.committedWait({
            peersIndices: [silenced.index],
            expectedCount: 2
        });
        const [ownUpload] = await auditorUploads.submissions();
        expect(ownUpload, "the auditor's own upload").to.not.equal(undefined);
        const own = Codec.decode(ownUpload.encodedDispute, Type.Dispute);
        expect(
            (await committedDisputeLogs(h)).map(({ commitment }) => commitment),
            "the auditor's own dispute is committed"
        ).to.include(commitmentOf(own));

        expect(own.input.disputer, "the auditor's own dispute").to.equal(
            silenced.address
        );
        expect(lastMilestoneFirstBlock(own).height).to.equal(height);
        expect(latestProofBlock(own).height).to.equal(height + 1);
        expect(
            await h
                .control(silenced)
                .query.hasDisputeConfirmation(commitmentOf(opening))
                .request(),
            "the writer's dispute is stored as audited"
        ).to.equal(true);
        expect(
            await h
                .control(silenced)
                .query.getDisputeFraudProofTypes()
                .request()
        ).to.deep.equal([]);
        expect(await kills.applies()).to.deep.equal([]);
    });

    it("pruning on, a participant that pruned the history its final hop skips falls behind and syncs from a peer whose proof hops over those heights → the served head is installed, nothing is a conflict, the responder is neither rejected nor blacklisted, no proof evidence is kept, and the pruned heights stay deleted", async function () {
        const h = TestSession.getHarness();
        const { forkId, requester, responder, tip } =
            await stagePrunedRequesterBehindTail(h, REFERENCE);
        const before = await heldHistoryAt(
            h,
            requester.index,
            REFERENCE,
            forkId
        );
        const headBefore = await latestHeight(h, requester, forkId);
        const prunedHeights = before
            .filter((point) => point.height < headBefore && !point.block)
            .map((point) => point.height);
        // premise - the requester pruned history and is behind the responder
        expect(prunedHeights).to.not.deep.equal([]);
        expect(headBefore).to.be.lessThan(tip);

        const sync = await syncFromResponder(
            h,
            requester,
            responder,
            forkId,
            tip
        );

        expect(sync).to.deep.equal({
            synced: true,
            rejections: [],
            blacklisted: false,
            latestHeight: tip
        });
        expect(await forkEvidenceCount(h, requester.index, forkId)).to.equal(0);
        const after = await heldHistoryAt(
            h,
            requester.index,
            REFERENCE,
            forkId
        );
        expect(
            after
                .filter((point) => prunedHeights.includes(point.height))
                .filter((point) => point.block || point.state),
            "pruned heights the sync filled back"
        ).to.deep.equal([]);
    });
});
