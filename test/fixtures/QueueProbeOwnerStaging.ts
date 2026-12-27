// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import { Block } from "@/models";
import type { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { finalPointHeight } from "@test/fixtures/MilestoneSyncStaging";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** Bytes that do not decode as a sync payload. */
const UNDECODABLE_PAYLOAD = "0x1234";

/** The sources' answers to the expiry probe of one queued block. */
export type ProbedSourcePair =
    /** both participants prove the block */
    | "bothProve"
    /** participant 0 proves it; participant 1 answers, after that, with bytes that are no sync payload */
    | "oneRejected";

/** What a SYNCED spectator did with an expired queued block that two participants sent it. */
export type ProbeExecutionRecord = {
    // the block above the spectator's next height waited in its queue
    isQueued: boolean;
    // the queued block's height, and the spectator's final point height once
    // the probes' verdicts settled
    blockHeight: number;
    finalHeight: number;
    // the verdicts of the spectator's settled syncs toward the sources, in settle order
    syncVerdicts: SyncVerdict[];
    // the entry executions the probes scheduled
    scheduledExecutions: number;
    // after the executions ran: the stored merges, broadcasts and processed
    // notifications of the block (bothProve only)
    storedMerges: number;
    broadcasts: number;
    processedNotifications: number;
    isProvingSourceBlacklisted: boolean;
    isFailingSourceBlacklisted: boolean;
    isAborted: boolean;
};

/**
 * Two participants and a SYNCED spectator blind to gossip (the requester).
 * The participants author two blocks the requester never sees; both send
 * the requester the second one, which queues above its next height. Its
 * queue timeout probes both sources. The entry executions the probes
 * schedule are held and counted, then run (bothProve) while the requester
 * records its stored merges and emissions. The requester's runtime
 * disposal is held, so its control stays reachable after an abort.
 */
export async function probeTwoQueuedSources(
    h: MathPeerTestHarness,
    pair: ProbedSourcePair
): Promise<ProbeExecutionRecord> {
    return await withQueuedMissedBlock(
        h,
        [0, 1],
        async ({ requester, forkId, block, isQueued, runQueueTimeout }) => {
            const control = h.control(requester);
            const provingSource = h.getPeer(0);
            const failingSource = h.getPeer(1);
            const failingStub = h.control(failingSource).stub;
            const releaseFailingAnswer =
                pair === "oneRejected"
                    ? await (async () => {
                          await failingStub
                              .stubSpectatePayload(UNDECODABLE_PAYLOAD)
                              .request();
                          return await h.rpcStub.holdSpectateResponses(
                              failingSource.index
                          );
                      })()
                    : undefined;
            const executions = await h.rpcStub.holdScheduledTasks(
                requester.index,
                `BlockQueueManager.executeQueuedEntry - fork ${forkId} - block ${block.height}`
            );
            const settles = async () =>
                await h.rpcStub.spectateSyncSettles(requester.index);
            const isBlacklisted = async (peer: Peer) =>
                await control.query.isBlacklisted(peer.address).request();
            try {
                await runQueueTimeout();
                if (releaseFailingAnswer) {
                    // the failing answer goes out once the proving sync settled
                    await waitFor(
                        async () => (await settles()).length === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    await releaseFailingAnswer();
                }
                await waitFor(
                    async () => (await settles()).length === 2,
                    h.event.protocolEventTimeoutMs()
                );
                // the probes' verdicts and their scheduling are detached work
                await MathTestSession.settleDetached();
                const finalHeight = await finalPointHeight(
                    h,
                    requester,
                    forkId
                );
                const scheduledExecutions = await executions.heldCount();
                let storedMerges = 0;
                let broadcasts = 0;
                let processedNotifications = 0;
                if (pair === "bothProve") {
                    await control.stub.recordStoredMerges().request();
                    await control.stub.recordSyncEmissions().request();
                    try {
                        await executions.release(true);
                        const merged = async () =>
                            (
                                await control.stub
                                    .getStoredMergeRecords()
                                    .request()
                            ).filter(
                                (record) => record.blockHash === block.hash
                            ).length;
                        await waitFor(
                            async () => (await merged()) >= scheduledExecutions,
                            h.event.protocolEventTimeoutMs()
                        );
                        await MathTestSession.settleDetached();
                        storedMerges = await merged();
                        const emissions = await control.stub
                            .getSyncEmissionRecords()
                            .request();
                        broadcasts = emissions.broadcasts.filter(
                            (broadcast) => broadcast.hash === block.hash
                        ).length;
                        processedNotifications =
                            emissions.processedBlocks.filter(
                                (hash) => hash === block.hash
                            ).length;
                    } finally {
                        await control.stub
                            .restoreSyncEmissionRecording()
                            .request();
                        await control.stub
                            .restoreStoredMergeRecording()
                            .request();
                    }
                }
                return {
                    isQueued,
                    blockHeight: block.height,
                    finalHeight,
                    syncVerdicts: (await settles()).map(
                        (settle) => settle.result.verdict
                    ),
                    scheduledExecutions,
                    storedMerges,
                    broadcasts,
                    processedNotifications,
                    isProvingSourceBlacklisted:
                        await isBlacklisted(provingSource),
                    isFailingSourceBlacklisted:
                        await isBlacklisted(failingSource),
                    isAborted: requester.eventSpies.onAbort?.called ?? false
                };
            } finally {
                await executions.release(false);
                if (releaseFailingAnswer) {
                    await releaseFailingAnswer();
                    await failingStub.restoreSpectateStaleProof().request();
                }
            }
        }
    );
}

/** What a SYNCED spectator did with two expired blocks whose only source went silent in the first one's round. */
export type SilentSourceRecord = {
    targets: string[];
    addedStrikes: number;
    areQueued: boolean[];
    isSourceBlacklisted: boolean;
};

/**
 * As `probeOverlappingExpiries` ("covered"), but participant 1's held
 * answer ends as a failed request.
 */
export async function probeSilentSource(
    h: MathPeerTestHarness
): Promise<SilentSourceRecord> {
    return await withQueuedMissedBlock(
        h,
        [1],
        async ({ requester, block, runNextQueueTimeout, queueLaterBlock }) => {
            const { query } = h.control(requester);
            const source = h.getPeer(1);
            const strikes = async () =>
                await query.getStrikes(source.address).request();
            const areQueued = async () => [
                await query.isBlockQueued(block.hash).request(),
                await query.isBlockQueued(later.hash).request()
            ];
            const later = await queueLaterBlock(1, [1]);
            const releaseAnswer = await h.rpcStub.holdSpectateResponses(
                source.index,
                true
            );
            try {
                const strikesBefore = await strikes();
                await runNextQueueTimeout();
                await runNextQueueTimeout();
                await waitFor(
                    async () =>
                        (await h
                            .control(source)
                            .stub.getHeldSpectateResponseCount()
                            .request()) >= 1
                );
                await releaseAnswer();
                await waitFor(
                    async () => !(await areQueued()).includes(true),
                    h.event.protocolEventTimeoutMs()
                );
                await MathTestSession.settleDetached();
                return {
                    targets: await h.rpcStub.spectateSyncTargetsWait(
                        requester.index,
                        1
                    ),
                    addedStrikes: (await strikes()) - strikesBefore,
                    areQueued: await areQueued(),
                    isSourceBlacklisted: await query
                        .isBlacklisted(source.address)
                        .request()
                };
            } finally {
                await releaseAnswer();
            }
        }
    );
}

/** What a SYNCED spectator did with a block that waited for a round of syncs during a whole freeze. */
export type FreezeDuringProbeRecord = {
    // the sources asked once the round ended
    targets: string[];
    // the waiting block stays queued, with a new timeout armed
    isQueued: boolean;
    armedTimeouts: number;
};

/**
 * As `probeOverlappingExpiries` ("beyond"), but the requester's queue of the
 * fork is paused and resumed while the first round's answer is held.
 */
export async function freezeDuringProbe(
    h: MathPeerTestHarness
): Promise<FreezeDuringProbeRecord> {
    return await withQueuedMissedBlock(
        h,
        [1],
        async ({
            requester,
            forkId,
            block,
            runNextQueueTimeout,
            heldTimeouts,
            queueLaterBlock
        }) => {
            const { query } = h.control(requester);
            const releaseAnswer = await h.rpcStub.holdSpectateResponses(1);
            try {
                await runNextQueueTimeout();
                await waitFor(
                    async () =>
                        (await h
                            .control(h.getPeer(1))
                            .stub.getHeldSpectateResponseCount()
                            .request()) === 1
                );
                const later = await queueLaterBlock(2, [0]);
                await runNextQueueTimeout();
                const armedBefore = await heldTimeouts();
                await h.execOnHost(
                    requester,
                    (sm, args) => {
                        sm.blockQueueManager["pause"](args.forkId);
                        sm.blockQueueManager["resume"](args.forkId);
                        return true;
                    },
                    { forkId }
                );
                await releaseAnswer();
                await waitFor(
                    async () =>
                        (await query.getNextBlockHeight(forkId).request()) >
                        block.height,
                    h.event.protocolEventTimeoutMs()
                );
                await MathTestSession.settleDetached();
                return {
                    targets: await h.rpcStub.spectateSyncTargetsWait(
                        requester.index,
                        1
                    ),
                    isQueued: await query.isBlockQueued(later.hash).request(),
                    armedTimeouts: (await heldTimeouts()) - armedBefore
                };
            } finally {
                await releaseAnswer();
            }
        }
    );
}

/** What a SYNCED spectator's expiry probe did when applying the source's answer threw on its own side. */
export type ThrowingProbeRecord = {
    isQueued: boolean;
    // applications of the source's answer that threw
    thrownApplications: number;
    scheduledExecutions: number;
    isSourceBlacklisted: boolean;
};

/**
 * Two participants and a SYNCED spectator blind to gossip (the requester).
 * Participant 1 sends the requester a block above its next height (queued).
 * The requester's application of a sync answer throws (an internal
 * failure, not a verdict on the source). The block's queue timeout probes
 * participant 1; the caller settles the detached work, which must carry the
 * thrown error.
 */
export async function probeWithThrowingSync(
    h: MathPeerTestHarness,
    settle: () => Promise<void>
): Promise<ThrowingProbeRecord> {
    return await withQueuedMissedBlock(
        h,
        [1],
        async ({ requester, forkId, block, isQueued, runQueueTimeout }) => {
            const control = h.control(requester);
            const source = h.getPeer(1);
            const executions = await h.rpcStub.holdScheduledTasks(
                requester.index,
                `BlockQueueManager.executeQueuedEntry - fork ${forkId} - block ${block.height}`
            );
            await control.stub.stubThrowSyncApplication().request();
            try {
                await runQueueTimeout();
                await waitFor(
                    async () =>
                        (
                            await control.stub
                                .getSyncApplicationObservation()
                                .request()
                        ).thrown > 0,
                    h.event.protocolEventTimeoutMs()
                );
                await settle();
                return {
                    isQueued,
                    thrownApplications: (
                        await control.stub
                            .getSyncApplicationObservation()
                            .request()
                    ).thrown,
                    scheduledExecutions: await executions.heldCount(),
                    isSourceBlacklisted: await control.query
                        .isBlacklisted(source.address)
                        .request()
                };
            } finally {
                await control.stub.restoreSyncApplicationStub().request();
                await executions.release(false);
            }
        }
    );
}

type QueuedMissedBlock = {
    requester: Peer;
    forkId: ForkId;
    block: { hash: string; height: number };
    isQueued: boolean;
    // runs every held queue timeout
    runQueueTimeout: () => Promise<void>;
    // runs the oldest held queue timeout; the later ones stay held
    runNextQueueTimeout: () => Promise<void>;
    // how many queue timeouts are held
    heldTimeouts: () => Promise<number>;
    // the participants author `count` more blocks; `sourceIndices` send the
    // requester the last one, which queues under a held timeout
    queueLaterBlock: (
        count: number,
        sourceIndices: number[]
    ) => Promise<{ hash: string; height: number }>;
};

/** What a SYNCED spectator did with two queued blocks that expired around one round of syncs. */
export type OverlappingProbesRecord = {
    // the sources asked while the first round's answer was held
    targetsDuringRound: string[];
    // the second expired block waited in the queue meanwhile
    isSecondWaiting: boolean;
    // the sources asked in all, in order, and the verdicts in settle order
    targets: string[];
    syncVerdicts: SyncVerdict[];
    // the next height passed the second block, and neither block is queued
    isCaughtUp: boolean;
    areSourcesBlacklisted: boolean[];
};

/**
 * Two participants and a SYNCED spectator blind to gossip (the requester).
 * Participant 1 sent it a block above its next height; that block's expiry
 * asks participant 1, whose answer is built and then held. A second, later
 * block expires during the hold, then the answer goes out.
 * - "covered": participant 1 sent the second block before the round, so its
 *   answer brings both.
 * - "beyond": the second block was authored after the answer was built and
 *   participant 0 sent it, so the answer leaves it above the next height.
 */
export async function probeOverlappingExpiries(
    h: MathPeerTestHarness,
    second: "covered" | "beyond"
): Promise<OverlappingProbesRecord> {
    return await withQueuedMissedBlock(
        h,
        [1],
        async ({
            requester,
            forkId,
            block,
            runNextQueueTimeout,
            queueLaterBlock
        }) => {
            const control = h.control(requester);
            const settles = async () =>
                await h.rpcStub.spectateSyncSettles(requester.index);
            const targets = async (count: number) =>
                await h.rpcStub.spectateSyncTargetsWait(requester.index, count);
            const releaseAnswer = await h.rpcStub.holdSpectateResponses(1);
            const answersBuilt = async () =>
                await h
                    .control(h.getPeer(1))
                    .stub.getHeldSpectateResponseCount()
                    .request();
            const isQueued = async (hash: string) =>
                await control.query.isBlockQueued(hash).request();
            try {
                let later: { hash: string; height: number };
                if (second === "covered") {
                    later = await queueLaterBlock(1, [1]);
                    await runNextQueueTimeout();
                } else {
                    await runNextQueueTimeout();
                    await waitFor(async () => (await answersBuilt()) === 1);
                    later = await queueLaterBlock(2, [0]);
                }
                await runNextQueueTimeout();
                // the held round is detached work, so nothing settles it here
                await waitFor(async () => (await answersBuilt()) >= 1);
                const targetsDuringRound = [...(await targets(1))];
                const isSecondWaiting = await isQueued(later.hash);
                await releaseAnswer();
                const isCaughtUp = async () =>
                    (await control.query.getNextBlockHeight(forkId).request()) >
                        later.height &&
                    !(await isQueued(block.hash)) &&
                    !(await isQueued(later.hash));
                await waitFor(isCaughtUp, h.event.protocolEventTimeoutMs());
                await MathTestSession.settleDetached();
                return {
                    targetsDuringRound,
                    isSecondWaiting,
                    targets: [...(await targets(1))],
                    syncVerdicts: (await settles()).map(
                        (settle) => settle.result.verdict
                    ),
                    isCaughtUp: await isCaughtUp(),
                    areSourcesBlacklisted: await Promise.all(
                        [0, 1].map((index) =>
                            control.query
                                .isBlacklisted(h.getPeer(index).address)
                                .request()
                        )
                    )
                };
            } finally {
                await releaseAnswer();
            }
        }
    );
}

/**
 * Two participants and a SYNCED spectator blind to gossip (the requester).
 * The participants author two blocks the requester never sees, keeping only
 * each author's signature on them (`stubKeepOnlyAuthorSignatures`): the
 * second block is final nowhere, so the proofs the participants serve leave
 * it above the requester's final point, still to be processed. Each peer of
 * `sourceIndices` then sends the requester the second one, which queues
 * above its next height under a held queue timeout. No participant times
 * out while the idle channel waits on the probe. The requester's syncs are
 * recorded and its runtime disposal is held.
 */
async function withQueuedMissedBlock<T>(
    h: MathPeerTestHarness,
    sourceIndices: number[],
    run: (staged: QueuedMissedBlock) => Promise<T>
): Promise<T> {
    await h.lifecycle.start(2, 0);
    const forkId = h.activeForkId!;
    const requester = h.getPeer(
        (
            await h.join.addSpectatorAuthoring({
                authoringPeerIndices: [0, 1],
                minimumBlocks: 0,
                maximumBlocks: 20
            })
        ).peer.index
    );
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const control = h.control(requester);
    const restoreDrop = await h.rpcStub.dropNetworkConfirmations(
        requester.index
    );
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        requester.index
    );
    const queueTimeouts = await h.rpcStub.holdScheduledTasks(
        requester.index,
        "BlockQueueManager.queueTimeout -"
    );
    const restoreTimeoutChecks = [
        await h.rpcStub.suppressTimeoutCheck(0),
        await h.rpcStub.suppressTimeoutCheck(1)
    ];
    const restoreSyncRecorder = await h.rpcStub.recordSpectateSync(
        requester.index,
        { forward: true }
    );
    const authorStubs = [h.getPeer(0), h.getPeer(1)].map(
        (peer) => h.control(peer).stub
    );
    try {
        const firstMissedHeight = await control.query
            .getNextBlockHeight(forkId)
            .request();
        for (const stub of authorStubs)
            await stub
                .stubKeepOnlyAuthorSignatures(forkId, firstMissedHeight)
                .request();
        const queueLaterBlock = async (count: number, indices: number[]) => {
            await h.transition.advanceState({
                count,
                waitForPeers: [0, 1],
                waitForFinalization: false
            });
            const missed = await h
                .control(h.getPeer(1))
                .query.getLatestBlockBundle(forkId)
                .request();
            if (!missed) throw new Error("the source holds no block");
            const blockConfirmation = Codec.decode(
                missed.encodedBlockConfirmation,
                Type.BlockConfirmation
            );
            for (const index of indices)
                await h.transition.ingestBlockConfirmationWait({
                    peerIndex: requester.index,
                    blockConfirmation,
                    ingestOptions: {
                        origin: BlockOrigin.NETWORK,
                        senderAddress: h.getPeer(index).address
                    },
                    keepConnection: true,
                    waitForProcessed: false
                });
            const { hash, height } =
                Block.fromBlockConfirmation(blockConfirmation);
            return { hash: String(hash), height };
        };
        // two blocks: the second is above the requester's next height
        const block = await queueLaterBlock(2, sourceIndices);
        return await run({
            requester,
            forkId,
            block,
            queueLaterBlock,
            isQueued: await control.query.isBlockQueued(block.hash).request(),
            runQueueTimeout: async () => {
                await queueTimeouts.runHeld();
            },
            runNextQueueTimeout: async () => {
                const { ran, errors } = await queueTimeouts.runNext();
                expect(errors).to.deep.equal([]);
                expect(ran, "premise - a queue timeout was armed").to.equal(1);
            },
            heldTimeouts: queueTimeouts.heldCount
        });
    } finally {
        for (const stub of authorStubs)
            await stub.restoreKeepOnlyAuthorSignatures().request();
        await queueTimeouts.release(false);
        await restoreSyncRecorder();
        for (const restore of restoreTimeoutChecks) await restore();
        await restoreDrop();
        await releaseDisposal();
    }
}
