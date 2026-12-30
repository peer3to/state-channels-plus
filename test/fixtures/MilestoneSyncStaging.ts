// @spec-test-coverage-ignore: milestone-only sync and reconstruction staging exercised by explicit E2E declarations
import { readMathPeer } from "./OffChainPromotionFixture";
import { runtimeIsClosed } from "./RuntimeRootObservation";
import { Block, StateSnapshot } from "@/models";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import {
    type SyncResult,
    SyncVerdict
} from "@/rpc/network/services/spectate/syncVerdict";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status, type SyncPayload } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { latestSyncFromResponderBehindDerivedFork } from "@test/fixtures/BotConnectionFixesStaging";
import { chainAcceptsDisputeProof } from "@test/fixtures/ChainProofVerdict";
import type {
    HarnessControlRpc,
    HarnessControlRpcShape
} from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import type { StateProofVerification } from "@test/fixtures/customRpc/harnessControl/services/query/QueryRpcMethods";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import type { PeerTestHarness } from "@test/fixtures/PeerTestHarness";
import { MathTestSession } from "@test/harness";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import type { TestPeer } from "@test/harness/core/types";
import { waitFor } from "@test/utils/waitFor";
import type { MathStateMachine } from "@typechain-types";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

export const encodePayload = (payload: SyncPayload) =>
    Codec.encode(payload, Type.SyncPayload) as string;

/** The heights of each milestone's blocks. */
export function proofHeights(payload: SyncPayload): number[][] {
    return payload.stateProof.milestones.map((milestone) =>
        milestone.blockConfirmations.map(
            (confirmation) => Block.fromBlockConfirmation(confirmation).height
        )
    );
}

/** The first block height of each milestone of a proof projection. */
export function milestoneStarts(proof: StateProofVerification): number[] {
    return proof.milestoneConfirmationHeights.map((heights) => heights[0]);
}

export async function chainSnapshot(h: MathPeerTestHarness) {
    return StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
}

export async function latestHeight(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<number> {
    const height = await h
        .control(peer)
        .query.getLatestBlockHeight(forkId)
        .request();
    if (height === null) throw new Error(`Peer ${peer.index} holds no block`);
    return height;
}

/** The height of the peer's final point on `forkId`, its proof's finalized block. */
export async function finalPointHeight(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<number> {
    const height = await h.execOnHost(
        peer,
        (sm, { forkId }) =>
            sm.stateProof.getFinalPoint(forkId)?.block.height ?? null,
        { forkId }
    );
    if (height === null)
        throw new Error(`Peer ${peer.index} holds no final point`);
    return Number(height);
}

/** The snapshot hash the peer's stored block at `height` commits to. */
export async function committedSnapshotHash(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId,
    height: number
): Promise<string> {
    const bundle = await h
        .control(peer)
        .query.getBlockByHeight(forkId, height)
        .request();
    if (!bundle)
        throw new Error(`Peer ${peer.index} holds no block at ${height}`);
    return bundle.stateSnapshotHash;
}

/**
 * The proof the peer reconstructs from its own storage (its real
 * `buildStateProof` at its head) and the chain's walk of it.
 */
export async function reconstructedProof(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId = h.activeForkId!
): Promise<StateProofVerification> {
    const proof = await h
        .control(h.getPeer(peerIndex))
        .query.getStateProofVerification(forkId)
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    if (!proof)
        throw new Error(`Peer ${peerIndex} has no genesis for fork ${forkId}`);
    return proof;
}

/**
 * The dispute the peer constructs (its real `constructDispute`) and whether
 * the chain accepts its proof with its auditing data.
 */
export async function constructedDisputeOnChain(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId = h.activeForkId!
) {
    const { dispute, auditingData } = await h.dispute.fetchConstructedDispute(
        peerIndex,
        forkId
    );
    return {
        verified: await chainAcceptsDisputeProof(
            h.channelManager,
            dispute,
            auditingData
        ),
        milestoneStarts: dispute.input.stateProof.milestones.map(
            (milestone) =>
                Block.fromBlockConfirmation(milestone.blockConfirmations[0])
                    .height
        ),
        postedAuditingData: dispute.postedAuditingData
    };
}

/**
 * E03 staging: a promoted channel (`stagePromotedChannel`, two final blocks
 * after the promotion), then a later spectator syncs past the finalized join
 * at `changeHeight`, joins and is promoted, and two final blocks follow.
 * Returns the participants (the later joiner included) and the later joiner.
 */
export async function stageLaterJoinerSyncedPastJoin(h: MathPeerTestHarness) {
    const { forkId, participants, changeHeight } = await stagePromotedChannel(
        h,
        { postPromotionBlocks: 2 }
    );
    const { peer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: participants,
        minimumBlocks: 2,
        maximumBlocks: 20,
        waitForFinalization: true
    });
    const laterJoiner = h.getPeer(peer.index);
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...participants, laterJoiner.index]
    });
    await h.join.joinChannelWait({ joiner: laterJoiner });
    await h.transition.keepAuthoringUntilPeersStatus({
        peerIndices: [laterJoiner.index],
        status: Status.PARTICIPATING,
        waitForPeers: participants,
        maximumBlocks: 20
    });
    const members = [...participants, laterJoiner.index];
    await h.transition.advanceState({
        count: 2,
        waitForPeers: members,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: members });
    return { forkId, changeHeight, members, laterJoiner };
}

/** The responder's payload for its head, built by its real generator. */
export async function servedPayload(
    h: MathPeerTestHarness,
    responder: Peer,
    forkId: ForkId
): Promise<SyncPayload> {
    const served = await h
        .control(responder)
        .spectate.generateSyncPayload(
            h.channelId,
            forkId,
            await latestHeight(h, responder, forkId)
        )
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    expect(served, "the responder serves a payload").to.not.equal(null);
    return Codec.decode(served!.encodedSyncPayload, Type.SyncPayload);
}

/** What one sync from a named responder left on the requester. */
export type SyncFromResponderOutcome = {
    synced: boolean;
    rejections: string[];
    blacklisted: boolean;
    latestHeight: number | null;
};

/**
 * One real sync of `requester` toward `responder`, pinned to `forkId` at
 * `blockHeight`. Returns the verdict, the requester's rejection reasons,
 * whether it blacklisted the responder, and its head after.
 */
export async function syncFromResponder(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    forkId: ForkId,
    blockHeight: number
): Promise<SyncFromResponderOutcome> {
    const control = h.control(requester);
    await control.stub.recordSyncRejections().request();
    try {
        const synced = await control.spectate
            .sync(responder.address, forkId, blockHeight)
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
        return {
            synced,
            rejections: await control.stub
                .restoreRecordedSyncRejections()
                .request(),
            blacklisted: await control.query
                .isBlacklisted(responder.address)
                .request(),
            latestHeight: await control.query
                .getLatestBlockHeight(forkId)
                .request()
        };
    } finally {
        await control.stub.restoreRecordedSyncRejections().request();
    }
}

/** {@link syncFromResponder} while `responder` answers with `encodedSyncPayload`. */
export async function syncFromServedPayload(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    encodedSyncPayload: string,
    forkId: ForkId,
    blockHeight: number
) {
    await h
        .control(responder)
        .stub.stubSpectatePayload(encodedSyncPayload)
        .request();
    try {
        return await syncFromResponder(
            h,
            requester,
            responder,
            forkId,
            blockHeight
        );
    } finally {
        await h.control(responder).stub.restoreSpectateStaleProof().request();
    }
}

/** Heights in `[from, to]` the peer holds no block at. */
export async function missingBlockHeights(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId,
    from: number,
    to: number
): Promise<number[]> {
    const missing: number[] = [];
    for (let height = from; height <= to; height++)
        if (
            (await h
                .control(peer)
                .query.getBlockHashAt(forkId, height)
                .request()) === null
        )
            missing.push(height);
    return missing;
}

/** Both peers hold an open connection to each other. */
export async function waitForMutualConnection(
    h: MathPeerTestHarness,
    a: Peer,
    b: Peer
): Promise<void> {
    await waitFor(
        async () =>
            (await h.control(a).query.isConnectedTo(b.address).request()) &&
            (await h.control(b).query.isConnectedTo(a.address).request()),
        h.event.protocolEventTimeoutMs()
    );
}

/**
 * A spectator synced at the channel genesis, before block 0, that drops
 * every network-delivered block and ignores calldata-posted blocks: it
 * learns blocks only through an explicit sync. Its local diamond keeps
 * following the chain's events.
 */
export async function addSyncOnlyObserverAtGenesis(
    h: MathPeerTestHarness
): Promise<Peer> {
    // Spawn-only: no block exists yet, so no authoring window is spent.
    const observer = h.getPeer((await h.join.addSpectatorWait()).index);
    await h.rpcStub.dropNetworkConfirmations(observer.index);
    await h.byzantine.stubCalldataHandler(observer.index);
    return observer;
}

/**
 * Two founders, optionally a sync-only observer, then a spectator joins
 * through `joinChannel`; its promotion block is the participant change.
 * `postPromotionBlocks` final blocks follow. With `authorSigned`, peer 0
 * keeps only author signatures (`stubKeepOnlyAuthorSignatures`) from the
 * block after the join request on (`fromJoin`), or on the last `headBlocks`
 * post-promotion blocks: their finality at peer 0 then comes only from the
 * authors of the blocks linked after them, so the staging waits for their
 * signatures nowhere. Returns the participants, the change height and the
 * head.
 */
export async function stagePromotedChannel(
    h: MathPeerTestHarness,
    options: {
        postPromotionBlocks: number;
        syncOnlyObserver?: boolean;
        authorSigned?: { fromJoin: true } | { headBlocks: number };
    }
) {
    await h.lifecycle.start(2, 0);
    const keepOnlyAuthorSignaturesOnPeer0 = async () => {
        const peer = h.getPeer(0);
        const forkId = h.activeForkId!;
        await h
            .control(peer)
            .stub.stubKeepOnlyAuthorSignatures(
                forkId,
                await h.control(peer).query.getNextBlockHeight(forkId).request()
            )
            .request();
    };
    const authorSigned = options.authorSigned;
    const isAuthorSignedFromJoin = !!authorSigned && "fromJoin" in authorSigned;
    const headBlocks =
        authorSigned && "headBlocks" in authorSigned
            ? authorSigned.headBlocks
            : 0;
    const observer = options.syncOnlyObserver
        ? await addSyncOnlyObserverAtGenesis(h)
        : undefined;
    const { peer: joiner } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 18,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({
        peerIndices: [0, 1, joiner.index]
    });
    await h.join.joinChannelWait({ joiner });
    if (isAuthorSignedFromJoin) await keepOnlyAuthorSignaturesOnPeer0();
    await h.transition.keepAuthoringUntilPeersStatus({
        peerIndices: [joiner.index],
        status: Status.PARTICIPATING,
        waitForPeers: [0, 1],
        maximumBlocks: 20
    });
    const participants = [0, 1, joiner.index];
    const finalBlocks = options.postPromotionBlocks - headBlocks;
    if (finalBlocks > 0)
        await h.transition.advanceState({
            count: finalBlocks,
            waitForPeers: participants,
            waitForFinalization: !isAuthorSignedFromJoin
        });
    if (headBlocks > 0) {
        await keepOnlyAuthorSignaturesOnPeer0();
        await h.transition.advanceState({
            count: headBlocks,
            waitForPeers: participants,
            waitForFinalization: false
        });
    }
    await h.assert.sync.peersInSyncWait({ peerIndices: participants });
    const forkId = h.activeForkId!;
    const changeHeight = (
        await h
            .control(h.getPeer(0))
            .query.getParticipantChangeHeights(forkId)
            .request()
    ).at(-1);
    if (changeHeight === undefined)
        throw new Error("The promotion recorded no participant change");
    return {
        forkId,
        participants,
        joiner: h.getPeer(joiner.index),
        observer,
        changeHeight,
        tip: await latestHeight(h, h.getPeer(0), forkId)
    };
}

/**
 * `stagePromotedChannel` with three blocks after the promotion, peer 0
 * keeping only author signatures from the join on. The change hop is then
 * proven by the authors of the blocks after it, and the later final point's
 * support run overlaps the change run. The participants stop running
 * writer-timeout checks, so the idle channel can be inspected. Returns peer
 * 0's reconstructed proof.
 */
export async function stageOverlappingSupport(
    h: MathPeerTestHarness,
    options: { syncOnlyObserver: boolean }
) {
    const staged = await stagePromotedChannel(h, {
        postPromotionBlocks: 3,
        syncOnlyObserver: options.syncOnlyObserver,
        authorSigned: { fromJoin: true }
    });
    const { forkId, changeHeight } = staged;
    for (const index of staged.participants)
        await h.rpcStub.suppressTimeoutCheck(index);
    const proof = await reconstructedProof(h, 0, forkId);
    const runs = proof.milestoneConfirmationHeights;
    const changeRun = runs.at(-2);
    const lastRun = runs.at(-1)!;
    expect(changeRun?.[0], "the change hop is a milestone").to.equal(
        changeHeight
    );
    expect(lastRun[0], "a later final point").to.be.greaterThan(changeHeight);
    expect(
        changeRun!.at(-1),
        "the change run supports the later final point and its tail"
    ).to.be.greaterThan(lastRun[0]);
    return { ...staged, responder: h.getPeer(0), proof };
}

/**
 * The served overlapping payload with its first tail block (the block after
 * the last milestone's final point, also part of the change run) re-signed
 * by its author over the final point's snapshot: an invalid transition the
 * walk cannot see. Every later tail block is re-linked and re-signed by its
 * author, in both runs, so the walk still accepts the proof.
 */
export async function forgeRepeatedTailTransition(
    h: MathPeerTestHarness,
    payload: SyncPayload
): Promise<SyncPayload> {
    const forged = Codec.decode(encodePayload(payload), Type.SyncPayload);
    const milestones = forged.stateProof.milestones;
    const lastRun = milestones.at(-1)!.blockConfirmations;
    const changeRun = milestones.at(-2)!.blockConfirmations;
    const finalPoint = Block.fromBlockConfirmation(lastRun[0]);
    const signerOf = (address: string) => {
        const peer = h.peers.find((candidate) => candidate.address === address);
        if (!peer) throw new Error(`No harness signer for ${address}`);
        return peer.signer;
    };
    const replaced = new Map<string, BlockConfirmationStruct>();
    let previousHash = finalPoint.hash;
    for (const [index, confirmation] of lastRun.entries()) {
        if (index === 0) continue;
        const original = Block.fromBlockConfirmation(confirmation);
        const struct = Codec.decode(original.encode(), Type.Block);
        struct.previousBlockHash = previousHash;
        if (index === 1)
            struct.stateSnapshotHash = finalPoint.stateSnapshotHash;
        const resigned = await Block.fromBlockStruct(
            struct,
            signerOf(String(original.author))
        );
        replaced.set(String(original.hash), {
            signedBlock: resigned.signedBlock,
            signatures: []
        });
        previousHash = resigned.hash;
    }
    const repeated = Block.fromBlockConfirmation(lastRun[1]).hash;
    expect(
        changeRun.some(
            (confirmation) =>
                Block.fromBlockConfirmation(confirmation).hash === repeated
        ),
        "the forged tail block repeats in the change run"
    ).to.equal(true);
    for (const milestone of milestones)
        milestone.blockConfirmations = milestone.blockConfirmations.map(
            (confirmation) =>
                replaced.get(
                    String(Block.fromBlockConfirmation(confirmation).hash)
                ) ?? confirmation
        );
    return forged;
}

/**
 * Every peer in `servers` answers spectate requests with the sync payload
 * while a fresh spectator connects. The proof walk and the chain checks
 * pass; the tail then runs on the sync's detached proof, where a failing
 * block rejects the whole payload: the spectator aborts and the initial
 * connect fails (its detached error is required). Each dry-run block is
 * recorded (`stub.recordStagedSyncReplay`), and the abort's disposal is
 * held after its cut so the canonical view is read before the runtime
 * closes. Returns the dry-run records, the canonical tip hash and blocks
 * held at `tailHeights` after the abort, whether the runtime closed and
 * each status the spectator moved to, in order.
 */
export async function freshSpectatorStopsOnPayload(
    h: MathPeerTestHarness,
    encodedSyncPayload: string,
    servers: number[],
    tailHeights: number[]
) {
    const stubs = servers.map((index) => h.control(h.getPeer(index)).stub);
    let spectator: TestPeer<P2pRuntimeHostRoot<HarnessControlRpc>> | undefined;
    let releaseDisposal: (() => Promise<void>) | undefined;
    try {
        for (const stub of stubs)
            await stub.stubSpectatePayload(encodedSyncPayload).request();
        spectator = await h.join.createSpectatorPeer();
        const control = h.control(spectator);
        const forkId = h.activeForkId! as ForkId;
        releaseDisposal = await h.rpcStub.holdRuntimeDisposal(spectator.index);
        await control.stub.recordStagedSyncReplay().request();
        await h.join.connectSpectator(spectator);
        await h.event.waitForPeers("onAbort", [spectator.index], 1);
        const replay = await control.stub
            .getStagedSyncReplayRecords()
            .request();
        const tipHash =
            (await control.query.getLatestBlockInfo(forkId).request())?.hash ??
            null;
        const heldAfterAbort: (string | null)[] = [];
        for (const height of tailHeights)
            heldAfterAbort.push(
                await control.query.getBlockHashAt(forkId, height).request()
            );
        await releaseDisposal();
        releaseDisposal = undefined;
        await waitFor(
            () => runtimeIsClosed(spectator!.p2pInstance),
            h.event.protocolEventTimeoutMs()
        );
        // the failed initial sync fails the detached connect
        await MathTestSession.settleDetached({
            expectedErrorIncludes: "connectToChannel failed"
        });
        return {
            replay,
            tipHash,
            heldAfterAbort,
            closed: runtimeIsClosed(spectator.p2pInstance),
            statuses: (
                spectator.eventSpies.onStatusChanged?.getCalls() ?? []
            ).map((call) => call.args[1] as Status)
        };
    } finally {
        await releaseDisposal?.();
        for (const stub of stubs)
            await stub.restoreSpectateStaleProof().request();
    }
}

/**
 * Every peer in `servers` answers spectate requests with the sync payload
 * while a fresh spectator runs its real initial sync to SYNCED; the peers
 * serve honestly again after. `writers` keep the writer slot alive while the
 * spectator runtime is created (the slow part of a spawn, seconds on a
 * loaded host) and then author one final block, so only the connection and
 * the sync run idle: an idle slot longer than p2pTime + agreementTime gets
 * the next block rejected by the subjective time check. With no writers
 * the spawn runs idle. A function `syncPayload` is read after that block.
 */
export async function syncSpectatorOnServedPayload(
    h: MathPeerTestHarness,
    syncPayload: string | (() => Promise<string>),
    servers: number[],
    writers: number[],
    beforeConnect?: (peer: Peer) => Promise<void>
): Promise<Peer> {
    let created = false;
    const creating = h.join.createSpectatorPeer().finally(() => {
        created = true;
    });
    // observed below; keeps a failure from being an unhandled rejection meanwhile
    creating.catch(() => undefined);
    if (writers.length > 0)
        await h.transition.keepAuthoringUntil({
            until: () => created,
            waitForPeers: writers,
            maximumBlocks: 20
        });
    const spectator = h.getPeer((await creating).index);
    if (writers.length > 0) {
        // the keep-alive loop can end before its last block reached the
        // next writer
        await h.assert.sync.peersInSyncWait({ peerIndices: writers });
        await h.transition.advanceState({
            count: 1,
            waitForPeers: writers,
            waitForFinalization: true
        });
    }
    const encodedSyncPayload =
        typeof syncPayload === "string" ? syncPayload : await syncPayload();
    const stubs = servers.map((index) => h.control(h.getPeer(index)).stub);
    try {
        for (const stub of stubs)
            await stub.stubSpectatePayload(encodedSyncPayload).request();
        await beforeConnect?.(spectator);
        await h.join.connectSpectator(spectator);
        await h.event.waitUntilPeerStatus(spectator.index, Status.SYNCED, {
            timeoutMs: h.event.protocolEventTimeoutMs(),
            timeoutMessage: `Spectator peer ${spectator.index} did not reach SYNCED after connect`
        });
        return spectator;
    } finally {
        for (const stub of stubs)
            await stub.restoreSpectateStaleProof().request();
    }
}

/**
 * The peers that write the next `count` blocks, read from the turn index of
 * `observerIndex`'s state machine.
 */
export async function nextWriters(
    h: MathPeerTestHarness,
    observerIndex: number,
    count: number
): Promise<number[]> {
    const { state } = await readMathPeer(h, observerIndex);
    const length = BigInt(state.participants.length);
    return Array.from({ length: count }, (_, offset) => {
        const address =
            state.participants[
                Number((state.currentTurnIndex + BigInt(offset)) % length)
            ];
        const peer = h.peers.find((candidate) => candidate.address === address);
        if (!peer) throw new Error(`No harness peer writes as ${address}`);
        return peer.index;
    });
}

/**
 * Four peers; two final blocks, a fully signed leave, then two final blocks
 * by the remaining participants. The leaver's snapshot posts
 * (`exit snapshot post`) are recorded and never run, so no exit snapshot is
 * posted: the chain snapshot stays the genesis.
 */
export async function stageUnpostedLeave(h: MathPeerTestHarness) {
    await h.lifecycle.start(4, 0);
    await h.transition.advanceState({ count: 2 });
    const leaverIndex = (await h.query.getNextPeerToWrite()).index;
    await h.rpcStub.recordScheduledTasks(leaverIndex, {
        suppressPrefix: "exit snapshot post"
    });
    await h.transition.participantLeaveStateTransition({ leaverIndex });
    const remaining = [0, 1, 2, 3].filter((index) => index !== leaverIndex);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: remaining,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: remaining });
    expect((await chainSnapshot(h)).isGenesis, "exit unposted").to.equal(true);
    const forkId = h.activeForkId!;
    const changeHeight = (
        await h
            .control(h.getPeer(remaining[0]))
            .query.getParticipantChangeHeights(forkId)
            .request()
    ).at(-1);
    if (changeHeight === undefined)
        throw new Error("The leave recorded no participant change");
    return { forkId, leaverIndex, remaining, changeHeight };
}

/**
 * A fresh spectator runs its real initial sync on the payload `served`
 * builds at its head: every peer in `servers` answers with it. The writers
 * in `writers` stop running writer-timeout checks for the rest of the test,
 * so an idle writer slot never opens a timeout dispute. By default
 * the spawn runs idle and the payload is the head at the call, for a caller
 * that authors no block afterwards. With `authorThroughCreation` the writers
 * keep authoring through the spectator's creation and author one final
 * block, so a caller that authors afterwards finds the writer slot alive;
 * the head then moves past its height at the call.
 * Returns the spectator once SYNCED.
 */
export async function freshSpectatorSyncedFrom(
    h: MathPeerTestHarness,
    served: Peer,
    servers: number[],
    writers: number[],
    forkId: ForkId,
    options: { authorThroughCreation?: boolean } = {}
): Promise<Peer> {
    for (const index of writers) await h.rpcStub.suppressTimeoutCheck(index);
    if (!options.authorThroughCreation)
        return syncSpectatorOnServedPayload(
            h,
            encodePayload(await servedPayload(h, served, forkId)),
            servers,
            []
        );
    return syncSpectatorOnServedPayload(
        h,
        async () => {
            await h.assert.sync.peersInSyncWait({
                peerIndices: [...new Set([...writers, served.index])]
            });
            return encodePayload(await servedPayload(h, served, forkId));
        },
        servers,
        writers
    );
}

/**
 * Waits until the peer's reconstruction starts at the chain's snapshot;
 * returns that reconstruction.
 */
export async function reconstructionFromChainAnchor(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<StateProofVerification> {
    const anchorHash = (await chainSnapshot(h)).hash;
    let proof: StateProofVerification | undefined;
    await waitFor(async () => {
        proof = await reconstructedProof(h, peerIndex, forkId);
        return proof.startSnapshotHash === anchorHash;
    }, h.event.protocolEventTimeoutMs());
    return proof!;
}

/**
 * A spectator syncs while two founders author, joins, is admitted and keeps
 * authoring; then peer 0 posts a snapshot and one more final block follows.
 * Returns the spectator's reconstruction at each stage: synced, pending,
 * participating, after progress, after the anchor moved.
 */
export async function stageSyncedThroughParticipation(h: MathPeerTestHarness) {
    await h.lifecycle.start(2, 0);
    const { peer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 18,
        waitForFinalization: true
    });
    const member = h.getPeer(peer.index);
    await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1, member.index] });
    const forkId = h.activeForkId!;
    const synced = await reconstructedProof(h, member.index, forkId);

    await h.join.joinChannelWait({ joiner: member });
    const status = await h.control(member).query.getStatus().request();
    const pending = await reconstructedProof(h, member.index, forkId);

    await h.transition.keepAuthoringUntilPeersStatus({
        peerIndices: [member.index],
        status: Status.PARTICIPATING,
        waitForPeers: [0, 1],
        maximumBlocks: 20
    });
    const participants = [0, 1, member.index];
    // The proof starts a milestone at the join only once that block is final.
    await h.assert.sync.peersInSyncWait({
        peerIndices: participants,
        waitForFinalization: true
    });
    const joinHeight = (
        await h
            .control(member)
            .query.getParticipantChangeHeights(forkId)
            .request()
    ).at(-1);
    const participating = await reconstructedProof(h, member.index, forkId);

    await h.transition.advanceState({
        count: 2,
        waitForPeers: participants,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: participants });
    const progressed = await reconstructedProof(h, member.index, forkId);

    // Publishing the anchor must not stop normal authoring while its chain
    // event reaches every peer.
    let published = false;
    const publishing = h.transition
        .postSnapshotWait({ peerIndex: 0, forkId: String(forkId) })
        .finally(() => {
            published = true;
        });
    const [anchor] = await Promise.all([
        publishing,
        h.transition.keepAuthoringUntil({
            until: () => published,
            waitForPeers: participants,
            maximumBlocks: 20
        })
    ]);
    if (!anchor) throw new Error("No snapshot posted");
    await h.transition.advanceState({
        count: 1,
        waitForPeers: participants,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: participants });
    const anchored = await reconstructionFromChainAnchor(
        h,
        member.index,
        forkId
    );
    return {
        forkId,
        member,
        participants,
        status,
        joinHeight,
        anchor,
        stages: { synced, pending, participating, progressed, anchored }
    };
}

/**
 * A disputed fork whose reduction is computed but whose successor genesis
 * peer 0 has not installed (held at its `setState`), so its local state
 * lags the fork the chain's windows derive. Participant 2 sends a
 * latest-state request (no fork) to peer 0. Returns the requester's fork
 * after the sync and both blacklist verdicts, then releases the hold.
 */
export async function syncLatestFromUninstalledSuccessor(
    h: MathPeerTestHarness
) {
    const result = await latestSyncFromResponderBehindDerivedFork(h);
    return {
        sourceForkId: result.sourceForkId,
        responderFork: result.responderOwnFork,
        requesterFork: result.observerForkId,
        requesterBlacklistedResponder: result.observerBlacklistedResponder,
        responderBlacklistedRequester: result.responderBlacklistedObserver
    };
}

/**
 * A fresh spectator spawns while the honest participants author. Before it
 * connects, it records its syncs (each still runs) and every pair between it
 * and `honest` or `firstIndex` is blacklisted both ways, so it can only read
 * the chain snapshot. Then `firstIndex` handshakes, as the spectator's first
 * peer; the chain's answers are read at that point. The honest pairs are
 * lifted last, and the spawn runs to SYNCED. Returns the spectator and the
 * answers at the first handshake.
 */
export async function spawnSpectatorAfterFirstHandshake(
    h: MathPeerTestHarness,
    firstIndex: number,
    honest: number[]
) {
    const channelId = h.channelId.toString();
    const first = h.getPeer(firstIndex);
    const setPairs = async (
        spectator: Peer,
        indices: number[],
        blacklisted: boolean
    ) => {
        for (const index of indices) {
            const peer = h.getPeer(index);
            const pair: [Peer, string][] = [
                [spectator, peer.address],
                [peer, spectator.address]
            ];
            for (const [from, address] of pair) {
                const network = h.control(from).network;
                await (
                    blacklisted
                        ? network.blacklistAndDisconnectPeerByAddress(address)
                        : network.unblacklistPeerByAddress(address)
                ).request();
            }
        }
    };
    const rejoin = async (spectator: Peer) => {
        await h
            .control(spectator)
            .network.leaveSelectedKey(channelId)
            .request();
        await h.network.joinSelectedKey([spectator.index], channelId);
    };
    const answers = async () => ({
        chainParticipant: await h.channelManager.canParticipateInDisputes(
            h.channelId,
            first.address
        ),
        chainSlashed: await h.channelManager.isParticipantSlashedOnChain(
            h.channelId,
            first.address
        )
    });
    let created: Peer | undefined;
    const spawn = h.join.addSpectatorAuthoring({
        authoringPeerIndices: honest,
        minimumBlocks: 1,
        maximumBlocks: 20,
        waitForFinalization: true,
        beforeConnect: async (peer) => {
            const spectator = h.getPeer(peer.index);
            await h.rpcStub.recordSpectateSync(spectator.index, {
                forward: true
            });
            await setPairs(spectator, [...honest, firstIndex], true);
            created = spectator;
        }
    });
    // OPENED follows the spectator caching the chain snapshot
    await waitFor(
        async () =>
            !!created &&
            (await h.control(created).query.getStatus().request()) !==
                Status.NOT_OPENED,
        h.event.protocolEventTimeoutMs()
    );
    const spectator = created!;
    await setPairs(spectator, [firstIndex], false);
    await rejoin(spectator);
    await waitFor(
        async () =>
            await h
                .control(spectator)
                .query.isConnectedTo(first.address)
                .request(),
        h.event.protocolEventTimeoutMs()
    );
    const atFirstHandshake = await answers();
    await setPairs(spectator, honest, false);
    await rejoin(spectator);
    await spawn;
    return { spectator, atFirstHandshake };
}

/**
 * Restart the peer at `index`: its runtime and logger are disposed and a new
 * runtime for the same signer is created at the same index, with empty
 * in-memory storage, and dispatched to the channel. The caller drives its
 * initial sync to its end. `authoringPeerIndices` keep authoring meanwhile;
 * with none the channel is idle, its timeout checks suppressed by the caller.
 */
export async function restartPeerRuntime(
    h: MathPeerTestHarness,
    index: number,
    authoringPeerIndices: number[]
): Promise<Peer> {
    const previous = h.getPeer(index);
    const wasAfk = h.context.afkPeerIndices.includes(index);
    h.contextApi.markAfkPeer({ afkPeerIndex: index });
    let ready = false;
    const restarting = (async () => {
        await previous.p2pInstance.dispose();
        previous.logger.dispose();
        await h.createPeer(index, previous.signer);
        const restarted = h.getPeer(index);
        await h.join.connectSpectator(restarted);
        return restarted;
    })().finally(() => {
        ready = true;
    });
    try {
        // Runtime recreation must not consume the participants' writer window.
        // The unavailable old runtime is excluded from harness state queries.
        const [restarted] = await Promise.all([
            restarting,
            authoringPeerIndices.length > 0 &&
                h.transition.keepAuthoringUntil({
                    until: () => ready,
                    waitForPeers: authoringPeerIndices,
                    excludePeerIndices: [index],
                    maximumBlocks: 20
                })
        ]);
        return restarted;
    } finally {
        if (!wasAfk)
            h.context.afkPeerIndices = h.context.afkPeerIndices.filter(
                (peerIndex) => peerIndex !== index
            );
    }
}

/**
 * `stageReducibleDisputedFork` (peer 1 slashed): `reducers` get their
 * reduction tasks back and reduce onto the successor while the successor's
 * writers keep authoring. Every adopt-only post of a reducer fails until
 * `releaseAdoption` (each reducer posts once and retries once on its own),
 * so the chain snapshot stays on the source fork and still lists the
 * slashed peer however late a retry runs. Those failures are expected
 * detached errors. Returns the forks and `releaseAdoption`, which restores
 * the real posts.
 */
export async function stageReducedWithoutAdoption(
    h: MathPeerTestHarness,
    reducers: number[]
) {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const honest = [0, 2, 3];
    const adoptions = await Promise.all(
        reducers.map((index) =>
            h.rpcStub.failFirstAdoptionPost(index, Number.MAX_SAFE_INTEGER)
        )
    );
    for (const index of reducers)
        await h
            .control(h.getPeer(index))
            .stub.restoreReductionTasks(true)
            .request();
    await h.assert.sync.forkChangedWait({
        originalForkId: sourceForkId,
        honestPeerIndices: honest
    });
    const successor = h.activeForkId!;
    const adoptOnly = (names: string[]) =>
        names.length === 1 && names[0] === "updateStateSnapshotFork";
    // the reduce landed: its submitter attempted the adoption
    await h.transition.keepAuthoringUntil({
        until: async () => {
            for (const adoption of adoptions)
                if ((await adoption.recorded()).some(adoptOnly)) return true;
            return false;
        },
        waitForPeers: honest,
        maximumBlocks: 20
    });
    // every failed adopt-only post, now or from a later retry, is expected
    await MathTestSession.expectFirstDetachedError({
        includes: "injected adoption post send failure",
        required: false
    });
    expect((await chainSnapshot(h)).forkID).to.equal(sourceForkId);
    return {
        sourceForkId,
        successor,
        honest,
        releaseAdoption: async () => {
            for (const adoption of adoptions) await adoption.restore();
        }
    };
}

/**
 * The spectator's recorded syncs never targeted `skipped`, its first one
 * went to an honest participant, and it reached SYNCED on `forkId` without
 * an abort.
 */
export async function expectInitialSyncSkipped(
    h: MathPeerTestHarness,
    spectator: Peer,
    skipped: Peer,
    honest: number[],
    forkId: ForkId
): Promise<void> {
    const targets = await h.rpcStub.spectateSyncTargetsWait(
        spectator.index,
        await h.rpcStub.spectateSyncCallCount(spectator.index)
    );
    expect(targets.length).to.be.greaterThan(0);
    expect(targets).to.not.include(skipped.address);
    expect(honest.map((index) => h.getPeer(index).address)).to.include(
        targets[0]
    );
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
    expect(await h.control(spectator).query.getStatus().request()).to.equal(
        Status.SYNCED
    );
    expect(await h.control(spectator).query.getForkId().request()).to.equal(
        forkId
    );
}

/**
 * Participants 0 and 1 open the channel and participant 0 joins its key.
 * Participant 1 has not connected, and its runtime handles no chain event
 * until `observeOpening` runs: it reads the channel as OPENED, but is no
 * participant yet, so its initial sync takes nothing.
 */
async function openUnobservedBySecondParticipant(h: MathPeerTestHarness) {
    await h.setup(2, { autoConnect: false });
    return await openUnobservedByPeerOne(h);
}

/** {@link openUnobservedBySecondParticipant} on a harness whose two peers are set up. */
async function openUnobservedByPeerOne<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>
>(h: PeerTestHarness<THost, MathStateMachine>) {
    const releaseLogs = await h.rpcStub.holdContractLogs(1);
    await h.lifecycle.openChannelForParticipants([0, 1], {
        observePeerIndices: [0]
    });
    await h.network.joinSelectedKey([0], String(h.channelId));
    return {
        participant: h.getPeer(0),
        responder: h.getPeer(1),
        observeOpening: async () => {
            expect(await releaseLogs()).to.deep.equal([]);
        }
    };
}

/** A fresh observer whose pairs with `participant` are blacklisted both ways. */
async function createObserverIsolatedFrom<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>
>(
    h: PeerTestHarness<THost, MathStateMachine>,
    participant: TestPeer<THost, MathStateMachine>
) {
    const observerIndex = h.peers.length;
    await h.createPeer(
        observerIndex,
        h.signerFor(slotAccountIndex(observerIndex))
    );
    const observer = h.getPeer(observerIndex);
    for (const [from, to] of [
        [observer, participant],
        [participant, observer]
    ])
        await h
            .control(from)
            .network.blacklistAndDisconnectPeerByAddress(to.address)
            .request();
    return observer;
}

/** The observer's settled sync results, its sync targets and the delay of its next request. */
type ObserverSyncs = {
    syncResults: SyncResult[];
    syncTargets: string[];
    nextRequestDelayMs: number | undefined;
};

async function observerSyncs(
    h: MathPeerTestHarness,
    observer: Peer
): Promise<ObserverSyncs> {
    const settles = await h.rpcStub.spectateSyncSettles(observer.index);
    return {
        syncResults: settles.map((settle) => settle.result),
        syncTargets: await h.rpcStub.spectateSyncTargetsWait(observer.index, 1),
        // from the first (still-syncing) answer to the next request
        nextRequestDelayMs:
            settles.length > 1
                ? settles[1].startedAt - settles[0].settledAt
                : undefined
    };
}

/**
 * Participants 0 and 1 open the channel, but participant 1 has not observed
 * the opening ({@link openUnobservedBySecondParticipant}): it connects and its
 * own initial sync runs from participant 0. That sync is held at its
 * application step, and participant 1 stays OPENED. A fresh observer whose pairs with participant 0 are blacklisted
 * both ways reaches only participant 1, its first chain-eligible handshake,
 * and its initial sync request reaches participant 1 while it is OPENED.
 * Then the held sync ends: participant 1 observes the opening (`success`),
 * the sync fails (`failure`), or it observes the opening only after the observer's connect settled
 * (`afterObserverConnect`). Returns the observer, both connect results, the
 * observer's sync results, targets and the delay of its next request, the
 * window, and participant 1's status when the first request arrived.
 */
export async function syncFromSyncingParticipant(
    h: MathPeerTestHarness,
    outcome: "success" | "failure" | "afterObserverConnect"
) {
    const { participant, responder, observeOpening } =
        await openUnobservedBySecondParticipant(h);
    const observer = await createObserverIsolatedFrom(h, participant);
    await h.rpcStub.recordSpectateSync(observer.index, { forward: true });
    await h.rpcStub.stubCountSpectateRequests(responder.index);
    const held = await h.rpcStub.holdSpectateSyncApplication(
        responder.index,
        participant.index,
        outcome === "failure"
    );
    const windowMs = await h.execOnHost(
        participant,
        async (sm) => sm.timeConfig.agreementTime * 1000
    );
    // a failed application aborts both runtimes: release only once
    let released = false;
    try {
        const responderConnect =
            responder.p2pInstance.p2pSigner.connectToChannel(h.channelId);
        await waitFor(
            async () => (await held.entered()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        const observerConnect = observer.p2pInstance.p2pSigner.connectToChannel(
            h.channelId
        );
        await waitFor(
            async () =>
                (await h.rpcStub.getSpectateRequestCount(responder.index)) >= 1,
            h.event.protocolEventTimeoutMs()
        );
        const responderStatusAtRequest = await h
            .control(responder)
            .query.getStatus()
            .request();
        // The observer aborts at its deadline, and its abort disposes its
        // runtime: read its records, once its first answer settled, while it
        // still runs.
        let syncsBeforeAbort: ObserverSyncs | undefined;
        if (outcome === "afterObserverConnect") {
            await waitFor(
                async () =>
                    (await h.rpcStub.spectateSyncSettles(observer.index))
                        .length >= 1,
                h.event.protocolEventTimeoutMs()
            );
            syncsBeforeAbort = await observerSyncs(h, observer);
        }
        const connectBeforeRelease =
            outcome === "afterObserverConnect"
                ? await observerConnect
                : undefined;
        released = true;
        if (outcome !== "failure") await observeOpening();
        await held.release();
        const responderConnected = await responderConnect;
        const observerConnected =
            connectBeforeRelease ?? (await observerConnect);
        // the observer's connect settles on the still-syncing answer; its
        // next request runs one full agreement time later
        if (outcome === "success")
            await waitFor(
                async () =>
                    (await h.rpcStub.spectateSyncSettles(observer.index)).some(
                        ({ result }) => result.verdict === SyncVerdict.Verified
                    ),
                h.event.protocolEventTimeoutMs()
            );
        return {
            participant,
            responder,
            observer,
            windowMs,
            responderStatusAtRequest,
            ...(syncsBeforeAbort ?? (await observerSyncs(h, observer))),
            responderConnected,
            observerConnected
        };
    } finally {
        if (!released) await held.release();
    }
}

/**
 * {@link openUnobservedByPeerOne} with participant 0's timeout check
 * suppressed, so the idle channel opens no dispute.
 * Participant 1 connects and its own initial sync from participant 0 is
 * held at its application step, so it stays OPENED and answers every sync
 * request at once that it is still syncing. Participant 1
 * observes the opening after `run`. Returns `run`'s result and participant 1's connect
 * result.
 */
async function withSyncingSecondParticipant<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>,
    T
>(
    h: PeerTestHarness<THost, MathStateMachine>,
    run: (staged: {
        participant: TestPeer<THost, MathStateMachine>;
        responder: TestPeer<THost, MathStateMachine>;
    }) => Promise<T>
): Promise<{ result: T; responderConnected: boolean }> {
    const { participant, responder, observeOpening } =
        await openUnobservedByPeerOne(h);
    const restoreTimeoutCheck = await h.rpcStub.suppressTimeoutCheck(
        participant.index
    );
    const held = await h.rpcStub.holdSpectateSyncApplication(
        responder.index,
        participant.index
    );
    let released = false;
    try {
        const responderConnect =
            responder.p2pInstance.p2pSigner.connectToChannel(h.channelId);
        await waitFor(
            async () => (await held.entered()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        const result = await run({ participant, responder });
        released = true;
        await observeOpening();
        await held.release();
        return { result, responderConnected: await responderConnect };
    } finally {
        if (!released) await held.release();
        await restoreTimeoutCheck();
    }
}

/**
 * {@link withSyncingSecondParticipant}: `run` gets a fresh observer, not yet
 * connected, whose pairs with participant 0 are blacklisted both ways, so
 * the still-syncing participant 1 is the only participant it reaches.
 */
export async function withObserverOfSyncingParticipant<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>
>(
    h: PeerTestHarness<THost, MathStateMachine>,
    run: (staged: {
        observer: TestPeer<THost, MathStateMachine>;
        responder: TestPeer<THost, MathStateMachine>;
    }) => Promise<void>
): Promise<void> {
    const { responderConnected } = await withSyncingSecondParticipant(
        h,
        async ({ participant, responder }) => {
            const observer = await createObserverIsolatedFrom(h, participant);
            await run({ observer, responder });
        }
    );
    expect(responderConnected).to.equal(true);
}

/**
 * Participant 0 asks the still-syncing participant 1 of
 * {@link withSyncingSecondParticipant} twice at once: open-ended (no fork or
 * height), then pinned to participant 0's tip block. Participant 1 holds
 * both still-syncing answers until both requests wait. Returns both
 * results, the height each request named (null: open-ended), participant
 * 0's tip height, its strikes on, connection to, blacklist actions on and
 * blacklist state of participant 1, and its status and whether it aborted.
 */
export async function askSyncingParticipantOpenEndedAndPinned(
    h: MathPeerTestHarness
) {
    await h.setup(2, { autoConnect: false });
    const { result } = await withSyncingSecondParticipant(
        h,
        async ({ participant, responder }) => {
            const responderStub = h.control(responder).stub;
            const requesterStub = h.control(participant).stub;
            await responderStub.stubCountSpectateRequests().request();
            await requesterStub.stubRecordBlacklists().request();
            await responderStub.holdSpectateResponses().request();
            try {
                const pending = h.execOnHost(
                    participant,
                    (sm, a) => {
                        const spectate = sm.p2pManager.localRpc.spectateService;
                        return Promise.all([
                            spectate.requestSync(a.responder, sm.channelId),
                            spectate.requestSync(
                                a.responder,
                                sm.channelId,
                                sm.forkId,
                                sm.stateProof.getNextBlockHeight(sm.forkId) - 1
                            )
                        ]);
                    },
                    { responder: responder.address },
                    { timeoutMs: h.event.hostExecTimeoutMs() }
                );
                await waitFor(
                    async () =>
                        (await responderStub
                            .getHeldSpectateResponseCount()
                            .request()) === 2,
                    h.event.protocolEventTimeoutMs()
                );
                await responderStub.releaseSpectateResponses().request();
                const results = await pending;
                const query = h.control(participant).query;
                return {
                    results,
                    requestedHeights: await responderStub
                        .getSpectateRequestedHeights()
                        .request(),
                    tipHeight: await query
                        .getLatestBlockHeight(await query.getForkId().request())
                        .request(),
                    blacklistCount: (
                        await requesterStub.getRecordedBlacklists().request()
                    ).filter((address) => address === responder.address).length,
                    strikes: await query
                        .getStrikes(responder.address)
                        .request(),
                    isConnected: await query
                        .isConnectedTo(responder.address)
                        .request(),
                    isBlacklisted: await query
                        .isBlacklisted(responder.address)
                        .request(),
                    requesterStatus: await query.getStatus().request(),
                    isRequesterAborted:
                        participant.eventSpies.onAbort?.called ?? false
                };
            } finally {
                await responderStub.releaseSpectateResponses().request();
                await requesterStub.restoreRecordBlacklists().request();
            }
        }
    );
    return result;
}

/**
 * Participant 0 queues a future block whose only source is the
 * still-syncing participant 1 of {@link withSyncingSecondParticipant}, then
 * runs that block's held queue timeout: the expiry probe asks participant 1
 * for the block's height, which it answers it is still syncing. Returns
 * whether the block was queued before the timeout, participant 0's strikes
 * on participant 1 before and after the probe, whether participant 0
 * blacklisted it, and participant 0's status.
 */
export async function probeSyncingQueuedSource(h: MathPeerTestHarness) {
    await h.setup(2, { autoConnect: false });
    const { result } = await withSyncingSecondParticipant(
        h,
        async ({ participant, responder }) => {
            const query = h.control(participant).query;
            const strikes = async () =>
                await query.getStrikes(responder.address).request();
            const queueTimeouts = await h.rpcStub.holdScheduledTasks(
                participant.index,
                "BlockQueueManager.queueTimeout -"
            );
            try {
                const future =
                    await h.byzantine.craftUnbackedFutureBlockConfirmation(
                        responder.index,
                        h.activeForkId!,
                        // above the next height 1 (block one is judged
                        // against block zero, not queued)
                        2
                    );
                await h
                    .control(participant)
                    .transition.ingestBlockConfirmation(
                        future.encodedBlockConfirmation,
                        {
                            origin: BlockOrigin.NETWORK,
                            senderAddress: responder.address
                        }
                    )
                    .request();
                const wasQueued = await query
                    .isBlockQueued(future.hash)
                    .request();
                const strikesBefore = await strikes();
                const isBlacklisted = async () =>
                    await query.isBlacklisted(responder.address).request();
                expect(
                    await isBlacklisted(),
                    "premise - the source is not blacklisted before the probe"
                ).to.equal(false);
                await queueTimeouts.runHeld();
                await waitFor(isBlacklisted, h.event.protocolEventTimeoutMs());
                return {
                    wasQueued,
                    strikesBefore,
                    strikesAfter: await strikes(),
                    isBlacklisted: await isBlacklisted(),
                    requesterStatus: await query.getStatus().request()
                };
            } finally {
                await queueTimeouts.release(false);
            }
        }
    );
    return result;
}

/**
 * The own initial sync of participant 1, which has not observed the opening,
 * from participant 0 is held at its application step, so participant 1 stays OPENED. A fresh observer
 * whose pairs with participant 0 are blacklisted reaches only participant 1,
 * which builds its answer to the observer's initial sync request and holds
 * it. The observer's pair with participant 0 is then restored: participant
 * 0 connects while that request is in flight and waits for its turn, so no
 * second sync starts. Then the held answer is sent. Returns the observer,
 * its connect result, its sync results, targets and the delay of its next
 * request, its sync calls before the answer was sent, the window, and its
 * connection and strikes to participant 1 after the sync.
 */
export async function syncPastSyncingParticipant(h: MathPeerTestHarness) {
    const { participant, responder, observeOpening } =
        await openUnobservedBySecondParticipant(h);
    const observer = await createObserverIsolatedFrom(h, participant);
    await h.rpcStub.recordSpectateSync(observer.index, { forward: true });
    const releaseAnswer = await h.rpcStub.holdSpectateResponses(
        responder.index
    );
    const held = await h.rpcStub.holdSpectateSyncApplication(
        responder.index,
        participant.index
    );
    const windowMs = await h.execOnHost(
        participant,
        async (sm) => sm.timeConfig.agreementTime * 1000
    );
    let released = false;
    try {
        const responderConnect =
            responder.p2pInstance.p2pSigner.connectToChannel(h.channelId);
        await waitFor(
            async () => (await held.entered()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        const observerConnect = observer.p2pInstance.p2pSigner.connectToChannel(
            h.channelId
        );
        await waitFor(
            async () =>
                (await h
                    .control(responder)
                    .stub.getHeldSpectateResponseCount()
                    .request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        await h.network.restorePairDiscovery(observer.index, participant.index);
        // the hook runs at once: a participant waiting for its turn is not checked yet
        await waitFor(
            async () =>
                (observer.eventSpies.onConnection?.getCalls() ?? []).some(
                    (call) =>
                        String(call.args[0]).toLowerCase() ===
                        participant.address.toLowerCase()
                ),
            h.event.protocolEventTimeoutMs()
        );
        const syncCallsBeforeAnswer = await h.rpcStub.spectateSyncCallCount(
            observer.index
        );
        await releaseAnswer();
        const observerConnected = await observerConnect;
        const query = h.control(observer).query;
        const toResponder = {
            connected: await query.isConnectedTo(responder.address).request(),
            strikes: await query.getStrikes(responder.address).request()
        };
        released = true;
        await observeOpening();
        await held.release();
        // the connect settles with the SYNCED status, before the sync that
        // set it records its own settle
        await waitFor(
            async () =>
                (await h.rpcStub.spectateSyncSettles(observer.index)).length >=
                2,
            h.event.protocolEventTimeoutMs()
        );
        return {
            participant,
            responder,
            observer,
            windowMs,
            syncCallsBeforeAnswer,
            ...(await observerSyncs(h, observer)),
            toResponder,
            observerConnected,
            responderConnected: await responderConnect
        };
    } finally {
        if (!released) {
            await releaseAnswer();
            await held.release();
        }
    }
}

/**
 * The own initial sync of participant 1, which has not observed the opening,
 * from participant 0 is held at its application step, so participant 1 stays OPENED. Participant 0
 * sends it a raw spectate request, then a plain sync. Returns the raw
 * answer, its duration, the window, the sync result, participant 1's status
 * after the probe, participant 0's connection and strikes to participant 1
 * after the sync, participant 0's `onSetState` count before the probe, and
 * participant 1's connect result once its held sync is released.
 */
export async function probeSyncingParticipant(h: MathPeerTestHarness) {
    const { participant, responder, observeOpening } =
        await openUnobservedBySecondParticipant(h);
    const held = await h.rpcStub.holdSpectateSyncApplication(
        responder.index,
        participant.index
    );
    let released = false;
    try {
        const responderConnect =
            responder.p2pInstance.p2pSigner.connectToChannel(h.channelId);
        await waitFor(
            async () => (await held.entered()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        const setStatesBefore = h.event.getEventCallCount(
            participant.index,
            "onSetState"
        );
        const probe = await h.execOnHost(
            participant,
            async (sm, a) => {
                const started = Date.now();
                const response = await sm.p2pManager.remoteRpc.spectateService
                    .onSpectateRequest({ channelId: sm.channelId })
                    .request(a.responder);
                const elapsedMs = Date.now() - started;
                const syncResult =
                    await sm.p2pManager.localRpc.spectateService.requestSync(
                        a.responder,
                        sm.channelId
                    );
                return {
                    response,
                    elapsedMs,
                    windowMs: sm.timeConfig.agreementTime * 1000,
                    syncResult
                };
            },
            { responder: responder.address }
        );
        const responderStatusAfterProbe = await h
            .control(responder)
            .query.getStatus()
            .request();
        const query = h.control(participant).query;
        const toResponder = {
            connected: await query.isConnectedTo(responder.address).request(),
            strikes: await query.getStrikes(responder.address).request()
        };
        released = true;
        await observeOpening();
        await held.release();
        return {
            participant,
            responder,
            probe,
            responderStatusAfterProbe,
            toResponder,
            setStatesBefore,
            responderConnected: await responderConnect
        };
    } finally {
        if (!released) await held.release();
    }
}

/**
 * Participants 0 and 1 open the channel and a spectator syncs from them. A
 * fresh runtime whose pairs with both participants are blacklisted both ways
 * connects, so its only handshake is with the spectator: it stays OPENED and
 * starts no initial sync. The spectator probes it with a plain sync.
 * Returns the probe result, the fresh runtime's status, own sync calls and
 * abort state when the probe returned, the spectator's connection and
 * strikes to it then, and its connect result.
 */
export async function probeOpenedRuntimeWithoutParticipant(
    h: MathPeerTestHarness
) {
    await h.setup(2, { autoConnect: false });
    await h.lifecycle.openChannelForParticipants([0, 1]);
    await h.network.joinSelectedKey([0, 1], String(h.channelId));
    const participants = [h.getPeer(0), h.getPeer(1)];
    const spectatorIndex = h.peers.length;
    await h.createPeer(
        spectatorIndex,
        h.signerFor(slotAccountIndex(spectatorIndex))
    );
    const spectator = h.getPeer(spectatorIndex);
    const spectatorConnected =
        await spectator.p2pInstance.p2pSigner.connectToChannel(h.channelId);
    const responderIndex = h.peers.length;
    await h.createPeer(
        responderIndex,
        h.signerFor(slotAccountIndex(responderIndex))
    );
    const responder = h.getPeer(responderIndex);
    for (const participant of participants)
        for (const [from, to] of [
            [responder, participant],
            [participant, responder]
        ])
            await h
                .control(from)
                .network.blacklistAndDisconnectPeerByAddress(to.address)
                .request();
    await h.rpcStub.recordSpectateSync(responder.index, { forward: true });
    await h.rpcStub.stubCountSpectateRequests(responder.index);
    const responderConnect = responder.p2pInstance.p2pSigner.connectToChannel(
        h.channelId
    );
    await waitFor(
        async () =>
            (await h
                .control(spectator)
                .query.isConnectedTo(responder.address)
                .request()) &&
            (await h
                .control(responder)
                .query.isConnectedTo(spectator.address)
                .request()),
        h.event.protocolEventTimeoutMs()
    );
    const syncResult = await h.execOnHost(
        spectator,
        async (sm, a) =>
            await sm.p2pManager.localRpc.spectateService.requestSync(
                a.responder,
                sm.channelId
            ),
        { responder: responder.address }
    );
    const responderAfterProbe = {
        status: await h.control(responder).query.getStatus().request(),
        syncCalls: await h.rpcStub.spectateSyncCallCount(responder.index),
        spectateRequests: await h.rpcStub.getSpectateRequestCount(
            responder.index
        ),
        isAborted: responder.eventSpies.onAbort?.called ?? false
    };
    const query = h.control(spectator).query;
    const toResponder = {
        connected: await query.isConnectedTo(responder.address).request(),
        strikes: await query.getStrikes(responder.address).request()
    };
    return {
        participants,
        spectator,
        responder,
        spectatorConnected,
        syncResult,
        responderAfterProbe,
        toResponder,
        responderConnected: await responderConnect
    };
}
