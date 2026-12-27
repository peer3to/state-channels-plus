// @spec-test-coverage-ignore: anchor-counter and block-challenge-boundary staging shared by mapped dispute-validation cases
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import {
    DisputeFraudProofType,
    FraudProofType,
    toSolidityDisputeFraudProofType,
    toSolidityFraudProofType
} from "@/types/sol-enums";
import type { Address, ForkId, Hash } from "@/types/types";
import { Codec, Type, hash } from "@/utils";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { waitFor } from "@test/utils/waitFor";
import type {
    BlockConfirmationStruct,
    BlockStruct,
    SignedBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type {
    DisputeAuditingDataStruct,
    DisputeConfirmationStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import type {
    DisputeFraudProofStruct,
    FraudProofStruct,
    StateProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
import { expect } from "chai";
import { Signer, Wallet } from "ethers";

/**
 * Anchored tail staging (`stageAnchorBeforeUnfinalizedTail`): blocks 1..3
 * final after the genesis block zero, the chain anchor at block 3, then
 * blocks 4 and 5 that peer 2 (offline) never signs. Peer 3 submits the
 * dispute.
 */
export const ANCHORED_TAIL = {
    anchorHeight: 3,
    offlineIndex: 2,
    submitterIndex: 3,
    onlineIndices: [0, 1, 3]
} as const;

/**
 * Auditor below the chain anchor (`stageAuditorBelowChainAnchor`): peer 2
 * never receives another peer's block or signature after block 2, so its own
 * final point is block 2 while the chain anchor is block 3 (its own block,
 * whose full state it holds).
 */
export const BELOW_ANCHOR_AUDITOR = {
    anchorHeight: 3,
    belowAnchorIndex: 2,
    currentIndices: [0, 1, 3]
} as const;

/** One dispute fraud proof a challenger sends: its type and encoded proof. */
export type BlockChallenge = {
    proofType: DisputeFraudProofType;
    encodedProof: DisputeFraudProofStruct["encodedProof"];
};

/** The block-specific counters whose proof names a last-milestone position. */
export type BlockChallengeType =
    | DisputeFraudProofType.DisputeInvalidBlockStructure
    | DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
    | DisputeFraudProofType.DisputeBlockAuthorNotParticipant;

/** Every participant of the channel suppresses its writer-timeout dispute. */
async function suppressWriterTimeouts(
    h: MathPeerTestHarness,
    peerCount: number
) {
    await suppressTimeoutChecks(
        h,
        Array.from({ length: peerCount }, (_, index) => index)
    );
}

/** A block as peer 0 held it while it was the tip, with its snapshot and full state. */
type RecordedBlock = {
    confirmation: BlockConfirmationStruct;
    encodedSnapshot: string;
    state: string;
};

/**
 * Blocks recorded by the stagings, by fork and height, and their snapshots
 * and states by snapshot hash. Pruning keeps blocks, snapshots and states
 * only from the final point on, so the history a test puts in front of the
 * anchor, and the evidence before an early block, is recorded while each
 * block is peer 0's tip.
 */
const recordedBlocks = new Map<string, RecordedBlock>();
const recordedStates = new Map<
    string,
    { encodedSnapshot: string; state: string }
>();

async function recordTip(h: MathPeerTestHarness): Promise<void> {
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(0)).query;
    const bundle = await query.getLatestBlockBundle(forkId).request();
    if (!bundle) throw new Error("peer 0 holds no tip");
    const stored = await query
        .getStateSnapshotStructByHash(bundle.stateSnapshotHash as Hash)
        .request();
    if (!stored)
        throw new Error(`peer 0 lacks the tip ${bundle.height} snapshot`);
    const state = await query
        .getStateMachineState(
            Codec.decode(stored.encodedSnapshot, Type.StateSnapshot)
                .snapshotData.stateMachineStateHash as Hash
        )
        .request();
    if (state === null)
        throw new Error(`peer 0 lacks the tip ${bundle.height} state`);
    recordedBlocks.set(`${forkId}:${bundle.height}`, {
        confirmation: Codec.decode(
            bundle.encodedBlockConfirmation,
            Type.BlockConfirmation
        ),
        encodedSnapshot: stored.encodedSnapshot,
        state
    });
    recordedStates.set(String(bundle.stateSnapshotHash), {
        encodedSnapshot: stored.encodedSnapshot,
        state
    });
}

/** The block the stagings recorded at `height` of `forkId`, with its snapshot and full state. */
export function recordedBlockAt(
    forkId: ForkId,
    height: number
): RecordedBlock | undefined {
    return recordedBlocks.get(`${forkId}:${height}`);
}

/**
 * Records the fork's genesis snapshot and full state: the evidence before
 * block one, pruned once the final point passes the genesis.
 */
async function recordGenesis(h: MathPeerTestHarness): Promise<void> {
    const forkId = h.activeForkId!;
    const control = h.control(h.getPeer(0));
    const encodedSnapshot = (
        await control.dispute.getGenesisSnapshotStruct(forkId).request()
    )?.encodedSnapshot;
    if (!encodedSnapshot) throw new Error("peer 0 lacks the genesis snapshot");
    const genesis = StateSnapshot.from(
        Codec.decode(encodedSnapshot, Type.StateSnapshot)
    );
    const state = await control.query
        .getStateMachineState(
            genesis.snapshotData.stateMachineStateHash as Hash
        )
        .request();
    if (state === null) throw new Error("peer 0 lacks the genesis state");
    recordedStates.set(String(genesis.hash), { encodedSnapshot, state });
}

/**
 * Authors `count` final blocks one by one, recording each tip (and, first,
 * the genesis evidence).
 */
export async function advanceRecording(
    h: MathPeerTestHarness,
    count: number
): Promise<void> {
    await recordGenesis(h);
    for (let i = 0; i < count; i++) {
        await h.transition.advanceState({ count: 1 });
        await recordTip(h);
    }
}

/** The block at `height` as the observer holds it, else as recorded. */
async function heldBlock(
    h: MathPeerTestHarness,
    observerIndex: number,
    forkId: ForkId,
    height: number
): Promise<BlockConfirmationStruct> {
    const bundle = await h
        .control(h.getPeer(observerIndex))
        .query.getBlockByHeight(forkId, height)
        .request();
    if (bundle)
        return Codec.decode(
            bundle.encodedBlockConfirmation,
            Type.BlockConfirmation
        );
    const recorded = recordedBlocks.get(`${forkId}:${height}`);
    if (!recorded) throw new Error(`observer lacks block ${height}`);
    return recorded.confirmation;
}

/** The snapshot `snapshotHash` and its full state as the observer holds them, else as recorded. */
async function heldSnapshotAndState(
    h: MathPeerTestHarness,
    observerIndex: number,
    snapshotHash: Hash
): Promise<{ encodedSnapshot: string; state: string } | undefined> {
    const query = h.control(h.getPeer(observerIndex)).query;
    const stored = await query
        .getStateSnapshotStructByHash(snapshotHash)
        .request();
    if (stored) {
        const state = await query
            .getStateMachineState(
                Codec.decode(stored.encodedSnapshot, Type.StateSnapshot)
                    .snapshotData.stateMachineStateHash as Hash
            )
            .request();
        if (state !== null)
            return { encodedSnapshot: stored.encodedSnapshot, state };
    }
    return recordedStates.get(String(snapshotHash));
}

function markStaged(h: MathPeerTestHarness): ForkId {
    h.event.resetEventSpies();
    h.contextApi.captureOriginalFork();
    return h.activeForkId!;
}

/**
 * Four peers; blocks 1..3 final on every peer (recorded). Publish their
 * snapshot while peer 2 goes offline and blocks 4 and 5 stay unfinalized.
 * Before returning, the chain anchors at block 3 and every peer has handled
 * the post. Peer 3's own proof is the anchor-holding run [3, 4, 5].
 */
export async function stageAnchorBeforeUnfinalizedTail(
    h: MathPeerTestHarness
): Promise<ForkId> {
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        transitionCount: 0,
        timeConfig: { evidenceTime: 12 }
    });
    await suppressWriterTimeouts(h, 4);
    await advanceRecording(h, 3);
    // The tail cannot finalize with peer 2 offline, so publication still pins
    // block 3. Neither estimation nor mining may idle the next author.
    const [posted] = await Promise.all([
        h.transition.postSameForkSnapshotOnlyWait(),
        (async () => {
            await h.network.blacklistAndDisconnectPeer(
                ANCHORED_TAIL.offlineIndex
            );
            // a live peer posts the unsigned tail on chain after a while,
            // which would hand it to the offline peer
            await h.byzantine.stubCalldataHandler(ANCHORED_TAIL.offlineIndex);
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [...ANCHORED_TAIL.onlineIndices]
            });
        })()
    ]);
    const anchor = posted?.snapshot;
    expect(anchor?.blockHeight, "the anchor must be block 3").to.equal(
        ANCHORED_TAIL.anchorHeight
    );
    await h.assert.snapshot.localSnapshotsChangedWait({
        expectedSnapshot: anchor
    });
    return markStaged(h);
}

/**
 * Four peers, no snapshot post (the genesis anchor). `finalizedOne`: block 1
 * is final on every peer before peer 2 goes offline, so the proof's last
 * milestone [1, 2] proves block one by threshold. Otherwise peer 2 is offline
 * from the start and [0, 1, 2] is an unfinalized run from the genesis block
 * zero.
 */
export async function stageGenesisAnchorOneRun(
    h: MathPeerTestHarness,
    options: { finalizedOne: boolean }
): Promise<ForkId> {
    if (!options.finalizedOne) {
        await h.scenario.preDisputeSetupDisconnectedPeer();
        await suppressWriterTimeouts(h, 4);
        return markStaged(h);
    }
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        transitionCount: 0,
        timeConfig: { evidenceTime: 12 }
    });
    await suppressWriterTimeouts(h, 4);
    await advanceRecording(h, 1);
    await h.network.blacklistAndDisconnectPeer(2);
    await h.transition.advanceState({ count: 1, waitForPeers: [0, 1, 3] });
    return markStaged(h);
}

/**
 * Four peers; block 1 final on every peer and its resulting snapshot posted:
 * the chain anchor is block one's snapshot (height one, not the genesis).
 */
export async function stageBlockOneAnchor(
    h: MathPeerTestHarness
): Promise<ForkId> {
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        transitionCount: 0,
        timeConfig: { evidenceTime: 12 }
    });
    await suppressWriterTimeouts(h, 4);
    await advanceRecording(h, 1);
    const anchor = await h.transition.postSnapshotWait();
    expect(anchor?.blockHeight, "the anchor must be block one").to.equal(1);
    return markStaged(h);
}

/**
 * Three peers. Peer 1 constructs its self-removal dispute at the genesis (a
 * proof of block zero alone), then block 1 becomes final on every peer and
 * its resulting snapshot is posted. The stale construction is returned
 * unsent. With `belowAnchorIndex` (the author of block 1, peer 0) that peer
 * receives no signature of its block, so its own finalized state stays at
 * the genesis, below the anchor that peer 1 posts.
 */
export async function stageStaleGenesisClaim(
    h: MathPeerTestHarness,
    options: { belowAnchorIndex?: number } = {}
) {
    await h.scenario.preDisputeSetup({
        transitionCount: 0,
        timeConfig: { evidenceTime: 12 }
    });
    await suppressWriterTimeouts(h, 3);
    const forkId = h.activeForkId!;
    await h.control(h.getPeer(1)).dispute.setForceExit(true).request();
    const stale = await h.dispute.fetchConstructedDispute(1);
    // proofs are never empty: the genesis claim proves block zero alone
    const [genesisRun, ...laterRuns] =
        stale.dispute.input.stateProof.milestones;
    expect(laterRuns, "the genesis claim has one milestone").to.deep.equal([]);
    expect(
        genesisRun.blockConfirmations.map(
            (confirmation) => Block.fromBlockConfirmation(confirmation).height
        ),
        "the genesis claim proves block zero alone"
    ).to.deep.equal([0]);
    expect(stale.dispute.postedAuditingData).to.equal(false);
    if (options.belowAnchorIndex === undefined)
        await h.transition.advanceState({ count: 1 });
    else {
        await h.rpcStub.dropNetworkConfirmations(options.belowAnchorIndex);
        // the cut-off author stores no height, so wait on the others' own
        // processing of its block, then for their agreement on it
        const online = [0, 1, 2].filter(
            (index) => index !== options.belowAnchorIndex
        );
        await h.transition.advanceState({ count: 1, waitForSync: false });
        await h.event.waitForEventCounts(
            "onBlockConfirmationProcessed",
            online.map((peerId) => ({ peerId, expectedCount: 1 })),
            undefined,
            { mode: "atLeast" }
        );
        await h.syncCoordinator.waitForPeersToSync(
            h.getFilteredPeers(online),
            forkId,
            {
                minHeight: 1,
                waitForFinalization: true,
                timeoutMs: h.event.protocolEventTimeoutMs()
            }
        );
    }
    const anchor = await h.transition.postSnapshotWait(
        options.belowAnchorIndex === undefined ? undefined : { peerIndex: 1 }
    );
    if (!anchor) throw new Error("the block-zero snapshot post must land");
    if (options.belowAnchorIndex !== undefined)
        expect(
            (
                await h
                    .control(h.getPeer(options.belowAnchorIndex))
                    .query.getSyncTip(forkId)
                    .request()
            )?.finalized,
            "the cut-off peer's block 1 must not be final"
        ).to.equal(false);
    const genesisHash = await h
        .control(h.getPeer(0))
        .query.getGenesisSnapshotHash(forkId)
        .request();
    expect(anchor.blockHeight, "the anchor must be block one").to.equal(1);
    expect(anchor.hash, "block one's snapshot is not the genesis").to.not.equal(
        genesisHash
    );
    return { forkId: markStaged(h), stale, genesisHash };
}

/**
 * Four peers. Blocks 1 and 2 are final on every peer (recorded). Then peer 2
 * stops receiving gossip: it authors block 3, the others sign it (final for
 * them, not for peer 2), and peer 0 posts its snapshot as the chain anchor.
 * `tailBlocks` 1 adds block 4 (peer 3), which peer 2 never sees. Returns the
 * fork and the posted anchor.
 *
 * A peer re-roots at the anchor once it handles the post's event, which moves
 * its final point to the anchor. `isAnchorEventHeldBelow` holds peer 2's
 * snapshot events (a delivery lag): its own final point stays block 2 below
 * the chain anchor, so it audits on the chain tier.
 */
export async function stageAuditorBelowChainAnchor(
    h: MathPeerTestHarness,
    options: { tailBlocks: 0 | 1; isAnchorEventHeldBelow?: boolean }
) {
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        transitionCount: 0,
        timeConfig: { evidenceTime: 12 }
    });
    await suppressWriterTimeouts(h, 4);
    await advanceRecording(h, 2);
    await h.rpcStub.dropNetworkConfirmations(
        BELOW_ANCHOR_AUDITOR.belowAnchorIndex
    );
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [...BELOW_ANCHOR_AUDITOR.currentIndices],
        waitForFinalization: true
    });
    if (options.isAnchorEventHeldBelow)
        await h
            .control(h.getPeer(BELOW_ANCHOR_AUDITOR.belowAnchorIndex))
            .stub.stubHoldSnapshotUpdatedEvents()
            .request();
    const anchor = await h.transition.postSnapshotWait();
    if (!anchor) throw new Error("the snapshot post must land");
    expect(anchor.blockHeight, "the chain anchor must be block 3").to.equal(
        BELOW_ANCHOR_AUDITOR.anchorHeight
    );
    if (options.tailBlocks === 1)
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [...BELOW_ANCHOR_AUDITOR.currentIndices]
        });
    return { forkId: markStaged(h), anchor };
}

/**
 * Three participants and a synced spectator (peer 3). Peer 0's own proof and
 * auditing data are captured at its tip, then one more block is final and
 * its snapshot is posted, so the captured view ends one block below the
 * anchor (built while the anchor was the genesis). Then peer 3 joins by force
 * (pending), so it never signed that anchor.
 */
export async function stagePendingJoinerAfterAnchor(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup({
        peerCount: 3,
        transitionCount: 0,
        timeConfig: { evidenceTime: 12 }
    });
    const { peer: joiner } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const belowHeight = await h
        .control(h.getPeer(0))
        .query.getLatestBlockHeight(forkId)
        .request();
    if (belowHeight === null) throw new Error("expected authored blocks");
    // the view below the anchor, captured before finality moves past it
    const { encodedStateProof, encodedAuditingData } = await h
        .control(h.getPeer(0))
        .dispute.buildOwnAuditingData(forkId, belowHeight)
        .request();
    await h.transition.advanceState({ count: 1 });
    const latestHeight = belowHeight + 1;
    await suppressWriterTimeouts(h, 3);
    const anchor = await h.transition.postSnapshotWait();
    expect(
        anchor?.blockHeight,
        "the anchor must be the latest final block"
    ).to.equal(latestHeight);
    await h.join.forceInboundJoinWait({ participant: joiner.address });
    return {
        forkId: markStaged(h),
        joiner,
        anchorHeight: latestHeight,
        belowAnchor: {
            stateProof: Codec.decode(encodedStateProof, Type.StateProof),
            auditingData: Codec.decode(
                encodedAuditingData,
                Type.DisputeAuditingData
            )
        }
    };
}

// ===== proof edits (harness side, inside postTamperedDispute) =====

function signerOf(h: MathPeerTestHarness, address: Address): Signer {
    const peer = h.peers.find((candidate) => candidate.address === address);
    if (!peer) throw new Error(`no harness signer for ${address}`);
    return peer.signer;
}

/** The blocks of the dispute's last milestone. */
export function lastRun(dispute: DisputeStruct): BlockConfirmationStruct[] {
    const milestone = dispute.input.stateProof.milestones.at(-1);
    if (!milestone) throw new Error("the dispute has no milestone");
    return milestone.blockConfirmations;
}

/** Heights of the dispute's last milestone, in order. */
function lastRunHeights(dispute: DisputeStruct): number[] {
    return lastRun(dispute).map(
        (confirmation) => Block.fromBlockConfirmation(confirmation).height
    );
}

/** The last milestone holds exactly the blocks at `heights`. */
export function expectLastRunHeights(
    dispute: DisputeStruct,
    heights: number[]
): void {
    expect(lastRunHeights(dispute), "last-milestone heights").to.deep.equal(
        heights
    );
}

/**
 * Puts the real blocks at `heights` in front of the last milestone, so the
 * anchor lies inside it: as the observer holds them, or as the staging
 * recorded them before pruning dropped them.
 */
export async function prependStoredBlocks(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    heights: number[],
    observerIndex = 0
): Promise<void> {
    const prefix: BlockConfirmationStruct[] = [];
    for (const height of heights)
        prefix.push(
            await heldBlock(
                h,
                observerIndex,
                dispute.input.forkId as ForkId,
                height
            )
        );
    lastRun(dispute).unshift(...prefix);
}

/**
 * Re-issues the last milestone's block at `index` after `edit`: signed by
 * its author, and again by every peer that confirmed the original.
 */
export async function reissueBlock(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    index: number,
    edit: (block: BlockStruct) => BlockStruct
): Promise<void> {
    const run = lastRun(dispute);
    const original = Block.fromBlockConfirmation(run[index]);
    const struct = edit(
        Codec.decode(run[index].signedBlock.encodedBlock, Type.Block)
    );
    const author = struct.transaction.header.participant;
    const block = await Block.fromBlockStruct(struct, signerOf(h, author));
    const confirmers = [...original.confirmationSignerAddresses].filter(
        (address) => address !== author
    );
    block.expandSignatures(
        await Promise.all(
            confirmers.map((address) => block.sign(signerOf(h, address)))
        )
    );
    run[index] = block.blockConfirmationStruct;
}

/**
 * Re-issues the last milestone's block at `index` after `edit`, signed only
 * by a key outside the channel: no channel key signs both versions, so the
 * forgery is not a provable double signing (a conflicting-histories fraud
 * proof would slash every key that signed both). For history below the chain
 * anchor, which the walk does not check.
 */
export async function reissueBlockByOutsider(
    dispute: DisputeStruct,
    index: number,
    edit: (block: BlockStruct) => BlockStruct
): Promise<void> {
    const run = lastRun(dispute);
    const struct = edit(
        Codec.decode(run[index].signedBlock.encodedBlock, Type.Block)
    );
    const block = await Block.fromBlockStruct(struct, Wallet.createRandom());
    run[index] = block.blockConfirmationStruct;
}

/** A different transaction body: the block no longer yields its committed state. */
export function withForgedBody(block: BlockStruct): BlockStruct {
    return {
        ...block,
        transaction: {
            ...block.transaction,
            body: { ...block.transaction.body, data: "0x" }
        }
    };
}

/** The block after the last one of the run, linked to it, committing the same snapshot. */
function nextBlockStruct(dispute: DisputeStruct): BlockStruct {
    const previous = lastRun(dispute).at(-1)!;
    const block = Codec.decode(previous.signedBlock.encodedBlock, Type.Block);
    block.transaction.header.transactionCnt =
        BigInt(block.transaction.header.transactionCnt) + 1n;
    block.transaction.header.timestamp =
        BigInt(block.transaction.header.timestamp) + 1n;
    block.previousBlockHash = hash(previous.signedBlock.encodedBlock);
    return block;
}

/**
 * Appends a block whose transaction does not yield the snapshot it commits,
 * authored by `authorIndex`; `confirmerIndices` sign it too.
 */
export async function appendInvalidTransition(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    authorIndex: number,
    confirmerIndices: number[] = []
): Promise<void> {
    const author = h.getPeer(authorIndex);
    const struct = withForgedBody(nextBlockStruct(dispute));
    struct.transaction.header.participant = author.address;
    const block = await Block.fromBlockStruct(struct, author.signer);
    block.expandSignatures(
        await Promise.all(
            confirmerIndices.map((index) => block.sign(h.getPeer(index).signer))
        )
    );
    lastRun(dispute).push(block.blockConfirmationStruct);
}

/** Appends a block naming `authorIndex` as its author but signed by `signerIndex`. */
export async function appendNonAuthenticBlock(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    authorIndex: number,
    signerIndex: number
): Promise<void> {
    const struct = nextBlockStruct(dispute);
    struct.transaction.header.participant = h.getPeer(authorIndex).address;
    const block = await Block.fromBlockStruct(
        struct,
        h.getPeer(signerIndex).signer
    );
    lastRun(dispute).push(block.blockConfirmationStruct);
}

/** Appends a block authored and signed by a wallet that is no participant. */
export async function appendOutsiderBlock(
    dispute: DisputeStruct
): Promise<string> {
    const outsider = Wallet.createRandom();
    const struct = nextBlockStruct(dispute);
    struct.transaction.header.participant = outsider.address;
    const block = await Block.fromBlockStruct(struct, outsider);
    lastRun(dispute).push(block.blockConfirmationStruct);
    return outsider.address;
}

/** Adds the signatures of `signerIndices` to the last milestone's block at `index`. */
export async function addConfirmations(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    index: number,
    signerIndices: number[]
): Promise<void> {
    const run = lastRun(dispute);
    const block = Block.fromBlockConfirmation(run[index]);
    block.expandSignatures(
        await Promise.all(
            signerIndices.map((signer) => block.sign(h.getPeer(signer).signer))
        )
    );
    run[index] = block.blockConfirmationStruct;
}

/**
 * Every participant that does not sign the last milestone's block at `index`
 * yet signs it. An honest dispute proof carries only the signatures its
 * finality needs, so a block meant to carry
 * every participant's signature gets the omitted ones back here.
 */
export async function addMissingConfirmations(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    index: number
): Promise<void> {
    const signers = new Set(signersOf(dispute, index));
    await addConfirmations(
        h,
        dispute,
        index,
        h.peers
            .filter((peer) => !signers.has(peer.address))
            .map((peer) => peer.index)
    );
}

/** The last milestone's block at `index` carries `signerIndex`'s signature as its author signature. */
export async function replaceAuthorSignature(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    index: number,
    signerIndex: number
): Promise<void> {
    const run = lastRun(dispute);
    const block = Block.fromBlockConfirmation(run[index]);
    run[index] = {
        signedBlock: await block.signBlock(h.getPeer(signerIndex).signer),
        signatures: run[index].signatures
    };
}

/** The dispute now carries `auditingData` on chain. */
export function postAuditingData(
    dispute: DisputeStruct,
    auditingData: DisputeAuditingDataStruct
): void {
    dispute.postedAuditingData = true;
    dispute.input.disputeAuditingDataHash = hash(
        Codec.encode(auditingData, Type.DisputeAuditingData)
    );
}

// ===== dispute upload and on-chain challenge =====

/**
 * `submitterIndex` uploads its own self-removal dispute (a valid reason)
 * after `edit` changed its proof. `markMalicious` false for a correct
 * dispute.
 */
export async function uploadSelfRemovalDispute(
    h: MathPeerTestHarness,
    submitterIndex: number,
    edit: (
        dispute: DisputeStruct,
        auditingData: DisputeAuditingDataStruct
    ) => Promise<void>,
    options: { markMalicious: boolean }
): Promise<DisputeStruct> {
    await h
        .control(h.getPeer(submitterIndex))
        .dispute.setForceExit(true)
        .request();
    const { dispute } = await h.tamper.postTamperedDispute(
        submitterIndex,
        async (dispute, _confirmation, auditingData) => {
            if (!auditingData) throw new Error("expected auditing data");
            await edit(dispute, auditingData);
        },
        { markMalicious: options.markMalicious }
    );
    return dispute;
}

/** `peerIndex` uploads its earlier, unchanged dispute construction. */
export async function uploadStaleDispute(
    h: MathPeerTestHarness,
    peerIndex: number,
    stale: { disputeConfirmation: DisputeConfirmationStruct }
): Promise<void> {
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: peerIndex });
    const tx = await h
        .getPeer(peerIndex)
        .p2pInstance.stateChannelManagerContract.uploadDispute(
            stale.disputeConfirmation
        );
    await tx.wait();
}

/**
 * `joinerIndex` uploads its own dispute with the proof, latest state and
 * posted auditing data of `belowAnchor` instead of its own.
 */
export async function uploadBelowAnchorClaim(
    h: MathPeerTestHarness,
    joinerIndex: number,
    belowAnchor: {
        stateProof: StateProofStruct;
        auditingData: DisputeAuditingDataStruct;
    }
): Promise<DisputeStruct> {
    const { dispute } = await h.tamper.postTamperedDispute(
        joinerIndex,
        (dispute, _confirmation, auditingData) => {
            if (!auditingData) throw new Error("expected auditing data");
            dispute.input.stateProof = belowAnchor.stateProof;
            Object.assign(auditingData, belowAnchor.auditingData);
            dispute.input.latestStateSnapshotHash = StateSnapshot.from(
                belowAnchor.auditingData.latestStateSnapshot
            ).hash;
            postAuditingData(dispute, auditingData);
        }
    );
    return dispute;
}

/**
 * `challengerIndex` applies a block-structure challenge naming `blockIndex` of
 * the committed `dispute` directly on chain.
 */
export async function applyStructureChallenge(
    h: MathPeerTestHarness,
    challengerIndex: number,
    dispute: DisputeStruct,
    blockIndex: number
): Promise<void> {
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: challengerIndex });
    const challenge: DisputeFraudProofStruct = {
        proofType: toSolidityDisputeFraudProofType(
            DisputeFraudProofType.DisputeInvalidBlockStructure
        ),
        slashes: [dispute.input.disputer],
        dispute,
        encodedProof: Codec.encode(
            { blockIndex },
            DisputeFraudProofType.DisputeInvalidBlockStructure
        )
    };
    const tx = await h
        .getPeer(challengerIndex)
        .p2pInstance.stateChannelManagerContract.applyDisputeFraudProofs([
            challenge
        ]);
    await tx.wait();
}

/** A structure challenge naming `blockIndex` of the last milestone. */
export function structureChallenge(blockIndex: number): BlockChallenge {
    return {
        proofType: DisputeFraudProofType.DisputeInvalidBlockStructure,
        encodedProof: Codec.encode(
            { blockIndex },
            DisputeFraudProofType.DisputeInvalidBlockStructure
        )
    };
}

/**
 * The real evidence before the last milestone's block at `index`: the block
 * before it (the genesis block zero before block one), that block's snapshot
 * (the fork genesis before block one) and its full state, as the observer
 * holds them or as the staging recorded them before pruning.
 */
async function evidenceBefore(
    h: MathPeerTestHarness,
    observerIndex: number,
    dispute: DisputeStruct,
    index: number
) {
    const control = h.control(h.getPeer(observerIndex));
    const forkId = dispute.input.forkId as ForkId;
    const run = lastRun(dispute);
    const height = Block.fromBlockConfirmation(run[index]).height;
    let previousBlock: SignedBlockStruct;
    let held: { encodedSnapshot: string; state: string } | undefined;
    if (height === 1) {
        const genesis = (
            await control.dispute.getGenesisSnapshotStruct(forkId).request()
        )?.encodedSnapshot;
        if (!genesis) throw new Error("observer lacks the genesis snapshot");
        const genesisSnapshot = StateSnapshot.from(
            Codec.decode(genesis, Type.StateSnapshot)
        );
        previousBlock = Block.genesis(h.channelId, genesisSnapshot).signedBlock;
        held = await heldSnapshotAndState(
            h,
            observerIndex,
            genesisSnapshot.hash
        );
    } else {
        const previous =
            index > 0
                ? run[index - 1]
                : await heldBlock(h, observerIndex, forkId, height - 1);
        previousBlock = previous.signedBlock;
        held = await heldSnapshotAndState(
            h,
            observerIndex,
            Block.fromBlockConfirmation(previous).stateSnapshotHash
        );
    }
    if (!held)
        throw new Error(`observer lacks the evidence before index ${index}`);
    return {
        previousBlock,
        previousSnapshot: Codec.decode(
            held.encodedSnapshot,
            Type.StateSnapshot
        ),
        previousState: held.state
    };
}

/**
 * The invalid-state-transition challenge against the last milestone's block
 * at `index`, built from the observer's real evidence before it.
 */
export async function invalidTransitionChallenge(
    h: MathPeerTestHarness,
    observerIndex: number,
    dispute: DisputeStruct,
    index: number
): Promise<BlockChallenge> {
    const run = lastRun(dispute);
    const { previousBlock, previousSnapshot, previousState } =
        await evidenceBefore(h, observerIndex, dispute, index);
    const fraudProof: FraudProofStruct = {
        proofType: toSolidityFraudProofType(
            FraudProofType.BlockInvalidStateTransition
        ),
        slashes: [Block.fromBlockConfirmation(run[index]).author],
        encodedProof: Codec.encode(
            {
                invalidBlock: run[index].signedBlock,
                previousBlock,
                previousBlockStateSnapshot: previousSnapshot,
                previousStateStateMachineState: previousState
            },
            FraudProofType.BlockInvalidStateTransition
        )
    };
    return {
        proofType:
            DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof,
        encodedProof: Codec.encode(
            { fraudProof, blockIndex: index },
            DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
        )
    };
}

/**
 * The author-not-participant challenge naming the last milestone's block at
 * `index`, with the observer's real snapshots before and after it.
 */
export async function authorChallenge(
    h: MathPeerTestHarness,
    observerIndex: number,
    dispute: DisputeStruct,
    index: number
): Promise<BlockChallenge> {
    const { previousBlock, previousSnapshot } = await evidenceBefore(
        h,
        observerIndex,
        dispute,
        index
    );
    const resulting = await heldSnapshotAndState(
        h,
        observerIndex,
        Block.fromBlockConfirmation(lastRun(dispute)[index]).stateSnapshotHash
    );
    if (!resulting)
        throw new Error(`observer lacks the snapshot of index ${index}`);
    return {
        proofType: DisputeFraudProofType.DisputeBlockAuthorNotParticipant,
        encodedProof: Codec.encode(
            {
                blockIndex: index,
                previousBlock,
                previousStateSnapshot: previousSnapshot,
                resultingStateSnapshot: Codec.decode(
                    resulting.encodedSnapshot,
                    Type.StateSnapshot
                )
            },
            DisputeFraudProofType.DisputeBlockAuthorNotParticipant
        )
    };
}

/**
 * `challengerIndex` applies `challenges` against the committed `dispute` in
 * one `applyDisputeFraudProofs` transaction. `markMalicious` for a challenger
 * whose allegation the chain is expected to reject.
 */
export async function applyChallenges(
    h: MathPeerTestHarness,
    challengerIndex: number,
    dispute: DisputeStruct,
    challenges: BlockChallenge[],
    options: { markMalicious: boolean }
): Promise<void> {
    if (options.markMalicious)
        h.contextApi.markMaliciousPeer({ maliciousPeerIndex: challengerIndex });
    const proofs: DisputeFraudProofStruct[] = challenges.map((challenge) => ({
        proofType: toSolidityDisputeFraudProofType(challenge.proofType),
        slashes: [dispute.input.disputer],
        dispute,
        encodedProof: challenge.encodedProof
    }));
    const tx = await h
        .getPeer(challengerIndex)
        .p2pInstance.stateChannelManagerContract.applyDisputeFraudProofs(
            proofs
        );
    await tx.wait();
}

/** Every participant signs the last milestone's block at `index`, its author included. */
export function signersOf(dispute: DisputeStruct, index: number): Address[] {
    const block = Block.fromBlockConfirmation(lastRun(dispute)[index]);
    return [block.author, ...block.confirmationSignerAddresses];
}

/** The last milestone's block at `index` links to the block before it again (after that one was re-issued). */
export async function relinkChallengeBlock(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    index: number
): Promise<void> {
    const previousHash = hash(
        lastRun(dispute)[index - 1].signedBlock.encodedBlock
    );
    await reissueBlock(h, dispute, index, (block) => ({
        ...block,
        previousBlockHash: previousHash
    }));
}

// ===== outcomes =====

/**
 * The dispute is killed with `proofType` stored by `auditorIndices`, and the
 * chain slashed exactly `slashedIndices`. The counter slashes the submitter;
 * an issuer that signed the invalid block is slashed by the separate block
 * fraud proof. The challenger is never slashed. Waits for every expected
 * slash, then checks the exact set.
 */
export async function expectKilledByChallenge(
    h: MathPeerTestHarness,
    options: {
        proofType: DisputeFraudProofType;
        auditorIndices: number[];
        slashedIndices: number[];
    }
): Promise<void> {
    // a slashed auditor's own dispute is refused: its kill handling ends
    // fatally and reports no kill
    const observer = options.auditorIndices.find(
        (index) => !options.slashedIndices.includes(index)
    );
    if (observer === undefined)
        throw new Error("every auditor is slashed: none reports the kill");
    await h.event.waitForPeers("onDisputeKilled", [observer], 1, {
        mode: "atLeast"
    });
    await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
        disputeFraudProofType: options.proofType,
        peerIndices: options.auditorIndices
    });
    const expected = options.slashedIndices.map(
        (index) => h.getPeer(index).address
    );
    // a block issuer's slash lands with the auditors' own disputes, which
    // can come after the kill: wait for every expected slash first
    await waitFor(async () => {
        const slashed = await h.channelManager.getOnChainSlashedParticipants(
            h.channelId
        );
        return expected.every((address) => slashed.includes(address));
    }, h.event.protocolEventTimeoutMs());
    await h.assert.dispute.slashedOnChainExactly(expected);
}

/**
 * Waits until the kill period of `forkId` expired (it restarts with every
 * evidence submission), so no kill can land any more. The chain clears a
 * window only after its reduction: one that is gone after its period ended
 * was over.
 */
export async function waitUntilKillPeriodExpired(
    h: MathPeerTestHarness,
    forkId: ForkId,
    observerIndex: number
): Promise<void> {
    let hasEnded = false;
    for (;;) {
        const killPeriod = await h.query.killPeriod(forkId, observerIndex);
        if (hasEnded && !killPeriod.windowExists) return;
        expect(killPeriod.windowExists, "the dispute window must exist").to.be
            .true;
        if (killPeriod.isExpired) return;
        await h.event.waitUntilTimestamp(killPeriod.killPeriodEnd + 2);
        hasEnded = true;
    }
}

/**
 * Through the whole kill period no auditor of `auditorIndices` stored a
 * dispute fraud proof or saw a kill, and the chain slashed exactly
 * `slashedIndices` (by default nobody; never the submitter).
 */
export async function expectNoChallengeThroughKillPeriod(
    h: MathPeerTestHarness,
    options: {
        forkId: ForkId;
        auditorIndices: number[];
        slashedIndices?: number[];
    }
): Promise<void> {
    await waitUntilKillPeriodExpired(
        h,
        options.forkId,
        options.auditorIndices[0]
    );
    for (const index of options.auditorIndices) {
        expect(
            h.event.getEventCallCount(index, "onDisputeKilled"),
            `peer ${index} saw a kill`
        ).to.equal(0);
        expect(
            await h
                .control(h.getPeer(index))
                .query.getDisputeFraudProofTypes()
                .request(),
            `peer ${index} stored a dispute fraud proof`
        ).to.deep.equal([]);
    }
    // from the chain's logs: a reduction that slashes every participant
    // closes the channel, which drops its slash list
    const slashLogs = await h.channelManager.queryFilter(
        h.channelManager.filters.ChainSlashed(h.channelId)
    );
    expect(slashLogs.map((log) => log.args.participant)).to.have.members(
        (options.slashedIndices ?? []).map((index) => h.getPeer(index).address)
    );
}

/**
 * The last-milestone position named by the single `proofType` proof that
 * `peerIndex` stored (record-only host read).
 */
export async function storedChallengeBlockIndex(
    h: MathPeerTestHarness,
    peerIndex: number,
    proofType: BlockChallengeType
): Promise<number> {
    const stored = await h.execOnHost(h.getPeer(peerIndex), (sm) =>
        sm.storage.disputeFraudProofs.getDisputeFraudProofs().map((proof) => ({
            proofType: Number(proof.proofType),
            encodedProof: String(proof.encodedProof)
        }))
    );
    const wanted = Number(toSolidityDisputeFraudProofType(proofType));
    const matches = stored.filter((proof) => proof.proofType === wanted);
    expect(
        matches,
        `peer ${peerIndex} must store one ${DisputeFraudProofType[proofType]}`
    ).to.have.length(1);
    const encodedProof = matches[0].encodedProof;
    switch (proofType) {
        case DisputeFraudProofType.DisputeInvalidBlockStructure:
            return Number(
                Codec.decode(
                    encodedProof,
                    DisputeFraudProofType.DisputeInvalidBlockStructure
                ).blockIndex
            );
        case DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof:
            return Number(
                Codec.decode(
                    encodedProof,
                    DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
                ).blockIndex
            );
        case DisputeFraudProofType.DisputeBlockAuthorNotParticipant:
            return Number(
                Codec.decode(
                    encodedProof,
                    DisputeFraudProofType.DisputeBlockAuthorNotParticipant
                ).blockIndex
            );
    }
}

/** Every listed auditor except `killerIndex` stays out of the kill race. */
export async function onlyAuditorKills(
    h: MathPeerTestHarness,
    killerIndex: number,
    auditorIndices: number[]
) {
    const suppressed = auditorIndices.filter((index) => index !== killerIndex);
    return await Promise.all(
        suppressed.map(async (index) => ({
            index,
            kill: await h.rpcStub.suppressDisputeKill(index)
        }))
    );
}
