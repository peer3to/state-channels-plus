// @spec-test-coverage-ignore: dispute audit staging shared by the plan-35 auditor unit tests
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import { timeoutWaitTime, type TimeConfig } from "@/types";
import { DisputeFraudProofType } from "@/types/sol-enums";
import type { Address, ForkId, Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { buildAndEncodeBlock, hash as randomHash } from "@test/factory";
import type { HarnessControlRpc } from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import type {
    DisputeSubmissionFailureSpec,
    RecordedBestEffortEstimate,
    RecordedDisputeSubmission,
    RecordedFraudProofApply,
    RefusedUploadKind
} from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { craftCoSignedBlock } from "@test/fixtures/DoubleSignStaging";
import { killSpamDispute } from "@test/fixtures/EvidenceComparisonStaging";
import { readTrackedJoin } from "@test/fixtures/ForceJoinCountingStaging";
import { stageOutboundAroundAnchor } from "@test/fixtures/HistoricSyncStaging";
import { syncSpectatorOnServedPayload } from "@test/fixtures/MilestoneSyncStaging";
import { stageMirrorMissingConsumedTopUp } from "@test/fixtures/MirrorDivergenceStaging";
import {
    addFreshSpectator,
    readLocalFinalizedHeight,
    joinAsPendingParticipant,
    readWindowReduction,
    waitForChainInboundHead
} from "@test/fixtures/OlderDisputeStaging";
import { readDisputeKill } from "@test/fixtures/OmittedInboundJoinerStaging";
import {
    stageFinalBlocks,
    stageFinalityFromNextBlock
} from "@test/fixtures/ProofOwnerStaging";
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
import type { DisputeConflictsWithFinalStateStruct } from "@typechain-types/contracts/V1/types/DisputeFraudProofTypes";
import type {
    DisputeAuditingDataStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import type { MilestoneProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { expect } from "chai";
import { MaxUint256, Wallet, ZeroAddress } from "ethers";

/** A timeout posted at once is too early: the wait is far above a staging's duration. */
const WIDE_WAIT_TIME_CONFIG: Partial<TimeConfig> = { chainFallbackTime: 30 };

/**
 * Makes `dispute`, which omits its auditing data, one `auditorIndex` cannot
 * judge: its latest state hash names no state of its proof, and the auditor
 * loses its snapshot of the last milestone's first block, so it holds no
 * snapshot to prove the proof invalid on chain with.
 */
export async function makeProofUnjudgeable(
    h: MathPeerTestHarness,
    auditorIndex: number,
    dispute: DisputeStruct
): Promise<void> {
    expect(
        dispute.postedAuditingData,
        "the dispute omits its auditing data"
    ).to.equal(false);
    dispute.input.latestStateSnapshotHash = randomHash();
    const first = Block.fromBlockConfirmation(
        dispute.input.stateProof.milestones.at(-1)!.blockConfirmations[0]
    );
    const control = h.control(h.getPeer(auditorIndex));
    // below its own final point the auditor has dropped it already
    if (
        await control.query
            .getStateSnapshotStructByHash(first.stateSnapshotHash)
            .request()
    )
        await control.stub
            .deleteStoredSnapshot(first.stateSnapshotHash)
            .request();
}

/**
 * Makes the tail replay of `dispute`, which omits its auditing data, one
 * `auditorIndex` cannot judge: the auditor loses the full state of the last
 * milestone's first block, the base the tail above it replays from, and no
 * posted state stands in for it.
 */
export async function makeReplayBaseUnheld(
    h: MathPeerTestHarness,
    auditorIndex: number,
    dispute: DisputeStruct
): Promise<void> {
    expect(
        dispute.postedAuditingData,
        "the dispute omits its auditing data"
    ).to.equal(false);
    const run = dispute.input.stateProof.milestones.at(-1)!.blockConfirmations;
    expect(
        run.length,
        "a tail above the last milestone's first block"
    ).to.be.greaterThan(1);
    const control = h.control(h.getPeer(auditorIndex));
    const snapshot = await control.query
        .getStateSnapshotStructByHash(
            Block.fromBlockConfirmation(run[0]).stateSnapshotHash
        )
        .request();
    expect(snapshot, "the auditor holds that snapshot").to.not.equal(null);
    const { stateMachineStateHash } = StateSnapshot.from(
        Codec.decode(snapshot!.encodedSnapshot, Type.StateSnapshot)
    );
    expect(
        await control.stub.deleteStoredState(stateMachineStateHash).request(),
        "the auditor held that state"
    ).to.equal(true);
}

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

/** Whether `peerIndex`'s local diamond holds a same-fork non-genesis anchor. */
export async function hasLocalAnchor(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<boolean> {
    return await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const { canUseOnChainSnapshot } =
                await sm.diamondStateMachine.localDiamondContract.getAnchorSnapshot.staticCall(
                    sm.channelId,
                    args.forkId
                );
            return canUseOnChainSnapshot;
        },
        { forkId: h.activeForkId! }
    );
}

/**
 * Peer 0 posts a snapshot of its latest finalized state while every peer in
 * `laggingIndices` holds its StateSnapshotUpdated events: their local
 * diamonds keep the older anchor while the chain and the other mirrors move.
 * Returns the posted snapshot.
 */
export async function postSnapshotPastLaggingMirrors(
    h: MathPeerTestHarness,
    laggingIndices: number[]
): Promise<StateSnapshot> {
    for (const index of laggingIndices)
        await h
            .control(h.getPeer(index))
            .stub.stubHoldSnapshotUpdatedEvents()
            .request();
    const posted = await h.transition.postSnapshot({ peerIndex: 0 });
    if (!posted) throw new Error("No newer finalized snapshot to post");
    const current = h.peers.filter(
        (peer) => !laggingIndices.includes(peer.index)
    );
    const timeoutMs = h.event.protocolEventTimeoutMs({
        withFirstBlockGrace: true
    });
    await h.eventCountsBarrier.waitFor(
        async () =>
            (await h.query.getOnChainSnapshotHash()) === posted.hash &&
            (
                await Promise.all(
                    current.map((peer) => h.query.getLocalStateSnapshot(peer))
                )
            ).every((snapshot) => snapshot.hash === posted.hash),
        {
            timeoutMs,
            timeoutMessage: `the chain and the current mirrors did not reach snapshot ${posted.hash} within ${timeoutMs}ms`
        }
    );
    for (const index of laggingIndices)
        expect(
            await hasLocalAnchor(h, index),
            `peer ${index}'s mirror must keep the genesis anchor`
        ).to.equal(false);
    return posted;
}

/** The block confirmation `peerIndex` stores at `height` of the active fork. */
export async function blockConfirmationAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: number
): Promise<BlockConfirmationStruct> {
    const bundle = await h
        .control(h.getPeer(peerIndex))
        .query.getBlockByHeight(h.activeForkId!, height)
        .request();
    if (!bundle) throw new Error(`peer ${peerIndex} has no block ${height}`);
    return Codec.decode(
        bundle.encodedBlockConfirmation,
        Type.BlockConfirmation
    );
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
 * participant other than `notAuthor` (and other than `alsoNotAuthor`), whose
 * committed snapshot is no state transition result: replaying it fails.
 */
export async function craftInvalidLinkedBlock(
    h: MathPeerTestHarness,
    options: {
        height: number;
        previousBlockHash: Hash;
        notAuthor: Address;
        alsoNotAuthor?: Address;
    }
): Promise<BlockConfirmationStruct> {
    const author = h.peers.find(
        (peer) =>
            peer.address !== options.notAuthor &&
            peer.address !== options.alsoNotAuthor
    );
    if (!author) throw new Error("No other harness peer can author");
    return craftLinkedBlockBy(h, { ...options, author: author.address });
}

/**
 * An authentic block at `height` linked to `previousBlockHash`, authored by
 * the harness peer `author`, committing no state transition result.
 */
async function craftLinkedBlockBy(
    h: MathPeerTestHarness,
    options: { height: number; previousBlockHash: Hash; author: Address }
): Promise<BlockConfirmationStruct> {
    const block = await craftCoSignedBlock(h, {
        forkId: h.activeForkId!,
        height: options.height,
        author: options.author,
        coSigners: [],
        previousBlockHash: options.previousBlockHash
    });
    return block.blockConfirmationStruct;
}

/**
 * Three peers (`stageMirrorMissingConsumedTopUp` with peer 1 lagging); every
 * peer's kill is suppressed and peer 1 misses the dispute log. Peer 0 posts
 * a dispute whose first milestone is a forged hop at the height of its
 * latest finalized point: a block committing a snapshot nobody holds,
 * authored by a peer that is neither that height's real author nor the
 * disputer. Peer 2 holds the final block at that height. With
 * `auditorTransactionBytes`, peer 2's per-transaction calldata limit is set
 * before the post.
 */
export async function postForgedFinalHopDispute(
    h: MathPeerTestHarness,
    options: { auditorTransactionBytes?: number } = {}
) {
    let forgedHopSigner: string | undefined;
    await stageMirrorMissingConsumedTopUp(h, 1);
    // set before the post, so the live audit sees the same limit
    if (options.auditorTransactionBytes !== undefined)
        await h.rpcStub.limitTransactionBytes(
            2,
            options.auditorTransactionBytes
        );
    const forkId = h.activeForkId!;
    const disputer = h.getPeer(0);
    const kills = await Promise.all(
        h.peers.map((peer) => h.rpcStub.suppressDisputeKill(peer.index))
    );
    // the lagging peer is not under test: it misses the dispute log
    await h.rpcStub.holdDisputeCommittedEvents(1, { passFirst: false });
    const { dispute } = await h.tamper.postTamperedDispute(
        disputer.index,
        async (posted) => {
            // the hop sits at the height of the dispute's latest
            // finalized point, so the auditor's final block there has
            // consumed as many inbound blocks as that point
            const latestFinalizedHeight = Block.fromBlockConfirmation(
                posted.input.stateProof.milestones.at(-1)!
                    .blockConfirmations[0]!
            ).height;
            const previous = Block.fromBlockConfirmation(
                await blockConfirmationAt(h, 0, latestFinalizedHeight - 1)
            );
            const real = Block.fromBlockConfirmation(
                await blockConfirmationAt(h, 0, latestFinalizedHeight)
            );
            // a hop committing a snapshot nobody holds, signed by
            // neither the real author nor the disputer
            const forgedHop = await craftInvalidLinkedBlock(h, {
                height: latestFinalizedHeight,
                previousBlockHash: previous.hash,
                notAuthor: real.author,
                alsoNotAuthor: disputer.address
            });
            forgedHopSigner =
                Block.fromBlockConfirmation(forgedHop).author.toString();
            posted.input.stateProof.milestones = [
                { blockConfirmations: [forgedHop] },
                ...posted.input.stateProof.milestones
            ];
        }
    );
    expect(forgedHopSigner, "the forged hop was built").to.not.equal(undefined);
    return {
        forkId,
        disputer,
        kills,
        dispute,
        forgedHopSigner: forgedHopSigner!
    };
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
        height: options.invalidHeight,
        previousBlockHash: previous.hash,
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

/** An invalid block linked after the last block of `run`. */
export async function craftInvalidBlockAfter(
    h: MathPeerTestHarness,
    run: BlockConfirmationStruct[]
): Promise<BlockConfirmationStruct> {
    const last = Block.fromBlockConfirmation(run.at(-1)!);
    return await craftInvalidLinkedBlock(h, {
        height: last.height + 1,
        previousBlockHash: last.hash,
        notAuthor: last.author
    });
}

/**
 * A block linked after the last block of `run`, authored by an address that
 * is no participant and committing the real snapshot of `run`'s last block.
 */
export async function craftOutsiderBlockAfter(
    h: MathPeerTestHarness,
    run: BlockConfirmationStruct[]
): Promise<BlockConfirmationStruct> {
    const last = Block.fromBlockConfirmation(run.at(-1)!);
    return Codec.decode(
        await buildAndEncodeBlock(Wallet.createRandom(), {
            header: {
                channelId: h.channelId,
                forkId: h.activeForkId!,
                transactionCnt: last.height + 1
            },
            previousBlockHash: last.hash,
            stateSnapshotHash: last.stateSnapshotHash
        }),
        Type.BlockConfirmation
    );
}

/**
 * Three peers, blocks 0..4 final at all of them, every peer's kill is
 * suppressed. Peer 0 posts an omitted-data dispute of one milestone: the real
 * blocks from height 1, below peer 1's own final point and above the fork
 * genesis, and after the latest one the block `craftFault` gives. Peer 1 holds
 * no snapshot of that first block. `kill` sends peer 1's counter.
 */
export async function postFaultAfterFinalPoint(
    h: MathPeerTestHarness,
    craftFault: typeof craftInvalidBlockAfter
) {
    const { forkId, latestHeight } = await stageFinalBlocks(h, {
        postAnchor: false,
        finalBlocks: 3
    });
    expect(
        await localFinalizedHeight(h, 1),
        "the auditor's own final point is the latest block"
    ).to.equal(latestHeight);
    const kills = await Promise.all(
        h.peers.map((peer) => h.rpcStub.suppressDisputeKill(peer.index))
    );
    const run: BlockConfirmationStruct[] = [];
    for (let height = 1; height <= latestHeight; height++)
        run.push(await blockConfirmationAt(h, 0, height));
    run.push(await craftFault(h, run));
    const firstBlock = Block.fromBlockConfirmation(run[0]);
    expect(
        await h
            .control(h.getPeer(1))
            .query.getStateSnapshotStructByHash(firstBlock.stateSnapshotHash)
            .request(),
        "the auditor holds no snapshot of the milestone's first block"
    ).to.equal(null);
    const disputer = h.getPeer(0);
    const { dispute } = await h.tamper.postTamperedDispute(
        disputer.index,
        (posted) => replaceStateProof(posted, [{ blockConfirmations: run }])
    );
    return {
        dispute,
        disputer,
        faultIndex: run.length - 1,
        kill: async () => {
            await kills[1]!.restore();
            await killSpamDispute(h, 1, disputer.address, forkId);
            return readDisputeKill(h, disputer.address);
        }
    };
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

/** Hash of the snapshot `peerIndex` stores at `height` of the active fork. */
export async function snapshotAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: number
): Promise<StateSnapshot> {
    const result = await h
        .control(h.getPeer(peerIndex))
        .query.getStateSnapshotStructAt(h.activeForkId!, height)
        .request();
    if (!result) throw new Error(`peer ${peerIndex} has no snapshot ${height}`);
    return StateSnapshot.from(
        Codec.decode(result.encodedSnapshot, Type.StateSnapshot)
    );
}

/** Whether `peerIndex` keeps the full application state of `snapshot` as proof evidence. */
export async function holdsEvidenceState(
    h: MathPeerTestHarness,
    peerIndex: number,
    snapshot: StateSnapshot
): Promise<boolean> {
    return (
        (await h
            .control(h.getPeer(peerIndex))
            .query.getEvidenceState(snapshot.stateMachineStateHash)
            .request()) !== null
    );
}

/** The hashes of the blocks `peerIndex` keeps as proof evidence at `height` of `forkId`. */
export async function evidenceBlockHashesAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    height: number
): Promise<string[]> {
    return (
        await h
            .control(h.getPeer(peerIndex))
            .query.getEvidenceBlocksAt(forkId, height)
            .request()
    ).map((block) => block.hash);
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
 * The highest height of the active fork whose application state
 * `peerIndex` does not hold (peer 0's snapshots name the states), or -1.
 */
export async function highestMissingStateHeight(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<number> {
    const latest = await h
        .control(h.getPeer(0))
        .query.getLatestBlockHeight(h.activeForkId!)
        .request();
    let missing = -1;
    for (let height = 0; height <= (latest ?? -1); height++)
        if (!(await holdsState(h, peerIndex, await snapshotAt(h, 0, height))))
            missing = height;
    return missing;
}

/**
 * `peerIndex`'s own proof through `height` (built by AgreementManager) with
 * every confirmation signature removed: each milestone keeps only its
 * authors' signatures, so no threshold hop of it is proven.
 */
export async function unsignedOwnMilestonesThrough(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: number
): Promise<MilestoneProofStruct[]> {
    const { encodedStateProof } = await h
        .control(h.getPeer(peerIndex))
        .dispute.buildOwnAuditingData(h.activeForkId!, height)
        .request();
    return Codec.decode(encodedStateProof, Type.StateProof).milestones.map(
        (milestone) => ({
            blockConfirmations: milestone.blockConfirmations.map(
                (confirmation) => ({ ...confirmation, signatures: [] })
            )
        })
    );
}

/**
 * Three peers with four final blocks. Peer 0 posts the latest one as the
 * on-chain anchor while peer 2 holds its StateSnapshotUpdated events, so
 * peer 1's mirror is current and peer 2's lags at the genesis.
 */
export async function stageAnchorBehindLaggingMirror(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 3);
    await h.transition.advanceState({ count: 1, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const anchor = await postSnapshotPastLaggingMirrors(h, [2]);
    const latestHeight = await h
        .control(h.getPeer(0))
        .query.getLatestBlockHeight(h.activeForkId!)
        .request();
    expect(anchor.blockHeight, "the anchor is the latest block").to.equal(
        latestHeight
    );
    return {
        anchorHeight: anchor.blockHeight,
        currentIndex: 1,
        laggingIndex: 2
    };
}

/**
 * Four peers, blocks 0 and 1 final. The author of block 1 is cut off (its
 * view stays frozen at block 1) while the others author two more blocks that
 * cannot become final without it. Timeout checks are suppressed on every
 * peer. A live peer's dispute then carries a proof whose last milestone is
 * the final block 1 and the unfinalized tail 2, 3; it is returned with its
 * auditing data marked posted.
 */
export async function stageFrozenViewBehindDisputeTail(
    h: MathPeerTestHarness,
    options: { timeConfig?: Partial<TimeConfig> } = {}
) {
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        transitionCount: 2,
        timeConfig: options.timeConfig
    });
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

/** The blocks of `dispute`'s last milestone: a final block and a two-block tail. */
function disputeTailBlocks(dispute: DisputeStruct): Block[] {
    const run = dispute.input.stateProof.milestones.at(-1)!.blockConfirmations;
    expect(
        run.length,
        "the last milestone is a final block and a two-block tail"
    ).to.equal(3);
    return run.map((confirmation) => Block.fromBlockConfirmation(confirmation));
}

/**
 * Make `dispute` claim the state of its last milestone's second block (its
 * auditing data omitted), with an earlier milestone repeating that run plus
 * an authentic block at the next height by another author than the real
 * one (`otherAuthor`) or by the real block's own author (`shadowedAuthor`,
 * a double sign): support the walk checks but never executes, at the height
 * the real tail replays. Returns the forged block and the real block it
 * shadows.
 */
export async function forgeSupportAboveDisputeTail(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    options: { forger: "otherAuthor" | "shadowedAuthor" } = {
        forger: "otherAuthor"
    }
): Promise<{ forged: Block; shadowed: Block }> {
    const milestones = dispute.input.stateProof.milestones;
    const run = milestones.at(-1)!.blockConfirmations;
    const [, real, shadowed] = disputeTailBlocks(dispute);
    const forged =
        options.forger === "shadowedAuthor"
            ? await craftLinkedBlockBy(h, {
                  height: shadowed.height,
                  previousBlockHash: real.hash,
                  author: shadowed.author
              })
            : await craftInvalidLinkedBlock(h, {
                  height: shadowed.height,
                  previousBlockHash: real.hash,
                  notAuthor: shadowed.author
              });
    replaceStateProof(dispute, [
        ...milestones.slice(0, -1),
        { blockConfirmations: [run[0], run[1], forged] },
        { blockConfirmations: [run[0], run[1]] }
    ]);
    return { forged: Block.fromBlockConfirmation(forged), shadowed };
}

/**
 * {@link stageFrozenViewBehindDisputeTail} plus a copy of its honest
 * dispute Y forged by {@link forgeSupportAboveDisputeTail}: dispute X ends
 * one block above the frozen view and carries, as unexecuted support, a
 * forged block at the height of Y's last tail block.
 */
export async function stageForgedSupportBelowHonestTail(
    h: MathPeerTestHarness,
    options: { forger: "otherAuthor" | "shadowedAuthor" } = {
        forger: "otherAuthor"
    }
) {
    const staged = await stageFrozenViewBehindDisputeTail(h);
    const forgedDispute = Codec.decode(
        Codec.encode(staged.dispute, Type.Dispute),
        Type.Dispute
    );
    const { forged, shadowed } = await forgeSupportAboveDisputeTail(
        h,
        forgedDispute,
        options
    );
    expect(shadowed.height).to.equal(staged.frozenHeight + 2);
    return { ...staged, forgedDispute, forged, shadowed };
}

/**
 * `shadowed`'s author's re-signed copy of it one second later (a double sign
 * committing the same state at that timestamp), and the snapshot the copy
 * commits. `holderIndex` holds the snapshot of `shadowed`.
 */
async function resignedCopyOneSecondLater(
    h: MathPeerTestHarness,
    holderIndex: number,
    shadowed: Block
) {
    const author = h.peers.find((peer) => peer.address === shadowed.author)!;
    const header = shadowed.blockStruct.transaction.header;
    const timestamp = BigInt(header.timestamp) + 1n;
    // the snapshot commits the block timestamp; the block emits no outbound
    // message, so the timestamp is the only other change
    const shadowedSnapshot = await snapshotAt(h, holderIndex, shadowed.height);
    const copySnapshot = StateSnapshot.from({
        ...shadowedSnapshot.toStruct(),
        timestamp
    });
    const copy = await Block.fromBlockStruct(
        {
            ...shadowed.blockStruct,
            transaction: {
                ...shadowed.blockStruct.transaction,
                header: { ...header, timestamp }
            },
            stateSnapshotHash: copySnapshot.hash
        },
        author.signer
    );
    return { copy, copySnapshot };
}

/**
 * {@link stageFrozenViewBehindDisputeTail} plus a side dispute X: the honest
 * dispute Y with its last tail block replaced by the same author's re-signed
 * copy one second later (a double sign committing the same state at that
 * timestamp), its auditing data omitted. Auditing X replays that copy at a height the frozen
 * view leaves free. Returns X, the copy and the real block it shadows.
 */
export async function stageSideReplayBelowHonestTail(h: MathPeerTestHarness) {
    const staged = await stageFrozenViewBehindDisputeTail(h);
    const run =
        staged.dispute.input.stateProof.milestones.at(-1)!.blockConfirmations;
    const [, , shadowed] = disputeTailBlocks(staged.dispute);
    expect(shadowed.height).to.equal(staged.frozenHeight + 2);
    const { copy } = await resignedCopyOneSecondLater(
        h,
        staged.disputerIndex,
        shadowed
    );
    const sideDispute = Codec.decode(
        Codec.encode(staged.dispute, Type.Dispute),
        Type.Dispute
    );
    replaceStateProof(sideDispute, [
        ...staged.dispute.input.stateProof.milestones.slice(0, -1),
        { blockConfirmations: [run[0]!, run[1]!, copy.blockConfirmationStruct] }
    ]);
    return { ...staged, sideDispute, copy, shadowed };
}

/**
 * {@link stageFrozenViewBehindDisputeTail} plus, on the frozen peer, an
 * authentic block at the height of the honest dispute's last tail block, by
 * neither that block's author nor the frozen peer, linked to the tail block
 * before it, committing no state transition result, and persisted without moving the frozen view: what a side
 * dispute's replay leaves at a height the view leaves free. Returns the side
 * block and the real block it shadows.
 */
export async function stagePersistedSideBlockAtHonestTail(
    h: MathPeerTestHarness
) {
    const staged = await stageFrozenViewBehindDisputeTail(h);
    const [, real, shadowed] = disputeTailBlocks(staged.dispute);
    const frozen = h.getPeer(staged.frozenIndex);
    const author = h.peers.find(
        (peer) =>
            peer.address !== shadowed.author && peer.index !== frozen.index
    )!;
    const encodedSide = await buildAndEncodeBlock(author.signer, {
        header: {
            channelId: h.channelId,
            forkId: staged.forkId,
            transactionCnt: shadowed.height,
            participant: author.address
        },
        previousBlockHash: real.hash
    });
    await h.control(frozen).validation.storeBlockFixture(encodedSide).request();
    const side = Block.fromBlockConfirmation(
        Codec.decode(encodedSide, Type.BlockConfirmation)
    );
    return { ...staged, side, shadowed };
}

/**
 * {@link stageFrozenViewBehindDisputeTail}; the auditor is a live peer that
 * holds the honest tail (final block 1, then 2 and 3, its head). The frozen
 * peer's block 2, linked to block 1, is stored beside it: what a side
 * dispute's replay leaves. With `onHeadRun`, the auditor's executed blocks 2
 * and 3 are replaced by the frozen peer's block 2 and its block linked to
 * it, so the side block lies on the run that ends at the head. The frozen peer signed
 * neither real tail block. Returns the auditor, the side block and the
 * real block it shadows.
 */
export async function stageSideBlockBelowAuditorHead(
    h: MathPeerTestHarness,
    options: { onHeadRun: boolean }
) {
    const staged = await stageFrozenViewBehindDisputeTail(h);
    const { forkId } = staged;
    const [final, shadowed, head] = disputeTailBlocks(staged.dispute);
    const auditor = h.getPeer(staged.live[1]!);
    const frozen = h.getPeer(staged.frozenIndex);
    const control = h.control(auditor);
    expect(
        await control.query.getLatestBlockHeight(forkId).request(),
        "the auditor's head is the dispute's latest block"
    ).to.equal(head.height);
    const putFrozenBlock = async (height: number, previous: Block) => {
        const encoded = await buildAndEncodeBlock(frozen.signer, {
            header: {
                channelId: h.channelId,
                forkId,
                transactionCnt: height,
                participant: frozen.address
            },
            previousBlockHash: previous.hash
        });
        const block = Block.fromBlockConfirmation(
            Codec.decode(encoded, Type.BlockConfirmation)
        );
        if (options.onHeadRun)
            await control.spectate
                .replaceExecutedBlock(
                    Codec.encode(block.signedBlock, Type.SignedBlock) as string
                )
                .request();
        else await control.validation.storeBlockFixture(encoded).request();
        return block;
    };
    const side = await putFrozenBlock(shadowed.height, final);
    if (options.onHeadRun) await putFrozenBlock(head.height, side);
    expect(
        await control.query.getLatestBlockHeight(forkId).request(),
        "the head did not move"
    ).to.equal(head.height);
    return { ...staged, auditorIndex: auditor.index, side, shadowed };
}

/**
 * {@link stageBlindPendingAuditor} with authors 0-2 and peer 0's force-exit
 * dispute (its auditing data posted): the dispute ends at the head, a
 * threshold-final block the auditor never held. The auditor audits it.
 * Returns the audit run, the dispute, peer 0's head snapshot and the
 * auditor's gossip restore.
 */
export async function stageAuditedHeadAboveView(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup();
    const forkId = h.activeForkId!;
    const { auditorIndex, headHeight, restoreGossip } =
        await stageBlindPendingAuditor(h, [0, 1, 2]);
    await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
    const { dispute, auditingData } =
        await h.dispute.fetchConstructedDispute(0);
    dispute.postedAuditingData = true;
    const headSnapshot = await snapshotAt(h, 0, headHeight);
    const run = await h.dispute.auditDispute(
        auditorIndex,
        dispute,
        auditingData
    );
    return {
        forkId,
        auditorIndex,
        headHeight,
        headSnapshot,
        dispute,
        run,
        restoreGossip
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
 * Four peers; peer 1 uploads a dispute that states no reason, so every
 * honest auditor finds it invalid. Peers 1-3 stay out of the kill race:
 * peer 0 is the auditor under test, and its dispute uploads are recorded and
 * forwarded (`hold` parks each at its send). Timeout checks are suppressed.
 * `lagChainView`: peer 0's read node stays at the block before the dispute's
 * while another node keeps streaming its log, until `chainView.release`.
 */
export async function stageReasonlessInitialDispute(
    h: MathPeerTestHarness,
    options: {
        hold: boolean;
        countStateProofBuilds?: { failFirst: boolean };
        lagChainView?: boolean;
    }
) {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const spammer = h.getPeer(1);
    for (const index of [1, 2, 3]) await h.rpcStub.suppressDisputeKill(index);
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
 * A per-transaction calldata limit that holds peer `auditorIndex`'s kill of
 * peer `spammerIndex`'s reasonless dispute alone and its own upload alone,
 * but not both in one multicall: the larger of the two plus half the
 * smaller. Measured from both peers' disputes before the spam is posted;
 * the half-dispute margin covers what the kill's snapshot and the
 * replacement's flags change.
 */
async function splitTransactionBytes(
    h: MathPeerTestHarness,
    spammerIndex: number,
    auditorIndex: number
): Promise<number> {
    const spam = (await h.dispute.fetchConstructedDispute(spammerIndex))
        .dispute;
    const own = await h.dispute.fetchConstructedDispute(auditorIndex);
    const control = h.control(h.getPeer(auditorIndex));
    const { killBytes } = await control.dispute
        .getInvalidReasonKillBytes(
            Codec.encode(spam, Type.Dispute) as string,
            Codec.encode(
                own.auditingData.latestStateSnapshot,
                Type.StateSnapshot
            ) as string
        )
        .request();
    const { uploadBytes } = await control.dispute
        .getUploadEncoding(
            Codec.encode(
                own.disputeConfirmation,
                Type.DisputeConfirmation
            ) as string,
            Codec.encode(own.auditingData, Type.DisputeAuditingData) as string
        )
        .request();
    return (
        Math.max(killBytes, uploadBytes) +
        Math.floor(Math.min(killBytes, uploadBytes) / 2)
    );
}

/**
 * Four peers with a long evidence period; peer 1 uploads a reasonless
 * dispute, and peer 0's per-transaction calldata limit holds its kill alone
 * and its own upload alone, but not both (`splitTransactionBytes`). Peer 0's
 * lone kills and its uploads are recorded and forwarded; with `lostRace`
 * its kill is held until peer 2's kill and replacement landed, and with
 * `killFailure` its lone kill fails as that spec says. Peers 1 and 3 (and
 * peer 2 without `lostRace`) stay out of the kill race; timeout checks and
 * reductions are held.
 */
export async function stageSplitKillAndDispute(
    h: MathPeerTestHarness,
    options: { lostRace: boolean; killFailure?: DisputeSubmissionFailureSpec }
) {
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        timeConfig: { evidenceTime: 30 }
    });
    const forkId = h.activeForkId!;
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h.rpcStub.holdReductionRace(peer.index);
    }
    const auditor = h.getPeer(0);
    const spammer = h.getPeer(1);
    const rival = h.getPeer(2);
    const suppressed = options.lostRace ? [1, 3] : [1, 2, 3];
    for (const index of suppressed) await h.rpcStub.suppressDisputeKill(index);
    const maxTransactionBytes = await splitTransactionBytes(
        h,
        spammer.index,
        auditor.index
    );
    const restoreTransactionBytes = await h.rpcStub.limitTransactionBytes(
        auditor.index,
        maxTransactionBytes
    );
    const kills = await h.rpcStub.recordDisputeFraudProofApplies(
        auditor.index,
        { hold: options.lostRace, failWith: options.killFailure }
    );
    const uploads = await h.rpcStub.recordDisputeSubmissions(auditor.index, {
        forward: true
    });
    const rivalUploads = options.lostRace
        ? await h.rpcStub.recordDisputeSubmissions(rival.index, {
              forward: true
          })
        : undefined;
    // an upload landed once its dispute is in the window; each
    // DisputeCommitted event wakes the check
    const uploadLanded = async (recorder: typeof uploads, who: string) => {
        const timeoutMs = h.event.protocolEventTimeoutMs();
        await h.eventCountsBarrier.waitFor(
            async () => {
                const window = await h.channelManager.getWindowCommitments(
                    h.channelId,
                    forkId
                );
                return (await recorder.submissions()).some((submission) =>
                    window.includes(hash(submission.encodedDispute) as string)
                );
            },
            {
                timeoutMs,
                timeoutMessage: `${who}'s upload did not land within ${timeoutMs}ms`
            }
        );
    };
    await h.tamper.postTamperedDispute(spammer.index, stripDisputeReasons);
    if (rivalUploads) {
        await kills.waitUntilHeld(1);
        // the rival's kill and replacement land while ours waits
        await uploadLanded(rivalUploads, "the rival");
        await kills.release();
    }
    await uploadLanded(uploads, "the auditor");
    // the kill and the upload were sent: the limit is no longer needed
    await restoreTransactionBytes();
    return { forkId, auditor, spammer, rival, kills, uploads, rivalUploads };
}

/**
 * Four peers with a long evidence period; peer 1 uploads a reasonless
 * dispute. Peer 0's kill and replacement land in one multicall, so the window
 * is never empty again and no peer replaces the dispute. Peer 2 stored its
 * own counter, but its kill was skipped; its dispute uploads are now recorded
 * and forwarded with a best-effort multicall's upload rewritten as
 * `refuseUpload` says, and its lone kills are recorded. Peers 1 and 3 stay
 * out of the kill race; timeout checks and reductions are held.
 */
export async function stageRefusedKillAndDispute(
    h: MathPeerTestHarness,
    refuseUpload: RefusedUploadKind
) {
    // long enough that peer 2's upload is still inside the evidence period
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        timeConfig: { evidenceTime: 30 }
    });
    const forkId = h.activeForkId!;
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h.rpcStub.holdReductionRace(peer.index);
    }
    const spammer = h.getPeer(1);
    const slow = h.getPeer(2);
    for (const index of [1, 3]) await h.rpcStub.suppressDisputeKill(index);
    const skippedKill = await h.rpcStub.suppressDisputeKill(slow.index);
    const first = await h.rpcStub.recordDisputeSubmissions(0, {
        forward: true
    });
    await h.tamper.postTamperedDispute(spammer.index, stripDisputeReasons);
    await skippedKill.waitUntilSkipped();
    await waitFor(
        async () =>
            (await first.submissions()).some((submission) => submission.waited),
        h.event.protocolEventTimeoutMs()
    );
    const [landed] = await first.submissions();
    expect(landed.revert, "peer 0's replacement landed").to.equal(null);
    await skippedKill.restore();
    const submissions = await h.rpcStub.recordDisputeSubmissions(slow.index, {
        forward: true,
        refuseUpload
    });
    const applies = await h.rpcStub.recordDisputeFraudProofApplies(slow.index);
    return { forkId, spammer, slow, submissions, applies };
}

/**
 * Four peers with a long evidence period; peer 1 uploads a reasonless
 * dispute. Peer 0's kill and replacement land late in the kill period, after
 * which the evidence period closes; peer 2, a slow auditor whose dispute
 * construction was held, then builds its kill and dispute. Peers 1 and 3
 * stay out of the kill race; timeout checks and reductions are held. Peer
 * 2's dispute uploads (forwarded, a best-effort upload rewritten as
 * `refuseUpload` says) and lone kills are recorded; with `minimumEstimate`
 * its best-effort multicall estimate is answered with the least gas
 * (`bestEffortEstimates` reads that probe). Returns once peer 2's
 * construction is released.
 */
export type SlowAuditorPastEvidencePeriod = {
    forkId: ForkId;
    slow: TestPeer<P2pRuntimeHostRoot<HarnessControlRpc>, MathStateMachine>;
    /** Lone kills the slow auditor sent. */
    slowKills: { applies: () => Promise<RecordedFraudProofApply[]> };
    slowSubmissions: DisputeSubmissionRecording;
    /** The minimum-estimate probe's records, when installed. */
    bestEffortEstimates?: () => Promise<RecordedBestEffortEstimate[]>;
};

export async function stageSlowAuditorPastEvidencePeriod(
    h: MathPeerTestHarness,
    options: { minimumEstimate?: boolean; refuseUpload?: RefusedUploadKind }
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
        { forward: true, refuseUpload: options.refuseUpload }
    );
    const estimates = options.minimumEstimate
        ? await h.rpcStub.answerMinimumBestEffortEstimate(slow.index)
        : undefined;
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
        slowSubmissions,
        bestEffortEstimates: estimates?.estimates
    };
}

/**
 * The slow auditor of `stageSlowAuditorPastEvidencePeriod` sent one
 * best-effort multicall, kill first, that was mined; its refused upload was
 * the lost-race no-op: its dispute did not land, its marker rolled back, no
 * kill was sent alone, and its event pipeline survived. Returns the record.
 */
export async function expectSlowAuditorLostRaceNoOp(
    h: MathPeerTestHarness,
    staged: SlowAuditorPastEvidencePeriod
): Promise<RecordedDisputeSubmission> {
    const { forkId, slow, slowKills, slowSubmissions } = staged;
    await waitFor(
        async () =>
            (await slowSubmissions.submissions()).some(
                (submission) => submission.waited
            ),
        h.event.protocolEventTimeoutMs()
    );
    const recorded = await slowSubmissions.submissions();
    expect(recorded).to.have.length(1);
    const [multicall] = recorded;
    expect(multicall.method).to.equal("multicallBestEffortLast");
    expect(multicall.innerMethods[0]).to.equal("applyDisputeFraudProofs");
    expect(
        await h.channelManager.getWindowCommitments(h.channelId, forkId)
    ).to.have.length(1);
    expect(
        await h.execOnHost(
            slow,
            (sm, args) => sm.storage.disputes.didIDispute(args.forkId),
            { forkId }
        )
    ).to.equal(false);
    await h.rpcStub.waitUntilDisputeMutexIdle(slow.index);
    expect(await eventPipelineOutcome(h, slow.index)).to.deep.equal({
        failedBlocks: 0,
        isDisposed: false
    });
    expect(await slowKills.applies()).to.deep.equal([]);
    expect(await slowSubmissions.submissions()).to.have.length(1);
    return multicall;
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
 * posts its self-removal dispute with auditing data whose outbound run
 * (premise: the one block above the anchor) `forge` edits, recommitted, so
 * its own audit is bypassed. Returns once that dispute was killed.
 */
export async function postForgedOutboundRunDispute(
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
 * A `postForgedOutboundRunDispute` forge: the disputer signs a new last block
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
            stateSnapshotHash: forged.hash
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
 * anchor stays the genesis. A spectator joins (the pending disputer); its
 * view is then frozen (it ingests no later block) while the participants
 * finalize two more blocks. It never signs and its own dispute initiation is
 * suppressed.
 */
async function stageFrozenPendingDisputer(
    h: MathPeerTestHarness,
    timeConfig: Partial<TimeConfig>
) {
    // The disputer's join idles the authors longer than p2pTime +
    // agreementTime under load, and the next block fails the time check.
    await h.lifecycle.start(3, 0, { timeConfig });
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
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    return { forkId, disputer, olderHeight };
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
    const { forkId, disputer, olderHeight } = await stageFrozenPendingDisputer(
        h,
        { p2pTime: 15 }
    );
    const auditorIndex = await joinLateAuditorAwayFrom(
        h,
        [0, 1, 2],
        [disputer.index]
    );
    const olderSnapshot = await snapshotAt(h, 0, olderHeight);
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
    const leaveSnapshot = await snapshotAt(h, remaining[0]!, leaveHeight);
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
        leaveSnapshot,
        dispute,
        auditingData
    };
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
 * Three colluding participants and a chain anchor A at their latest final
 * block. Their authors leave every JOIN unconsumed; a spectator (Charlie)
 * syncs past A over real final blocks and joins (PENDING_PARTICIPANT), so it
 * holds those blocks from its synced final point on but not the state at A.
 * The colluders' dispute keeps A as its last milestone's first block and
 * forks right after it: a tail from A + 1 to one block past Charlie's view,
 * each block authentic, linked and signed by a participant other than the
 * real block's author. The dispute omits its auditing data (the last
 * milestone holds the anchor).
 */
export async function stageColludersForkAfterAnchor(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 3);
    await h.transition.advanceState({ count: 1, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const anchor = await postSnapshotPastLaggingMirrors(h, []);
    const forkId = h.activeForkId!;
    for (const index of [0, 1, 2]) {
        await h.rpcStub.suppressTimeoutCheck(index);
        await h.byzantine.stubPendingInboundInclusion(index);
    }
    const { peer: charlie } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20,
        waitForFinalization: true
    });
    await h.rpcStub.suppressTimeoutCheck(charlie.index);
    await h.join.joinChannelWait({ joiner: charlie });
    expect(
        await holdsState(h, charlie.index, anchor),
        "Charlie must not hold the state at the anchor"
    ).to.equal(false);
    const charlieHeight = (await h
        .control(charlie)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    expect(charlieHeight).to.be.greaterThan(anchor.blockHeight);
    const { dispute } = await h.dispute.fetchConstructedDispute(0);
    const run = [await blockConfirmationAt(h, 0, anchor.blockHeight)];
    for (
        let height = anchor.blockHeight + 1;
        height <= charlieHeight + 1;
        height++
    ) {
        const real = await h
            .control(h.getPeer(0))
            .query.getBlockByHeight(forkId, height)
            .request();
        const previous = Block.fromBlockConfirmation(run.at(-1)!);
        run.push(
            await craftInvalidLinkedBlock(h, {
                height,
                previousBlockHash: previous.hash,
                notAuthor: (real?.author ?? previous.author) as Address
            })
        );
    }
    replaceStateProof(dispute, [{ blockConfirmations: run }]);
    return {
        forkId,
        anchor,
        charlieIndex: charlie.index,
        charlieHeight,
        dispute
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

// Signing the colluded head must not consume an already-open evidence window.
async function prepareForgedDepositsHead(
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
 * The killed submitter's colluders also signed the real head: after the
 * forged dispute's kill each answers with its own real-head dispute. The
 * pending auditor verified the forged head as threshold-final, so it kills
 * each of them with DisputeConflictsWithFinalState (two realities cannot
 * both be final under one honest peer). The channel then reduces from the
 * auditor's own dispute alone: every disputing colluder and the submitter
 * are slashed and no fatal reduction stops the auditor. `remainingIndices`
 * are the peers the new fork keeps (default: the auditor alone); a colluder
 * that never disputed is not slashed and stays.
 */
export async function assertColludersKilledByConflict(
    h: MathPeerTestHarness,
    options: {
        forkId: ForkId;
        auditorIndex: number;
        submitterIndex: number;
        colluderIndices: number[];
        remainingIndices?: number[];
    }
): Promise<void> {
    const auditor = h.getPeer(options.auditorIndex);
    const isKilled = async (disputer: Address) =>
        (
            await h.channelManager.queryFilter(
                h.channelManager.filters.DisputeKilled(h.channelId)
            )
        ).some((log) => log.args.disputer === disputer);
    for (const index of options.colluderIndices) {
        const colluder = h.getPeer(index);
        await waitFor(
            () => isKilled(colluder.address),
            h.event.protocolEventTimeoutMs()
        );
        const kill = await readDisputeKill(h, colluder.address);
        expect(kill.killer, `colluder ${index}'s dispute`).to.equal(
            auditor.address
        );
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeConflictsWithFinalState
        ]);
        h.contextApi.markMaliciousPeer({ maliciousPeerIndex: index });
    }
    await h.dispute.resolveDisputeWait({
        forkId: options.forkId,
        honestPeerIndices: options.remainingIndices ?? [options.auditorIndex]
    });
    const slashedIndices = [options.submitterIndex, ...options.colluderIndices];
    await h.assert.dispute.slashedOnChainExactly(
        slashedIndices.map((index) => h.getPeer(index).address)
    );
    const reduction = await readWindowReduction(
        h,
        options.auditorIndex,
        options.forkId
    );
    expect(reduction.disputers).to.deep.equal([auditor.address]);
}

/** Until `auditorIndex` keeps `head` (the block a dispute it audits proved) as proof evidence at its height. */
export async function waitUntilAuditorKeptBlockAt(
    h: MathPeerTestHarness,
    auditorIndex: number,
    forkId: ForkId,
    head: { hash: string; encodedBlock: string } | null
): Promise<void> {
    if (!head) throw new Error("waitUntilAuditorKeptBlockAt: no head block");
    const height = Number(
        Codec.decode(head.encodedBlock, Type.Block).transaction.header
            .transactionCnt
    );
    await waitFor(
        async () =>
            (
                await evidenceBlockHashesAt(h, auditorIndex, forkId, height)
            ).includes(head.hash),
        h.event.protocolEventTimeoutMs()
    );
}

/**
 * The conflict counter `proof` against `dispute` rests on a threshold-final
 * block `auditorIndex` holds: the counter's dispute block sits above the
 * chain anchor and at most at the auditor's final height, the counter's
 * final proof walks on chain to exactly that block's height, and the
 * auditor's stored block there is another block committing that final
 * snapshot. Any final block the auditor verified qualifies, not only its
 * view's latest final point.
 */
export async function expectConflictWithAuditorsFinalBlock(
    h: MathPeerTestHarness,
    options: {
        auditorIndex: number;
        dispute: DisputeStruct;
        proof: DisputeConflictsWithFinalStateStruct;
        anchorHeight: number;
        auditorFinalHeight: number;
    }
): Promise<void> {
    const { dispute, proof } = options;
    const conflicting = Block.fromBlockConfirmation(
        dispute.input.stateProof.milestones[Number(proof.milestoneIndex)]!
            .blockConfirmations[Number(proof.blockIndex)]!
    );
    expect(conflicting.height).to.be.greaterThan(options.anchorHeight);
    expect(conflicting.height).to.be.at.most(options.auditorFinalHeight);
    const walk = await h.channelManager.verifyMilestones.staticCall(
        proof.finalProof
    );
    expect(walk.valid, "the final proof walks on chain").to.equal(true);
    expect(Number(walk.finalizedSnapshot.blockHeight)).to.equal(
        conflicting.height
    );
    expect(StateSnapshot.from(walk.finalizedSnapshot).hash).to.not.equal(
        conflicting.stateSnapshotHash
    );
    const stored = await h
        .control(h.getPeer(options.auditorIndex))
        .query.getBlockHashAt(
            dispute.input.forkId as ForkId,
            conflicting.height
        )
        .request();
    expect(stored, "the auditor holds its own block there").to.not.equal(null);
    expect(stored).to.not.equal(conflicting.hash);
}

/**
 * Three participants and a blind pending auditor (`stageBlindPendingAuditor`)
 * whose audit proof walks are parked. Peer 0 opens the window with its
 * real-head self-removal dispute, peer 1 adds its real-head dispute to that
 * window, and peer 2 posts the forged-head dispute (`postForgedDepositsHead`):
 * all three audits pass their pre-walk conflict checks with nothing stored at
 * the head's height and park before the walk. The participants' kills and
 * their other disputes are suppressed: only the auditor's counters land.
 */
export async function stageParallelHeadAudits(h: MathPeerTestHarness) {
    // The window opens before the audits are parked, so the evidence period
    // covers the two later uploads, the held walks and their release, the
    // three audits, and the auditor's own kill-and-dispute upload. Use the
    // approved balance-invariant evidence window, as the other audit orders.
    await h.scenario.preDisputeSetup({ timeConfig: { evidenceTime: 15 } });
    const forkId = h.activeForkId!;
    const { auditorIndex, restoreGossip } = await stageBlindPendingAuditor(
        h,
        [0, 1, 2]
    );
    await Promise.all(
        [0, 1, 2].map((index) => h.rpcStub.suppressDisputeKill(index))
    );
    await h.dispute.suppressDisputeInitiation([0, 1, 2]);
    const walks = await h.rpcStub.holdProofWalks(auditorIndex);

    const realHead = (await h
        .control(h.getPeer(0))
        .query.getLatestBlockInfo(forkId)
        .request())!;
    const forged = await prepareForgedDepositsHead(h, 2, [auditorIndex]);
    await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
    h.context.leftChannelPeerIndices = [...h.context.leftChannelPeerIndices, 0];
    const [openWindow, postRealHead, postForgedHead] = await Promise.all([
        h.tamper.prepareTamperedDispute(0, () => {}, { markMalicious: false }),
        // the open window is peer 1's reason
        h.tamper.prepareTamperedDispute(
            1,
            (dispute) => {
                dispute.input.requireExistingDisputeWindow = true;
            },
            { markMalicious: false }
        ),
        h.tamper.prepareTamperedDispute(2, forged.tamper)
    ]);
    await openWindow();
    // Both later submissions depend on that opening, not on each other.
    await Promise.all([postRealHead(), postForgedHead()]);
    const forgedHead = forged.head;
    await walks.waitUntilHeld([realHead.hash, realHead.hash, forgedHead.hash]);
    const headHeight = Number(
        Codec.decode(realHead.encodedBlock, Type.Block).transaction.header
            .transactionCnt
    );
    expect(
        await h
            .control(h.getPeer(auditorIndex))
            .query.getBlockHashAt(forkId, headHeight)
            .request(),
        "no head is stored while the audits are parked"
    ).to.equal(null);
    return {
        forkId,
        auditorIndex,
        restoreGossip,
        walks,
        realHead,
        forgedHead,
        headHeight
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
 * Peer 0 posts a valid timeout dispute against the real next writer once
 * the writer's full wait has passed. Reductions and the peers' own timeout
 * checks are held, so the committed dispute stays under audit and no
 * natural timeout dispute races it. Returns the window's creation
 * timestamp and the timeout's deadline (head timestamp + timeoutWaitTime).
 */
export async function postTimelyNextWriterTimeout(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup();
    const forkId = h.activeForkId!;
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
    return { dispute, windowTs, deadline: headTs + wait };
}

/**
 * Peer 0's committed timeout of the next writer, with posted auditing data,
 * audited by peer 1, whose head is below the block before the timeout
 * height: it holds neither that block nor the state after it.
 * `isWaitElapsed`: the window opens after the writer's full wait, else before.
 */
export async function postTimeoutAboveAuditorHead(
    h: MathPeerTestHarness,
    options: { isWaitElapsed: boolean }
) {
    const timeConfig = options.isWaitElapsed
        ? undefined
        : WIDE_WAIT_TIME_CONFIG;
    await h.scenario.preDisputeSetup({ transitionCount: 3, timeConfig });
    const forkId = h.activeForkId!;
    const { kill } = await holdOutcomesForAudit(h, 1);
    const auditor = h.control(h.getPeer(1));
    const head = (await auditor.query.getLatestBlockInfo(forkId).request())!;
    const { header } = Codec.decode(head.encodedBlock, Type.Block).transaction;
    const headHeight = Number(header.transactionCnt);
    const deadline =
        Number(header.timestamp) +
        timeoutWaitTime(resolveTestTimeConfig(timeConfig), headHeight + 1);
    await h.rpcStub.dropNetworkConfirmations(1);
    await auditor.stub
        .rebuildStoredProof(forkId, { throughHeight: headHeight - 1 })
        .request();
    expect(
        await auditor.query.isBlockHeld(forkId, headHeight).request(),
        "the block before the timeout height"
    ).to.equal(false);
    await h.tamper.plantFreshTimeoutForNextWriter(0);
    if (options.isWaitElapsed) await h.event.waitUntilTimestamp(deadline + 2);
    let postedAuditingData: DisputeAuditingDataStruct | undefined;
    const { dispute } = await h.tamper.postTamperedDispute(
        0,
        (posted, _confirmation, auditingData) => {
            posted.postedAuditingData = true;
            postedAuditingData = auditingData;
        },
        { markMalicious: !options.isWaitElapsed }
    );
    expect(Number(dispute.input.timeout.blockHeight)).to.equal(headHeight + 1);
    const windowTs = Number(
        await h.channelManager.getDisputeWindowCreationTimestamp(
            h.channelId,
            forkId
        )
    );
    return {
        dispute,
        auditingData: postedAuditingData,
        windowTs,
        deadline,
        kill: () => kill(h.getPeer(0).address)
    };
}

/**
 * Every peer's reduction and kill are held and its timeout check is off.
 * `kill` lets `auditorIndex` kill the dispute of `disputer` it stored a
 * counter for, and returns the kill.
 */
async function holdOutcomesForAudit(
    h: MathPeerTestHarness,
    auditorIndex: number
) {
    let heldKill: { restore: () => Promise<void> } | undefined;
    for (const peer of h.peers) {
        await h.rpcStub.holdReductionRace(peer.index);
        const held = await h.rpcStub.suppressDisputeKill(peer.index);
        if (peer.index === auditorIndex) heldKill = held;
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    }
    return {
        kill: async (disputer: Address) => {
            await heldKill!.restore();
            await killSpamDispute(h, auditorIndex, disputer, h.activeForkId!);
            return readDisputeKill(h, disputer);
        }
    };
}

/**
 * {@link stageFrozenViewBehindDisputeTail} with a wide wait; a live auditor
 * holds the tail's latest block, whose author posted its calldata. Another
 * live peer times out the next writer at once, with a proof that ends at the
 * same author's re-signed copy of that block, one second later. Every
 * reduction and kill is held.
 */
export async function postEarlyTimeoutOnCopyOfPostedBlock(
    h: MathPeerTestHarness
) {
    const staged = await stageFrozenViewBehindDisputeTail(h, {
        timeConfig: WIDE_WAIT_TIME_CONFIG
    });
    const { forkId, disputerIndex } = staged;
    const run =
        staged.dispute.input.stateProof.milestones.at(-1)!.blockConfirmations;
    const [, , shadowed] = disputeTailBlocks(staged.dispute);
    const { copy, copySnapshot } = await resignedCopyOneSecondLater(
        h,
        disputerIndex,
        shadowed
    );
    const auditorIndex = staged.live.find(
        (index) =>
            index !== disputerIndex &&
            h.getPeer(index).address !== shadowed.author
    )!;
    await holdOutcomesForAudit(h, auditorIndex);
    // the author posts it once the frozen peer's signature stays missing
    const heldBlock = () =>
        h
            .control(h.getPeer(auditorIndex))
            .query.getBlockByHeight(forkId, shadowed.height)
            .request();
    await waitFor(
        async () => !!(await heldBlock())?.onChainTimestamp,
        h.event.protocolEventTimeoutMs()
    );
    expect(
        Block.fromBlockConfirmation(
            Codec.decode(
                (await heldBlock())!.encodedBlockConfirmation,
                Type.BlockConfirmation
            )
        ).hash,
        "the auditor holds the posted block, not its copy"
    ).to.equal(shadowed.hash);
    const heldOnChainTimestamp = (await heldBlock())!.onChainTimestamp!;
    await h.tamper.plantFreshTimeoutForNextWriter(disputerIndex);
    const { dispute } = await h.tamper.postTamperedDispute(
        disputerIndex,
        (posted) => {
            replaceStateProof(posted, [
                ...posted.input.stateProof.milestones.slice(0, -1),
                {
                    blockConfirmations: [
                        run[0]!,
                        run[1]!,
                        copy.blockConfirmationStruct
                    ]
                }
            ]);
            expect(posted.input.latestStateSnapshotHash).to.equal(
                copySnapshot.hash
            );
        }
    );
    expect(Number(dispute.input.timeout.blockHeight)).to.equal(copy.height + 1);
    return { dispute, auditorIndex, heldOnChainTimestamp };
}

/**
 * Three participants and a pending disputer ({@link stageFrozenPendingDisputer})
 * with a wide wait: the participants finalized two more blocks, so a
 * participant pruned the block the disputer's view ends at. The disputer
 * times out the next writer at once. Every reduction and kill is held.
 */
export async function postEarlyTimeoutOnPrunedBlock(h: MathPeerTestHarness) {
    const { forkId, disputer, olderHeight } = await stageFrozenPendingDisputer(
        h,
        { ...WIDE_WAIT_TIME_CONFIG, p2pTime: 15 }
    );
    const auditorIndex = 0;
    const { kill } = await holdOutcomesForAudit(h, auditorIndex);
    expect(
        await h
            .control(h.getPeer(auditorIndex))
            .query.isBlockHeld(forkId, olderHeight)
            .request(),
        "the auditor pruned the block before the timeout height"
    ).to.equal(false);
    const accused = await h.control(disputer).query.getNextToWrite().request();
    await h.tamper.plantFreshTimeoutForParticipant(disputer.index, accused);
    let postedAuditingData: DisputeAuditingDataStruct | undefined;
    const { dispute } = await h.tamper.postTamperedDispute(
        disputer.index,
        (_dispute, _confirmation, auditingData) => {
            postedAuditingData = auditingData;
        }
    );
    expect(Number(dispute.input.timeout.blockHeight)).to.equal(olderHeight + 1);
    return {
        dispute,
        auditingData: dispute.postedAuditingData
            ? postedAuditingData
            : undefined,
        disputer,
        auditorIndex,
        kill: () => kill(disputer.address)
    };
}

/**
 * Three peers with a wide wait; peer 0 times out the next writer at once,
 * with `signature` as the forfeit signature. Every reduction and kill is
 * held; `kill` sends peer 1's.
 */
export async function postEarlyTimeoutWithForfeitSignature(
    h: MathPeerTestHarness,
    signature: string
) {
    await h.scenario.preDisputeSetup({ timeConfig: WIDE_WAIT_TIME_CONFIG });
    const { kill } = await holdOutcomesForAudit(h, 1);
    await h.tamper.plantFreshTimeoutForNextWriter(0);
    const { dispute } = await h.tamper.postTamperedDispute(0, (posted) => {
        posted.input.timeout.participantSignatureOnPreviousBlock = signature;
    });
    return { dispute, kill: () => kill(h.getPeer(0).address) };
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
    dispute: DisputeStruct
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
        .holdStateMutexOnState(Number(dispute.input.timeout.blockHeight) - 2)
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
    await h.transition.advanceState({
        count: 2,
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
        hopHeight,
        dispute,
        auditingData
    };
}

/**
 * {@link stageMirrorMissingConsumedTopUp} (three peers, peer 1's mirror
 * misses the consumed top-up, and peer 1 has not advanced over its blocks
 * from the top-up on yet) and then peer 0 posts its latest final block as the chain
 * anchor while peer 1 also holds that snapshot event. Peer 1 proves no local
 * final point from the top-up on and its mirror walks from the genesis;
 * peer 2 mirrors the anchor.
 */
export async function stageLaggingAuditorBelowAnchor(h: MathPeerTestHarness) {
    await stageMirrorMissingConsumedTopUp(h, 1, {
        keepFinalPointBelowTopUp: true
    });
    const anchor = await postSnapshotPastLaggingMirrors(h, [1]);
    return { anchor, currentIndex: 2, laggingIndex: 1 };
}

/**
 * Three participants. A spectator (Charlie) syncs and stops receiving block
 * gossip; every later sync of his fails, so the anchor post does not bring
 * him to it. The participants then finalize two blocks, post the chain anchor A
 * at the latest and author block A + 1, none of which Charlie holds; Charlie
 * then joins (PENDING_PARTICIPANT). The join comes after the anchor post: an
 * unconsumed JOIN on chain blocks a snapshot update. Peer 0's
 * dispute is the participants' real history from the anchor: the run holding
 * A with A + 1 as its tail, auditing data omitted under the anchor rule. No
 * block of it conflicts with a final block Charlie holds, and Charlie lacks
 * the state at A its tail replay needs.
 */
export async function stageBlindPendingBelowRealAnchor(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 0);
    const forkId = h.activeForkId!;
    for (const index of [0, 1, 2]) await h.rpcStub.suppressTimeoutCheck(index);
    const { peer: charlie } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20,
        waitForFinalization: true
    });
    await h.rpcStub.suppressTimeoutCheck(charlie.index);
    await h.rpcStub.dropNetworkConfirmations(charlie.index);
    // a spectator behind the posted anchor syncs to it: Charlie's syncs fail
    const { stub } = h.control(charlie);
    await stub.stubHoldSpectateSyncApplication(undefined, true).request();
    await stub.releaseHeldSpectateSyncApplication().request();
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    const anchor = await h.transition.postSnapshotWait();
    if (!anchor) throw new Error("No finalized snapshot to anchor on chain");
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    await h.join.joinChannelWait({ joiner: charlie });
    expect(
        await holdsState(h, charlie.index, anchor),
        "Charlie must not hold the state at the anchor"
    ).to.equal(false);
    for (const height of [anchor.blockHeight, anchor.blockHeight + 1])
        expect(
            await h
                .control(charlie)
                .query.getBlockHashAt(forkId, height)
                .request(),
            `Charlie holds no block at ${height}`
        ).to.equal(null);
    await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
    const { dispute } = await h.dispute.fetchConstructedDispute(0);
    replaceStateProof(dispute, [
        {
            blockConfirmations: [
                await blockConfirmationAt(h, 0, anchor.blockHeight),
                await blockConfirmationAt(h, 0, anchor.blockHeight + 1)
            ]
        }
    ]);
    return { forkId, anchor, charlieIndex: charlie.index, dispute };
}

/**
 * {@link stageFinalityFromNextBlock}, with an auditor synced from the
 * initial finalized state peer 1 served and its network confirmations
 * dropped. Returns the fork, the observer and the auditor.
 */
async function stageAuditorOnInitialFinalizedState(h: MathPeerTestHarness) {
    let served = "";
    const { forkId, observerIndex } = await stageFinalityFromNextBlock(
        h,
        async () => {
            const payload = await h
                .control(h.getPeer(1))
                .spectate.generateSyncPayload(h.channelId, h.activeForkId!, 1)
                .request();
            if (!payload)
                throw new Error("The initial finalized state was not served");
            served = payload.encodedSyncPayload;
        }
    );
    const auditor = await syncSpectatorOnServedPayload(
        h,
        served,
        [0, 1, 2],
        [],
        async (peer) => {
            await h.rpcStub.dropNetworkConfirmations(peer.index);
        }
    );
    return { forkId, observerIndex, auditor };
}

/**
 * A spectator synced to block 1 whose view stays frozen at next height 2
 * (it drops network confirmations) accepts the observer's real dispute,
 * whose one milestone [2, 3] proves block 2 final: that audit's evidence
 * holds a final point at height 2 above the view. Returns the auditor and
 * its frozen next height.
 */
export async function stageFrozenAuditorWithEvidence(h: MathPeerTestHarness) {
    const { forkId, observerIndex, auditor } =
        await stageAuditorOnInitialFinalizedState(h);
    const before = await h
        .control(auditor)
        .query.getNextBlockHeight(forkId)
        .request();
    expect(before).to.equal(2);
    const original = await h.dispute.fetchConstructedDispute(observerIndex);
    expect(
        original.dispute.input.stateProof.milestones.map((milestone) =>
            milestone.blockConfirmations.map(
                (confirmation) =>
                    Block.fromBlockConfirmation(confirmation).height
            )
        ),
        "the stored audit evidence must prove 2 through 3"
    ).to.deep.equal([[2, 3]]);
    const accepted = await h.dispute.auditDispute(
        auditor.index,
        original.dispute,
        original.auditingData
    );
    expect(accepted).to.include({ outcome: "returned", isValid: true });
    return { forkId, observerIndex, auditor, before };
}

/** A frozen spectator audits two valid virtual-final walks with conflicting commitments at height 2. */
export async function runConcurrentVirtualFinalAudits(
    h: MathPeerTestHarness,
    forgedFirst: boolean
) {
    const { forkId, observerIndex, auditor } =
        await stageAuditorOnInitialFinalizedState(h);
    const real = await h.dispute.fetchConstructedDispute(observerIndex);
    expect(
        real.dispute.input.stateProof.milestones.map((milestone) =>
            milestone.blockConfirmations.map(
                (confirmation) =>
                    Block.fromBlockConfirmation(confirmation).height
            )
        ),
        "the fixture still needs block 3 to prove block 2"
    ).to.deep.equal([[2, 3]]);
    const forged = {
        dispute: Codec.decode(
            Codec.encode(real.dispute, Type.Dispute),
            Type.Dispute
        ),
        auditingData: Codec.decode(
            Codec.encode(real.auditingData, Type.DisputeAuditingData),
            Type.DisputeAuditingData
        )
    };
    const run = forged.dispute.input.stateProof.milestones.at(-1)!;
    const firstSnapshot = StateSnapshot.from(
        forged.auditingData.milestoneSnapshots.at(-1)!
    );
    const lastSnapshot = StateSnapshot.from(
        forged.auditingData.latestStateSnapshot
    );
    const forgeSnapshot = (snapshot: StateSnapshot) =>
        StateSnapshot.from({
            ...snapshot.toStruct(),
            snapshotData: {
                ...snapshot.snapshotData,
                totalDeposits: {
                    ...snapshot.snapshotData.totalDeposits,
                    amount:
                        BigInt(snapshot.snapshotData.totalDeposits.amount) + 1n
                }
            }
        });
    const forgedFirstSnapshot = forgeSnapshot(firstSnapshot);
    const forgedLastSnapshot = forgeSnapshot(lastSnapshot);
    let previous: Block | undefined;
    for (let index = 0; index < run.blockConfirmations.length; index++) {
        const original = Block.fromBlockConfirmation(
            run.blockConfirmations[index]
        );
        const author = h.peers.find(
            (peer) => peer.address === original.author
        )!;
        const block = await Block.fromBlockStruct(
            {
                ...original.blockStruct,
                previousBlockHash: previous?.hash ?? original.previousBlockHash,
                stateSnapshotHash:
                    index === 0
                        ? forgedFirstSnapshot.hash
                        : forgedLastSnapshot.hash
            },
            author.signer
        );
        for (const signer of original.confirmationSignerAddresses) {
            const peer = h.peers.find(
                (candidate) => candidate.address === signer
            )!;
            block.expandSignatures([await block.sign(peer.signer)]);
        }
        run.blockConfirmations[index] = block.blockConfirmationStruct;
        previous = block;
    }
    forged.auditingData.milestoneSnapshots[
        forged.auditingData.milestoneSnapshots.length - 1
    ] = forgedFirstSnapshot.toStruct();
    forged.auditingData.latestStateSnapshot = forgedLastSnapshot.toStruct();
    forged.dispute.input.latestStateSnapshotHash = forgedLastSnapshot.hash;
    forged.dispute.input.disputeAuditingDataHash = hash(
        Codec.encode(forged.auditingData, Type.DisputeAuditingData)
    );
    forged.dispute.postedAuditingData = true;
    const realLast = Block.fromBlockConfirmation(
        real.dispute.input.stateProof.milestones
            .at(-1)!
            .blockConfirmations.at(-1)!
    ).hash;
    const forgedLast = previous!.hash;
    const held = await h.rpcStub.holdProofWalks(auditor.index);
    const realAudit = h.dispute.auditDispute(
        auditor.index,
        real.dispute,
        real.auditingData
    );
    const forgedAudit = h.dispute.auditDispute(
        auditor.index,
        forged.dispute,
        forged.auditingData
    );
    realAudit.catch(() => undefined);
    forgedAudit.catch(() => undefined);
    try {
        await held.waitUntilHeld([String(realLast), String(forgedLast)]);
        await held.release(String(forgedFirst ? forgedLast : realLast));
        await (forgedFirst ? forgedAudit : realAudit);
        await held.release(String(forgedFirst ? realLast : forgedLast));
        const loser = await (forgedFirst ? realAudit : forgedAudit);
        expect(loser.storedProof?.disputeFraudProofType).to.equal(
            DisputeFraudProofType.DisputeConflictsWithFinalState
        );
        const proof = Codec.decode(
            loser.storedProof!.encodedProof,
            DisputeFraudProofType.DisputeConflictsWithFinalState
        );
        expect(
            (
                await h.channelManager.isDisputeConflictingWithFinalState.staticCall(
                    forgedFirst ? real.dispute : forged.dispute,
                    proof
                )
            )[0]
        ).to.equal(true);
        expect(
            await h.control(auditor).query.getNextBlockHeight(forkId).request()
        ).to.equal(2);
        // the first proof's final block is kept as evidence, not history
        expect(
            await h.control(auditor).query.getBlockHashAt(forkId, 2).request()
        ).to.equal(null);
        expect(
            await evidenceBlockHashesAt(h, auditor.index, forkId, 2)
        ).to.include(
            Block.fromBlockConfirmation(
                (forgedFirst
                    ? forged.dispute
                    : real.dispute
                ).input.stateProof.milestones.at(-1)!.blockConfirmations[0]
            ).hash
        );
    } finally {
        await held.restore();
        await Promise.allSettled([realAudit, forgedAudit]);
    }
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

    // the timeout clock runs from the block below the posted one, or genesis
    const previousTimestamp =
        options.blocksBefore > 0
            ? (await h
                  .control(h.getPeer(auditorIndex))
                  .query.getBlockByHeight(forkId, options.blocksBefore - 1)
                  .request())!.timestamp
            : Number(
                  (await h.channelManager.getStateSnapshot(h.channelId))
                      .timestamp
              );
    await h.event.waitUntilTimestamp(
        previousTimestamp +
            timeoutWaitTime(
                resolveTestTimeConfig(timeConfig),
                options.blocksBefore
            ) +
            1
    );
    await h.tamper.plantFreshTimeoutForParticipant(
        disputerIndex,
        calldataAuthor.address
    );

    const posted = await h
        .control(h.getPeer(auditorIndex))
        .query.getBlockByHeight(forkId, options.blocksBefore)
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
 * `previousBlock` is the block below the posted one, or null at genesis.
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
        options.blocksBefore
    );
    expect(dispute.input.timeout.participant).to.equal(
        staged.calldataAuthor.address
    );
    expect(dispute.postedAuditingData).to.equal(false);
    const previousBlock =
        options.blocksBefore > 0
            ? await h
                  .control(h.getPeer(staged.auditorIndex))
                  .query.getBlockByHeight(
                      staged.forkId,
                      options.blocksBefore - 1
                  )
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
        options.blocksBefore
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
