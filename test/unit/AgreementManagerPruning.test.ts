import { Block, StateSnapshot } from "@/models";
import { Codec, Type } from "@/utils";
import {
    snapshotAt,
    stageLaggingParticipantBehindTail
} from "@test/fixtures/DisputeAuditStaging";
import { storedStateHashAt } from "@test/fixtures/DisputeWindowWorkflowStaging";
import { stageMissingParticipantSignature } from "@test/fixtures/LateSignatureStaging";
import { syncFromResponder } from "@test/fixtures/MilestoneSyncStaging";
import { keepFinalPointThrough } from "@test/fixtures/ProofOwnerStaging";
import {
    forgetTailPoints,
    heldHistory,
    heldStatesAsExecuted,
    holdsForkGenesis,
    holdsForkGenesisState,
    holdsSnapshot,
    mirrorsDispute,
    peerBlockHeights,
    postAnchorPastLeftFork,
    rebuildTailPoints,
    stagePrunedChannel,
    stagePrunedChannelPastAnchor,
    stagePrunedSpectatorBehindFinalPoint,
    waitForMirroredDispute
} from "@test/fixtures/PruningStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import {
    ownStateProof,
    reRootStoredProofAt,
    storedProofView
} from "@test/fixtures/StoredProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

const PRUNED = 0;

describe("Unit: AgreementManager history pruning", function () {
    it("final points advance over several blocks → the blocks, snapshots and states below the final point are gone; the final-point block with its snapshot and state, the tail blocks and snapshots, the head state and the fork genesis snapshot stay; no other tail state stays; the genesis state stays while the genesis is the anchor", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, { blockCount: 5 });
        const stored = (await storedProofView(h, PRUNED, forkId))!;
        // premise - no snapshot posted: rooted at the fork genesis, with at
        // least two blocks below the final point
        expect(stored.finalized.height).to.be.greaterThan(1);

        const held = await heldHistory(h, PRUNED, forkId);

        const finalHeight = stored.finalized.height;
        const headHeight = held.at(-1)!.height;
        for (const point of held) {
            const isKept = point.height >= finalHeight;
            expect(point, `height ${point.height}`).to.deep.equal({
                height: point.height,
                block: isKept,
                snapshot: isKept,
                state:
                    point.height === finalHeight || point.height === headHeight
            });
        }
        expect(stored.isStateHeld, "the stored final state").to.equal(true);
        expect(await holdsForkGenesis(h, PRUNED, forkId)).to.equal(true);
        expect(await holdsForkGenesisState(h, PRUNED, forkId)).to.equal(true);
    });

    it("the final point stalls while a participant drops every block and the others author an unfinalized tail → a live peer holds the state only at its final point and its head; every tail block and snapshot stays", async function () {
        const h = TestSession.getHarness();
        const { forkId, live } = await stageLaggingParticipantBehindTail(h);
        const livePeer = live[0]!;
        const stored = (await storedProofView(h, livePeer, forkId))!;

        const held = await heldHistory(h, livePeer, forkId);

        const finalHeight = stored.finalized.height;
        const headHeight = held.at(-1)!.height;
        // premise - a tail block lies between the stalled final point and the head
        expect(headHeight - finalHeight).to.be.greaterThan(1);
        for (const point of held) {
            if (point.height < finalHeight) continue;
            expect(point, `height ${point.height}`).to.deep.equal({
                height: point.height,
                block: true,
                snapshot: true,
                state:
                    point.height === finalHeight || point.height === headHeight
            });
        }
    });

    it("a snapshot update moves the chain anchor → below it the blocks, snapshots and states are gone; the anchor block with its snapshot and state and the fork genesis snapshot stay; the genesis state is gone", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, { blockCount: 3 });
        h.event.resetEventSpies();
        const posted = await h.transition.postSnapshot();
        expect(posted, "the posted snapshot").to.not.equal(undefined);
        await h.event.waitForEventCounts(
            "onStateSnapshotUpdated",
            [{ peerId: PRUNED, expectedCount: 1 }],
            h.event.protocolEventTimeoutMs(),
            { mode: "atLeast" }
        );
        const stored = (await storedProofView(h, PRUNED, forkId))!;
        expect(stored.anchor.hash, "re-rooted at the posted snapshot").to.equal(
            String(posted!.hash)
        );
        const anchorHeight = stored.anchor.height;
        expect(anchorHeight).to.be.greaterThan(0);

        const held = await heldHistory(h, PRUNED, forkId);

        for (const point of held.filter(({ height }) => height < anchorHeight))
            expect(point, `height ${point.height}`).to.deep.equal({
                height: point.height,
                block: false,
                snapshot: false,
                state: false
            });
        expect(held[anchorHeight]).to.deep.equal({
            height: anchorHeight,
            block: true,
            snapshot: true,
            state: true
        });
        expect(await holdsForkGenesis(h, PRUNED, forkId)).to.equal(true);
        expect(await holdsForkGenesisState(h, PRUNED, forkId)).to.equal(false);
    });

    it("the snapshots and states of an unfinalized tail are lost → the rebuild replays them from the final state: each snapshot and the head state are held again as they were, and the head does not move", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 5);
        await h.assert.sync.peersInSyncWait();
        await keepFinalPointThrough(h, PRUNED, 1);
        const forkId = h.activeForkId!;
        const before = (await storedProofView(h, PRUNED, forkId))!;
        const points = (
            await h
                .control(h.getPeer(PRUNED))
                .query.getExecutedPoints(forkId)
                .request()
        ).filter(({ height }) => height > before.finalized.height);
        expect(points.map(({ height }) => height)).to.deep.equal([2, 3, 4]);
        const lost = await heldHistory(h, PRUNED, forkId);

        await forgetTailPoints(h, PRUNED, points);
        const whileLost = await heldHistory(h, PRUNED, forkId);
        const isRebuilt = await rebuildTailPoints(h, PRUNED);

        expect(
            whileLost
                .filter(({ height }) => height > before.finalized.height)
                .map(({ snapshot, state }) => snapshot || state),
            "premise: the tail's points are gone"
        ).to.deep.equal([false, false, false]);
        expect(isRebuilt).to.equal(true);
        expect(await heldHistory(h, PRUNED, forkId)).to.deep.equal(lost);
        expect(
            await heldStatesAsExecuted(h, PRUNED, [points.at(-1)!])
        ).to.deep.equal([{ height: 4, isSameState: true }]);
        expect(await storedProofView(h, PRUNED, forkId)).to.deep.equal(before);
    });

    it("a sync install ahead of the own head → the installed final point, its hop and the blocks above it are held without a gap, and nothing below", async function () {
        const h = TestSession.getHarness();
        const { forkId, requester, responder, tip } =
            await stagePrunedSpectatorBehindFinalPoint(h);
        const before = (await storedProofView(h, requester.index, forkId))!;

        await syncFromResponder(h, requester, responder, forkId, tip);

        const { finalized } = (await storedProofView(
            h,
            requester.index,
            forkId
        ))!;
        expect(
            finalized.height,
            "premise: a later final point is installed"
        ).to.be.greaterThan(before.finalized.height);
        const expected = Array.from(
            { length: tip - finalized.height + 1 },
            (_, above) => finalized.height + above
        );
        expect(
            (await peerBlockHeights(h, requester.index, forkId)).sort(
                (a, b) => a - b
            )
        ).to.deep.equal(expected);
        expect(
            (await heldHistory(h, requester.index, forkId)).filter(
                (point) => point.height < finalized.height && point.state
            )
        ).to.deep.equal([]);
    });

    it("a pruned participant's own dispute omits its auditing data → its stored proof holds the snapshot the first block of every milestone commits", async function () {
        const h = TestSession.getHarness();
        const { forkId, anchor } = await stagePrunedChannelPastAnchor(h, {
            peerCount: 3,
            blocksBefore: 3,
            blocksAfter: 3
        });
        await h.control(h.getPeer(PRUNED)).dispute.setForceExit(true).request();

        const { dispute } = await h.dispute.fetchConstructedDispute(PRUNED);

        expect(dispute.postedAuditingData).to.equal(false);
        const { encoded } = (await storedProofView(h, PRUNED, forkId))!;
        const stored = Codec.decode(encoded, Type.StoredProof);
        const recorded = [
            stored.anchorSnapshot,
            ...stored.hops.map(({ snapshot }) => snapshot)
        ].map((snapshot) => StateSnapshot.from(snapshot).hash);
        const firstBlocks = dispute.input.stateProof.milestones.map(
            ({ blockConfirmations }) =>
                Block.fromBlockConfirmation(blockConfirmations[0])
        );
        expect(firstBlocks.length).to.be.greaterThan(0);
        expect(firstBlocks[0].height).to.be.greaterThan(anchor.blockHeight);
        for (const first of firstBlocks)
            expect(recorded, `height ${first.height}`).to.include(
                first.stateSnapshotHash
            );
    });

    it("a pruned participant has no final point above its anchor → its own proof starts at the anchor block, whose snapshot is its stored proof's anchor", async function () {
        const h = TestSession.getHarness();
        const { forkId, anchor } = await stagePrunedChannelPastAnchor(h, {
            peerCount: 3,
            blocksBefore: 3,
            blocksAfter: 2
        });
        await keepFinalPointThrough(h, PRUNED, anchor.blockHeight);
        const view = (await storedProofView(h, PRUNED, forkId))!;
        expect(view.finalized.height, "premise: the final point").to.equal(
            anchor.blockHeight
        );

        const { milestones } = await ownStateProof(h, PRUNED, forkId);

        const first = Block.fromBlockConfirmation(
            milestones[0].blockConfirmations[0]
        );
        expect(first.height).to.equal(anchor.blockHeight);
        const stored = Codec.decode(view.encoded, Type.StoredProof);
        expect(first.stateSnapshotHash).to.equal(
            StateSnapshot.from(stored.anchorSnapshot).hash
        );
    });

    it("a re-root while the local diamond mirrors a dispute on the fork → the old anchor's snapshot is deleted all the same", async function () {
        const h = TestSession.getHarness();
        const { forkId, anchor: oldAnchor } =
            await stagePrunedChannelPastAnchor(h, {
                peerCount: 3,
                blocksBefore: 2,
                blocksAfter: 3
            });
        const before = (await storedProofView(h, PRUNED, forkId))!;
        const anchorHeight = before.finalized.height - 1;
        expect(anchorHeight).to.be.greaterThan(oldAnchor.blockHeight);
        expect(
            await holdsSnapshot(h, PRUNED, oldAnchor.hash),
            "premise: the old anchor's snapshot is held"
        ).to.equal(true);
        const anchor = String((await snapshotAt(h, PRUNED, anchorHeight)).hash);
        await h.control(h.getPeer(1)).dispute.setForceExit(true).request();
        await disputeOnHost(h, 1, forkId);
        await waitForMirroredDispute(h, PRUNED, forkId);

        await reRootStoredProofAt(h, PRUNED, anchor);
        const after = (await storedProofView(h, PRUNED, forkId))!;

        expect(after.anchor.hash, "the re-root passed").to.equal(anchor);
        expect(await holdsSnapshot(h, PRUNED, oldAnchor.hash)).to.equal(false);
        expect(await holdsSnapshot(h, PRUNED, anchor)).to.equal(true);
    });

    it("a late signature advances the final point while the local diamond mirrors a dispute on the active fork → the blocks and states the new final hop skips are still deleted", async function () {
        const h = TestSession.getHarness();
        const {
            forkId,
            writer,
            silenced,
            height,
            signedBlock,
            lateSignatures
        } = await stageMissingParticipantSignature(h);
        // the writer lacks one signature on its block, so its final point
        // stays below that block
        const before = (await storedProofView(h, writer.index, forkId))!
            .finalized;
        expect(before.height).to.be.lessThan(height);
        const skippedStateHash = await storedStateHashAt(
            h,
            writer.index,
            forkId,
            before.height
        );
        expect(
            await peerBlockHeights(h, writer.index, forkId),
            "premise: the old final-point block is held"
        ).to.include(before.height);
        const disputer = h.peers.find(
            (peer) =>
                peer.index !== writer.index && peer.index !== silenced.index
        )!;
        await h.control(disputer).dispute.setForceExit(true).request();
        await disputeOnHost(h, disputer.index, forkId);
        await waitForMirroredDispute(h, writer.index, forkId);

        const merge = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: { signedBlock, signatures: lateSignatures }
        });
        await waitFor(
            async () =>
                (await storedProofView(h, writer.index, forkId))?.finalized
                    .height === height,
            h.event.protocolEventTimeoutMs()
        );

        expect(merge.persistedSignatures).to.not.equal(null);
        expect(
            await mirrorsDispute(h, writer.index, forkId),
            "the dispute is still mirrored"
        ).to.equal(true);
        expect(
            (await peerBlockHeights(h, writer.index, forkId)).filter(
                (blockHeight) => blockHeight < height
            ),
            "held below the new final point"
        ).to.deep.equal([]);
        expect(
            await h
                .control(writer)
                .query.getStateMachineState(skippedStateHash)
                .request(),
            "the old final point's state"
        ).to.equal(null);
    });

    it("a re-root at a snapshot no stored hop lies above (the stored final point) whose state is not in the state store → the stored proof restarts there from the final state it keeps: the anchor is the final point, no hop, the final point with its state, the tail and the head stay", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, { blockCount: 3 });
        const before = (await storedProofView(h, PRUNED, forkId))!;
        const anchorHeight = before.finalized.height;
        expect(anchorHeight).to.be.greaterThan(0);
        const peer = h.getPeer(PRUNED);
        const encoded = await h
            .control(peer)
            .query.getStateSnapshotStructAt(forkId, anchorHeight)
            .request();
        const snapshot = StateSnapshot.from(
            Codec.decode(encoded!.encodedSnapshot, Type.StateSnapshot)
        );
        expect(
            await h
                .control(peer)
                .stub.deleteStoredState(snapshot.stateMachineStateHash)
                .request(),
            "the snapshot's state is dropped"
        ).to.equal(true);

        await reRootStoredProofAt(h, PRUNED, String(snapshot.hash));
        const after = (await storedProofView(h, PRUNED, forkId))!;

        // the stored proof keeps its final point's state: the restart reads
        // it there, not from the state store
        expect(after.anchor, "the anchor").to.deep.equal(before.finalized);
        expect(after.hopHeights, "the hops").to.deep.equal([]);
        expect(after.finalized, "the final point").to.deep.equal(
            before.finalized
        );
        expect(after.isStateHeld, "the final state").to.equal(true);
        const storedBefore = Codec.decode(before.encoded, Type.StoredProof);
        const storedAfter = Codec.decode(after.encoded, Type.StoredProof);
        // a record with no hop keeps its final point's block at the tail's
        // start; the tail above the final point stays as it was
        expect(storedAfter.tail, "the tail").to.deep.equal([
            storedBefore.hops.at(-1)!.milestone.blockConfirmations[0],
            ...storedBefore.tail
        ]);
        expect(storedAfter.latestSnapshot, "the head").to.deep.equal(
            storedBefore.latestSnapshot
        );
    });

    it("a dispute reduces the fork → each honest peer holds no block of the left fork once it follows the reduced fork; after the next chain anchor of the reduced fork its genesis is gone too", async function () {
        const h = TestSession.getHarness();
        const { forkId: leftForkId } = await stagePrunedChannelPastAnchor(h, {
            peerCount: 4,
            blocksBefore: 2,
            blocksAfter: 1
        });
        const maliciousPeerIndex = (await h.query.getNextPeerToWrite()).index;
        const { newForkId, honestPeerIndices } =
            await h.scenario.disputeWithReduction({ maliciousPeerIndex });
        await h.assert.snapshot.localSnapshotsChangedWait({
            expectedForkId: newForkId
        });
        for (const peerIndex of honestPeerIndices) {
            expect(
                String(
                    await h
                        .control(h.getPeer(peerIndex))
                        .query.getForkId()
                        .request()
                ),
                `peer ${peerIndex} moved`
            ).to.equal(newForkId);
            expect(
                (await heldHistory(h, peerIndex, leftForkId)).filter(
                    ({ block }) => block
                ),
                `peer ${peerIndex}'s blocks of the left fork`
            ).to.deep.equal([]);
        }

        await postAnchorPastLeftFork(h, newForkId, honestPeerIndices);

        for (const peerIndex of honestPeerIndices) {
            expect(
                (await heldHistory(h, peerIndex, leftForkId)).filter(
                    ({ block, snapshot, state }) => block || snapshot || state
                ),
                `peer ${peerIndex}'s history of the left fork`
            ).to.deep.equal([]);
            expect(
                await holdsForkGenesis(h, peerIndex, leftForkId),
                `peer ${peerIndex}'s left fork genesis`
            ).to.equal(false);
            expect(
                await holdsForkGenesis(h, peerIndex, newForkId),
                `peer ${peerIndex}'s reduced fork genesis`
            ).to.equal(true);
        }
    });

    it("an audit runs while the fork it audits is left and the chain anchor moves on → it ends without an error and the fork is released when it ends", async function () {
        const h = TestSession.getHarness();
        const { forkId: leftForkId } = await stagePrunedChannelPastAnchor(h, {
            peerCount: 4,
            blocksBefore: 2,
            blocksAfter: 1
        });
        const maliciousPeerIndex = (await h.query.getNextPeerToWrite()).index;
        const auditorIndex = h.peers.find(
            (peer) => peer.index !== maliciousPeerIndex
        )!.index;
        const older = await h.dispute.fetchConstructedDispute(auditorIndex);
        const lastBlock = Block.fromBlockConfirmation(
            older.dispute.input.stateProof.milestones
                .at(-1)!
                .blockConfirmations.at(-1)!
        );
        const walks = await h.rpcStub.holdProofWalks(auditorIndex, {
            firstOnly: true
        });
        const audit = h.dispute.auditDispute(
            auditorIndex,
            older.dispute,
            older.auditingData
        );
        await walks.waitUntilHeld([String(lastBlock.hash)]);

        const { newForkId, honestPeerIndices } =
            await h.scenario.disputeWithReduction({ maliciousPeerIndex });
        await h.assert.snapshot.localSnapshotsChangedWait({
            expectedForkId: newForkId
        });
        await postAnchorPastLeftFork(h, newForkId, honestPeerIndices);
        expect(
            await holdsForkGenesis(h, auditorIndex, leftForkId),
            "the left fork is held for its audit"
        ).to.equal(true);
        await walks.restore();

        const run = await audit;
        expect(run.outcome, JSON.stringify(run)).to.equal("returned");
        expect(await holdsForkGenesis(h, auditorIndex, leftForkId)).to.equal(
            false
        );
        expect(
            (await heldHistory(h, auditorIndex, leftForkId)).filter(
                ({ block, snapshot, state }) => block || snapshot || state
            )
        ).to.deep.equal([]);
    });
});
