// @spec-test-coverage-ignore: sync proof verification, persistence and reconstruction staging exercised by explicit SpectateSyncProofStart and SyncReconstruction declarations
import { Block, StateSnapshot } from "@/models";
import { Status, type SyncPayload } from "@/types";
import { FraudProofType } from "@/types/sol-enums";
import type { Address, BlockHeight, Hash } from "@/types/types";
import { Codec, tryDecodeCustomError, Type } from "@/utils";
import { buildAndEncodeBlock, hash as randomHash } from "@test/factory";
import { LOCAL_WALK } from "@test/fixtures/customRpc/harnessControl/services/mirror/MirrorService";
import { committedDisputeLogs } from "@test/fixtures/DisputeWindowWorkflowStaging";
import { resignedCopy } from "@test/fixtures/DoubleSignStaging";
import { blockSignersAt } from "@test/fixtures/LateSignatureStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    chainSnapshot,
    encodePayload,
    proofHeights,
    servedPayload,
    syncFromServedPayload,
    waitForMutualConnection
} from "@test/fixtures/MilestoneSyncStaging";
import {
    forgeSideChainFinalProof,
    type SeatedJoinerHistory,
    stageSeatedJoinerHistory
} from "@test/fixtures/OmittedInboundJoinerStaging";
import {
    localFinalizedView,
    postAnchor
} from "@test/fixtures/ProofOwnerStaging";
import { runtimeIsClosed } from "@test/fixtures/RuntimeRootObservation";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { leaveUnposted } from "@test/fixtures/UnpostedExitStaging";
import type { MirrorUpdateHold } from "@test/harness/actions/MirrorActions";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { getBytes } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;
type SnapshotStruct = SyncPayload["milestoneSnapshots"][number];
type ConfirmationStruct =
    SyncPayload["stateProof"]["milestones"][number]["blockConfirmations"][number];

/** A stored block: its hash and every signer (author included), sorted. */
export type StoredBlockProjection = { hash: string; signers: string[] };

/** What a requester's storage is asked for after its applies. */
export type SyncInspection = {
    /** heights whose stored block is projected (null when not stored) */
    heights?: number[];
    snapshotHashes?: string[];
    stateHashes?: string[];
};

/** A one-shot fault on one tier's walk of the requester. */
export type TierWalkFault =
    /** the local finalized tier: the trusted-start walk on the local diamond */
    | "localFinalized"
    /** the local diamond tier: `verifyMilestones` on the local diamond */
    | "localDiamond"
    /** the chain tier: `verifyMilestones` sent to a refusing RPC endpoint */
    | "chain";

export type ApplyOptions = {
    /** the responder the requester applies the payloads from (default peer 0) */
    responderIndex?: number;
    /** Record the requester's trusted-start walks and its `verifyMilestones` walks. */
    observeWalks?: boolean;
    /** The tier's next walk fails at its connection (implies `observeWalks`). */
    walkFault?: TierWalkFault;
    /** Rebuild the requester's own proof after the applies and walk it on chain. */
    reconstruct?: boolean;
    /** The height `reconstruct` rebuilds through (default: the head). */
    reconstructHeight?: number;
    /** Read the requester's local finalized height after each apply (a trusted-start walk). */
    readLocalFinality?: boolean;
    inspect?: SyncInspection;
};

export type FreshApplyOptions = ApplyOptions & {
    /** Runs once the fresh requester is held, before the first payload is applied. */
    beforeApply?: (requester: Peer) => Promise<void>;
};

/**
 * The blocks `payload` serves, as they would be stored from it alone: per
 * proof height its hash and every signer (author included), sorted.
 */
export function servedProjections(
    payload: SyncPayload,
    heights: number[]
): (StoredBlockProjection | null)[] {
    const byHeight = new Map<number, StoredBlockProjection>();
    for (const milestone of payload.stateProof.milestones)
        for (const confirmation of milestone.blockConfirmations) {
            const block = Block.fromBlockConfirmation(confirmation);
            byHeight.set(block.height, {
                hash: String(block.hash),
                signers: [
                    String(block.author),
                    ...[...block.confirmationSignerAddresses].map(String)
                ].sort()
            });
        }
    return heights.map((height) => byHeight.get(height) ?? null);
}

/** A deep copy of `payload`, to alter without touching the original. */
function copyPayload(payload: SyncPayload): SyncPayload {
    return Codec.decode(
        Codec.encode(payload, Type.SyncPayload),
        Type.SyncPayload
    );
}

/** The peer's stored blocks at `heights`, or null where none is stored. */
export async function storedBlocks(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: string,
    heights: number[]
): Promise<(StoredBlockProjection | null)[]> {
    const query = h.control(peer).query;
    return await Promise.all(
        heights.map(async (height) => {
            const bundle = await query
                .getBlockByHeight(forkId, height)
                .request();
            return (
                bundle && {
                    hash: bundle.hash,
                    signers: [
                        bundle.author,
                        ...bundle.confirmationSignerAddresses
                    ].sort()
                }
            );
        })
    );
}

/** `peerIndex` posts its latest final snapshot; the chain then holds it at `expectedHeight`. */
export async function postSnapshotAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    expectedHeight: number
): Promise<StateSnapshot> {
    const forkId = String(h.activeForkId!);
    await h.transition.postSnapshotWait({ peerIndex, forkId });
    const onChain = await chainSnapshot(h);
    expect(onChain.blockHeight).to.equal(expectedHeight);
    return onChain;
}

/**
 * The peer's own proof through `blockHeight` (default: its head), built by
 * `StateProofModule.buildStateProof` from its local diamond's anchor and
 * walked by the chain.
 */
export async function constructProof(
    h: MathPeerTestHarness,
    peerIndex: number,
    blockHeight?: number
) {
    const result = await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const am = sm.agreementManager;
            const forkId = sm.forkId;
            const height =
                args.blockHeight ?? sm.stateProofModule.nextHeight(forkId) - 1;
            try {
                const built = await sm.stateProofModule.buildStateProof(
                    forkId,
                    height
                );
                const chain =
                    await sm.stateChannelManagerContract.verifyMilestones.staticCall(
                        {
                            channelId: sm.channelId,
                            forkId,
                            stateProof: built.stateProof,
                            genesisStateSnapshotData:
                                built.evidence.genesisStateSnapshotData,
                            milestoneSnapshots:
                                built.evidence.milestoneSnapshots
                        }
                    );
                return {
                    requestedHeight: height,
                    startHeight: built.startSnapshot.blockHeight,
                    latestProofHeight:
                        am.getLatestBlockFromStateProof(built.stateProof)
                            ?.height ?? null,
                    // the heights of each milestone's blocks
                    milestones: built.stateProof.milestones.map((milestone) =>
                        milestone.blockConfirmations.map(
                            (confirmation) =>
                                sm.stateProofModule.getLastBlockFromMilestone({
                                    blockConfirmations: [confirmation]
                                })!.height
                        )
                    ),
                    chainValid: chain.valid,
                    finalizedSnapshotHash: String(built.finalizedSnapshot.hash)
                };
            } catch (error) {
                return String(error);
            }
        },
        { blockHeight: blockHeight ?? null }
    );
    if (typeof result === "string") throw new Error(result);
    return result;
}

/**
 * A fresh requester: a spectator peer connected to the channel whose own
 * initial sync is held at its application step, so it holds no history or
 * final point of its own while `run` drives it.
 */
export async function withHeldFreshRequester<T>(
    h: MathPeerTestHarness,
    run: (requester: Peer) => Promise<T>
): Promise<T> {
    const requester = h.getPeer((await h.join.createSpectatorPeer()).index);
    const stub = h.control(requester).stub;
    await stub.stubHoldSpectateSyncApplication().request();
    try {
        await h.join.connectSpectator(requester);
        await waitFor(
            async () =>
                (await stub.getHeldSpectateSyncApplicationCount().request()) >
                0,
            h.event.protocolEventTimeoutMs()
        );
        return await run(requester);
    } finally {
        await stub.restoreHoldSpectateSyncApplication().request();
    }
}

/**
 * A requester spawned before the channel opens, so its slow spawn never sits
 * between two blocks: an authoring window outlived by blocking setup ends in
 * a block whose capped timestamp is too old to accept. As a non-participant
 * present at the opening it is SYNCED at the genesis without an initial
 * sync. From before block 0 its gossip is either dropped (`"drop"`: it holds
 * no block or final point of its own) or its queue execution is held
 * (`"holdQueue"`: later blocks wait in its queue, but the next block in
 * order is still committed directly). Peers 0..2 then author `blockCount`
 * final blocks; `run` drives it, and every block authored from there on
 * must stay inside the authoring window. The staging is undone at the end
 * (`run` may release the queue hold earlier).
 */
export async function withEarlyHeldRequester<T>(
    h: MathPeerTestHarness,
    options: { blockCount: number; gossip: "drop" | "holdQueue" },
    run: (requester: Peer, forkId: string) => Promise<T>
): Promise<T> {
    await h.setup(4);
    const requester = h.getPeer(3);
    const stub = h.control(requester).stub;
    if (options.gossip === "drop")
        await stub.stubDropNetworkConfirmations().request();
    else await stub.holdBlockWork("queueDequeue").request();
    try {
        const forkId = String(
            await h.lifecycle.openChannelForParticipants([0, 1, 2])
        );
        await h.join.connectSpectator(requester);
        await h.event.waitUntilPeerStatus(requester.index, Status.SYNCED);
        await h.transition.advanceState({
            count: options.blockCount,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
        return await run(requester, forkId);
    } finally {
        if (options.gossip === "drop")
            await stub.restoreDropNetworkConfirmations().request();
        else await stub.releaseBlockWorkHold().request();
    }
}

/**
 * {@link applyPayloads} of peer 0's served payload on an early requester
 * (see {@link withEarlyHeldRequester}) whose gossip is dropped, after
 * three blocks; its local diamond then misses a consumed top-up
 * ({@link missConsumedTopUp}). With `anchor` peer 0 posts its final point as
 * the chain anchor before the top-up (every mirror holds it, so the
 * requester's anchor walk crosses the missed run) or after it (the requester
 * holds the snapshot event: its local diamond has no anchor and walks from
 * the genesis).
 */
export async function applyAfterMissedTopUp(
    h: MathPeerTestHarness,
    options: ApplyOptions & { anchor?: "beforeTopUp" | "afterTopUp" } = {}
) {
    return await withEarlyHeldRequester(
        h,
        { blockCount: 3, gossip: "drop" },
        async (requester, forkId) => {
            if (options.anchor === "beforeTopUp") await postAnchor(h);
            await missConsumedTopUp(h, requester);
            if (options.anchor === "afterTopUp")
                await postAnchor(h, { laggingIndices: [requester.index] });
            return await applyPayloads(
                h,
                requester,
                forkId,
                ["served"],
                options
            );
        }
    );
}

/**
 * `requester` applies each payload in order through the real
 * `applySyncResponse` (the prototype method, so a held initial sync stays
 * held), in one host call; `"served"` is the responder's answer to a real
 * spectate request pinned to `forkId`. Returns per payload the verdict or
 * the thrown message and the head after it; then the rejection reasons, the
 * fork id of each `requestDispute` call, the responder blacklist, the head,
 * the hash of the state the machine holds, the inspected storage, the
 * participant-set change heights, the observed walks and the rebuilt proof.
 */
export async function applyPayloads(
    h: MathPeerTestHarness,
    requester: Peer,
    forkId: string,
    payloads: (SyncPayload | "served")[],
    options: ApplyOptions = {}
) {
    const responder = h.getPeer(options.responderIndex ?? 0);
    const {
        heights = [],
        snapshotHashes = [],
        stateHashes = []
    } = options.inspect ?? {};
    const control = h.control(requester);
    await control.stub.recordSyncRejections().request();
    await control.stub.recordDisputeRequests().request();
    const observeWalks = options.observeWalks || !!options.walkFault;
    const walks = observeWalks
        ? {
              trustedStart: await h.mirror.observe(requester.index, LOCAL_WALK),
              storage: await h.mirror.observe(
                  requester.index,
                  "verifyMilestones"
              )
          }
        : undefined;
    try {
        if (options.walkFault === "localFinalized")
            await h.mirror.failNextLocalRead(
                requester.index,
                LOCAL_WALK,
                "transport"
            );
        if (options.walkFault === "localDiamond")
            await h.mirror.failNextLocalRead(
                requester.index,
                "verifyMilestones",
                "transport"
            );
        if (options.walkFault === "chain")
            await h.mirror.failNextChainRead(
                requester.index,
                "verifyMilestones",
                "transport"
            );
        const applied = await h.execOnHost(
            requester,
            async (sm, a) => {
                const service = sm.p2pManager.localRpc.spectateService;
                const request = { channelId: sm.channelId, forkId: a.forkId };
                let servedEncoded: string | null = null;
                const outcomes: {
                    accepted: boolean;
                    threw: string;
                    head: number;
                }[] = [];
                // per apply: installs of a latest state, struct replays, and
                // the local finalized height after it (record-only probes)
                const stateWrites: number[] = [];
                const replays: number[] = [];
                const localFinalizedHeights: (number | null)[] = [];
                const application = sm.stateApplicationService;
                const ingest = sm.blockIngestService;
                const install = application.unsafeSetLatestState;
                const replay = ingest.onBlockConfirmationStruct;
                let writes = 0;
                let replayed = 0;
                application.unsafeSetLatestState = (...args) => {
                    writes++;
                    return install.apply(application, args);
                };
                ingest.onBlockConfirmationStruct = (...args) => {
                    replayed++;
                    return replay.apply(ingest, args);
                };
                try {
                    for (const payload of a.encodedPayloads) {
                        let encoded = payload;
                        if (encoded === null) {
                            const response =
                                await sm.p2pManager.remoteRpc.spectateService
                                    .onSpectateRequest(request)
                                    .request(a.responder);
                            if (!("encodedSyncPayload" in response)) {
                                throw new Error("responder still syncing");
                            }
                            encoded = String(response.encodedSyncPayload);
                            servedEncoded = encoded;
                        }
                        writes = 0;
                        replayed = 0;
                        let accepted = false;
                        let threw = "";
                        try {
                            // the prototype method: a held initial sync stays held
                            ({ synced: accepted } = await Object.getPrototypeOf(
                                service
                            ).applySyncResponse.call(
                                service,
                                a.responder,
                                request,
                                encoded
                            ));
                        } catch (error) {
                            threw = String(error);
                        }
                        outcomes.push({
                            accepted,
                            threw,
                            head: sm.stateProofModule.nextHeight(a.forkId) - 1
                        });
                        stateWrites.push(writes);
                        replays.push(replayed);
                        localFinalizedHeights.push(
                            a.readLocalFinality
                                ? ((
                                      await sm.stateProofModule.getLocalFinalizedSnapshot(
                                          a.forkId
                                      )
                                  )?.blockHeight ?? null)
                                : null
                        );
                    }
                } finally {
                    application.unsafeSetLatestState = install;
                    ingest.onBlockConfirmationStruct = replay;
                }
                return {
                    outcomes,
                    stateWrites,
                    replays,
                    localFinalizedHeights,
                    servedEncoded
                };
            },
            {
                responder: responder.address,
                forkId,
                readLocalFinality: !!options.readLocalFinality,
                encodedPayloads: payloads.map((payload) =>
                    payload === "served"
                        ? null
                        : (Codec.encode(payload, Type.SyncPayload) as string)
                )
            },
            { timeoutMs: h.event.hostExecTimeoutMs() }
        );
        const persisted = await h.execOnHost(
            requester,
            async (sm, a, { ethers }) => ({
                head: sm.stateProofModule.nextHeight(a.forkId) - 1,
                installedStateHash: ethers.keccak256(
                    await sm.diamondStateMachine.getState()
                ),
                snapshotsStored: a.snapshotHashes.map(
                    (snapshotHash) =>
                        !!sm.storage.stateSnapshots.getStateSnapshotByHash(
                            snapshotHash
                        )
                ),
                statesStored: a.stateHashes.map(
                    (stateHash) =>
                        !!sm.storage.stateMachineStates.getStateMachineState(
                            stateHash
                        )
                )
            }),
            { forkId, snapshotHashes, stateHashes }
        );
        return {
            outcomes: applied.outcomes,
            stateWrites: applied.stateWrites,
            replays: applied.replays,
            localFinalizedHeights: applied.localFinalizedHeights,
            served:
                applied.servedEncoded === null
                    ? null
                    : Codec.decode(applied.servedEncoded, Type.SyncPayload),
            rejections: await control.stub
                .restoreRecordedSyncRejections()
                .request(),
            disputeRequests: await control.stub
                .restoreRecordedDisputeRequests()
                .request(),
            blacklisted: await control.query
                .isBlacklisted(responder.address)
                .request(),
            ...persisted,
            changeHeights: await control.query
                .getParticipantChangeHeights(forkId)
                .request(),
            blocks: await storedBlocks(h, requester, forkId, heights),
            walks: walks && {
                trustedStart: await walks.trustedStart.observation(),
                storage: await walks.storage.observation()
            },
            rebuilt: options.reconstruct
                ? await constructProof(
                      h,
                      requester.index,
                      options.reconstructHeight
                  )
                : undefined
        };
    } finally {
        await walks?.trustedStart.restore();
        await walks?.storage.restore();
        await control.stub.restoreRecordedSyncRejections().request();
        await control.stub.restoreRecordedDisputeRequests().request();
    }
}

/** {@link applyPayloads} on a held fresh requester. */
export async function applyOnFreshRequester(
    h: MathPeerTestHarness,
    forkId: string,
    payloads: (SyncPayload | "served")[],
    options: FreshApplyOptions = {}
) {
    return await withHeldFreshRequester(h, async (requester) => {
        await options.beforeApply?.(requester);
        return await applyPayloads(h, requester, forkId, payloads, options);
    });
}

/**
 * Every running peer serves `payload` and a fresh spectator runs its real
 * initial sync to SYNCED; the peers serve honestly again after it.
 */
export async function syncSpectatorFromAllRunningPeers(
    h: MathPeerTestHarness,
    payload: SyncPayload
): Promise<Peer> {
    const encoded = Codec.encode(payload, Type.SyncPayload) as string;
    const servers = h.peers.filter(
        (peer) => !runtimeIsClosed(peer.p2pInstance)
    );
    try {
        for (const peer of servers)
            await h.control(peer).stub.stubSpectatePayload(encoded).request();
        return h.getPeer((await h.join.addSpectatorWait()).index);
    } finally {
        for (const peer of servers)
            await h.control(peer).stub.restoreSpectateStaleProof().request();
    }
}

/**
 * Three participants and blocks 0..2; peer 0 posts the snapshot of block 2
 * (the anchor), then `blocksAfter` blocks follow: final, or with `cutPeer`
 * authored by peers 0 and 1 after peer 2 is cut off, so they stay unfinal.
 * With `cutPeer` every timeout check is suppressed (peer 2's idle writer
 * slot, and the blocks peer 2 never receives, would open participant-timeout
 * disputes) and peers 0 and 1 do not post their unfinal blocks on chain.
 * Without `cutPeer`, `beforeLastBlock` runs once every block but the last
 * is final. Returns the anchor and peer 0's payload for its tip.
 */
export async function stageAnchoredHistory(
    h: MathPeerTestHarness,
    options: {
        blocksAfter: number;
        cutPeer?: boolean;
        p2pTime?: number;
        /** the deployed dispute upload cap in bytes */
        maxDisputeUploadBytes?: number;
        beforeLastBlock?: () => Promise<void>;
    }
) {
    await h.lifecycle.start(3, 3, {
        ...(options.p2pTime === undefined
            ? {}
            : { timeConfig: { p2pTime: options.p2pTime } }),
        ...(options.maxDisputeUploadBytes === undefined
            ? {}
            : { maxDisputeUploadBytes: options.maxDisputeUploadBytes })
    });
    if (options.cutPeer) {
        for (const index of [0, 1, 2])
            await h.rpcStub.suppressTimeoutCheck(index);
        for (const index of [0, 1])
            await h
                .control(h.getPeer(index))
                .stub.stubSuppressMaybePostBlockOnChain()
                .request();
    }
    const forkId = String(h.activeForkId!);
    const responder = h.getPeer(0);
    const anchor = await postSnapshotAt(h, responder.index, 2);
    if (options.cutPeer) {
        await h.network.blacklistAndDisconnectPeer(2);
        await h.transition.advanceState({
            count: options.blocksAfter,
            waitForPeers: [0, 1]
        });
    } else if (options.blocksAfter > 0) {
        const advance = (count: number) =>
            h.transition.advanceState({
                count,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
        if (!options.beforeLastBlock) await advance(options.blocksAfter);
        else {
            if (options.blocksAfter > 1) await advance(options.blocksAfter - 1);
            await options.beforeLastBlock();
            await advance(1);
        }
    }
    const latestHeight = (await h
        .control(responder)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    expect(latestHeight).to.equal(anchor.blockHeight + options.blocksAfter);
    return {
        forkId,
        responder,
        anchor,
        latestHeight,
        payload: await servedPayload(h, responder, forkId)
    };
}

type ServedBlock = {
    hash: string;
    author: string;
    signers: string[];
    confirmation: ConfirmationStruct;
    snapshot: SnapshotStruct;
};

/** Peer 0's executed block at `height`: its confirmation, author and committed snapshot. */
export async function servedBlock(
    h: MathPeerTestHarness,
    forkId: string,
    height: number
): Promise<ServedBlock> {
    const query = h.control(h.getPeer(0)).query;
    const bundle = (await query.getBlockByHeight(forkId, height).request())!;
    const snapshot = (await query
        .getExecutedPoint(bundle.stateSnapshotHash)
        .request())!;
    return {
        hash: bundle.hash,
        author: bundle.author,
        signers: [bundle.author, ...bundle.confirmationSignerAddresses].sort(),
        confirmation: Codec.decode(
            bundle.encodedBlockConfirmation,
            Type.BlockConfirmation
        ),
        snapshot: Codec.decode(snapshot.encodedSnapshot, Type.StateSnapshot)
    };
}

/** Peer 0's encoded state that `snapshot` commits. */
export async function servedState(
    h: MathPeerTestHarness,
    snapshot: SnapshotStruct
): Promise<string> {
    const executed = await h
        .control(h.getPeer(0))
        .query.getExecutedState(
            StateSnapshot.from(snapshot).stateMachineStateHash
        )
        .request();
    expect(executed).to.not.equal(null);
    return executed!.encodedState;
}

/** `confirmation` with only the confirmation signatures of `signers`. */
function keepSignatures(
    confirmation: ConfirmationStruct,
    signers: string[]
): ConfirmationStruct {
    const block = Block.fromBlockConfirmation(confirmation);
    return {
        signedBlock: confirmation.signedBlock,
        signatures: confirmation.signatures.filter((signature) =>
            signers.includes(
                String(block.signatureToAddress(signature as string))
            )
        )
    };
}

/** A copy of `payload` serving `milestones`, their snapshots and `encodedState`. */
export function servingProof(
    payload: SyncPayload,
    milestones: ConfirmationStruct[][],
    milestoneSnapshots: SnapshotStruct[],
    encodedState: SyncPayload["latestFinalizedEncodedState"]
): SyncPayload {
    return {
        ...copyPayload(payload),
        stateProof: {
            milestones: milestones.map((blockConfirmations) => ({
                blockConfirmations
            }))
        },
        milestoneSnapshots,
        latestFinalizedEncodedState: encodedState
    };
}

/**
 * A copy of `payload` serving one milestone: peer 0's stored blocks from the
 * anchor block through `height` - 1, then an authentic block at `height` by
 * that height's author, linked to the stored block before it but committing
 * another snapshot. It conflicts with the stored block at `height`. With
 * `coSignerIndices` those peers confirm it too.
 */
export async function servingConflictAt(
    h: MathPeerTestHarness,
    payload: SyncPayload,
    anchor: StateSnapshot,
    height: number,
    coSignerIndices: number[] = []
): Promise<SyncPayload> {
    const { forkId, run, stored, authorIndex } = await servedRunTo(
        h,
        anchor,
        height
    );
    const conflicting = await craftProofBlock(h, {
        authorIndex,
        forkId,
        height,
        stateSnapshotHash: randomHash(),
        previousBlockHash: run.at(-1)!.hash
    });
    expect(conflicting.block.hash).to.not.equal(stored.hash);
    const block = conflicting.block.expandSignatures(
        await Promise.all(
            coSignerIndices.map((index) =>
                conflicting.block.sign(h.getPeer(index).signer)
            )
        )
    );
    return servingProof(
        payload,
        [
            [
                ...run.map((served) => served.confirmation),
                block.blockConfirmationStruct
            ]
        ],
        [anchor.toStruct()],
        payload.latestFinalizedEncodedState
    );
}

/**
 * {@link servingConflictAt} by the author alone, then one block above it,
 * linked to it and signed only by `voterIndex`: the voter supports the
 * conflicting block by a virtual vote, never by its own signature on it.
 */
export async function servingVirtualVoteConflictAt(
    h: MathPeerTestHarness,
    payload: SyncPayload,
    anchor: StateSnapshot,
    height: number,
    voterIndex: number
): Promise<SyncPayload> {
    const { forkId, run, stored, authorIndex } = await servedRunTo(
        h,
        anchor,
        height
    );
    const conflicting = await craftProofBlock(h, {
        authorIndex,
        forkId,
        height,
        stateSnapshotHash: randomHash(),
        previousBlockHash: run.at(-1)!.hash
    });
    expect(conflicting.block.hash).to.not.equal(stored.hash);
    const vote = await craftProofBlock(h, {
        authorIndex: voterIndex,
        forkId,
        height: height + 1,
        stateSnapshotHash: randomHash(),
        previousBlockHash: String(conflicting.block.hash)
    });
    return servingProof(
        payload,
        [
            [
                ...run.map((served) => served.confirmation),
                conflicting.block.blockConfirmationStruct,
                vote.block.blockConfirmationStruct
            ]
        ],
        [anchor.toStruct()],
        payload.latestFinalizedEncodedState
    );
}

/**
 * {@link stageAnchoredHistory} with two blocks after the anchor, then a
 * participant whose own final point is its head is served
 * {@link servingVirtualVoteConflictAt} there: the author of its final block
 * signs the conflicting block, the third participant only the block above
 * it. `beforeLastBlock` runs once the block below the final point is final.
 * Returns the requester, the author, the voter, the stored final block, the
 * conflicting block and the served payload.
 */
export async function stageVirtualVoteConflict(
    h: MathPeerTestHarness,
    options: { beforeLastBlock?: (forkId: string) => Promise<void> } = {}
) {
    const { forkId, anchor, payload, latestHeight } =
        await stageAnchoredHistory(h, {
            blocksAfter: 2,
            beforeLastBlock:
                options.beforeLastBlock &&
                (() => options.beforeLastBlock!(String(h.activeForkId!)))
        });
    const stored = await servedBlock(h, forkId, latestHeight);
    const authorIndex = h.peers.find(
        (peer) => peer.address === stored.author
    )!.index;
    const requester = h.getPeer((authorIndex + 1) % 3);
    const voter = h.getPeer((authorIndex + 2) % 3);
    expect(
        (await localFinalizedView(h, requester.index))?.height,
        "premise: the requester's own final point is its head"
    ).to.equal(latestHeight);
    const served = await servingVirtualVoteConflictAt(
        h,
        payload,
        anchor,
        latestHeight,
        voter.index
    );
    return {
        forkId,
        requester,
        author: h.getPeer(authorIndex),
        voter,
        stored,
        conflicting: Block.fromBlockConfirmation(
            served.stateProof.milestones[0].blockConfirmations.at(-2)!
        ),
        payload: served
    };
}

/**
 * Peer 0's same-fork snapshot post: `prepare` builds its calldata (a
 * premise: there is one), `post` sends it and waits until it is mined.
 */
function peer0SnapshotPost(h: MathPeerTestHarness) {
    let callData: string[] = [];
    return {
        prepare: async (forkId: string) => {
            const prepared = await h
                .control(h.getPeer(0))
                .transition.prepareUpdateSnapshotSameFork(forkId)
                .request();
            expect(prepared.canPost, "premise: the post is prepared").to.equal(
                true
            );
            callData = prepared.callData;
        },
        post: async () => {
            const post = await h
                .getPeer(0)
                .p2pInstance.stateChannelManagerContract.multicall(callData);
            await post.wait();
        }
    };
}

/**
 * {@link stageVirtualVoteConflict} with peer 0's snapshot post of the block
 * below the final point prepared before the last block (with
 * `anchorAtConflict`, of its final block at the conflict height, prepared
 * once the requester's submission is held). The requester's dispute
 * submissions are recorded, forwarded and held; it is served the conflict,
 * stores the proof of the two conflicting final histories built on the
 * chain anchor, and its first submission is held. With
 * `limitBelowFinalHistoriesProof` the requester's per-transaction calldata
 * limit is then set one byte below that proof's `applyFraudProofs` alone,
 * and its lone fraud proofs are recorded. Then the prepared post moves the
 * chain anchor to that block and the submissions are released. The
 * requester's builder warnings of a final-histories proof not built again
 * are counted from the release. Returns the staging, the requester's sync
 * outcome, the anchor the proof was built on, the new anchor, the
 * requester's submissions and lone fraud proofs once its dispute is
 * committed, and that warning count.
 */
export async function stageVirtualVoteConflictAnchorMoved(
    h: MathPeerTestHarness,
    options: {
        anchorAtConflict?: boolean;
        limitBelowFinalHistoriesProof?: boolean;
    } = {}
) {
    const snapshotPost = peer0SnapshotPost(h);
    const staged = await stageVirtualVoteConflict(h, {
        beforeLastBlock: options.anchorAtConflict
            ? undefined
            : snapshotPost.prepare
    });
    const requester = h.control(staged.requester);
    const submissions = await h.rpcStub.recordDisputeSubmissions(
        staged.requester.index,
        { hold: true, forward: true }
    );
    const outcome = await applyPayloads(h, staged.requester, staged.forkId, [
        staged.payload
    ]);
    await submissions.waitUntilHeld();
    const proofAnchor = await chainSnapshot(h);
    if (options.anchorAtConflict) await snapshotPost.prepare(staged.forkId);
    // the voter's only stored proof is the final-histories proof
    const restoreLimit = options.limitBelowFinalHistoriesProof
        ? await h.rpcStub.limitTransactionBytes(
              staged.requester.index,
              (await requester.dispute
                  .storedFraudProofsAloneBytes(staged.voter.address)
                  .request()) - 1
          )
        : undefined;
    const lone = await h.rpcStub.recordFraudProofsAlone(staged.requester.index);
    await snapshotPost.post();
    const anchor = await chainSnapshot(h);
    await requester.stub.observeFinalHistoryRebuildWarnings().request();
    await submissions.release();
    await h.assert.dispute.committedWait({
        peersIndices: [staged.requester.index],
        expectedCount: 1
    });
    const rebuildWarnings = await requester.stub
        .getFinalHistoryRebuildWarningCount()
        .request();
    await requester.stub.restoreFinalHistoryRebuildWarnings().request();
    await restoreLimit?.();
    return {
        ...staged,
        outcome,
        proofAnchor,
        anchor,
        submissions: await submissions.submissions(),
        lone: await lone.applies(),
        rebuildWarnings
    };
}

/**
 * {@link stageVirtualVoteConflict} with peer 0's snapshot post of the block
 * below the final point prepared before the last block. The requester's
 * per-transaction calldata limit is set to the first fraud proofs it builds,
 * so they go alone ahead of its upload; its lone fraud proofs are recorded
 * and the first is held before it is sent, its uploads are recorded and
 * forwarded. It is served the conflict and stores the proof of the two
 * conflicting final histories built on the chain anchor; once its lone send
 * is held, the prepared post moves the chain anchor and the send goes on.
 * Returns the staging, the requester's sync outcome, the anchor the proof
 * was built on, the new anchor, and the requester's lone fraud proofs and
 * uploads once its dispute is committed.
 */
export async function stageVirtualVoteConflictAnchorMovedBeforeLoneProofs(
    h: MathPeerTestHarness
) {
    const snapshotPost = peer0SnapshotPost(h);
    const staged = await stageVirtualVoteConflict(h, {
        beforeLastBlock: snapshotPost.prepare
    });
    const lone = await h.rpcStub.recordFraudProofsAlone(
        staged.requester.index,
        { holdAt: "beforeSend", limitToFirstProofs: true }
    );
    const uploads = await h.rpcStub.recordDisputeSubmissions(
        staged.requester.index,
        { forward: true }
    );
    const outcome = await applyPayloads(h, staged.requester, staged.forkId, [
        staged.payload
    ]);
    await lone.waitUntilHeld();
    const proofAnchor = await chainSnapshot(h);
    await snapshotPost.post();
    const anchor = await chainSnapshot(h);
    await lone.release();
    await h.assert.dispute.committedWait({
        peersIndices: [staged.requester.index],
        expectedCount: 1
    });
    const recorded = await lone.applies();
    await lone.restore();
    return {
        ...staged,
        outcome,
        proofAnchor,
        anchor,
        lone: recorded,
        uploads: await uploads.submissions()
    };
}

/**
 * The chain's own judgement, through the manager's routed
 * `isConflictingFinalHistories`, of the conflicting-final-histories proof
 * `holder` stored against `participant` built on the current chain anchor:
 * the stored proof with only its anchor hash replaced. `isKill` false with
 * the custom error's name when the chain reverts.
 */
export async function judgeStoredFinalHistoriesOnChainAnchor(
    h: MathPeerTestHarness,
    holder: Peer,
    participant: Address
): Promise<{ isKill: boolean; slashes: string[]; refusal: string | null }> {
    const stored = await h
        .control(holder)
        .dispute.storedFinalHistoriesProof(participant)
        .request();
    expect(stored, "premise: the final-histories proof is stored").to.not.equal(
        null
    );
    const proof = Codec.decode(
        stored!.encodedProof,
        FraudProofType.ConflictingFinalHistories
    );
    proof.anchorSnapshotHash = (await chainSnapshot(h)).hash;
    try {
        const [isKill, slashes] =
            await h.channelManager.isConflictingFinalHistories.staticCall(
                h.channelId,
                proof
            );
        return { isKill, slashes: slashes.map(String).sort(), refusal: null };
    } catch (error) {
        const refusal = tryDecodeCustomError(error);
        if (!refusal) throw error;
        return { isKill: false, slashes: [], refusal: refusal.name };
    }
}

/**
 * The transaction that committed `disputer`'s dispute on `forkId`: the
 * manager functions it called in order (the calls of a multicall, or the
 * one call), the type of each fraud proof it applied, and the slash set
 * of each conflicting-final-histories proof among them, sorted.
 */
export async function readDisputeTransaction(
    h: MathPeerTestHarness,
    disputer: string,
    forkId: string
) {
    const { functions, proofs } = await readCommittedDisputeCalls(
        h,
        disputer,
        forkId
    );
    const proofTypes = proofs.map(({ proofType }) => proofType);
    const historySlashes = proofs
        .filter(
            ({ proofType }) =>
                proofType === FraudProofType.ConflictingFinalHistories
        )
        .map(({ encodedProof }) =>
            Codec.decode(encodedProof, FraudProofType.ConflictingFinalHistories)
                .slashes.map(String)
                .sort()
        );
    return { functions, proofTypes, historySlashes };
}

/**
 * The chain snapshot hash each conflicting-final-histories proof applied by
 * the transaction that committed `disputer`'s dispute on `forkId` was built
 * on, in call order.
 */
export async function readCommittedHistoryAnchors(
    h: MathPeerTestHarness,
    disputer: string,
    forkId: string
): Promise<string[]> {
    const { proofs } = await readCommittedDisputeCalls(h, disputer, forkId);
    return proofs
        .filter(
            ({ proofType }) =>
                proofType === FraudProofType.ConflictingFinalHistories
        )
        .map(({ encodedProof }) =>
            String(
                Codec.decode(
                    encodedProof,
                    FraudProofType.ConflictingFinalHistories
                ).anchorSnapshotHash
            )
        );
}

/**
 * The transaction that committed `disputer`'s dispute on `forkId`: the
 * manager functions it called in order (the calls of a multicall, or the
 * one call) and each fraud proof it applied, in order.
 */
async function readCommittedDisputeCalls(
    h: MathPeerTestHarness,
    disputer: string,
    forkId: string
) {
    const committed = (await committedDisputeLogs(h)).filter(
        (log) => log.disputer === disputer && log.forkId === forkId
    );
    expect(committed, "the disputer's committed dispute").to.have.length(1);
    const manager = h.channelManager.interface;
    const { data } = (await h.channelManager.runner!.provider!.getTransaction(
        committed[0].transactionHash
    ))!;
    const parsed = manager.parseTransaction({ data });
    const calls: string[] =
        parsed?.name === "multicall" ||
        parsed?.name === "multicallBestEffortLast"
            ? [...parsed.args[0]]
            : [data];
    const functions: string[] = [];
    const proofs: { proofType: FraudProofType; encodedProof: string }[] = [];
    for (const call of calls) {
        const inner = manager.parseTransaction({ data: call });
        functions.push(String(inner?.name));
        if (inner?.name !== "applyFraudProofs") continue;
        for (const proof of inner.args[0])
            proofs.push({
                // the client enum starts where the Solidity one is zero
                proofType: (Number(proof.proofType) +
                    FraudProofType.BlockDoubleSign) as FraudProofType,
                encodedProof: String(proof.encodedProof)
            });
    }
    return { functions, proofs };
}

/**
 * The served blocks of `anchor`'s fork from the anchor block through
 * `height` - 1, the served block at `height` and the index of its author.
 */
async function servedRunTo(
    h: MathPeerTestHarness,
    anchor: StateSnapshot,
    height: number
) {
    const forkId = String(anchor.forkID);
    const run: ServedBlock[] = [];
    for (let at = anchor.blockHeight; at < height; at++)
        run.push(await servedBlock(h, forkId, at));
    const stored = await servedBlock(h, forkId, height);
    const authorIndex = h.peers.find(
        (peer) => peer.address === stored.author
    )!.index;
    return { forkId, run, stored, authorIndex };
}

/** The distinct authors of `first` and `second`, then the remaining participant. */
function authorsOf(
    h: MathPeerTestHarness,
    first: { author: string },
    second: { author: string }
) {
    expect(first.author).to.not.equal(second.author);
    const third = [0, 1, 2]
        .map((index) => h.getPeer(index).address)
        .find(
            (address) => address !== first.author && address !== second.author
        )!;
    return [first.author, second.author, third];
}

/**
 * `stageAnchoredHistory` with four final blocks a+1..a+4 above the anchor a,
 * served as two separated threshold milestones [a+1, a+2] and [a+4]: a+1
 * keeps its author A and B's signature, a+2 its author B and C's signature,
 * so C's signature on a+2 is indispensable to a+1's threshold. a+3 is never
 * served; the served state is a+4's.
 */
export async function stageSeparatedEvidencePayload(h: MathPeerTestHarness) {
    // Spectator setup happens between final blocks; allow it time before the next author.
    const staged = await stageAnchoredHistory(h, {
        blocksAfter: 4,
        p2pTime: 10
    });
    const { forkId, anchor, latestHeight, payload } = staged;
    expect(proofHeights(payload)).to.deep.equal([[latestHeight]]);
    const first = await servedBlock(h, forkId, anchor.blockHeight + 1);
    const support = await servedBlock(h, forkId, anchor.blockHeight + 2);
    const [a, b, c] = authorsOf(h, first, support);
    return {
        ...staged,
        payload: servingProof(
            payload,
            [
                [
                    keepSignatures(first.confirmation, [b]),
                    keepSignatures(support.confirmation, [c])
                ],
                payload.stateProof.milestones[0].blockConfirmations
            ],
            [first.snapshot, payload.milestoneSnapshots[0]],
            payload.latestFinalizedEncodedState
        ),
        first: {
            height: anchor.blockHeight + 1,
            block: { hash: first.hash, signers: [a, b].sort() }
        },
        support: {
            height: anchor.blockHeight + 2,
            block: { hash: support.hash, signers: [b, c].sort() },
            snapshot: StateSnapshot.from(support.snapshot)
        },
        gapHeight: anchor.blockHeight + 3
    };
}

/**
 * `stageAnchoredHistory` with three final blocks a+1 (author A), a+2 (B) and
 * a+3 (C) served as [a+1 with B's signature, a+2 with C's] and [a+2 with A's
 * signature, a+3 author-signed only]: neither occurrence of a+2 carries every
 * signature, together they do. The served state is a+2's, so a+3 is the
 * replay tail.
 */
export async function stageMergedSignaturePayload(h: MathPeerTestHarness) {
    const staged = await stageAnchoredHistory(h, { blocksAfter: 3 });
    const { forkId, anchor, latestHeight, payload } = staged;
    expect(proofHeights(payload)).to.deep.equal([[latestHeight]]);
    const first = await servedBlock(h, forkId, anchor.blockHeight + 1);
    const support = await servedBlock(h, forkId, anchor.blockHeight + 2);
    const tail = await servedBlock(h, forkId, latestHeight);
    const [a, b, c] = authorsOf(h, first, support);
    expect(tail.author).to.equal(c);
    return {
        ...staged,
        payload: servingProof(
            payload,
            [
                [
                    keepSignatures(first.confirmation, [b]),
                    keepSignatures(support.confirmation, [c])
                ],
                [
                    keepSignatures(support.confirmation, [a]),
                    keepSignatures(tail.confirmation, [])
                ]
            ],
            [first.snapshot, support.snapshot],
            await servedState(h, support.snapshot)
        ),
        first: {
            height: anchor.blockHeight + 1,
            block: { hash: first.hash, signers: [a, b].sort() }
        },
        support: {
            height: anchor.blockHeight + 2,
            block: { hash: support.hash, signers: [a, b, c].sort() }
        },
        tail: { height: latestHeight, hash: tail.hash }
    };
}

/**
 * {@link stageMergedSignaturePayload} whose second occurrence of a+2 is
 * another block at that height: authored by a+2's author, linked to a+1,
 * committing another state and confirmed by the real signature of a+1's
 * author. The second milestone's snapshot entry is that block's own
 * commitment, so only the block contents differ from the merged proof.
 */
export async function stageConflictingOverlapPayload(h: MathPeerTestHarness) {
    const staged = await stageMergedSignaturePayload(h);
    const { forkId, payload, first, support } = staged;
    const [original] = payload.milestoneSnapshots.slice(1);
    const other = StateSnapshot.from({
        ...original,
        snapshotData: {
            ...original.snapshotData,
            stateMachineStateHash: randomHash()
        }
    });
    const peerOf = (address: string) =>
        h.peers.find((peer) => peer.address === address)!;
    const conflicting = await craftProofBlock(h, {
        authorIndex: peerOf(
            String(
                Block.fromBlockConfirmation(
                    payload.stateProof.milestones[0].blockConfirmations[1]
                ).author
            )
        ).index,
        forkId,
        height: support.height,
        stateSnapshotHash: other.hash,
        previousBlockHash: first.block.hash
    });
    const confirmer = peerOf(
        String(
            Block.fromBlockConfirmation(
                payload.stateProof.milestones[0].blockConfirmations[0]
            ).author
        )
    );
    conflicting.confirmation.signatures = [
        await confirmer.signer.signMessage(getBytes(conflicting.block.hash))
    ];
    expect(conflicting.block.hash).to.not.equal(support.block.hash);
    payload.stateProof.milestones[1].blockConfirmations[0] =
        conflicting.confirmation;
    payload.milestoneSnapshots[1] = other.toStruct();
    return staged;
}

/**
 * One run of peer 0's stored blocks `from`..`to` served as the only
 * milestone, its supplied snapshot the one its first block commits, with
 * the state `stateSnapshot` commits: the payload a responder whose local
 * diamond still holds an older anchor serves.
 */
export async function servedRunPayload(
    h: MathPeerTestHarness,
    forkId: string,
    payload: SyncPayload,
    range: { from: number; to: number },
    stateSnapshot: SnapshotStruct
) {
    const run: ServedBlock[] = [];
    for (let height = range.from; height <= range.to; height++)
        run.push(await servedBlock(h, forkId, height));
    return {
        run,
        payload: servingProof(
            payload,
            [run.map((block) => block.confirmation)],
            [run[0].snapshot],
            await servedState(h, stateSnapshot)
        )
    };
}

/**
 * A well-formed block authored and signed by peer `authorIndex` at
 * `height`, linked to `previousBlockHash` (default: nothing), committing
 * `stateSnapshotHash`.
 */
export async function craftProofBlock(
    h: MathPeerTestHarness,
    options: {
        authorIndex: number;
        forkId: string;
        height: number;
        stateSnapshotHash: Hash;
        previousBlockHash?: string;
    }
): Promise<{ confirmation: ConfirmationStruct; block: Block }> {
    const encodedConfirmation = await buildAndEncodeBlock(
        h.getPeer(options.authorIndex).signer,
        {
            header: {
                channelId: h.channelId,
                forkId: options.forkId,
                transactionCnt: options.height
            },
            previousBlockHash: options.previousBlockHash ?? randomHash(),
            stateSnapshotHash: options.stateSnapshotHash
        }
    );
    const { signedBlock } = Codec.decode(
        encodedConfirmation,
        Type.BlockConfirmation
    );
    return {
        confirmation: { signedBlock, signatures: [] },
        block: Block.fromSignedBlock(signedBlock)
    };
}

/** A copy of `snapshot` moved to `height` without `dropped`: a participant-set change. */
export function snapshotWithout(
    snapshot: SnapshotStruct,
    height: number,
    dropped: Address
): StateSnapshot {
    const changed = StateSnapshot.from({
        ...snapshot,
        blockHeight: height,
        snapshotData: {
            ...snapshot.snapshotData,
            participants: snapshot.snapshotData.participants.filter(
                (participant) => participant !== dropped
            )
        }
    });
    expect(changed.snapshotData.participants.length).to.equal(
        snapshot.snapshotData.participants.length - 1
    );
    return changed;
}

/**
 * The requester's local diamond misses the InboundMessagesProcessed log of
 * peer 0's top-up while its storage and ingest keep up; then two final
 * blocks of peers 0..2 consume the top-up. Every threshold hop over that
 * inbound run is then unprovable on the requester's local diamond, while
 * the chain holds the run.
 */
async function missConsumedTopUp(
    h: MathPeerTestHarness,
    requester: Peer
): Promise<MirrorUpdateHold> {
    const held = await h.mirror.holdUpdates(
        requester.index,
        "onInboundMessagesProcessed"
    );
    await h.join.forceInboundJoinWait({
        participant: h.getPeer(0).address,
        observePeerIndices: [0, 1, 2]
    });
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    expect(
        await held.heldCount(),
        "the requester's mirror must have missed the top-up"
    ).to.be.greaterThan(0);
    return held;
}

/**
 * An observer present at the opening follows peers 0..2's first three final
 * blocks, so it holds an own final point; then its gossip is dropped and its
 * local diamond misses a consumed top-up ({@link missConsumedTopUp}). Every
 * proof of a later final point then needs that run: the observer's walk from
 * its own final point and from its local diamond fail, the chain's passes.
 * `hold` holds the missed log; the gossip drop is undone by `restoreGossip`.
 */
export async function stageOwnFinalPointBehindMissedTopUp(
    h: MathPeerTestHarness
) {
    await h.setup(4);
    const requester = h.getPeer(3);
    const stub = h.control(requester).stub;
    const forkId = String(
        await h.lifecycle.openChannelForParticipants([0, 1, 2])
    );
    await h.join.connectSpectator(requester);
    await h.event.waitUntilPeerStatus(requester.index, Status.SYNCED);
    await h.transition.advanceState({
        count: 3,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    await waitFor(
        async () =>
            ((await localFinalizedView(h, requester.index))?.height ?? -1) >= 1,
        h.event.protocolEventTimeoutMs()
    );
    const localFinalized = (await localFinalizedView(h, requester.index))!;
    await stub.stubDropNetworkConfirmations().request();
    const hold = await missConsumedTopUp(h, requester);
    return {
        forkId,
        requester,
        localFinalized,
        hold,
        restoreGossip: async () =>
            void (await stub.restoreDropNetworkConfirmations().request())
    };
}

/**
 * Peer 0 posts a chain anchor above `requester`'s own final point while
 * `requester`'s local diamond walks and sync rejections are recorded. The
 * re-root of its stored proof finds the anchor above its head, so it syncs
 * by itself. Returns once its stored proof is rooted at the anchor and its
 * head reached it (a record with no hop above its anchor names no own
 * final point): the walk answers, its head and peer 0's, its sync rejections and whether it
 * blacklisted peer 0.
 */
export async function syncOnAnchorAboveOwnFinalPoint(
    h: MathPeerTestHarness,
    requester: Peer,
    forkId: string
) {
    const control = h.control(requester);
    await control.stub.recordSyncRejections().request();
    const walks = await h.mirror.observe(requester.index, "verifyMilestones");
    try {
        const anchor = await postAnchor(h);
        await waitFor(
            async () =>
                (await storedProofView(h, requester.index, forkId))?.anchor
                    .hash === anchor.hash &&
                ((await control.query.getLatestBlockHeight(forkId).request()) ??
                    -1) >= anchor.height,
            h.event.protocolEventTimeoutMs()
        );
        return {
            anchorHeight: anchor.height,
            walkAnswers: (await walks.observation()).local.answers,
            head: await control.query.getLatestBlockHeight(forkId).request(),
            responderHead: await h
                .control(h.getPeer(0))
                .query.getLatestBlockHeight(forkId)
                .request(),
            rejections: await control.stub
                .restoreRecordedSyncRejections()
                .request(),
            blacklisted: await control.query
                .isBlacklisted(h.getPeer(0).address)
                .request()
        };
    } finally {
        await walks.restore();
        await control.stub.restoreRecordedSyncRejections().request();
    }
}

/**
 * The inbound head a crafted final point names instead of its copied
 * snapshot's; with `joiner`, that head is the joiner's JOIN, the point seats
 * it and it signs the point too.
 */
type InboundHead = { hash: string; height: bigint; joiner?: Peer };

/**
 * A copy of `payload` serving two milestones: peer 0's stored blocks from
 * the anchor block through `height` - 1, then a final point at `height` by
 * that height's author, confirmed by the two other participants, so it is
 * threshold-final walked from the anchor. It commits a copy of peer 0's
 * snapshot at `height` with a later timestamp (and `inboundHead` as its
 * inbound head, when given), so it conflicts with the stored final block
 * there; the served state is peer 0's at `height`.
 */
export async function servingSignedConflictAt(
    h: MathPeerTestHarness,
    payload: SyncPayload,
    anchor: StateSnapshot,
    height: number,
    inboundHead?: InboundHead
): Promise<{ payload: SyncPayload; finalSnapshot: StateSnapshot }> {
    const { forkId, run, stored, authorIndex } = await servedRunTo(
        h,
        anchor,
        height
    );
    const finalSnapshot = StateSnapshot.from({
        ...stored.snapshot,
        snapshotData: inboundHead
            ? {
                  ...stored.snapshot.snapshotData,
                  participants: [
                      ...stored.snapshot.snapshotData.participants,
                      ...(inboundHead.joiner
                          ? [inboundHead.joiner.address]
                          : [])
                  ],
                  latestInboundMessageBlockHash: inboundHead.hash,
                  latestInboundMessageBlockHeight: inboundHead.height
              }
            : stored.snapshot.snapshotData,
        timestamp: BigInt(stored.snapshot.timestamp) + 1n
    });
    const crafted = await craftProofBlock(h, {
        authorIndex,
        forkId,
        height,
        stateSnapshotHash: finalSnapshot.hash,
        previousBlockHash: run.at(-1)!.hash
    });
    const block = crafted.block;
    block.expandSignatures(
        await Promise.all(
            [0, 1, 2]
                .filter((index) => index !== authorIndex)
                .map((index) => h.getPeer(index))
                .concat(inboundHead?.joiner ? [inboundHead.joiner] : [])
                .map((signer) => block.sign(signer.signer))
        )
    );
    expect(block.hash).to.not.equal(stored.hash);
    return {
        payload: servingProof(
            payload,
            [
                run.map((served) => served.confirmation),
                [block.blockConfirmationStruct]
            ],
            [anchor.toStruct(), finalSnapshot.toStruct()],
            await servedState(h, stored.snapshot)
        ),
        finalSnapshot
    };
}

/**
 * A spectator joins: its JOIN is posted and peers 0..2 observe it, and no
 * block consumes it. Then {@link servingSignedConflictAt} at `height` with
 * that JOIN as the final point's inbound head, the joiner seated and
 * signing. The served final point has consumed a JOIN of an address
 * outside the stored final point at `height`, so with it as F the conflict
 * kill holds against the stored history, and not the other way.
 */
export async function servingSignedConflictAheadInboundAt(
    h: MathPeerTestHarness,
    payload: SyncPayload,
    anchor: StateSnapshot,
    height: number
): Promise<{
    payload: SyncPayload;
    finalSnapshot: StateSnapshot;
    joiner: Peer;
    /** hash of the joiner's JOIN inbound block */
    joinHash: string;
}> {
    const query = h.control(h.getPeer(0)).query;
    const before = await query.getLatestInboundMessageHash().request();
    const joiner = h.getPeer((await h.join.addSpectatorWait()).index);
    await h.join.forceInboundJoinWait({
        participant: joiner.address,
        observePeerIndices: [0, 1, 2]
    });
    const joinHash = (await query.getLatestInboundMessageHash().request())!;
    expect(joinHash).to.not.equal(before);
    const join = Codec.decode(
        (await query.getInboundMessageBlock(joinHash).request())!
            .encodedMessageBlock,
        Type.MessageBlock
    );
    return {
        ...(await servingSignedConflictAt(h, payload, anchor, height, {
            hash: joinHash,
            height: BigInt(join.blockHeight),
            joiner
        })),
        joiner,
        joinHash
    };
}

/**
 * A copy of Alice's payload serving the colluders' side-chain proof: one
 * threshold hop from the chain anchor above Alice's head, signed by Alice
 * and Bob, committing the anchor state with the anchor's inbound head, so
 * it never consumes seated Charlie's JOIN (`forgeSideChainFinalProof`).
 */
export async function servingJoinerBypass(
    h: MathPeerTestHarness,
    history: SeatedJoinerHistory
): Promise<{ payload: SyncPayload; finalSnapshot: StateSnapshot }> {
    const alice = h.getPeer(history.aliceIndex);
    const forkId = String(history.forkId);
    const payload = await servedPayload(h, alice, forkId);
    const head = (await h
        .control(alice)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    const { finalProof, finalSnapshot } = await forgeSideChainFinalProof(
        h,
        history,
        {
            height: head + 1,
            genesisStateSnapshotData:
                payload.latestForkGenesisSnapshot.snapshotData
        }
    );
    return {
        payload: servingProof(
            payload,
            finalProof.stateProof.milestones.map(
                (milestone) => milestone.blockConfirmations
            ),
            finalProof.milestoneSnapshots,
            await servedState(h, finalSnapshot.toStruct())
        ),
        finalSnapshot
    };
}

/**
 * {@link stageSeatedJoinerHistory}, then a spectator relay that signed
 * neither history serves seated Charlie the colluders' bypass proof
 * ({@link servingJoinerBypass}) when he asks it to sync. Returns the history,
 * the sync outcome, the served side chain's final point, the relay and
 * Charlie's head before the request. `beforeSync` runs just before Charlie
 * asks the relay.
 */
export async function stageJoinerBypassServedBySync(
    h: MathPeerTestHarness,
    options: {
        beforeSync?: (history: SeatedJoinerHistory) => Promise<void>;
    } = {}
) {
    const history = await stageSeatedJoinerHistory(h);
    const charlie = h.getPeer(history.charlieIndex);
    const relay = h.getPeer((await h.join.addSpectatorWait()).index);
    await waitForMutualConnection(h, charlie, relay);
    const { payload, finalSnapshot } = await servingJoinerBypass(h, history);
    await options.beforeSync?.(history);
    const headBefore = (await h
        .control(charlie)
        .query.getLatestBlockHeight(history.forkId)
        .request())!;
    const sync = await syncFromServedPayload(
        h,
        charlie,
        relay,
        encodePayload(payload),
        history.forkId,
        finalSnapshot.blockHeight
    );
    return { history, sync, finalSnapshot, relay, headBefore };
}

/**
 * {@link stageSeatedJoinerHistory}, then a fresh spectator syncs while every
 * running peer serves the colluders' bypass proof ({@link servingJoinerBypass}):
 * it installs that side chain, which never consumes seated Charlie's JOIN,
 * and stays connected to Charlie. Then Charlie's history gains one final
 * block at the side chain's final height, which the spectator does not
 * receive: a proof that ends below the side chain's final point is an old
 * proof to the spectator, so Charlie's must reach that height. Returns the
 * history, the spectator, the side chain's final point and Charlie's head.
 */
export async function stageSpectatorOnSideChain(h: MathPeerTestHarness) {
    const history = await stageSeatedJoinerHistory(h);
    const charlie = h.getPeer(history.charlieIndex);
    const { payload, finalSnapshot } = await servingJoinerBypass(h, history);
    const spectator = await syncSpectatorFromAllRunningPeers(h, payload);
    expect(
        (await localFinalizedView(h, spectator.index))?.hash,
        "the spectator installed the side chain"
    ).to.equal(String(finalSnapshot.hash));
    await waitForMutualConnection(h, spectator, charlie);
    const restoreGossip = await h.rpcStub.dropNetworkConfirmations(
        spectator.index
    );
    try {
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [history.aliceIndex, history.bobIndex, charlie.index],
            waitForFinalization: true
        });
    } finally {
        await restoreGossip();
    }
    const charlieHead = (await h
        .control(charlie)
        .query.getLatestBlockHeight(history.forkId)
        .request())!;
    expect(
        charlieHead,
        "Charlie's head reaches the side chain's final height"
    ).to.be.at.least(finalSnapshot.blockHeight);
    return { history, spectator, finalSnapshot, charlieHead };
}

/**
 * The early `requester` of {@link withEarlyHeldRequester} with its queue
 * drain held (`holdQueue`) catches up: the drain is released until it has
 * executed every block below `nextHeight` and its stored proof ends at the
 * block below it, signed by every participant. Then its whole queue is
 * held, the timeouts included: a block gossiped from here on stays queued
 * and unexecuted, so no own write moves its stored proof until release
 * (`releaseBlockWorkHold`). No block may be authored meanwhile.
 */
async function holdQueueAtOwnFinalPoint(
    h: MathPeerTestHarness,
    requester: Peer,
    forkId: string,
    nextHeight: BlockHeight
): Promise<void> {
    const control = h.control(requester);
    await control.stub.releaseBlockWorkHold().request();
    await waitFor(
        async () =>
            (await control.query
                .didEveryoneSignBlockAt(forkId, nextHeight - 1)
                .request()) === true &&
            (await storedProofView(h, requester.index, forkId))?.finalized
                .height ===
                nextHeight - 1,
        h.event.protocolEventTimeoutMs()
    );
    await control.stub.holdBlockWork("queue").request();
}

/**
 * An early requester (see {@link withEarlyHeldRequester}) whose block queue
 * is held: after three blocks it catches up to its own final point and its
 * whole queue is held ({@link holdQueueAtOwnFinalPoint}), so no own block
 * executes while it syncs. Peers 0..2 then author two more final blocks,
 * and the gossiped first one waits in its queue. The requester then
 * applies peer 0's served compact proof, which installs the head above that
 * block without storing it. The queue is released only after the install;
 * then one more live block follows. Returns the apply outcome, the queued
 * block and what the requester holds after each step.
 */
export async function syncAboveHeldQueuedBlock(h: MathPeerTestHarness) {
    return await withEarlyHeldRequester(
        h,
        { blockCount: 3, gossip: "holdQueue" },
        async (requester, forkId) => {
            const participantQuery = h.control(h.getPeer(0)).query;
            const control = h.control(requester);
            const query = control.query;
            const queuedHeight = await participantQuery
                .getNextBlockHeight(forkId)
                .request();
            await holdQueueAtOwnFinalPoint(h, requester, forkId, queuedHeight);
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            const queuedHash = await participantQuery
                .getBlockHashAt(forkId, queuedHeight)
                .request();
            expect(queuedHash, "the authored block").to.not.equal(null);
            await waitFor(
                async () => await query.isBlockQueued(queuedHash!).request(),
                h.event.protocolEventTimeoutMs()
            );
            const applied = await applyPayloads(h, requester, forkId, [
                "served"
            ]);
            const installed = {
                queuedBlockStored:
                    (await query
                        .getBlockHashAt(forkId, queuedHeight)
                        .request()) !== null,
                stillQueued: await query.isBlockQueued(queuedHash!).request()
            };
            await control.stub.releaseBlockWorkHold().request();
            await waitFor(
                async () => !(await query.isBlockQueued(queuedHash!).request()),
                h.event.protocolEventTimeoutMs()
            );
            const afterDrop = {
                queuedBlockStored:
                    (await query
                        .getBlockHashAt(forkId, queuedHeight)
                        .request()) !== null,
                blacklisted: await Promise.all(
                    [0, 1, 2].map((index) =>
                        query.isBlacklisted(h.getPeer(index).address).request()
                    )
                ),
                closed: runtimeIsClosed(requester.p2pInstance)
            };
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            const liveHash = await participantQuery
                .getLatestBlockHash(forkId)
                .request();
            await waitFor(
                async () =>
                    (await query.getLatestBlockHash(forkId).request()) ===
                    liveHash,
                h.event.protocolEventTimeoutMs()
            );
            return {
                applied,
                queuedHeight,
                installed,
                afterDrop,
                followed: {
                    blacklisted: await Promise.all(
                        [0, 1, 2].map((index) =>
                            query
                                .isBlacklisted(h.getPeer(index).address)
                                .request()
                        )
                    ),
                    closed: runtimeIsClosed(requester.p2pInstance)
                }
            };
        }
    );
}

/**
 * An early requester (see {@link withEarlyHeldRequester}) at its own final
 * point with its whole queue held ({@link holdQueueAtOwnFinalPoint}) after
 * three blocks. Peers 0..2 author a final block, which the requester queues
 * with every participant's signature, and one more that its dropped gossip
 * never brings. The requester applies peer 0's served proof, which ends at
 * that second block; its merge is held after it staged its stored proof
 * from the record it read. The queue is released: the requester executes
 * the queued block, and its advance moves the stored proof's final point to
 * it. Then the merge is released. A second served proof is applied after
 * it, as the sync retry asks again. Returns both apply outcomes and the
 * queued block's height.
 */
export async function syncWhileOwnBlockAdvancesStoredProof(
    h: MathPeerTestHarness
) {
    return await withEarlyHeldRequester(
        h,
        { blockCount: 3, gossip: "holdQueue" },
        async (requester, forkId) => {
            const participantQuery = h.control(h.getPeer(0)).query;
            const control = h.control(requester);
            const queuedHeight = await participantQuery
                .getNextBlockHeight(forkId)
                .request();
            await holdQueueAtOwnFinalPoint(h, requester, forkId, queuedHeight);
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            const queuedHash = (await participantQuery
                .getBlockHashAt(forkId, queuedHeight)
                .request())!;
            // both co-signers' signatures beside the author's own
            await waitFor(
                async () =>
                    (
                        await control.query
                            .getQueuedRetention(queuedHash)
                            .request()
                    )?.confirmationSignatures === 2,
                h.event.protocolEventTimeoutMs()
            );
            await control.stub.stubDropNetworkConfirmations().request();
            try {
                await h.transition.advanceState({
                    count: 1,
                    waitForPeers: [0, 1, 2],
                    waitForFinalization: true
                });
                await control.stub.holdReceivedProofMerge().request();
                const applying = applyPayloads(h, requester, forkId, [
                    "served",
                    "served"
                ]);
                await waitFor(
                    async () =>
                        (await control.stub
                            .getReceivedProofMergeEntered()
                            .request()) === 1,
                    h.event.protocolEventTimeoutMs()
                );
                await control.stub.releaseBlockWorkHold().request();
                await waitFor(
                    async () =>
                        (await storedProofView(h, requester.index, forkId))
                            ?.finalized.height === queuedHeight,
                    h.event.protocolEventTimeoutMs()
                );
                await control.stub.releaseReceivedProofMerge().request();
                return { applied: await applying, queuedHeight };
            } finally {
                await control.stub.releaseReceivedProofMerge().request();
                await control.stub.restoreDropNetworkConfirmations().request();
            }
        }
    );
}

/**
 * Four participants and two blocks; the next writer leaves in a final block
 * (the change height) and the others author two more final blocks. Every
 * peer's snapshot post is held at its send, so the leaver's exit stays
 * unposted and the change stays above the genesis anchor. `release` lets the
 * held sends go; call it before the test ends.
 */
export async function stageHeldUnpostedLeave(h: MathPeerTestHarness) {
    await h.lifecycle.start(4, 2);
    const forkId = String(h.activeForkId!);
    for (const index of [0, 1, 2, 3])
        await h
            .control(h.getPeer(index))
            .stub.stubHoldSnapshotPostSend()
            .request();
    const release = async () => {
        for (const index of [0, 1, 2, 3])
            await h
                .control(h.getPeer(index))
                .stub.restoreSnapshotPostSend()
                .request();
    };
    const before = (await h
        .control(h.getPeer(0))
        .query.getLatestBlockHeight(forkId)
        .request())!;
    const leaverIndex = await h.transition.participantLeaveStateTransition();
    const remaining = [0, 1, 2, 3].filter((index) => index !== leaverIndex);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: remaining,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: remaining });
    return { forkId, changeHeight: before + 1, remaining, release };
}

/** Hold the canonical verifier before execution, preserving its real answer and chain state selection. */
export async function holdCanonicalProofWalk(
    h: MathPeerTestHarness,
    peer: Peer
) {
    await h.execOnHost(peer, (sm) => {
        const contract = sm.stateChannelManagerContract;
        const method = contract.getFunction("verifyMilestones");
        const original = method.staticCall;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        Reflect.set(contract, "proofReadEntered", false);
        Reflect.set(contract, "releaseProofRead", release);
        const held = async (...args: Parameters<typeof original>) => {
            Reflect.set(contract, "proofReadEntered", true);
            await gate;
            return original(...args);
        };
        const replacement = Object.defineProperties(
            (...args: Parameters<typeof method>) => method(...args),
            {
                ...Object.getOwnPropertyDescriptors(method),
                staticCall: { value: held, configurable: true }
            }
        );
        Object.defineProperty(contract, "verifyMilestones", {
            value: replacement,
            configurable: true
        });
        return true;
    });
    return {
        entered: () =>
            h.execOnHost(
                peer,
                (sm) =>
                    Reflect.get(
                        sm.stateChannelManagerContract,
                        "proofReadEntered"
                    ) === true
            ),
        release: () =>
            h.execOnHost(peer, (sm) => {
                const contract = sm.stateChannelManagerContract;
                Reflect.get(contract, "releaseProofRead")?.();
                Reflect.deleteProperty(contract, "verifyMilestones");
                Reflect.deleteProperty(contract, "proofReadEntered");
                Reflect.deleteProperty(contract, "releaseProofRead");
                return true;
            })
    };
}

/**
 * Participant peer 2 of {@link stageAnchoredHistory} (two final blocks
 * after the anchor, every timeout check suppressed) and peer 0's served
 * proof with a final point at peer 2's own final height that has consumed
 * a spectator's JOIN more ({@link servingSignedConflictAheadInboundAt}).
 * With that point as F the conflict kill holds against peer 2's own
 * history, not the other way: peer 2's history is the side chain.
 * With `belowOwnFinalPoint` the served final point is one below peer 2's
 * own: the proof ends below that final point, and with the served point
 * as F peer 2's later final point regresses its inbound (peer 2 holds the
 * JOIN).
 */
export async function stageOwnHistoryBehindServedInbound(
    h: MathPeerTestHarness,
    options: { belowOwnFinalPoint?: boolean } = {}
) {
    const staged = await stageAnchoredHistory(h, { blocksAfter: 2 });
    for (const index of [0, 1, 2]) await h.rpcStub.suppressTimeoutCheck(index);
    const requester = h.getPeer(2);
    const localFinalized = (await localFinalizedView(h, requester.index))!;
    const servedHeight = options.belowOwnFinalPoint
        ? localFinalized.height - 1
        : localFinalized.height;
    expect(servedHeight).to.be.greaterThan(staged.anchor.blockHeight);
    const served = await servingSignedConflictAheadInboundAt(
        h,
        staged.payload,
        staged.anchor,
        servedHeight
    );
    return { ...staged, requester, localFinalized, served };
}

/**
 * {@link stageOwnHistoryBehindServedInbound}, then the requester syncs from
 * a relay serving that proof, a spectator that signed neither history: the
 * request fails and blames nobody, nothing is installed, and the requester
 * disputes the fork at once; its dispute is committed on chain and it signs
 * no block on the fork while it disputes.
 */
export async function assertOwnHistoryBehindServedInboundDisputed(
    h: MathPeerTestHarness,
    options: { belowOwnFinalPoint?: boolean } = {}
): Promise<void> {
    const staged = await stageOwnHistoryBehindServedInbound(h, options);
    const { requester, forkId, latestHeight } = staged;
    const relay = h.getPeer((await h.join.addSpectatorWait()).index);
    await waitForMutualConnection(h, requester, relay);

    const sync = await syncFromServedPayload(
        h,
        requester,
        relay,
        encodePayload(staged.served.payload),
        forkId,
        latestHeight
    );

    expect(sync).to.deep.equal({
        synced: false,
        rejections: [],
        blacklisted: false,
        latestHeight
    });
    expect((await localFinalizedView(h, requester.index))!.hash).to.equal(
        staged.localFinalized.hash
    );
    await h.assert.dispute.committedWait({
        peersIndices: [requester.index],
        expectedCount: 1
    });
    expect(await readSigningOn(h, requester, forkId)).to.deep.equal({
        signsNextBlock: false,
        disputing: true
    });
    expect(
        await h.control(requester).query.isConnectedTo(relay.address).request()
    ).to.equal(true);
}

/** {@link stageOwnHistoryBehindServedInbound}, then peer 2 applies the served proof. */
export async function stageOwnHistoryKilledBySync(h: MathPeerTestHarness) {
    const staged = await stageOwnHistoryBehindServedInbound(h);
    const outcome = await applyPayloads(
        h,
        staged.requester,
        staged.forkId,
        [staged.served.payload],
        { readLocalFinality: true }
    );
    return { ...staged, outcome };
}

/**
 * Participant peer 2 of {@link stageAnchoredHistory} (two final blocks
 * after the anchor, every timeout check suppressed) and peer 0's served
 * proof ending one below peer 2's own final point: one milestone from the
 * anchor block whose last block is a copy of the stored block there,
 * re-signed one second later by every one of its signers and committing
 * the same snapshot. No final point conflicts in either direction, and the
 * copy is a second block, signed by every participant, at a height peer 2
 * holds. Returns the stored block (hash and signers) and the copy's hash.
 */
export async function stageDoubleSignedCopyBelowOwnFinalPoint(
    h: MathPeerTestHarness
) {
    const staged = await stageAnchoredHistory(h, { blocksAfter: 2 });
    for (const index of [0, 1, 2]) await h.rpcStub.suppressTimeoutCheck(index);
    const requester = h.getPeer(2);
    const localFinalized = (await localFinalizedView(h, requester.index))!;
    const height = localFinalized.height - 1;
    expect(height).to.be.greaterThan(staged.anchor.blockHeight);
    const { run, stored } = await servedRunTo(h, staged.anchor, height);
    const copy = await resignedCopy(
        h,
        Block.fromBlockConfirmation(stored.confirmation),
        { timestampOffset: 1n }
    );
    expect(copy.hash).to.not.equal(stored.hash);
    return {
        ...staged,
        requester,
        localFinalized,
        stored,
        copyHash: String(copy.hash),
        payload: servingProof(
            staged.payload,
            [
                [
                    ...run.map((served) => served.confirmation),
                    copy.blockConfirmationStruct
                ]
            ],
            [staged.anchor.toStruct()],
            await servedState(h, stored.snapshot)
        )
    };
}

/**
 * Alice of {@link stageSeatedJoinerHistory} after Bob's unposted exit and two
 * more final blocks: her stored proof keeps Bob's exit hop (no later block
 * carries his signature) below her own final point. A spectator relays her payload
 * with a threshold-final block at that hop's height committing another
 * snapshot ({@link servingSignedConflictAt}): the proof ends below Alice's
 * final point and conflicts with a lower final point of her history.
 */
export async function stageLowerHopConflictServedByRelay(
    h: MathPeerTestHarness
) {
    const history = await stageSeatedJoinerHistory(h);
    const forkId = String(history.forkId);
    const { remaining } = await leaveUnposted(h, history.bobIndex, [
        history.aliceIndex,
        history.bobIndex,
        history.charlieIndex
    ]);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: remaining,
        waitForFinalization: true
    });
    const requester = h.getPeer(history.aliceIndex);
    const localFinalized = (await localFinalizedView(h, requester.index))!;
    const finalPointHeights = await h.execOnHost(
        requester,
        async (sm, args) =>
            (
                await sm.stateProofModule.getOwnFinalHistory(args.forkId)
            ).conflictPoints.map((point) => point.blockHeight),
        { forkId }
    );
    const lowerHopHeight = finalPointHeights.find(
        (height) => height < localFinalized.height
    );
    expect(
        lowerHopHeight,
        "a final point of Alice's history below her own final point"
    ).to.not.equal(undefined);
    const relay = h.getPeer((await h.join.createSpectatorPeer()).index);
    const served = await servingSignedConflictAt(
        h,
        await servedPayload(h, requester, forkId),
        history.anchor,
        lowerHopHeight!
    );
    return {
        forkId,
        requester,
        relay,
        anchor: history.anchor,
        localFinalized,
        lowerHopHeight: lowerHopHeight!,
        served
    };
}

/**
 * `peer`'s signing on `forkId`, where it writes next: it is asked to write,
 * then whether its stored copy of the block above its latest block of the
 * fork carries its own signature (no stored copy: none), and whether it
 * holds an own dispute marker on the fork. The height comes from the blocks
 * it executed on the fork, so a write on a fork that replaced it is not read.
 */
export async function readSigningOn(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: string
) {
    const query = h.control(peer).query;
    expect(
        await query.getNextToWrite().request(),
        "premise: it writes next"
    ).to.equal(peer.address);
    const latestHeight = await query.getLatestBlockHeight(forkId).request();
    expect(latestHeight, "premise: it holds a block of the fork").to.not.equal(
        null
    );
    const nextHeight = latestHeight! + 1;
    // resolves once its block production has committed the block or declined
    await peer.p2pInstance.p2pContractInstance.add(1);
    const signers = await blockSignersAt(h, peer.index, forkId, nextHeight);
    return {
        signsNextBlock: signers.has(peer.address as Address),
        disputing: await query.didIDispute(forkId).request()
    };
}

/**
 * `peer`'s final history of a served `payload` it did not install
 * (`getReceivedFinalHistory` after its tier walk): per conflict point its
 * height and hash and whether `proveAt` proves exactly that snapshot, the
 * regression point heights, whether `proveAt(otherHeight)` proves anything,
 * and whether the read left the stored proof of the fork unchanged.
 */
export async function readReceivedFinalHistory(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: string,
    payload: SyncPayload,
    otherHeight: number
) {
    return await h.execOnHost(
        peer,
        async (sm, args, { Codec, Type }) => {
            const served = Codec.decode(args.encodedPayload, Type.SyncPayload);
            const am = sm.agreementManager;
            const evidence = {
                genesisStateSnapshotData:
                    served.latestForkGenesisSnapshot.snapshotData,
                milestoneSnapshots: served.milestoneSnapshots
            };
            const readStores = () =>
                Codec.encode(
                    sm.storage.storedProofs.get(args.forkId)!,
                    Type.StoredProof
                );
            const before = readStores();
            const walk = await sm.stateProofModule.verifyStateProof(
                args.forkId,
                served.stateProof,
                evidence
            );
            const history = await sm.stateProofModule.getReceivedFinalHistory(
                args.forkId,
                served.stateProof,
                evidence,
                walk
            );
            const points = [];
            for (const point of history.conflictPoints) {
                const proof = await history.proveAt(point.blockHeight);
                const last = proof?.milestoneSnapshots.at(-1);
                points.push({
                    height: Number(point.blockHeight),
                    hash: String(point.hash),
                    proved:
                        !!last &&
                        Codec.encode(last, Type.StateSnapshot) ===
                            Codec.encode(point.toStruct(), Type.StateSnapshot)
                });
            }
            return {
                points,
                regressionHeights: history.regressionPoints.map((point) =>
                    Number(point.blockHeight)
                ),
                otherProved: !!(await history.proveAt(args.otherHeight)),
                unchanged: readStores() === before
            };
        },
        {
            forkId,
            otherHeight,
            encodedPayload: Codec.encode(payload, Type.SyncPayload) as string
        }
    );
}

/**
 * {@link stageOwnFinalPointBehindMissedTopUp}, then peer 0's served payload
 * with a first milestone from block 0 through the observer's head and its
 * own milestones above that, every block from height 1 on replaced by a
 * copy: block 1 re-signed
 * one second later and every later block relinked onto the copy before it,
 * each re-signed by its own signers and committing the same snapshot and
 * inbound head. The observer's walk from its final point passes the blocks
 * up to it (same snapshots) and then fails on the missed top-up, as does
 * its local diamond; the chain's walk passes. No final point conflicts in
 * either direction. Each served block at a height the observer holds is a
 * second block there. Returns, per such height, the observer's stored block
 * (hash and signers) and the served copy's hash.
 */
export async function stageRelinkedHistoryOverMissedTopUp(
    h: MathPeerTestHarness
) {
    const staged = await stageOwnFinalPointBehindMissedTopUp(h);
    const { forkId, requester } = staged;
    const responder = h.getPeer(0);
    const head = (await h
        .control(responder)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    const copies = new Map<BlockHeight, Block>();
    let previousHash = (await servedBlock(h, forkId, 0)).hash;
    for (let height = 1; height <= head; height++) {
        const copy = await resignedCopy(
            h,
            Block.fromBlockConfirmation(
                (await servedBlock(h, forkId, height)).confirmation
            ),
            {
                previousBlockHash: previousHash,
                timestampOffset: height === 1 ? 1n : 0n
            }
        );
        copies.set(height, copy);
        previousHash = String(copy.hash);
    }
    const observerHead = (await h
        .control(requester)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    const served = await servedPayload(h, responder, forkId);
    // a first milestone from block 0 (the hop from the fork genesis) through
    // the observer's head, then the served milestones above it: their hop
    // over the top-up is what the observer's walks cannot check
    const runs: Block[][] = [
        [
            Block.fromBlockConfirmation(
                (await servedBlock(h, forkId, 0)).confirmation
            ),
            ...[...copies.entries()]
                .filter(([height]) => height <= observerHead)
                .map(([, copy]) => copy)
        ],
        ...served.stateProof.milestones
            .map(({ blockConfirmations }) =>
                blockConfirmations
                    .map((confirmation) =>
                        Block.fromBlockConfirmation(confirmation)
                    )
                    .filter((block) => block.height > observerHead)
                    .map((block) => copies.get(block.height)!)
            )
            .filter((run) => run.length > 0)
    ];
    const milestoneSnapshots: SnapshotStruct[] = [];
    for (const run of runs)
        milestoneSnapshots.push(
            (await servedBlock(h, forkId, run[0]!.height)).snapshot
        );
    const payload = servingProof(
        served,
        runs.map((run) => run.map((block) => block.blockConfirmationStruct)),
        milestoneSnapshots,
        served.latestFinalizedEncodedState
    );
    const query = h.control(requester).query;
    const heights: number[] = [];
    for (const height of copies.keys())
        if (
            height <= observerHead &&
            (await query.isBlockHeld(forkId, height).request())
        )
            heights.push(height);
    const held = await storedBlocks(h, requester, forkId, heights);
    return {
        ...staged,
        payload,
        conflicts: heights.map((height, i) => ({
            height,
            stored: held[i]!,
            servedHash: String(copies.get(height)!.hash)
        }))
    };
}

/** The last block `payload` serves: the end of its last milestone. */
export function lastServedBlock(payload: SyncPayload): Block {
    return Block.fromBlockConfirmation(
        payload.stateProof.milestones.at(-1)!.blockConfirmations.at(-1)!
    );
}

/**
 * The block hashes of a double-sign proof `peer` stores for its block at
 * `height` of `forkId` and the last block `payload` serves at that height.
 */
export async function storedAndServedBlockHashes(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: string,
    height: number,
    payload: SyncPayload
): Promise<string[]> {
    return [
        (await h
            .control(peer)
            .query.getBlockByHeight(forkId, height)
            .request())!.hash,
        String(lastServedBlock(payload).hash)
    ];
}
