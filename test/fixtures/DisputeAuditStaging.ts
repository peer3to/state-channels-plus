// @spec-test-coverage-ignore: dispute audit staging shared by the plan-35 auditor unit tests
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import { timeoutWaitTime } from "@/types";
import { DisputeFraudProofType } from "@/types/sol-enums";
import type { Address, ForkId, Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { buildAndEncodeBlock } from "@test/factory";
import {
    BELOW_ANCHOR_AUDITOR,
    advanceRecording,
    recordedBlockAt,
    stageAuditorBelowChainAnchor
} from "@test/fixtures/ChallengeBoundaryStaging";
import type { HarnessControlRpc } from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import type { RecordedFraudProofApply } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import {
    captureEarlierView,
    type EarlierView
} from "@test/fixtures/EarlierViewStaging";
import { readTrackedJoin } from "@test/fixtures/ForceJoinCountingStaging";
import { stageOutboundAroundAnchor } from "@test/fixtures/HistoricSyncStaging";
import {
    addFreshSpectator,
    readLocalFinalizedHeight,
    joinAsPendingParticipant,
    waitForChainInboundHead
} from "@test/fixtures/OlderDisputeStaging";
import type { DisputeTamper } from "@test/harness/actions/DisputeTamperingActions";
import type {
    DisputeSubmissionRecording,
    EvidenceComparisonRecording
} from "@test/harness/actions/rpcStubActions";
import { resolveTestTimeConfig } from "@test/harness/core/testTimeConfig";
import type { TestPeer } from "@test/harness/core/types";
import { waitFor } from "@test/utils/waitFor";
import type { MathStateMachine } from "@typechain-types";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type {
    DisputeAuditingDataStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import type { MilestoneProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { expect } from "chai";
import { MaxUint256, ZeroAddress, ZeroHash } from "ethers";

/**
 * Height of `peerIndex`'s latest locally finalized state (the first audit
 * tier's start), or null when it has none.
 */
export async function localFinalizedHeight(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<number | null> {
    return readLocalFinalizedHeight(h, peerIndex, h.activeForkId!);
}

/**
 * Peer 0 posts a snapshot of its latest finalized state and every honest
 * peer's event handler sees the post. Returns the posted snapshot.
 */
export async function postSnapshotWaitingForPeers(
    h: MathPeerTestHarness
): Promise<StateSnapshot> {
    const posted = await h.transition.postSnapshotWait({ peerIndex: 0 });
    if (!posted) throw new Error("No newer finalized snapshot to post");
    expect(await h.query.getOnChainSnapshotHash()).to.equal(posted.hash);
    return posted;
}

/** The fork genesis snapshot `peerIndex` holds. */
async function genesisSnapshotOf(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<StateSnapshot> {
    const genesis = await h
        .control(h.getPeer(peerIndex))
        .dispute.getGenesisSnapshotStruct(h.activeForkId!)
        .request();
    if (!genesis) throw new Error(`peer ${peerIndex} has no genesis snapshot`);
    return StateSnapshot.from(
        Codec.decode(genesis.encodedSnapshot, Type.StateSnapshot)
    );
}

/**
 * The block confirmation at `height` of the active fork: the derived genesis
 * block zero at height 0, else as `peerIndex` stores it, else as a staging
 * recorded it before pruning dropped it.
 */
export async function blockConfirmationAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: number
): Promise<BlockConfirmationStruct> {
    if (height === 0)
        return Block.genesis(h.channelId, await genesisSnapshotOf(h, peerIndex))
            .blockConfirmationStruct;
    const bundle = await h
        .control(h.getPeer(peerIndex))
        .query.getBlockByHeight(h.activeForkId!, height)
        .request();
    if (bundle)
        return Codec.decode(
            bundle.encodedBlockConfirmation,
            Type.BlockConfirmation
        );
    const recorded = recordedBlockAt(h.activeForkId!, height);
    if (!recorded) throw new Error(`peer ${peerIndex} has no block ${height}`);
    return recorded.confirmation;
}

/**
 * Block zero of the active fork dated one second before the genesis, without
 * any signature: it commits the genesis and is not the derived block zero.
 */
export async function backdatedBlockZero(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<BlockConfirmationStruct> {
    const zero = Block.genesis(
        h.channelId,
        await genesisSnapshotOf(h, peerIndex)
    ).blockStruct;
    const header = zero.transaction.header;
    return {
        signedBlock: {
            encodedBlock: Codec.encode(
                {
                    ...zero,
                    transaction: {
                        ...zero.transaction,
                        header: {
                            ...header,
                            timestamp: Number(header.timestamp) - 1
                        }
                    }
                },
                Type.Block
            ),
            signature: "0x"
        },
        signatures: []
    };
}

/**
 * `confirmation`'s block with its previous block hash replaced, re-signed by
 * its own author and carrying no other signature.
 */
export async function relinkBlock(
    h: MathPeerTestHarness,
    confirmation: BlockConfirmationStruct,
    previousBlockHash: Hash
): Promise<BlockConfirmationStruct> {
    const original = Block.fromBlockConfirmation(confirmation);
    const author = h.peers.find((peer) => peer.address === original.author);
    if (!author) throw new Error(`No harness peer authored ${original.hash}`);
    const relinked = await Block.fromBlockStruct(
        { ...original.blockStruct, previousBlockHash },
        author.signer
    );
    return relinked.blockConfirmationStruct;
}

/**
 * An authentic block at `height` linked to `previousBlockHash`, authored by a
 * participant other than `notAuthor`, whose committed snapshot is no state
 * transition result: replaying it fails.
 */
export async function craftInvalidLinkedBlock(
    h: MathPeerTestHarness,
    options: { previous: Block; notAuthor: Address }
): Promise<BlockConfirmationStruct> {
    const author = h.peers.find((peer) => peer.address !== options.notAuthor);
    if (!author) throw new Error("No other harness peer can author");
    const encoded = await buildAndEncodeBlock(author.signer, {
        header: {
            channelId: h.channelId,
            forkId: h.activeForkId!,
            transactionCnt: options.previous.height + 1,
            participant: author.address
        },
        previousBlockHash: options.previous.hash,
        inboundHeight: options.previous.inboundHeight
    });
    return Codec.decode(encoded, Type.BlockConfirmation);
}

/**
 * `dispute` with its auditing data omitted and one milestone: the block at
 * the chain anchor, then a fork from it up to `lastHeight` that peer 0 alone
 * signs. The fork's blocks are authentic and linked, and no valid state
 * transitions.
 */
async function forkAfterAnchor(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    anchorBlock: BlockConfirmationStruct,
    lastHeight: number
): Promise<void> {
    const run = [anchorBlock];
    for (
        let previous = Block.fromBlockConfirmation(anchorBlock);
        previous.height < lastHeight;
        previous = Block.fromBlockConfirmation(run.at(-1)!)
    )
        run.push(
            await craftInvalidLinkedBlock(h, {
                previous,
                notAuthor: h.getPeer(1).address as Address
            })
        );
    replaceStateProof(dispute, [{ blockConfirmations: run }]);
}

/**
 * Three participants finalize two blocks above the chain anchor, so none
 * holds the full state at the anchor. Peer 0's dispute forks right after the
 * anchor to one block above every peer's tip.
 */
export async function stageParticipantForkAfterAnchor(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 3);
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const anchor = await postSnapshotWaitingForPeers(h);
    const anchorBlock = await blockConfirmationAt(h, 0, anchor.blockHeight);
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    const auditorIndex = 1;
    expect(
        await holdsState(h, auditorIndex, anchor),
        "premise - the auditor pruned the state at the anchor"
    ).to.equal(false);
    const { dispute } = await h.dispute.fetchConstructedDispute(0);
    const height = await h
        .control(h.getPeer(auditorIndex))
        .query.getLatestBlockHeight(h.activeForkId!)
        .request();
    await forkAfterAnchor(h, dispute, anchorBlock, height! + 1);
    return { dispute, auditorIndex, forkSigner: h.getPeer(0).address };
}

/**
 * The three participants sign no JOIN. A spectator syncs past the chain
 * anchor over their final blocks and joins as pending, so it holds those
 * blocks and not the state at the anchor. Peer 0's dispute forks right after
 * the anchor to one block above the joiner's tip.
 */
export async function stageForkAfterAnchorAgainstPendingJoiner(
    h: MathPeerTestHarness
) {
    await h.lifecycle.start(3, 3);
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const anchor = await postSnapshotWaitingForPeers(h);
    const anchorBlock = await blockConfirmationAt(h, 0, anchor.blockHeight);
    for (const index of [0, 1, 2]) {
        await h.rpcStub.suppressTimeoutCheck(index);
        await h.byzantine.stubPendingInboundInclusion(index);
    }
    const { peer: joiner } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20,
        waitForFinalization: true
    });
    await h.rpcStub.suppressTimeoutCheck(joiner.index);
    await h.join.joinChannelWait({ joiner });
    expect(
        await holdsState(h, joiner.index, anchor),
        "premise - the joiner never held the state at the anchor"
    ).to.equal(false);
    const { dispute } = await h.dispute.fetchConstructedDispute(0);
    const height = await h
        .control(joiner)
        .query.getLatestBlockHeight(h.activeForkId!)
        .request();
    await forkAfterAnchor(h, dispute, anchorBlock, height! + 1);
    return {
        dispute,
        auditorIndex: joiner.index,
        forkSigner: h.getPeer(0).address
    };
}

/**
 * A pending joiner that signed no block forges its dispute's last milestone
 * below the participants' final point: a block `aboveAnchor` heights above the
 * chain anchor with a higher inbound height than any real block, then a block with none.
 * Both are authentic and linked, only the joiner signs them, and both commit
 * to the latest state its auditing data posts.
 */
export async function stageForgedFinalBelowAuditor(
    h: MathPeerTestHarness,
    aboveAnchor: number
) {
    await h.lifecycle.start(3, 3);
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const anchor = await postSnapshotWaitingForPeers(h);
    for (const index of [0, 1, 2]) {
        await h.rpcStub.suppressTimeoutCheck(index);
        await h.byzantine.stubPendingInboundInclusion(index);
    }
    const { peer: disputer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20,
        waitForFinalization: true
    });
    await h.rpcStub.suppressTimeoutCheck(disputer.index);
    await h.dispute.suppressDisputeInitiation([disputer.index]);
    await h.join.joinChannelWait({ joiner: disputer });
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    // a later final point would prune the state the dispute names
    await waitFor(
        async () =>
            (await localFinalizedHeight(h, disputer.index)) ===
            (await localFinalizedHeight(h, 0)),
        h.event.protocolEventTimeoutMs()
    );
    const forgedHeight = anchor.blockHeight + aboveAnchor;
    const { dispute, auditingData } = await h.dispute.fetchConstructedDispute(
        disputer.index
    );
    const forge = async (
        height: number,
        inboundHeight: number,
        previousBlockHash: Hash
    ): Promise<BlockConfirmationStruct> =>
        Codec.decode(
            await buildAndEncodeBlock(disputer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId: h.activeForkId!,
                    transactionCnt: height,
                    participant: disputer.address
                },
                previousBlockHash,
                stateSnapshotHash: dispute.input
                    .latestStateSnapshotHash as Hash,
                inboundHeight
            }),
            Type.BlockConfirmation
        );
    const forgedFinal = await forge(
        forgedHeight,
        anchor.channelHeight.inboundHeight + 99,
        ZeroHash as Hash
    );
    const forgedTip = await forge(
        forgedHeight + 1,
        0,
        Block.fromBlockConfirmation(forgedFinal).hash
    );
    const auditorIndex = 0;
    expect(
        await localFinalizedHeight(h, auditorIndex),
        "premise - the forged run lies wholly below the auditor's final point"
    ).to.be.greaterThan(forgedHeight + 1);
    replaceStateProof(dispute, [
        { blockConfirmations: [forgedFinal, forgedTip] }
    ]);
    dispute.postedAuditingData = true;
    auditingData.milestoneSnapshots = [auditingData.latestStateSnapshot];
    // the forged run is the only fault: the posted state is the one it commits
    const latestState = await h
        .control(disputer)
        .query.getStateMachineState(
            StateSnapshot.from(auditingData.latestStateSnapshot)
                .stateMachineStateHash as Hash
        )
        .request();
    if (latestState === null)
        throw new Error("the disputer does not hold its latest state");
    auditingData.latestFinalizedStateStateMachineState = latestState;
    dispute.input.disputeAuditingDataHash = hash(
        Codec.encode(auditingData, Type.DisputeAuditingData)
    );
    return { dispute, auditingData, auditorIndex, disputer };
}

/**
 * Give `dispute` the omitted-data proof `milestones` and name the state its
 * last block commits as the dispute's latest state.
 */
export function replaceStateProof(
    dispute: DisputeStruct,
    milestones: MilestoneProofStruct[]
): void {
    dispute.input.stateProof = { milestones };
    const last = milestones.at(-1)?.blockConfirmations.at(-1);
    if (last)
        dispute.input.latestStateSnapshotHash =
            Block.fromBlockConfirmation(last).stateSnapshotHash;
    dispute.postedAuditingData = false;
}

/**
 * The snapshot at `height` of the active fork: the genesis at height 0, else
 * as `peerIndex` stores it, else as a staging recorded it before pruning.
 */
export async function snapshotAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: number
): Promise<StateSnapshot> {
    if (height === 0) return genesisSnapshotOf(h, peerIndex);
    const result = await h
        .control(h.getPeer(peerIndex))
        .query.getStateSnapshotStructAt(h.activeForkId!, height)
        .request();
    const encodedSnapshot =
        result?.encodedSnapshot ??
        recordedBlockAt(h.activeForkId!, height)?.encodedSnapshot;
    if (!encodedSnapshot)
        throw new Error(`peer ${peerIndex} has no snapshot ${height}`);
    return StateSnapshot.from(
        Codec.decode(encodedSnapshot, Type.StateSnapshot)
    );
}

/** Whether `peerIndex` holds the full application state of `snapshot`. */
export async function holdsState(
    h: MathPeerTestHarness,
    peerIndex: number,
    snapshot: StateSnapshot
): Promise<boolean> {
    return (
        (await h
            .control(h.getPeer(peerIndex))
            .query.getStateMachineState(snapshot.stateMachineStateHash as Hash)
            .request()) !== null
    );
}

/**
 * The milestones of `view` (a peer's own proof captured earlier) with every
 * confirmation signature removed: each milestone keeps only its authors'
 * signatures, so no threshold hop of it is proven.
 */
export function unsignedMilestonesOf(
    view: EarlierView
): MilestoneProofStruct[] {
    return Codec.decode(view.encodedStateProof, Type.StateProof).milestones.map(
        (milestone) => ({
            blockConfirmations: milestone.blockConfirmations.map(
                (confirmation) => ({ ...confirmation, signatures: [] })
            )
        })
    );
}

/**
 * Three peers with four final blocks (1..4, recorded). Peer 0 posts the
 * latest one as the on-chain anchor.
 */
export async function stageAnchorAtLatestBlock(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 0);
    // blocks 1..4, each recorded while it is the tip: pruning drops them
    await advanceRecording(h, 4);
    await h.assert.sync.peersInSyncWait();
    const anchor = await postSnapshotWaitingForPeers(h);
    const latestHeight = await h
        .control(h.getPeer(0))
        .query.getLatestBlockHeight(h.activeForkId!)
        .request();
    expect(anchor.blockHeight, "the anchor is the latest block").to.equal(
        latestHeight
    );
    return { anchorHeight: anchor.blockHeight };
}

/**
 * Four peers, blocks 0 and 1 final. The author of block 1 is cut off (its
 * view stays frozen at block 1) while the others author two more blocks that
 * cannot become final without it. Timeout checks are suppressed on every
 * peer. A live peer's dispute then carries a proof whose last milestone is
 * the final block 1 and the unfinalized tail 2, 3; it is returned with its
 * auditing data marked posted.
 */
export async function stageFrozenViewBehindDisputeTail(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup({ peerCount: 4, transitionCount: 2 });
    const forkId: ForkId = h.activeForkId!;
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const latest = await h
        .control(h.getPeer(0))
        .query.getLatestBlockInfo(forkId)
        .request();
    // the latest author writes again only after every other peer
    const frozen = h.peers.find((peer) => peer.address === latest!.author)!;
    const frozenHeight = (await h
        .control(frozen)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    await h.network.blacklistAndDisconnectPeer(frozen.index);
    // the cut-off peer still follows the chain: a live peer's calldata post
    // of the unsigned tail block would hand it the tail
    await h.byzantine.stubCalldataHandler(frozen.index);
    const live = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== frozen.index);
    await h.transition.advanceState({ count: 2, waitForPeers: live });
    const disputerIndex = live[0]!;
    const constructed = await h.dispute.fetchConstructedDispute(disputerIndex);
    // the final first block allows omitting the data; posting is never wrong
    // and lets the frozen peer be handed the committed data
    constructed.dispute.postedAuditingData = true;
    return {
        forkId,
        frozenIndex: frozen.index,
        frozenHeight,
        disputerIndex,
        live,
        ...constructed
    };
}

/** A dispute with no reason (no timeout, slash or self-removal) is invalid. */
export const stripDisputeReasons: DisputeTamper = (dispute) => {
    dispute.input.timeout.participant = ZeroAddress;
    dispute.input.onChainSlashes = [];
    dispute.input.selfRemoval = false;
    dispute.input.requireExistingDisputeWindow = false;
};

/**
 * Four peers (`peerCount`); peer 1 uploads a dispute that states no reason, so every
 * honest auditor finds it invalid. Every other peer stays out of the kill race:
 * peer 0 is the auditor under test, and its dispute uploads are recorded and
 * forwarded (`hold` parks each at its send). Timeout checks are suppressed.
 * `lagChainView`: peer 0's read node stays at the block before the dispute's
 * while another node keeps streaming its log, until `chainView.release`.
 */
export async function stageReasonlessInitialDispute(
    h: MathPeerTestHarness,
    options: {
        hold: boolean;
        peerCount?: number;
        countStateProofBuilds?: { failFirst: boolean };
        lagChainView?: boolean;
    }
) {
    await h.scenario.preDisputeSetup({ peerCount: options.peerCount ?? 4 });
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const spammer = h.getPeer(1);
    for (const { index } of h.peers.slice(1))
        await h.rpcStub.suppressDisputeKill(index);
    const submissions = await h.rpcStub.recordDisputeSubmissions(0, {
        hold: options.hold,
        forward: true
    });
    const stateProofBuilds = options.countStateProofBuilds
        ? await h.rpcStub.countStateProofBuilds(
              0,
              options.countStateProofBuilds
          )
        : undefined;
    const chainView = options.lagChainView
        ? await h.rpcStub.lagChainView(0, { holdLogs: false })
        : undefined;
    await h.tamper.postTamperedDispute(spammer.index, stripDisputeReasons);
    return {
        spammer,
        submissions,
        stateProofBuilds,
        chainView,
        /** Until a recorded upload was mined or reverted. */
        waitUntilSettled: () =>
            waitFor(
                async () =>
                    (await submissions.submissions()).some(
                        (submission) =>
                            submission.waited || submission.revert !== null
                    ),
                h.event.protocolEventTimeoutMs()
            )
    };
}

/**
 * Four peers with a long evidence period; peer 1 uploads a reasonless
 * dispute. Peer 0's kill and replacement land late in the kill period, after
 * which the evidence period closes; peer 2, a slow auditor whose dispute
 * construction was held, then builds its kill and dispute. Peers 1 and 3
 * stay out of the kill race; timeout checks and reductions are held. Peer
 * 2's dispute uploads (forwarded) and lone kills are recorded. Returns once
 * peer 2's construction is released.
 */
export type SlowAuditorPastEvidencePeriod = {
    forkId: ForkId;
    slow: TestPeer<P2pRuntimeHostRoot<HarnessControlRpc>, MathStateMachine>;
    /** Lone kills the slow auditor sent. */
    slowKills: { applies: () => Promise<RecordedFraudProofApply[]> };
    slowSubmissions: DisputeSubmissionRecording;
};

export async function stageSlowAuditorPastEvidencePeriod(
    h: MathPeerTestHarness
): Promise<SlowAuditorPastEvidencePeriod> {
    const evidenceTime = 14;
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        timeConfig: { evidenceTime }
    });
    const forkId = h.activeForkId!;
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h.rpcStub.holdReductionRace(peer.index);
    }
    const spammer = h.getPeer(1);
    const slow = h.getPeer(2);
    for (const index of [1, 3]) await h.rpcStub.suppressDisputeKill(index);
    const first = await h.rpcStub.recordDisputeSubmissions(0, {
        hold: true,
        forward: true
    });
    const slowKills = await h.rpcStub.recordDisputeFraudProofApplies(
        slow.index
    );
    const slowSubmissions = await h.rpcStub.recordDisputeSubmissions(
        slow.index,
        { forward: true }
    );
    const slowConstruction = await h.rpcStub.holdConstructDisputeAtStateProof(
        slow.index,
        forkId
    );

    await h.tamper.postTamperedDispute(spammer.index, stripDisputeReasons);
    await first.waitUntilHeld();
    // the slow auditor found the dispute invalid and builds its own
    await slowConstruction.waitUntilParked();
    const created = Number(
        await h.channelManager.getDisputeWindowCreationTimestamp(
            h.channelId,
            forkId
        )
    );

    // the first kill and replacement land late in the kill period
    await h.event.waitUntilTimestamp(created + evidenceTime - 6);
    await first.release();
    await waitFor(
        async () =>
            (await first.submissions()).some(
                (submission) => submission.waited || submission.revert !== null
            ),
        h.event.protocolEventTimeoutMs()
    );
    const [landed] = await first.submissions();
    expect(landed.revert).to.equal(null);
    await h.assert.dispute.slashedOnChain(spammer.address);

    // the evidence period is over; the replacement's kill period is not
    await h.event.waitUntilTimestamp(created + evidenceTime + 1);
    await slowConstruction.release();
    return {
        forkId,
        slow,
        slowKills,
        slowSubmissions
    };
}

/**
 * Three participants and a spectator that joins (PENDING_PARTICIPANT) and is
 * then cut off. The participants author one more block: with `consumeJoin`
 * it consumes the JOIN and seats the joiner, whose missing signature leaves
 * it unfinalized; otherwise the authors leave the JOIN pending and the block
 * finalizes without the joiner. Timeout checks are suppressed.
 * Peer 0's dispute posts its auditing data (the pending joiner signed none).
 */
export async function stagePendingAuditorBehindJoin(
    h: MathPeerTestHarness,
    options: { consumeJoin: boolean }
) {
    await h.lifecycle.start(3, 0);
    const { peer: spectator } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1, 2, 3] });
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    if (!options.consumeJoin)
        for (const index of [0, 1, 2])
            await h.byzantine.stubPendingInboundInclusion(index);
    const inboundBefore = await h
        .control(h.getPeer(0))
        .query.getLatestInboundMessageHash()
        .request();
    await h.join.joinChannelWait({ joiner: spectator });
    await h.assert.storage.honestPeersObserveInboundMessageWait({
        previousLatestHash: (inboundBefore ?? undefined) as Hash | undefined,
        peerIndices: [0, 1, 2]
    });
    await h.network.blacklistAndDisconnectPeer(spectator.index);
    // nor does it learn the block from a chain post by a slow author
    await h.byzantine.stubCalldataHandler(spectator.index);
    await h.transition.advanceState({ count: 1, waitForPeers: [0, 1, 2] });
    const constructed = await h.dispute.fetchConstructedDispute(0);
    expect(constructed.dispute.postedAuditingData).to.equal(true);
    return { pendingIndex: spectator.index, ...constructed };
}

/** `peerIndex`'s view and membership: what a persistence-only replay must not move. */
export async function activeView(h: MathPeerTestHarness, peerIndex: number) {
    const peer = h.getPeer(peerIndex);
    const forkId = h.activeForkId!;
    const join = await readTrackedJoin(h, peer);
    return {
        nextBlockHeight: await h
            .control(peer)
            .query.getNextBlockHeight(forkId)
            .request(),
        status: await h.control(peer).query.getStatus().request(),
        forceJoinCountingFromHeight: join?.countingFromHeight ?? null,
        forceJoinDisputeStarted: join?.isDisputeStarted ?? false
    };
}

/** Until `count` of the recorded evidence audits have settled. */
export async function waitUntilAuditsSettled(
    h: MathPeerTestHarness,
    recorder: EvidenceComparisonRecording,
    count: number
): Promise<void> {
    await waitFor(
        async () =>
            (await recorder.audits()).filter(
                (audit) => audit.outcome !== "pending"
            ).length >= count,
        h.event.protocolEventTimeoutMs()
    );
}

/**
 * Whether a peer's event pipeline survived: logs whose handling failed keep
 * their block open (never pruned), and an internal failure disposes it.
 */
export async function eventPipelineOutcome(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<{ failedBlocks: number; isDisposed: boolean }> {
    return h.execOnHost(h.getPeer(peerIndex), (sm) => ({
        failedBlocks: [...sm.eventSyncService["blockStates"].values()]
            .flatMap((blocks) => [...blocks.values()])
            .filter((block) => block.failed).length,
        isDisposed: sm.isDisposed
    }));
}

/** A constructed dispute whose posted outbound run an auditor judges. */
export type StagedOutboundDispute = {
    forkId: ForkId;
    /** The chain anchor: the first leave's exit snapshot. */
    anchor: StateSnapshot;
    /** The second leaver's parked exit snapshot post. */
    heldPost: {
        waitUntilHeld: (timeoutMs?: number) => Promise<number>;
        release: () => Promise<string | null>;
    };
    disputerIndex: number;
    auditorIndex: number;
    dispute: DisputeStruct;
    auditingData: DisputeAuditingDataStruct;
    /** Commit the dispute to its (edited) auditing data. */
    commit: () => void;
};

/**
 * `stageOutboundAroundAnchor` with two final blocks: the chain anchor holds
 * outbound block 1 (the first leave), the latest state outbound block 2 (the
 * second leave, its snapshot post held). The first remaining peer constructs
 * its dispute, whose posted run is the one block above the anchor; it states
 * existing-window admission as its reason and posts its auditing data. The
 * second remaining peer audits.
 */
export async function stageOutboundDispute(
    h: MathPeerTestHarness
): Promise<StagedOutboundDispute> {
    const { forkId, anchor, remaining, heldPost } =
        await stageOutboundAroundAnchor(h, { finalBlocks: 2 });
    const [disputerIndex, auditorIndex] = remaining;
    const { dispute, auditingData } = await h.dispute.fetchConstructedDispute(
        disputerIndex,
        forkId
    );
    // premise: the posted run is the one block above the anchor
    expect(
        auditingData.outboundMessageBlocks.map(
            (block) => block.previousBlockHash
        )
    ).to.deep.equal([anchor.latestOutboundMessageBlockHash]);
    // Conditional admission supplies a reason, never an exception to proof validation.
    dispute.input.requireExistingDisputeWindow = true;
    dispute.postedAuditingData = true;
    return {
        forkId,
        anchor,
        heldPost,
        disputerIndex,
        auditorIndex,
        dispute,
        auditingData,
        commit: () => {
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );
        }
    };
}

/**
 * `stageOutboundAroundAnchor` with two final blocks; the first remaining peer
 * posts its self-removal dispute with auditing data (premise: an outbound
 * run of the one block above the anchor) that `forge` edits, recommitted, so
 * its own audit is bypassed. Returns once that dispute was killed.
 */
export async function postForgedAuditingDataDispute(
    h: MathPeerTestHarness,
    forge: (
        auditingData: DisputeAuditingDataStruct,
        dispute: DisputeStruct
    ) => void | Promise<void>
) {
    const { forkId, remaining, heldLeaver, heldPost } =
        await stageOutboundAroundAnchor(h, {
            finalBlocks: 2
        });
    const [disputerIndex, auditorIndex] = remaining;
    const disputer = h.getPeer(disputerIndex).address;
    // self-removal is the dispute's stated reason
    await h
        .control(h.getPeer(disputerIndex))
        .dispute.setForceExit(true)
        .request();
    await h.tamper.postTamperedDispute(
        disputerIndex,
        async (dispute, _, auditingData) => {
            if (!auditingData) throw new Error("auditing data missing");
            expect(auditingData.outboundMessageBlocks).to.have.length(1);
            await forge(auditingData, dispute);
            dispute.postedAuditingData = true;
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );
        },
        { forkId }
    );
    await waitFor(
        async () =>
            (
                await h.channelManager.queryFilter(
                    h.channelManager.filters.DisputeKilled(h.channelId)
                )
            ).some((log) => log.args.disputer === disputer),
        h.event.protocolEventTimeoutMs()
    );
    // the held leaver's exit is not on chain yet: it is still a participant
    // and audits (and may kill) like the remaining peers
    const auditors = [...remaining, heldLeaver];
    return { forkId, auditors, auditorIndex, disputer, heldPost };
}

/**
 * A `postForgedAuditingDataDispute` forge: the disputer signs a new last block
 * on top of its head that commits a forged latest snapshot. That snapshot's
 * outbound head is the posted block above the anchor with its first message
 * balance set to MaxUint256, so the links and the height hold while the sum
 * with the anchor's withdrawals overflows. The block is authentic and linked:
 * only the replay can reject the forged latest state.
 */
export function overflowingLatestHead(h: MathPeerTestHarness) {
    return async (
        auditingData: DisputeAuditingDataStruct,
        dispute: DisputeStruct
    ): Promise<void> => {
        const [block] = auditingData.outboundMessageBlocks;
        const overflowing = {
            ...block,
            messages: block.messages.map((message, index) =>
                index === 0
                    ? {
                          ...message,
                          balance: { ...message.balance, amount: MaxUint256 }
                      }
                    : message
            )
        };
        const latest = auditingData.latestStateSnapshot;
        const forged = StateSnapshot.from({
            ...latest,
            snapshotData: {
                ...latest.snapshotData,
                latestOutboundMessageBlockHash: hash(
                    Codec.encode(overflowing, Type.MessageBlock)
                )
            }
        });
        const milestone = dispute.input.stateProof.milestones.at(-1)!;
        const head = Block.fromBlockConfirmation(
            milestone.blockConfirmations.at(-1)!
        );
        const disputer = h.peers.find(
            (peer) => peer.address === dispute.input.disputer
        );
        if (!disputer) throw new Error("No harness peer is the disputer");
        const encoded = await buildAndEncodeBlock(disputer.signer, {
            header: {
                channelId: h.channelId,
                forkId: head.forkId,
                transactionCnt: head.height + 1
            },
            previousBlockHash: head.hash,
            stateSnapshotHash: forged.hash,
            inboundHeight: forged.latestInboundMessageBlockHeight
        });
        milestone.blockConfirmations.push(
            Codec.decode(encoded, Type.BlockConfirmation)
        );
        auditingData.outboundMessageBlocks = [overflowing];
        auditingData.latestStateSnapshot = forged.toStruct();
        dispute.input.latestStateSnapshotHash = forged.hash;
    };
}

/**
 * The auditor's audit of the staged dispute returns false and stores one
 * DisputeInvalidOutboundRun, which the chain accepts.
 */
export async function expectInvalidOutboundRun(
    h: MathPeerTestHarness,
    staged: StagedOutboundDispute
): Promise<void> {
    const run = await h.dispute.auditDispute(
        staged.auditorIndex,
        staged.dispute,
        staged.auditingData
    );
    expect(run).to.include({ outcome: "returned", isValid: false });
    expect(run.storedProof?.disputeFraudProofType).to.equal(
        DisputeFraudProofType.DisputeInvalidOutboundRun
    );
    expect(run.disputeFraudProofCount).to.equal(1);
    expect(
        await h.channelManager.isDisputeOutboundRunInvalid.staticCall(
            staged.dispute,
            Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidOutboundRun
            )
        )
    ).to.equal(true);
}

/**
 * The staged dispute commits other state bytes for its final block: the
 * auditor's audit returns false and stores one DisputeInvalidFinalizedState,
 * which the chain accepts.
 */
export async function expectInvalidFinalizedState(
    h: MathPeerTestHarness,
    {
        dispute,
        auditingData
    }: { dispute: DisputeStruct; auditingData: DisputeAuditingDataStruct },
    auditorIndex: number
): Promise<void> {
    const real = String(auditingData.latestFinalizedStateStateMachineState);
    auditingData.latestFinalizedStateStateMachineState =
        real.slice(0, -2) + (real.endsWith("00") ? "01" : "00");
    dispute.input.disputeAuditingDataHash = hash(
        Codec.encode(auditingData, Type.DisputeAuditingData)
    );

    const run = await h.dispute.auditDispute(
        auditorIndex,
        dispute,
        auditingData
    );

    expect(run).to.include({ outcome: "returned", isValid: false });
    expect(run.disputeFraudProofCount).to.equal(1);
    expect(run.storedProof?.disputeFraudProofType).to.equal(
        DisputeFraudProofType.DisputeInvalidFinalizedState
    );
    expect(
        await h.channelManager.isDisputeFinalizedStateInvalid.staticCall(
            dispute,
            Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidFinalizedState
            )
        )
    ).to.equal(true);
}

/**
 * Spawn a spectator authored over by `authoringPeerIndices` that cannot reach
 * `isolatedIndices` until it synced (its initial sync comes from a live
 * participant), then reconnect it (a join needs every on-chain threshold
 * participant) and join it: it is PENDING_PARTICIPANT, with its timeout
 * checks and its force-join route suppressed.
 */
async function joinLateAuditorAwayFrom(
    h: MathPeerTestHarness,
    authoringPeerIndices: number[],
    isolatedIndices: number[]
) {
    const { peer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices,
        minimumBlocks: 2,
        maximumBlocks: 20,
        waitForFinalization: true,
        beforeConnect: async (created) => {
            for (const isolatedIndex of isolatedIndices) {
                const isolated = h.getPeer(isolatedIndex);
                await h
                    .control(created)
                    .network.blacklistAndDisconnectPeerByAddress(
                        isolated.address
                    )
                    .request();
                await h
                    .control(isolated)
                    .network.blacklistAndDisconnectPeerByAddress(
                        created.address
                    )
                    .request();
            }
        }
    });
    await h.rpcStub.suppressTimeoutCheck(peer.index);
    // its force-join route stays closed: its only dispute route left is the
    // newer-state submission an audit's evidence comparison starts
    await h.control(peer).stub.stubSuppressForceJoinDispute().request();
    await h.network.reconnectPeers([peer.index]);
    await h.join.joinChannelWait({ joiner: peer });
    return peer.index;
}

/**
 * Three participants whose authors leave every JOIN unconsumed, so the chain
 * anchor stays the genesis and joiners stay pending. A first spectator joins
 * (the pending disputer); its view is then frozen (it ingests no later block)
 * while the participants finalize two more blocks. A second spectator syncs
 * past the disputer's state, never from the disputer, and joins (the
 * pending auditor). The disputer never signs (pending peers do not), its own
 * dispute initiation is suppressed, and its constructed dispute names its
 * frozen latest state with the unconsumed JOIN as its reason.
 */
export async function stagePendingDisputerBehindLateAuditor(
    h: MathPeerTestHarness
) {
    // The disputer's join idles the authors longer than p2pTime +
    // agreementTime under load, and the next block fails the time check.
    await h.lifecycle.start(3, 0, { timeConfig: { p2pTime: 15 } });
    const forkId = h.activeForkId!;
    for (const index of [0, 1, 2]) {
        await h.rpcStub.suppressTimeoutCheck(index);
        await h.byzantine.stubPendingInboundInclusion(index);
    }
    const { peer: disputer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20,
        waitForFinalization: true
    });
    await h.rpcStub.suppressTimeoutCheck(disputer.index);
    await h.dispute.suppressDisputeInitiation([disputer.index]);
    await h.join.joinChannelWait({ joiner: disputer });
    await h.assert.sync.peersInSyncWait({
        peerIndices: [0, 1, 2, disputer.index]
    });
    await h.control(disputer).stub.stubRejectIngestedConfirmations().request();
    const olderHeight = (await h
        .control(disputer)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    // read from the frozen disputer: the others prune it once finality
    // moves past it
    const olderSnapshot = await snapshotAt(h, disputer.index, olderHeight);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    const auditorIndex = await joinLateAuditorAwayFrom(
        h,
        [0, 1, 2],
        [disputer.index]
    );
    expect(
        await holdsState(h, auditorIndex, olderSnapshot),
        "the late auditor must not hold the disputer's state"
    ).to.equal(false);
    const { dispute, auditingData } = await h.dispute.fetchConstructedDispute(
        disputer.index
    );
    expect(dispute.input.latestStateSnapshotHash).to.equal(olderSnapshot.hash);
    expect(
        dispute.input.requireExistingDisputeWindow,
        "the unconsumed JOIN is the dispute's own reason"
    ).to.equal(false);
    return {
        forkId,
        disputerIndex: disputer.index,
        auditorIndex,
        olderHeight,
        olderSnapshot,
        dispute,
        auditingData
    };
}

/**
 * Three participants; the next writer leaves, its exit post is held (it stays
 * chain-eligible) and its view is then frozen at its leave block (it ingests
 * no later block). A late spectator syncs past it, never from the leaver,
 * and joins (the pending auditor). The leaver asks to leave by dispute: its
 * constructed dispute names its last signed state.
 *
 * With `nextAuthorLeaves` there are four participants and the next author
 * after the leave block also leaves (its exit post is held too), so the
 * block after the leave block changes the set: the auditor's sync keeps
 * that block and the leave block's snapshot, but not the leave state. The
 * auditor never syncs from either leaver.
 */
export async function stageDepartedDisputerBehindLateAuditor(
    h: MathPeerTestHarness,
    options?: { nextAuthorLeaves?: boolean }
) {
    await h.scenario.preDisputeSetup({
        peerCount: options?.nextAuthorLeaves ? 4 : 3,
        transitionCount: 2
    });
    const forkId = h.activeForkId!;
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const leaver = await h.query.getNextPeerToWrite();
    await h.rpcStub.holdSnapshotPostSend(leaver.index);
    await h.dispute.suppressDisputeInitiation([leaver.index]);
    let remaining = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== leaver.index);
    await h.transition.participantLeaveStateTransition({
        leaverIndex: leaver.index,
        waitForPeers: remaining
    });
    await h.control(leaver).stub.stubRejectIngestedConfirmations().request();
    const leaveHeight = (await h
        .control(leaver)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    // the leave block's snapshot, read from the frozen leaver: the others
    // prune it once finality moves past it
    const leaveSnapshot = await snapshotAt(h, leaver.index, leaveHeight);
    // the author of the block after the leave block, read before the others
    // prune that block
    const accusedHeightAuthor = await h.query.getNextPeerToWrite();
    const leaverIndices = [leaver.index];
    if (options?.nextAuthorLeaves) {
        const nextLeaver = await h.query.getNextPeerToWrite();
        await h.rpcStub.holdSnapshotPostSend(nextLeaver.index);
        await h.dispute.suppressDisputeInitiation([nextLeaver.index]);
        remaining = remaining.filter((index) => index !== nextLeaver.index);
        await h.transition.participantLeaveStateTransition({
            leaverIndex: nextLeaver.index,
            waitForPeers: remaining
        });
        leaverIndices.push(nextLeaver.index);
    }
    const auditorIndex = await joinLateAuditorAwayFrom(
        h,
        remaining,
        leaverIndices
    );
    expect(
        await holdsState(h, auditorIndex, leaveSnapshot),
        "the late auditor must not hold the departed signer's last state"
    ).to.equal(false);
    await h.control(leaver).dispute.setForceExit(true).request();
    const { dispute, auditingData } = await h.dispute.fetchConstructedDispute(
        leaver.index
    );
    expect(dispute.input.latestStateSnapshotHash).to.equal(leaveSnapshot.hash);
    return {
        forkId,
        leaverIndex: leaver.index,
        /** the second leaver, with `nextAuthorLeaves` */
        nextLeaverIndex: leaverIndices[1],
        remaining,
        auditorIndex,
        leaveHeight,
        /** the author of the block after the leave block */
        accusedHeightAuthorIndex: accusedHeightAuthor.index,
        leaveSnapshot,
        dispute,
        auditingData
    };
}

/**
 * Three participants; the next writer leaves, its exit post is held (it stays
 * chain-eligible), and its view freezes once its leave block is final. The
 * others go on past it. The leaver's own constructed dispute ends at the
 * leave block, final by every signature.
 */
export async function stageDepartedFinalView(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup({ peerCount: 3, transitionCount: 2 });
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const leaver = await h.query.getNextPeerToWrite();
    await h.rpcStub.holdSnapshotPostSend(leaver.index);
    await h.dispute.suppressDisputeInitiation([leaver.index]);
    const remaining = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== leaver.index);
    await h.transition.participantLeaveStateTransition({
        leaverIndex: leaver.index,
        waitForPeers: remaining
    });
    const leaveHeight = await h
        .control(leaver)
        .query.getLatestBlockHeight(h.activeForkId!)
        .request();
    await waitFor(
        async () =>
            (await localFinalizedHeight(h, leaver.index)) === leaveHeight,
        h.event.protocolEventTimeoutMs()
    );
    await h.control(leaver).stub.stubRejectIngestedConfirmations().request();
    await h.transition.advanceState({
        count: 3,
        waitForPeers: remaining,
        waitForFinalization: true
    });
    await h.control(leaver).dispute.setForceExit(true).request();
    const { dispute } = await h.dispute.fetchConstructedDispute(leaver.index);
    return { dispute, auditorIndex: remaining[0]! };
}

/**
 * Four peers, blocks 0 and 1 final. The author of block 1 stays connected
 * but drops every block the network delivers (its view stays at block 1)
 * while the others author two more blocks that cannot become final without
 * it. Timeout checks are suppressed on every peer.
 */
export async function stageLaggingParticipantBehindTail(
    h: MathPeerTestHarness
) {
    await h.scenario.preDisputeSetup({ peerCount: 4, transitionCount: 2 });
    const forkId: ForkId = h.activeForkId!;
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const latest = await h
        .control(h.getPeer(0))
        .query.getLatestBlockInfo(forkId)
        .request();
    // the latest author writes again only after every other peer
    const lagging = h.peers.find((peer) => peer.address === latest!.author)!;
    const laggingHeight = (await h
        .control(lagging)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    await h.control(lagging).stub.stubDropNetworkConfirmations().request();
    const live = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== lagging.index);
    await h.transition.advanceState({ count: 2, waitForPeers: live });
    return { forkId, laggingIndex: lagging.index, laggingHeight, live };
}

/**
 * Every peer's kill and reduction are held. Once the timeout window after
 * the frozen leaver's last block has passed, the leaver times out `accused`
 * at the next height and uploads that dispute (the chain opens its window).
 * Returns the committed dispute, its auditing data when posted, and the
 * accused height.
 */
export async function postDepartedTimeoutOf(
    h: MathPeerTestHarness,
    options: { leaverIndex: number; accused: string }
) {
    for (const peer of h.peers) {
        await h.rpcStub.holdReductionRace(peer.index);
        await h.rpcStub.suppressDisputeKill(peer.index);
    }
    const leaver = h.getPeer(options.leaverIndex);
    const leaveBlock = (await h
        .control(leaver)
        .query.getLatestBlockInfo(h.activeForkId!)
        .request())!;
    const { header } = Codec.decode(
        leaveBlock.encodedBlock,
        Type.Block
    ).transaction;
    const accusedHeight = Number(header.transactionCnt) + 1;
    // time is the input here: the claim must be timely to reach its counter
    await waitUntilTimeoutIsTimely(h, Number(header.timestamp), accusedHeight);
    await h.tamper.plantFreshTimeoutForParticipant(
        options.leaverIndex,
        options.accused
    );
    let postedAuditingData: DisputeAuditingDataStruct | undefined;
    const { dispute } = await h.tamper.postTamperedDispute(
        options.leaverIndex,
        (_dispute, _confirmation, auditingData) => {
            postedAuditingData = auditingData;
        }
    );
    expect(Number(dispute.input.timeout.blockHeight)).to.equal(accusedHeight);
    expect(dispute.input.timeout.participant).to.equal(options.accused);
    return {
        dispute,
        auditingData: dispute.postedAuditingData
            ? postedAuditingData
            : undefined,
        accusedHeight
    };
}

/**
 * A pending auditor that holds no final block at the next head (plan E15:
 * the colluders' final block is one this auditor never signed). A spectator
 * syncs while `authors` author, is persistently isolated, then the
 * authors finalize one more block (the head the colluders forge) and the
 * spectator joins (PENDING_PARTICIPANT, its JOIN unconsumed, so it is not in
 * that head's required set). Its local final point stays below the head.
 * The authors' writer-timeout checks are off. `restoreGossip` gives the
 * auditor its network connection back.
 */
export async function stageBlindPendingAuditor(
    h: MathPeerTestHarness,
    authors: number[]
) {
    const forkId = h.activeForkId!;
    // the channel idles while the dispute is posted: no writer timeout races it
    for (const index of authors) await h.rpcStub.suppressTimeoutCheck(index);
    const auditorIndex = await addFreshSpectator(h, {
        authoringPeerIndices: authors
    });
    await h.rpcStub.suppressTimeoutCheck(auditorIndex);
    // Gossip suppression alone still permits a sync response to reveal the head.
    await h.network.blacklistAndDisconnectPeer(auditorIndex);
    const restoreGossip = async () => {
        await h.network.restorePeerDiscovery([auditorIndex]);
    };
    await h.transition.advanceState({
        count: 1,
        waitForPeers: authors,
        waitForFinalization: true
    });
    await joinAsPendingParticipant(h, auditorIndex, authors);
    await waitForChainInboundHead(h, [...authors, auditorIndex]);
    const headHeight = Number(
        await h
            .control(h.getPeer(authors[0]!))
            .query.getLatestBlockHeight(forkId)
            .request()
    );
    expect(
        (await localFinalizedHeight(h, auditorIndex)) ?? -1,
        "the auditor never finalized the head"
    ).to.be.lessThan(headHeight);
    return { auditorIndex, headHeight, restoreGossip };
}

/**
 * `disputerIndex` re-signs its final head with total deposits one higher
 * (the balance invariant fails), signed by every harness peer but
 * `outsideColluders`, and uploads its dispute with that head and the forged
 * snapshot committed in its posted auditing data. Returns the forged head.
 */
export async function postForgedDepositsHead(
    h: MathPeerTestHarness,
    disputerIndex: number,
    outsideColluders: number[]
): Promise<{ hash: string; encodedBlock: string }> {
    const prepared = await prepareForgedDepositsHead(
        h,
        disputerIndex,
        outsideColluders
    );
    await h.tamper.postTamperedDispute(disputerIndex, prepared.tamper);
    return prepared.head;
}

/**
 * The forged head of `postForgedDepositsHead` and its dispute tamper, built
 * without uploading. Signing the colluded head must not consume an
 * already-open evidence window.
 */
export async function prepareForgedDepositsHead(
    h: MathPeerTestHarness,
    disputerIndex: number,
    outsideColluders: number[]
) {
    const forged = await h.tamper.buildForgedSnapshot(
        disputerIndex,
        (ctx) => ({
            snapshotData: {
                ...ctx.originalSnapshotData,
                totalDeposits: {
                    ...ctx.originalSnapshotData.totalDeposits,
                    amount:
                        BigInt(ctx.originalSnapshotData.totalDeposits.amount) +
                        1n
                }
            }
        }),
        { withoutSignerIndices: outsideColluders }
    );
    expect(
        BigInt(forged.originalSnapshot.snapshotData.totalDeposits.amount)
    ).to.be.greaterThan(0n);

    const tamper: DisputeTamper = (dispute, _confirmation, auditingData) => {
        if (!auditingData) {
            throw new Error("expected dispute auditing data");
        }

        // the forged block replaces the latest block, which is the
        // first block of the last (threshold-final) milestone
        const milestone = dispute.input.stateProof.milestones.at(-1);
        if (milestone?.blockConfirmations.length !== 1) {
            throw new Error(
                "expected the last milestone to hold only the latest block"
            );
        }
        milestone.blockConfirmations[0] =
            forged.forgedBlock.blockConfirmationStruct;
        auditingData.milestoneSnapshots[
            auditingData.milestoneSnapshots.length - 1
        ] = forged.forgedSnapshot.toStruct();

        auditingData.latestStateSnapshot = forged.forgedSnapshot.toStruct();
        dispute.input.latestStateSnapshotHash = forged.forgedSnapshot.hash;
        dispute.input.disputeAuditingDataHash = hash(
            Codec.encode(auditingData, Type.DisputeAuditingData)
        );
        dispute.postedAuditingData = true;
    };
    return {
        tamper,
        head: {
            hash: String(forged.forgedBlock.hash),
            encodedBlock: Codec.encode(
                forged.forgedBlock.blockStruct,
                Type.Block
            ) as string
        }
    };
}

/**
 * Time is the test input: wait until a timeout of the block after one
 * stamped `previousTimestamp` is no longer early at `accusedHeight`. The
 * deadline is the protocol's own wait (`timeoutWaitTime` of the session's
 * timeConfig); the margin past it is one `p2pTime`, the clock tolerance the
 * protocol gives a writer, so the window's block stamp cannot fall before
 * the deadline when the local clock leads the chain's.
 */
export async function waitUntilTimeoutIsTimely(
    h: MathPeerTestHarness,
    previousTimestamp: number,
    accusedHeight: number
): Promise<void> {
    const timeConfig = resolveTestTimeConfig(h.options.timeConfig);
    await h.event.waitUntilTimestamp(
        previousTimestamp +
            timeoutWaitTime(timeConfig, accusedHeight) +
            timeConfig.p2pTime
    );
}

/**
 * Three peers author blocks 1 and 2 (the state of block 1, `predecessorState`,
 * is read while it is the tip). Peer 0 posts a valid timeout dispute against
 * the real next writer once the writer's full wait has passed. Reductions and the peers' own timeout
 * checks are held, so the committed dispute stays under audit and no
 * natural timeout dispute races it. Returns the window's creation
 * timestamp and the timeout's deadline (head timestamp + timeoutWaitTime).
 */
export async function postTimelyNextWriterTimeout(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup({ transitionCount: 1 });
    const forkId = h.activeForkId!;
    // the state below the latest block, read while it is the tip: pruning
    // drops it once the next block is final
    const tipStateHash = await h
        .control(h.getPeer(0))
        .query.getLatestStateMachineStateHash(forkId)
        .request();
    const predecessorState = await h
        .control(h.getPeer(0))
        .query.getStateMachineState(tipStateHash as Hash)
        .request();
    if (predecessorState === null)
        throw new Error("peer 0 holds no state at its tip");
    await h.transition.advanceState({ count: 1 });
    for (const peer of h.peers) {
        await h.rpcStub.holdReductionRace(peer.index);
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    }
    const head = await h
        .control(h.getPeer(0))
        .query.getLatestBlockInfo(forkId)
        .request();
    const { header } = Codec.decode(head!.encodedBlock, Type.Block).transaction;
    const headTs = Number(header.timestamp);
    const wait = timeoutWaitTime(
        resolveTestTimeConfig(),
        Number(header.transactionCnt) + 1
    );
    // plant first: the upload's window-created-too-early guard compares
    // against the timeout's minTimeStamp (set at plant time)
    await h.tamper.plantFreshTimeoutForNextWriter(0);
    await h.event.waitUntilTimestamp(headTs + wait + 2);
    const { dispute } = await h.tamper.postTamperedDispute(0, () => {}, {
        markMalicious: false
    });
    const windowTs = Number(
        await h.channelManager.getDisputeWindowCreationTimestamp(
            h.channelId,
            forkId
        )
    );
    return { dispute, windowTs, deadline: headTs + wait, predecessorState };
}

/**
 * Once `auditorIndex` finished its own audit of the committed timeout
 * `dispute`, a replay-shaped task holds its state mutex with the
 * predecessor of the disputed state (the state below the latest block)
 * installed on the shared state machine, and writes it again after any
 * other task's state write while held.
 */
export async function holdReplayOnPredecessorState(
    h: MathPeerTestHarness,
    auditorIndex: number,
    dispute: DisputeStruct,
    /** the predecessor's full state, read before pruning dropped it */
    predecessorState: string
) {
    await h.event.waitForEventCounts(
        "onDisputeCommitted",
        [{ peerId: auditorIndex, expectedCount: 1 }],
        undefined,
        { mode: "atLeast" }
    );
    await h.rpcStub.waitUntilDisputeMutexIdle(auditorIndex);
    const stub = () => h.control(h.getPeer(auditorIndex)).stub;
    await stub()
        .holdStateMutexOnState(
            Number(dispute.input.timeout.blockHeight) - 2,
            predecessorState
        )
        .request();
    await waitFor(
        async () => (await stub().getStateMutexHeldCount().request()) === 1,
        h.event.protocolEventTimeoutMs()
    );
    return {
        state: async () => (await stub().getStateMutexStateHold().request())!,
        stillHeld: async () =>
            (await stub().getStateMutexHeldCount().request()) === 1,
        release: async () => {
            await stub().releaseStateMutex().request();
        }
    };
}

/**
 * Three participants whose authors at first leave every JOIN unconsumed. A
 * spectator (Charlie) syncs, joins (PENDING_PARTICIPANT, its force-join and
 * timeout routes suppressed) and is cut off. The participants finalize two
 * blocks without it (the last is `baseHeight`), then consume Charlie's JOIN
 * in the next block (`hopHeight`), which seats Charlie and so cannot become
 * final without him. Charlie holds neither the blocks nor the state at
 * `baseHeight`. Peer 0's dispute (posted auditing data) has the final block
 * at `baseHeight` as its last milestone's first block and the JOIN block as
 * its tail.
 */
export async function stagePendingJoinerMissingHopBase(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 0);
    const forkId = h.activeForkId!;
    const restoreInclusion: (() => Promise<void>)[] = [];
    for (const index of [0, 1, 2]) {
        await h.rpcStub.suppressTimeoutCheck(index);
        restoreInclusion.push(
            await h.byzantine.stubPendingInboundInclusion(index)
        );
    }
    const { peer: charlie } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20,
        waitForFinalization: true
    });
    await h.rpcStub.suppressTimeoutCheck(charlie.index);
    await h.control(charlie).stub.stubSuppressForceJoinDispute().request();
    const inboundBefore = await h
        .control(h.getPeer(0))
        .query.getLatestInboundMessageHash()
        .request();
    await h.join.joinChannelWait({ joiner: charlie });
    await h.assert.storage.honestPeersObserveInboundMessageWait({
        previousLatestHash: (inboundBefore ?? undefined) as Hash | undefined,
        peerIndices: [0, 1, 2, charlie.index]
    });
    await h.network.blacklistAndDisconnectPeer(charlie.index);
    // nor does it learn the blocks from a chain post by a slow author
    await h.byzantine.stubCalldataHandler(charlie.index);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    // peer 0's view one block below the base, captured before finality
    // moves past it
    const belowBaseView = await captureEarlierView(
        h,
        0,
        (await h
            .control(h.getPeer(0))
            .query.getLatestBlockHeight(forkId)
            .request())!
    );
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    const baseHeight = (await h
        .control(h.getPeer(0))
        .query.getLatestBlockHeight(forkId)
        .request())!;
    for (const restore of restoreInclusion) await restore();
    await h.transition.advanceState({ count: 1, waitForPeers: [0, 1, 2] });
    const hopHeight = baseHeight + 1;
    const hopSnapshot = await snapshotAt(h, 0, hopHeight);
    expect(
        hopSnapshot.snapshotData.participants.map(String),
        "the next block seats Charlie"
    ).to.include(charlie.address);
    const baseSnapshot = await snapshotAt(h, 0, baseHeight);
    expect(
        await holdsState(h, charlie.index, baseSnapshot),
        "Charlie must not hold the hop's preceding state"
    ).to.equal(false);
    const { dispute, auditingData } =
        await h.dispute.fetchConstructedDispute(0);
    expect(dispute.postedAuditingData).to.equal(true);
    const head = Block.fromBlockConfirmation(
        dispute.input.stateProof.milestones.at(-1)!.blockConfirmations.at(-1)!
    );
    expect(head.height).to.equal(hopHeight);
    return {
        forkId,
        charlieIndex: charlie.index,
        baseHeight,
        baseSnapshot,
        /** peer 0's own view at `baseHeight - 1` */
        belowBaseView,
        hopHeight,
        dispute,
        auditingData
    };
}

/**
 * A 4-peer channel where, after `blocksBefore` blocks and `beforeCalldataBlock`,
 * the next writer's block is confirmed below threshold and posted as
 * calldata. The disputer misses that block, the writer's timeout deadline
 * passes, and a timeout of the writer is planted on the disputer. Every
 * peer's own timeout check stays suppressed.
 */
export async function stageTimeoutOfCalldataPostedBlock(
    h: MathPeerTestHarness,
    options: { blocksBefore: number; beforeCalldataBlock?: () => Promise<void> }
) {
    const timeConfig = { evidenceTime: 8 };
    await h.lifecycle.timeoutSetup(4, 0, { timeConfig });
    if (options.blocksBefore > 0) {
        await h.transition.advanceState({ count: options.blocksBefore });
    }
    await options.beforeCalldataBlock?.();
    const calldataAuthor = await h.query.getNextPeerToWrite();
    const [auditorIndex, windowOpenerIndex, disputerIndex] = [
        0, 1, 2, 3
    ].filter((i) => i !== calldataAuthor.index) as [number, number, number];
    const honestIndices = [0, 1, 2, 3].filter((i) => i !== disputerIndex);
    await h
        .control(h.getPeer(disputerIndex))
        .stub.stubRejectIngestedConfirmations()
        .request();
    await Promise.all(
        [0, 1, 2, 3].map((i) => h.rpcStub.suppressTimeoutCheck(i))
    );
    await h.network.blacklistAndDisconnectPeer(disputerIndex);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: honestIndices,
        waitForFinalization: false
    });
    await h.event.waitForPeers("onBlockCalldataPosted", honestIndices, 1, {
        mode: "atLeast"
    });
    const forkId = h.activeForkId!;

    // the posted block follows the `blocksBefore` produced blocks (block
    // zero is the genesis block); the timeout clock runs from the block
    // below it, block zero carrying the genesis timestamp
    const postedHeight = options.blocksBefore + 1;
    const previousTimestamp = (await h
        .control(h.getPeer(auditorIndex))
        .query.getBlockByHeight(forkId, options.blocksBefore)
        .request())!.timestamp;
    await h.event.waitUntilTimestamp(
        previousTimestamp +
            timeoutWaitTime(resolveTestTimeConfig(timeConfig), postedHeight) +
            1
    );
    await h.tamper.plantFreshTimeoutForParticipant(
        disputerIndex,
        calldataAuthor.address
    );

    const posted = await h
        .control(h.getPeer(auditorIndex))
        .query.getBlockByHeight(forkId, postedHeight)
        .request();
    const postedBlock = Codec.decode(
        Codec.decode(posted!.encodedSignedBlock, Type.SignedBlock).encodedBlock,
        Type.Block
    );
    return {
        forkId,
        calldataAuthor,
        auditorIndex,
        windowOpenerIndex,
        disputerIndex,
        honestIndices,
        postedBlock
    };
}

/**
 * {@link stageTimeoutOfCalldataPostedBlock}, then reductions held, a dispute
 * window opened by another peer, and the disputer's constructed timeout
 * dispute of the posted block's author (not uploaded, not forced).
 * `previousBlock` is the produced block below the posted one, or null when
 * the posted block is block one (its predecessor is block zero).
 */
export async function constructTimeoutOfCalldataPostedBlock(
    h: MathPeerTestHarness,
    options: { blocksBefore: number; beforeCalldataBlock?: () => Promise<void> }
) {
    const staged = await stageTimeoutOfCalldataPostedBlock(h, options);
    for (const i of [0, 1, 2, 3]) {
        await h.rpcStub.holdReductionRace(i);
    }
    await h
        .control(h.getPeer(staged.windowOpenerIndex))
        .dispute.setForceExit(true)
        .request();
    // the opened window would make the disputer dispute on its own and use
    // up the planted timeout before it is constructed
    await h.dispute.suppressDisputeInitiation([staged.disputerIndex]);
    await h.tamper.postTamperedDispute(staged.windowOpenerIndex, () => {}, {
        markMalicious: false
    });
    const { dispute } = await h.dispute.fetchConstructedDispute(
        staged.disputerIndex
    );
    await h
        .control(h.getPeer(staged.disputerIndex))
        .stub.restoreRejectIngestedConfirmations()
        .request();
    expect(Number(dispute.input.timeout.blockHeight)).to.equal(
        options.blocksBefore + 1
    );
    expect(dispute.input.timeout.participant).to.equal(
        staged.calldataAuthor.address
    );
    expect(dispute.postedAuditingData).to.equal(false);
    const previousBlock =
        options.blocksBefore > 0
            ? await h
                  .control(h.getPeer(staged.auditorIndex))
                  .query.getBlockByHeight(staged.forkId, options.blocksBefore)
                  .request()
            : null;
    return { ...staged, dispute, previousBlock };
}

/**
 * {@link constructTimeoutOfCalldataPostedBlock}, forced, audited by the
 * auditor.
 */
export async function auditTimeoutOfCalldataPostedBlock(
    h: MathPeerTestHarness,
    options: { blocksBefore: number; beforeCalldataBlock?: () => Promise<void> }
) {
    const constructed = await constructTimeoutOfCalldataPostedBlock(h, options);
    constructed.dispute.input.timeout.isForced = true;
    const run = await h.dispute.auditDispute(
        constructed.auditorIndex,
        constructed.dispute
    );
    return {
        run,
        postedBlock: constructed.postedBlock,
        disputerAddress: h.getPeer(constructed.disputerIndex).address
    };
}

/**
 * {@link stageTimeoutOfCalldataPostedBlock}, then the disputer uploads its
 * forced timeout of the posted block's author.
 */
export async function postTimeoutOfCalldataPostedBlock(
    h: MathPeerTestHarness,
    options: { blocksBefore: number; beforeCalldataBlock?: () => Promise<void> }
) {
    const staged = await stageTimeoutOfCalldataPostedBlock(h, options);
    h.contextApi.captureOriginalFork();
    h.event.resetEventSpies();
    const { dispute } = await h.tamper.postTamperedDispute(
        staged.disputerIndex,
        (tampered) => {
            tampered.input.timeout.isForced = true;
        }
    );
    expect(Number(dispute.input.timeout.blockHeight)).to.equal(
        options.blocksBefore + 1
    );
    return staged;
}

/**
 * Honest peers kill the forced timeout with the posted calldata; only the
 * disputer is slashed, the author stays.
 */
export async function expectTimeoutOfCalldataPostedBlockKilled(
    h: MathPeerTestHarness,
    staged: { disputerIndex: number; honestIndices: number[] }
) {
    await h.event.waitForPeers("onDisputeKilled", staged.honestIndices, 1, {
        mode: "atLeast"
    });
    await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
        disputeFraudProofType: DisputeFraudProofType.TimeoutCalldataPosted,
        peerIndices: staged.honestIndices
    });
    await h.assert.dispute.slashedOnChainExactly([
        h.getPeer(staged.disputerIndex).address
    ]);
}

/** An invalid block linked after the last block of `run`. */
export async function craftInvalidBlockAfter(
    h: MathPeerTestHarness,
    run: BlockConfirmationStruct[]
): Promise<BlockConfirmationStruct> {
    const last = Block.fromBlockConfirmation(run.at(-1)!);
    return await craftInvalidLinkedBlock(h, {
        previous: last,
        notAuthor: last.author
    });
}

/**
 * Peer 0's blocks `fromHeight`..`toHeight` as one linked run, with the block
 * at `invalidHeight` (>= 1) replaced by {@link craftInvalidLinkedBlock} and
 * every later block relinked onto it: the run's later blocks keep their
 * committed snapshots, so its last block still commits the real state.
 */
export async function runWithInvalidBlock(
    h: MathPeerTestHarness,
    options: { fromHeight: number; invalidHeight: number; toHeight: number }
): Promise<BlockConfirmationStruct[]> {
    const run: BlockConfirmationStruct[] = [];
    for (
        let height = options.fromHeight;
        height < options.invalidHeight;
        height++
    )
        run.push(await blockConfirmationAt(h, 0, height));
    const previous = Block.fromBlockConfirmation(
        await blockConfirmationAt(h, 0, options.invalidHeight - 1)
    );
    const replaced = Block.fromBlockConfirmation(
        await blockConfirmationAt(h, 0, options.invalidHeight)
    );
    let last = await craftInvalidLinkedBlock(h, {
        previous,
        notAuthor: replaced.author
    });
    run.push(last);
    for (
        let height = options.invalidHeight + 1;
        height <= options.toHeight;
        height++
    ) {
        last = await relinkBlock(
            h,
            await blockConfirmationAt(h, 0, height),
            Block.fromBlockConfirmation(last).hash
        );
        run.push(last);
    }
    return run;
}

/**
 * {@link stageAuditorBelowChainAnchor} (four peers; peer 2 is cut off at block
 * 2 while the chain anchor is block 3, and has not handled the anchor's event
 * yet). Peer 2's own finalized state is below the chain anchor, so it audits
 * on the chain tier; peer 1 walks from its own finalized state at the anchor.
 * Runs crafted with participants' keys contradict the history both auditors
 * retain, so an audit raises a conflicting-histories dispute at once: a
 * test that audits one records both auditors' dispute requests
 * ({@link recordAuditorDisputeRequests}).
 */
export async function stageAuditorBelowAnchor(h: MathPeerTestHarness) {
    const { anchor } = await stageAuditorBelowChainAnchor(h, {
        tailBlocks: 0,
        isAnchorEventHeldBelow: true
    });
    const currentIndex = 1;
    const belowAnchorIndex = BELOW_ANCHOR_AUDITOR.belowAnchorIndex;
    expect(
        (await localFinalizedHeight(h, belowAnchorIndex)) ?? -1,
        "the cut-off auditor's own final point is below the chain anchor"
    ).to.be.lessThan(anchor.blockHeight);
    return { anchor, currentIndex, belowAnchorIndex };
}

/** The auditors' recorded dispute requests: `requestedForks` per auditor; `restore` ends the recording on each. */
export type RecordedAuditorDisputeRequests = {
    requestedForks: (peerIndex: number) => Promise<string[]>;
    restore: () => Promise<void>;
};

/**
 * Record-only probe of the auditors' dispute requests
 * (`DisputeManager.requestDispute`), recorded instead of forwarded: a
 * conflicting-histories dispute an audit raises reaches its boundary but is
 * not submitted, so no on-chain dispute's audit adds chain reads to the
 * test's observed audit. The real submission of a conflicting-histories
 * proof runs in the e2e dispute-validation tests.
 */
export async function recordAuditorDisputeRequests(
    h: MathPeerTestHarness,
    peerIndices: number[]
): Promise<RecordedAuditorDisputeRequests> {
    const stub = (peerIndex: number) => h.control(h.getPeer(peerIndex)).stub;
    const recording: number[] = [];
    const restore = async () => {
        for (const peerIndex of recording.splice(0))
            await stub(peerIndex).restoreDisputeRequestRecording().request();
    };
    try {
        for (const peerIndex of peerIndices) {
            await stub(peerIndex).stubRecordDisputeRequests(false).request();
            recording.push(peerIndex);
        }
    } catch (error) {
        await restore();
        throw error;
    }
    return {
        requestedForks: async (peerIndex) =>
            await stub(peerIndex).getRecordedDisputeRequests().request(),
        restore
    };
}

/**
 * The dispute update hook's staging: an honest auditor of an invalid block,
 * whose local-diamond and chain reads of the window's commitments are
 * recorded.
 */
export async function stageWindowCommitmentsDispute(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    const forkId = h.activeForkId!;
    const offender = await h.query.getNextPeerToWrite();
    const observed = h.peers.find((peer) => peer.index !== offender.index)!;
    const reads = await h.chainReads.observe(
        observed.index,
        "getWindowCommitments"
    );
    try {
        await h.byzantine.submitInvalidStateTransitionBlock(offender.index);
        await h.assert.dispute.initiatedAndCommitedWait({
            initiatedWithAuditingData: false
        });
        await h.dispute.resolveDisputeWait({ forkId });
        await h.event.settleContractEvents(observed.index);
        return {
            commits: h.event.getEventCallCount(
                observed.index,
                "onDisputeCommitted"
            ),
            observed,
            observation: await reads.observation()
        };
    } finally {
        await reads.restore();
    }
}
