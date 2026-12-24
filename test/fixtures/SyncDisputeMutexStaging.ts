// @spec-test-coverage-ignore: detached sync dry-run staging exercised by explicit SyncDisputeMutex declarations
import type { SyncResult } from "@/rpc/network/services/spectate/syncVerdict";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { Address, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { latestHeight, nextWriters } from "@test/fixtures/MilestoneSyncStaging";
import { waitFor } from "@test/utils/waitFor";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** Host state of a parked sync dry run, kept on the peer's ingest service. */
type SyncReplayHold = {
    /** replay calls with the spectating strategy so far */
    calls: number;
    /** calls parked at the gate */
    parked: number;
    release: () => void;
};

/**
 * Host state of a sync started detached, kept on the peer's spectate
 * service: its result or error, and its head on the synced fork when it
 * settled.
 */
type DetachedSyncOutcome = {
    result?: SyncResult;
    error?: string;
    latestHeight?: number | null;
};

/** A sync whose replay is parked between two of its blocks. */
export type ParkedSyncReplay = {
    /** Wait until the replay is parked after its held block. */
    waitUntilParked: () => Promise<void>;
    /** Let the parked replay go on; idempotent. */
    release: () => Promise<void>;
    /** The blocks the replay handed to the pipeline so far. */
    replayedBlocks: () => Promise<number>;
};

/**
 * Park `peer`'s sync dry run right after its `blockIndex`-th replayed block
 * (1-based) returned from the pipeline, before the dry run judges that
 * block: a later block enters the pipeline only once the dry run went on. It
 * calls the struct ingest once per tail block with the spectating strategy
 * and holds no lock at the park. Dispute replay uses another strategy and is
 * not counted. A record-and-park patch on the peer's own ingest instance; it
 * dies with the peer.
 */
export async function parkSyncReplayAfter(
    h: MathPeerTestHarness,
    peer: Peer,
    blockIndex: number
): Promise<ParkedSyncReplay> {
    await h.execOnHost(
        peer,
        (sm, args) => {
            const ingest =
                sm.blockIngestService as typeof sm.blockIngestService & {
                    syncReplayHold?: SyncReplayHold;
                };
            const replay = ingest.onBlockConfirmationStruct.bind(ingest);
            let release = () => {};
            const gate = new Promise<void>((resolve) => {
                release = () => resolve();
            });
            const hold: SyncReplayHold = { calls: 0, parked: 0, release };
            ingest.syncReplayHold = hold;
            ingest.onBlockConfirmationStruct = async (
                blockConfirmation,
                options
            ) => {
                if (
                    options?.validationStrategy !==
                    sm.spectatingValidationStrategy
                )
                    return replay(blockConfirmation, options);
                const isHeld = ++hold.calls === args.blockIndex;
                const result = await replay(blockConfirmation, options);
                if (isHeld) {
                    hold.parked += 1;
                    await gate;
                }
                return result;
            };
            return true;
        },
        { blockIndex }
    );
    const readHold = () =>
        h.execOnHost(peer, (sm) => {
            const hold = (
                sm.blockIngestService as typeof sm.blockIngestService & {
                    syncReplayHold?: SyncReplayHold;
                }
            ).syncReplayHold;
            return { parked: hold?.parked ?? 0, calls: hold?.calls ?? 0 };
        });
    return {
        waitUntilParked: () =>
            waitFor(
                async () => (await readHold()).parked === 1,
                h.event.protocolEventTimeoutMs()
            ),
        release: async () => {
            await h.execOnHost(peer, (sm) => {
                (
                    sm.blockIngestService as typeof sm.blockIngestService & {
                        syncReplayHold?: SyncReplayHold;
                    }
                ).syncReplayHold?.release();
                return true;
            });
        },
        replayedBlocks: async () => (await readHold()).calls
    };
}

/**
 * Start a real sync of `requester` toward `responder`, pinned to `forkId`
 * at `blockHeight`, detached on its host: the sync may stay parked longer
 * than one control request lasts. Its rejections are recorded. Read the
 * outcome with {@link detachedSyncOutcome}.
 */
export async function startDetachedSync(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    forkId: ForkId,
    blockHeight: number
): Promise<void> {
    await h.control(requester).stub.recordSyncRejections().request();
    await h.execOnHost(
        requester,
        (sm, args) => {
            const spectate = sm.p2pManager.localRpc
                .spectateService as typeof sm.p2pManager.localRpc.spectateService & {
                detachedSyncOutcome?: DetachedSyncOutcome;
            };
            const outcome: DetachedSyncOutcome = {};
            spectate.detachedSyncOutcome = outcome;
            const settle = () => {
                outcome.latestHeight =
                    sm.stateProof.getTip(args.forkId)?.block.height ?? null;
            };
            void spectate
                .requestSync(
                    args.responder,
                    sm.channelId,
                    args.forkId,
                    args.blockHeight
                )
                .then(
                    (result) => {
                        settle();
                        outcome.result = result;
                    },
                    (error: unknown) => {
                        settle();
                        outcome.error = String(error);
                    }
                );
            return true;
        },
        { responder: responder.address as Address, forkId, blockHeight }
    );
}

/**
 * The outcome of the sync {@link startDetachedSync} started, once it
 * settled: its verdict, the recorded rejections, whether the requester
 * blacklisted the responder, and its head on the synced fork when it
 * settled.
 */
export async function detachedSyncOutcome(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer
) {
    const read = () =>
        h.execOnHost(requester, (sm) => {
            const outcome = (
                sm.p2pManager.localRpc
                    .spectateService as typeof sm.p2pManager.localRpc.spectateService & {
                    detachedSyncOutcome?: DetachedSyncOutcome;
                }
            ).detachedSyncOutcome;
            return {
                result: outcome?.result ?? null,
                error: outcome?.error ?? null,
                latestHeight: outcome?.latestHeight ?? null
            };
        });
    await waitFor(async () => {
        const outcome = await read();
        return outcome.result !== null || outcome.error !== null;
    }, h.event.protocolEventTimeoutMs());
    const control = h.control(requester);
    const { result, error, latestHeight } = await read();
    return {
        verdict: result?.verdict ?? null,
        error,
        rejections: await control.stub
            .restoreRecordedSyncRejections()
            .request(),
        blacklisted: await control.query
            .isBlacklisted(responder.address)
            .request(),
        latestHeight
    };
}

/**
 * `peer`'s latest canonical height on `forkId`, read under its validation
 * mutex as block work reads it: answered while a sync is parked, so the sync
 * holds no lock.
 */
export async function latestHeightAsBlockWork(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<number | null> {
    return await h.execOnHost(
        peer,
        (sm, args) =>
            sm.withMutex(
                () => sm.stateProof.getTip(args.forkId)?.block.height ?? null,
                { taskName: "test height probe" }
            ),
        { forkId }
    );
}

/**
 * Three participants and three final blocks. One participant that does not
 * write next (the requester) stops taking network blocks, calldata and live
 * snapshot events; the others then author one block it never signs, an
 * unfinalized tail of one block above its head. No participant runs its
 * timeout check. The responder is the author of that block.
 */
export async function stageParticipantBehindUnfinalizedTail(
    h: MathPeerTestHarness
) {
    await h.lifecycle.start(3, 0);
    await h.transition.advanceState({ count: 3, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const [writer] = await nextWriters(h, 0, 1);
    const [requesterIndex, otherIndex] = [0, 1, 2].filter(
        (index) => index !== writer
    );
    const requester = h.getPeer(requesterIndex);
    for (const index of [0, 1, 2]) await h.rpcStub.suppressTimeoutCheck(index);
    await h.rpcStub.dropNetworkConfirmations(requester.index);
    await h.byzantine.stubCalldataHandler(requester.index);
    await h.rpcStub.holdReductionRace(requester.index);
    const head = await latestHeight(h, requester, forkId);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [writer, otherIndex],
        waitForFinalization: false
    });
    return { forkId, requester, responder: h.getPeer(writer), head };
}

/**
 * Deliver `responder`'s block at `height` to `receiver` as a live network
 * block from `responder`, and wait until
 * `receiver` executed it.
 */
export async function deliverLiveBlock(
    h: MathPeerTestHarness,
    receiver: Peer,
    responder: Peer,
    forkId: ForkId,
    height: number
): Promise<void> {
    const bundle = await h
        .control(responder)
        .query.getBlockByHeight(forkId, height)
        .request();
    if (!bundle)
        throw new Error(`Peer ${responder.index} holds no block at ${height}`);
    await h.transition.ingestBlockConfirmationWait({
        peerIndex: receiver.index,
        blockConfirmation: Codec.decode(
            bundle.encodedBlockConfirmation,
            Type.BlockConfirmation
        ),
        ingestOptions: {
            origin: BlockOrigin.NETWORK,
            senderAddress: responder.address
        },
        keepConnection: true,
        waitForProcessed: true
    });
}

/**
 * `peer`'s application sends a transaction (`LocalP2pSigner.sendTransaction`)
 * and the stamp it reads is returned, as block production receives it. A
 * peer that is not the next writer has the block refused after the stamp
 * ("NOT MY TURN"); the refusal is not what is read.
 */
export async function stampOfSentTransaction(
    h: MathPeerTestHarness,
    peer: Peer
) {
    const stub = h.control(peer).stub;
    await stub.recordPlayedTransactions().request();
    try {
        await peer.contractInstance.add(1).catch(() => undefined);
        return await stub.getPlayedTransactions().request();
    } finally {
        await stub.restorePlayedTransactionRecording().request();
    }
}
