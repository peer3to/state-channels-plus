import { StateSnapshot } from "@/models";
import { Codec, Type } from "@/utils";
import { storedStateHashAt } from "@test/fixtures/DisputeWindowWorkflowStaging";
import { stageMissingParticipantSignature } from "@test/fixtures/LateSignatureStaging";
import { blockSnapshotHashAt } from "@test/fixtures/ProofOwnerStaging";
import {
    heldHistoryAt,
    holdsForkGenesis,
    mirrorsDispute,
    peerBlockHeights,
    postAnchorsPastMirroredClear,
    PRUNING_ON,
    stagePrunedChannel,
    stagePrunedChannelPastAnchor,
    waitForMirroredDispute
} from "@test/fixtures/PruningStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import {
    reRootStoredProofAt,
    storedProofView
} from "@test/fixtures/StoredProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

const PRUNED = 0;
const REFERENCE = 2;

describe("Unit: AgreementManager history pruning", function () {
    it("pruning on, final points advance over several blocks → the blocks and states between the anchor and the final point are gone; their snapshots, the final-point block with its state and the tail stay", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, {
            blockCount: 5,
            referenceIndex: REFERENCE,
            pruned: true
        });
        const stored = (await storedProofView(h, PRUNED, forkId))!;
        // premise - no snapshot posted: rooted at the fork genesis, with at
        // least two blocks below the final point
        expect(stored.finalized.height).to.be.greaterThan(1);

        const held = await heldHistoryAt(h, PRUNED, REFERENCE, forkId);

        const finalHeight = stored.finalized.height;
        for (const point of held) {
            const isSkipped = point.height < finalHeight;
            expect(point, `height ${point.height}`).to.deep.equal({
                height: point.height,
                block: !isSkipped,
                snapshot: true,
                state: !isSkipped
            });
        }
        expect(stored.isStateHeld, "the stored final state").to.equal(true);
        expect(await holdsForkGenesis(h, PRUNED, forkId)).to.equal(true);
    });

    it("pruning off (the default), final points advance over several blocks → every block, snapshot and state stays", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, {
            blockCount: 5,
            referenceIndex: REFERENCE,
            pruned: false
        });
        const stored = (await storedProofView(h, PRUNED, forkId))!;
        expect(stored.finalized.height).to.be.greaterThan(1);

        const held = await heldHistoryAt(h, PRUNED, REFERENCE, forkId);

        expect(held).to.have.length.greaterThan(stored.finalized.height);
        expect(
            held.filter((point) => !point.block || !point.state),
            "pruned heights"
        ).to.deep.equal([]);
    });

    it("pruning on, a snapshot update moves the chain anchor → below it the blocks, snapshots and states are gone; the anchor block with its snapshot and state and the fork genesis with its state stay", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, {
            blockCount: 3,
            referenceIndex: REFERENCE,
            pruned: true
        });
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

        const held = await heldHistoryAt(h, PRUNED, REFERENCE, forkId);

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
    });

    it("pruning on, a re-root while the local diamond mirrors a dispute on the fork → nothing below the new anchor is deleted", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, {
            blockCount: 3,
            referenceIndex: REFERENCE,
            pruned: false
        });
        const before = (await storedProofView(h, PRUNED, forkId))!;
        const anchorHeight = before.finalized.height - 1;
        expect(anchorHeight).to.be.greaterThan(0);
        const encoded = await h
            .control(h.getPeer(PRUNED))
            .query.getStateSnapshotStructAt(forkId, anchorHeight)
            .request();
        const anchor = String(
            StateSnapshot.from(
                Codec.decode(encoded!.encodedSnapshot, Type.StateSnapshot)
            ).hash
        );
        await h.control(h.getPeer(1)).dispute.setForceExit(true).request();
        await disputeOnHost(h, 1, forkId);
        await waitForMirroredDispute(h, PRUNED, forkId);
        await h
            .control(h.getPeer(PRUNED))
            .stub.setHistoryPruning(true)
            .request();

        await reRootStoredProofAt(h, PRUNED, anchor);
        const after = (await storedProofView(h, PRUNED, forkId))!;
        const held = await heldHistoryAt(h, PRUNED, REFERENCE, forkId);

        expect(after.anchor.hash, "the re-root passed").to.equal(anchor);
        expect(
            held
                .filter(({ height }) => height < anchorHeight)
                .filter((point) => !point.block || !point.snapshot),
            "deleted below the anchor"
        ).to.deep.equal([]);
    });

    it("pruning on, a re-root with no dispute mirrored on the fork → the history below the new anchor is deleted", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, {
            blockCount: 3,
            referenceIndex: REFERENCE,
            pruned: false
        });
        const before = (await storedProofView(h, PRUNED, forkId))!;
        const anchorHeight = before.finalized.height - 1;
        expect(anchorHeight).to.be.greaterThan(0);
        const encoded = await h
            .control(h.getPeer(PRUNED))
            .query.getStateSnapshotStructAt(forkId, anchorHeight)
            .request();
        const anchor = String(
            StateSnapshot.from(
                Codec.decode(encoded!.encodedSnapshot, Type.StateSnapshot)
            ).hash
        );
        await h
            .control(h.getPeer(PRUNED))
            .stub.setHistoryPruning(true)
            .request();

        await reRootStoredProofAt(h, PRUNED, anchor);
        const held = await heldHistoryAt(h, PRUNED, REFERENCE, forkId);

        expect(
            held
                .filter(({ height }) => height < anchorHeight)
                .filter((point) => point.block || point.snapshot),
            "held below the anchor"
        ).to.deep.equal([]);
        expect(held[anchorHeight].block, "the anchor block").to.equal(true);
    });

    it("pruning on, a late signature advances the final point while the local diamond mirrors a dispute on the active fork → the blocks and states the new final hop skips are still deleted", async function () {
        const h = TestSession.getHarness();
        const {
            forkId,
            writer,
            silenced,
            height,
            signedBlock,
            lateSignatures
        } = await stageMissingParticipantSignature(h, {
            configOverrides: PRUNING_ON
        });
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

    it("pruning off, a re-root with no dispute mirrored on the fork → the anchor moves and nothing below it is deleted", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, {
            blockCount: 3,
            referenceIndex: REFERENCE,
            pruned: false
        });
        const before = (await storedProofView(h, PRUNED, forkId))!;
        const anchorHeight = before.finalized.height - 1;
        expect(anchorHeight).to.be.greaterThan(0);
        const anchor = await blockSnapshotHashAt(
            h,
            PRUNED,
            anchorHeight,
            forkId
        );

        await reRootStoredProofAt(h, PRUNED, anchor);
        const after = (await storedProofView(h, PRUNED, forkId))!;
        const held = await heldHistoryAt(h, PRUNED, REFERENCE, forkId);

        expect(after.anchor.hash, "the re-root passed").to.equal(anchor);
        expect(
            held
                .filter(({ height }) => height < anchorHeight)
                .filter(
                    (point) => !point.block || !point.snapshot || !point.state
                ),
            "deleted below the anchor"
        ).to.deep.equal([]);
    });

    it("pruning on, a re-root at a snapshot no stored hop lies above (the stored final point) whose state is not held → the stored proof is kept unchanged and nothing below that snapshot is deleted", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, {
            blockCount: 3,
            referenceIndex: REFERENCE,
            pruned: false
        });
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
        await h.control(peer).stub.setHistoryPruning(true).request();

        await reRootStoredProofAt(h, PRUNED, String(snapshot.hash));
        const after = (await storedProofView(h, PRUNED, forkId))!;
        const held = await heldHistoryAt(h, PRUNED, REFERENCE, forkId);

        expect(after.encoded, "the stored proof").to.equal(before.encoded);
        expect(
            held
                .filter(({ height }) => height < anchorHeight)
                .filter((point) => !point.block || !point.snapshot),
            "deleted below that snapshot"
        ).to.deep.equal([]);
    });

    it("pruning on, a dispute moves the chain anchor from a fork it was adopted on to a reduced fork → the left fork is still disputed in the local diamond, so each honest peer keeps its genesis and the blocks it held when it left", async function () {
        const h = TestSession.getHarness();
        // a same-fork adoption first: the mirror's anchor is on the fork
        // before the dispute moves it
        const { forkId: originalForkId } = await stagePrunedChannelPastAnchor(
            h,
            { peerCount: 4, blocksBefore: 2, blocksAfter: 1 }
        );
        const heldBefore = await Promise.all(
            h.peers.map((peer) =>
                peerBlockHeights(h, peer.index, originalForkId)
            )
        );
        const maliciousPeerIndex = (await h.query.getNextPeerToWrite()).index;
        const { newForkId, honestPeerIndices } =
            await h.scenario.disputeWithReduction({ maliciousPeerIndex });
        await h.assert.snapshot.localSnapshotsChangedWait({
            expectedForkId: newForkId
        });

        for (const peerIndex of honestPeerIndices) {
            await waitForMirroredDispute(h, peerIndex, originalForkId);
            const kept = await h.execOnHost(
                h.getPeer(peerIndex),
                async (sm, args) => {
                    // its read waits for the queued stored-proof writes
                    await sm.agreementManager.getLocalFinalizedSnapshot(
                        args.newForkId
                    );
                    return {
                        activeForkId: String(sm.forkId),
                        hasGenesis:
                            sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                                args.originalForkId
                            ) !== undefined
                    };
                },
                { originalForkId, newForkId }
            );

            expect(kept.activeForkId, `peer ${peerIndex} moved`).to.equal(
                newForkId
            );
            // the reduction's adoption does not clear the dispute data: the
            // left fork stays disputed until a later adoption clears it
            expect(kept.hasGenesis, "the left fork's genesis").to.equal(true);
            expect(
                await peerBlockHeights(h, peerIndex, originalForkId),
                "the left fork's blocks"
            ).to.deep.equal(heldBefore[peerIndex]);
        }
    });

    it("pruning on, the chain anchor left a fork still disputed in the local diamond and every honest peer follows the reduced fork, then the chain adopts snapshots of that fork → each honest peer's local diamond clears the left fork's dispute, and the first anchor event after that releases the left fork and deletes its genesis and all its blocks", async function () {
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
        for (const peerIndex of honestPeerIndices)
            await waitForMirroredDispute(h, peerIndex, leftForkId);

        const releases = await postAnchorsPastMirroredClear(
            h,
            newForkId,
            honestPeerIndices
        );

        for (const [i, peerIndex] of honestPeerIndices.entries()) {
            expect(
                await mirrorsDispute(h, peerIndex, leftForkId),
                `peer ${peerIndex}'s local diamond disputes the left fork`
            ).to.equal(false);
            expect(
                releases[i],
                `peer ${peerIndex} released the left fork`
            ).to.include(leftForkId);
            expect(
                await holdsForkGenesis(h, peerIndex, leftForkId),
                `peer ${peerIndex}'s left fork genesis`
            ).to.equal(false);
            expect(
                await peerBlockHeights(h, peerIndex, leftForkId),
                `peer ${peerIndex}'s blocks of the left fork`
            ).to.deep.equal([]);
            expect(
                await holdsForkGenesis(h, peerIndex, newForkId),
                `peer ${peerIndex}'s reduced fork genesis`
            ).to.equal(true);
        }
    });
});
