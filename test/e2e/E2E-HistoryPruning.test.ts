import { Block } from "@/models";
import { BlockOrigin } from "@/storage/QueueStorage";
import { DisputeFraudProofType } from "@/types/sol-enums";
import { Codec, Type } from "@/utils";
import {
    blockConfirmationAt,
    craftInvalidBlockAfter,
    postEarlyTimeoutOnPrunedBlockLive,
    postFaultAfterFinalPointLive
} from "@test/fixtures/DisputeAuditStaging";
import {
    commitmentOf,
    committedDisputeLogs,
    lastMilestoneFirstBlock,
    latestProofBlock,
    storedStateHashAt
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { expectNoPeerPunished } from "@test/fixtures/JoinSnapshotRetryStaging";
import {
    stageExitHopMissingSignature,
    stageMissingParticipantSignature,
    storedHopBlock
} from "@test/fixtures/LateSignatureStaging";
import {
    latestHeight,
    servedPayload,
    syncFromResponder,
    syncFromServedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import {
    postJoinerBypassDispute,
    readDisputeKill,
    stageSeatedJoinerHistory
} from "@test/fixtures/OmittedInboundJoinerStaging";
import {
    heldHistory,
    holdsForkGenesis,
    peerBlockHeights,
    postAnchorPastLeftFork,
    stagePrunedChannel,
    stagePrunedChannelPastAnchor,
    stagePrunedFinalPointMissingSignature,
    stagePrunedRequesterBehindTail
} from "@test/fixtures/PruningStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { lastServedBlock } from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/**
 * Each peer holds its stored proof and the points of its tail alone. The stored
 * proof still serves synchronization, a dispute audit still judges honest
 * and side-chain disputes, and the reduction still finds its data.
 */
describe("E2E: history pruning", function () {
    it("past several final points and a chain anchor advance, every participant keeps no block below its final point, and a new spectator syncs from the pruned peers and follows the channel", async function () {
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
            expect(stored.finalized.height).to.be.greaterThan(
                stored.anchor.height
            );
            expect(
                heights.filter((height) => height < stored.finalized.height),
                `peer ${peer.index} keeps no block below its final point`
            ).to.deep.equal([]);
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

        await postAnchorPastLeftFork(h, newForkId, honestPeerIndices);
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

    it("the colluders' dispute that hops from the chain anchor above seated Charlie's final point without his JOIN is still killed by Charlie's DisputeFinalPointRegression, and exactly Alice and Bob are slashed", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h);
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
            "Charlie keeps no block below his final point"
        ).to.deep.equal([]);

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

    it("an auditor whose state at the disputer's final point is pruned (its own final point and latest state are later) stores no counter for that proof, sends no kill, and its own dispute upload lands on chain", async function () {
        const h = TestSession.getHarness();
        const { forkId, writer, silenced, height } =
            await stageMissingParticipantSignature(h);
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

    it("a participant that pruned the history its final hop skips falls behind and syncs from a peer whose proof hops over those heights → the served head is installed, nothing is a conflict, the responder is neither rejected nor blacklisted, and the pruned heights stay deleted", async function () {
        const h = TestSession.getHarness();
        const { forkId, requester, responder, tip } =
            await stagePrunedRequesterBehindTail(h);
        const before = await heldHistory(h, requester.index, forkId);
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
        const after = await heldHistory(h, requester.index, forkId);
        expect(
            after
                .filter((point) => prunedHeights.includes(point.height))
                .filter((point) => point.block || point.state),
            "pruned heights the sync filled back"
        ).to.deep.equal([]);
    });

    it("a peer sends again every block below and at a pruned participant's final point → nothing is stored, no counter is kept, the sender stays connected and the channel goes on", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stagePrunedChannel(h, { blockCount: 5 });
        const [receiver, sender] = [h.getPeer(0), h.getPeer(1)];
        const before = (await storedProofView(h, receiver.index, forkId))!;
        const heldBefore = await heldHistory(h, receiver.index, forkId);
        // premise - the first blocks are pruned
        expect(heldBefore[0].block).to.equal(false);

        for (let height = 0; height <= before.finalized.height; height++)
            await h.transition.ingestBlockConfirmationWait({
                peerIndex: receiver.index,
                blockConfirmation: await blockConfirmationAt(
                    h,
                    sender.index,
                    height
                ),
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: sender.address
                },
                keepConnection: true,
                waitForProcessed: false
            });

        expect(await heldHistory(h, receiver.index, forkId)).to.deep.equal(
            heldBefore
        );
        expect(await storedProofView(h, receiver.index, forkId)).to.deep.equal(
            before
        );
        await expectNoPeerPunished(
            h,
            h.peers.map((peer) => peer.index)
        );
        await h.transition.advanceState({
            count: 1,
            waitForPeers: h.peers.map((peer) => peer.index),
            waitForFinalization: true
        });
        await h.assert.sync.peersInSyncWait();
    });

    it("the signature missing on a participant's final block reaches it late → the stored proof takes it: its last hop's run ends at the final block, and the sender stays connected", async function () {
        const h = TestSession.getHarness();
        const { forkId, writer, finalHeight } =
            await stagePrunedFinalPointMissingSignature(h);
        const before = (await storedProofView(h, writer.index, forkId))!;
        expect(before.finalized.height, "premise: its final point").to.equal(
            finalHeight
        );
        expect(
            before.hopHeights.at(-1),
            "premise: the last hop's run reaches the block above the final block"
        ).to.deep.equal([finalHeight, finalHeight + 1]);
        const held = Block.fromBlockConfirmation(
            await blockConfirmationAt(h, writer.index, finalHeight)
        );
        const late = h.peers.find(
            (peer) => !held.allSignerAddresses.has(peer.address)
        )!;

        await h.transition.ingestBlockConfirmationWait({
            peerIndex: writer.index,
            blockConfirmation: {
                signedBlock: held.signedBlock,
                signatures: [
                    await late.signer.signMessage(ethers.getBytes(held.hash))
                ]
            },
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: late.address
            },
            keepConnection: true,
            // its processed event fired when the block was first stored
            waitForProcessed: false
        });
        // the merge stores the late signature and queues the compaction
        await waitFor(
            async () =>
                Block.fromBlockConfirmation(
                    await blockConfirmationAt(h, writer.index, finalHeight)
                ).allSignerAddresses.has(late.address),
            h.event.protocolEventTimeoutMs()
        );

        const after = (await storedProofView(h, writer.index, forkId))!;
        expect({
            anchor: after.anchor,
            finalized: after.finalized,
            isStateHeld: after.isStateHeld,
            hopHeights: after.hopHeights
        }).to.deep.equal({
            anchor: before.anchor,
            finalized: before.finalized,
            isStateHeld: before.isStateHeld,
            hopHeights: [...before.hopHeights.slice(0, -1), [finalHeight]]
        });
        const { query } = h.control(h.getPeer(writer.index));
        expect(await query.isBlacklisted(late.address).request()).to.equal(
            false
        );
        expect(await query.getStrikes(late.address).request()).to.equal(0);
    });

    it("the signature missing on an exit hop's block below the final point reaches a member late → its stored proof takes it on that hop, whose run ends at the hop block, and the sender stays connected", async function () {
        const h = TestSession.getHarness();
        const { forkId, silenced, observer, exitHeight } =
            await stageExitHopMissingSignature(h, { blocksAfter: 3 });
        const before = (await storedProofView(h, observer.index, forkId))!;
        expect(
            before.hopHeights,
            "premise: the exit hop's run reaches the block above its hop block, and a last hop follows"
        ).to.have.length(2);
        expect(before.hopHeights[0], "premise").to.deep.equal([
            exitHeight,
            exitHeight + 1
        ]);
        const exitBlock = await storedHopBlock(h, observer.index, forkId, 0);
        expect(
            exitBlock.allSignerAddresses.has(silenced.address),
            "premise: the observer lacks the silenced signature"
        ).to.equal(false);

        await h.transition.ingestBlockConfirmationWait({
            peerIndex: observer.index,
            blockConfirmation: {
                signedBlock: exitBlock.signedBlock,
                signatures: [
                    await silenced.signer.signMessage(
                        ethers.getBytes(exitBlock.hash)
                    )
                ]
            },
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: silenced.address
            },
            keepConnection: true,
            // its processed event fired when the block was first stored
            waitForProcessed: false
        });
        // the merge stores the late signature, then the queued compaction
        // cuts the exit hop's run
        await waitFor(
            async () =>
                (await storedProofView(h, observer.index, forkId))!
                    .hopHeights[0].length === 1,
            h.event.protocolEventTimeoutMs()
        );

        const after = (await storedProofView(h, observer.index, forkId))!;
        expect({
            anchor: after.anchor,
            finalized: after.finalized,
            hopHeights: after.hopHeights
        }).to.deep.equal({
            anchor: before.anchor,
            finalized: before.finalized,
            hopHeights: [[exitHeight], ...before.hopHeights.slice(1)]
        });
        expect(
            (
                await storedHopBlock(h, observer.index, forkId, 0)
            ).allSignerAddresses.has(silenced.address)
        ).to.equal(true);
        const { query } = h.control(observer);
        expect(await query.isBlacklisted(silenced.address).request()).to.equal(
            false
        );
        expect(await query.getStrikes(silenced.address).request()).to.equal(0);
    });

    it("a member syncs from a peer whose proof ends below its final point and holds the signature its exit hop lacks → its stored proof takes the smaller exit hop and keeps its final point, and the responder is not penalized", async function () {
        const h = TestSession.getHarness();
        const { forkId, silenced, observer, exitHeight } =
            await stageExitHopMissingSignature(h, { blocksAfter: 2 });
        const payload = await servedPayload(h, silenced, forkId);
        await h.transition.advanceState({
            count: 2,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
        const before = (await storedProofView(h, observer.index, forkId))!;
        const servedHeight = lastServedBlock(payload).height;
        expect(
            before.finalized.height,
            "premise: the served proof ends below the member's final point"
        ).to.be.greaterThan(servedHeight);
        expect(before.hopHeights[0], "premise").to.deep.equal([
            exitHeight,
            exitHeight + 1
        ]);

        const outcome = await syncFromServedPayload(
            h,
            observer,
            silenced,
            String(Codec.encode(payload, Type.SyncPayload)),
            forkId,
            servedHeight
        );

        const after = (await storedProofView(h, observer.index, forkId))!;
        expect({
            finalized: after.finalized,
            hopHeights: after.hopHeights
        }).to.deep.equal({
            finalized: before.finalized,
            hopHeights: [[exitHeight], ...before.hopHeights.slice(1)]
        });
        expect(outcome.rejections).to.deep.equal([]);
        expect(outcome.blacklisted).to.equal(false);
    });

    it("a dispute whose one milestone starts at a block below the auditors' final point, whose snapshot they pruned, and ends with an invalid block after it → an auditor counters with DisputeInvalidBlockInStateProofApplyFraudProof on the chain event, the kill lands and exactly the disputer is slashed", async function () {
        const h = TestSession.getHarness();
        const { disputer } = await postFaultAfterFinalPointLive(
            h,
            craftInvalidBlockAfter
        );

        await h.event.waitForPeers("onDisputeKilled", [1, 2], 1, {
            mode: "atLeast"
        });

        expect(
            (await readDisputeKill(h, disputer.address)).appliedProofTypes
        ).to.deep.equal([
            DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
        ]);
        await h.assert.dispute.slashedOnChainExactly([disputer.address]);
    });

    it("a pending disputer times out the next writer at once, and the auditor pruned the block before the timeout height → the auditor judges the timeout by the dispute's own latest block: TimeoutTooEarly on the chain event, the kill lands and exactly the disputer is slashed", async function () {
        const h = TestSession.getHarness();
        const { disputer, auditorIndex } =
            await postEarlyTimeoutOnPrunedBlockLive(h);

        await h.event.waitForPeers("onDisputeKilled", [auditorIndex], 1, {
            mode: "atLeast"
        });

        expect(
            (await readDisputeKill(h, disputer.address)).appliedProofTypes
        ).to.deep.equal([DisputeFraudProofType.TimeoutTooEarly]);
        await h.assert.dispute.slashedOnChainExactly([disputer.address]);
    });

    it("the next writer of a channel pruned past a chain anchor stays silent → the others time it out with no counter stored, and the reduced fork leaves it out and goes on", async function () {
        const h = TestSession.getHarness();
        const { forkId: leftForkId } = await stagePrunedChannelPastAnchor(h, {
            peerCount: 4,
            blocksBefore: 3,
            blocksAfter: 2
        });
        const silent = await h.query.getNextPeerToWrite();
        const honestPeerIndices = h.peers
            .map((peer) => peer.index)
            .filter((index) => index !== silent.index);
        await h.network.blacklistAndDisconnectPeer(silent.index);

        await h.assert.sync.forkChangedWait({
            originalForkId: leftForkId,
            honestPeerIndices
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
                await h.control(peer).query.getParticipants().request(),
                `peer ${peerIndex}'s participants on the reduced fork`
            ).to.not.include(silent.address);
        }
        await h.transition.advanceState({
            count: 1,
            waitForPeers: honestPeerIndices,
            waitForFinalization: true
        });
        await h.assert.sync.peersInSyncWait({ peerIndices: honestPeerIndices });
    });
});
