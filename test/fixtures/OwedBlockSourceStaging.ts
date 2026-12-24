// @spec-test-coverage-ignore: shared staging for the mapped owed-block source cases
import { Block } from "@/models";
import type { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import { Codec, Type } from "@/utils";
import { config } from "@/utils/config";
import { exitOnLeaveTurn } from "@test/fixtures/BotConnectionFixesStaging";
import {
    encodeSyncPayloadClaimingMessages,
    encodeSyncPayloadReusingBytes
} from "@test/fixtures/CodecFixtures";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    finalPointHeight,
    stagePromotedChannel
} from "@test/fixtures/MilestoneSyncStaging";
import { fetchServedSyncPayload } from "@test/fixtures/PinnedSyncStaging";
import { withExcessMilestoneSnapshot } from "@test/fixtures/SyncAdmissionStaging";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** Who asks the block's source to prove the block it sent. */
export type OwedBlockRequester = "spectator" | "participant";

/**
 * The source of a block:
 * - `outsiderValidProof`: a SYNCED spectator (absent from the on-chain set)
 *   sends a real channel block the requester (a spectator blind to gossip)
 *   missed; asked for the block's height at intake, it serves its own
 *   valid proof, which carries the block and leaves it absent at the block.
 * - `outsiderHeldBlock`: the same outsider sends its latest block, which
 *   the requester holds: it owes no proof.
 * - `outsiderInvalidProof`: the same outsider sends a block the requester
 *   missed and answers that sync with bytes that are no sync payload.
 * - `outsiderUnknownBlock`: the same outsider sends a block it authored
 *   at the requester's tip height, a hash nobody holds; asked for that
 *   height, it serves its own valid proof, whose lineage holds another
 *   block there: the target is met, and the block, still to be processed,
 *   leaves the outsider no participant at it.
 * - `outsiderExcessSnapshots`: as `outsiderUnknownBlock`, but the outsider
 *   answers with one milestone snapshot more than its proof has milestones.
 * - `outsiderOversizedAnswer`: as `outsiderUnknownBlock`, but the outsider
 *   answers with one byte more than a sync answer may have, no sync payload:
 *   decoded first, it would be rejected as undecodable.
 * - `outsiderReusedBytes`: as `outsiderUnknownBlock`, but the outsider's
 *   answer, within the size limit, names one message block's bytes 2,000
 *   times, and that block names one message's bytes 2,000 times: 128 KB that
 *   describe 4 million messages.
 * - `outsiderClaimedMessages`: as `outsiderReusedBytes`, but the answer names
 *   one message block's bytes 1,000 times, and that block claims 8,000
 *   messages whose first offset cannot be used.
 * - `outsiderStaleProof`: the same outsider captures its proof of its
 *   final point, two more blocks follow that the requester misses, and it
 *   sends its latest block;
 *   asked for that height, it serves the captured proof, which ends below
 *   it.
 * - `memberInvalidProof`: participant 1 sends a block above the
 *   requester's next height, which is queued; the block's queue timeout
 *   asks participant 1 for its height, which it answers with bytes that are
 *   no sync payload.
 */
export type OwedBlockSource =
    | "outsiderValidProof"
    | "outsiderHeldBlock"
    | "outsiderUnknownBlock"
    | "outsiderExcessSnapshots"
    | "outsiderOversizedAnswer"
    | "outsiderReusedBytes"
    | "outsiderClaimedMessages"
    | "outsiderStaleProof"
    | "outsiderInvalidProof"
    | "memberInvalidProof";

/** What the requester did about the source. */
export type OwedBlockVerdict = {
    // the verdicts of the requester's settled syncs toward the source
    syncVerdicts: SyncVerdict[];
    isBlacklisted: boolean;
    strikes: number;
    isAborted: boolean;
    // the requester's status after the verdict
    status: Status;
    // whether the requester holds the announced block before the intake
    wasAnnouncedBlockHeld: boolean;
    // whether the requester holds the announced block after the verdict
    isAnnouncedBlockHeld: boolean;
    // the announced block's height and the requester's final point after the verdict
    announcedBlockHeight: number;
    requesterFinalHeight: number;
    // the reasons the requester rejected a sync for, in order
    rejections: string[];
    // the owed-block syncs the intake ran and the sync requests it sent
    completedSyncs: number;
    syncRequests: number;
};

/** Bytes that do not decode as a sync payload. */
const UNDECODABLE_PAYLOAD = "0x1234";

/**
 * Two participants and a SYNCED outsider spectator; the requester is a
 * further SYNCED spectator or participant 0. The source (see
 * {@link OwedBlockSource}) sends the requester a block. A requester that
 * misses the block is blind to gossip, and the outsider's copy reaches its
 * intake as a network copy from the outsider. The requester's syncs and
 * sync rejections are recorded and its runtime disposal is held, so its
 * control stays reachable after an abort. Returns the requester's verdict
 * once the judging intake (or, for a probe, the blacklist and the probe's
 * detached work) has ended.
 */
export async function owedBlockVerdict(
    h: MathPeerTestHarness,
    requesterKind: OwedBlockRequester,
    sourceKind: OwedBlockSource
): Promise<OwedBlockVerdict> {
    // the outsider sends a real block the requester missed
    const isMissedBlock =
        sourceKind === "outsiderValidProof" ||
        sourceKind === "outsiderInvalidProof" ||
        sourceKind === "outsiderStaleProof";
    // a participant signs every block: it cannot miss one
    if (isMissedBlock && requesterKind === "participant")
        throw new Error(`${sourceKind} needs a spectator requester`);
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const requester =
        requesterKind === "spectator"
            ? h.getPeer(
                  (
                      await h.join.addSpectatorAuthoring({
                          authoringPeerIndices: [0, 1],
                          minimumBlocks: 0,
                          maximumBlocks: 20
                      })
                  ).peer.index
              )
            : h.getPeer(0);
    const outsider = h.getPeer(
        (
            await h.join.addSpectatorAuthoring({
                authoringPeerIndices: [0, 1],
                minimumBlocks: 1,
                maximumBlocks: 20
            })
        ).peer.index
    );
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const source: Peer =
        sourceKind === "memberInvalidProof" ? h.getPeer(1) : outsider;
    await h.connectionBarrier.waitFor(
        async () =>
            await h
                .control(source)
                .query.isConnectedTo(requester.address)
                .request(),
        {
            timeoutMs: h.event.protocolEventTimeoutMs(),
            timeoutMessage: "the source never connected to the requester"
        }
    );
    expect(
        await h.control(requester).query.getStatus().request(),
        "premise - the requester's status"
    ).to.equal(
        requesterKind === "spectator" ? Status.SYNCED : Status.PARTICIPATING
    );

    const forkId = h.activeForkId!;
    const requesterControl = h.control(requester);
    const sourceStub = h.control(source).stub;
    const restoreSyncRecorder = await h.rpcStub.recordSpectateSync(
        requester.index,
        { forward: true }
    );
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        requester.index
    );
    const queueTimeouts =
        sourceKind === "memberInvalidProof"
            ? await h.rpcStub.holdScheduledTasks(
                  requester.index,
                  "BlockQueueManager.queueTimeout -"
              )
            : undefined;
    // blind to gossip: the requester misses the block the outsider sends
    const restoreDrop = isMissedBlock
        ? await h.rpcStub.dropNetworkConfirmations(requester.index)
        : undefined;
    await requesterControl.stub.recordSyncRejections().request();
    const isBlacklisted = async () =>
        await requesterControl.query.isBlacklisted(source.address).request();
    const isInvalidProof =
        sourceKind === "outsiderInvalidProof" ||
        sourceKind === "memberInvalidProof";
    const isStubbedProof =
        isInvalidProof ||
        sourceKind === "outsiderStaleProof" ||
        sourceKind === "outsiderExcessSnapshots" ||
        sourceKind === "outsiderOversizedAnswer" ||
        sourceKind === "outsiderReusedBytes" ||
        sourceKind === "outsiderClaimedMessages";
    try {
        if (!queueTimeouts)
            await requesterControl.stub
                .observeAdmission({ source: source.address })
                .request();
        if (isInvalidProof)
            await sourceStub.stubSpectatePayload(UNDECODABLE_PAYLOAD).request();
        if (sourceKind === "outsiderOversizedAnswer")
            await sourceStub
                .stubSpectatePayload(
                    ethers.hexlify(
                        new Uint8Array(config.MAX_SYNC_ANSWER_BYTES + 1)
                    )
                )
                .request();
        if (
            sourceKind === "outsiderExcessSnapshots" ||
            sourceKind === "outsiderReusedBytes" ||
            sourceKind === "outsiderClaimedMessages"
        ) {
            const payload = await fetchServedSyncPayload(
                h,
                requester,
                outsider,
                forkId
            );
            let encodedAnswer: string;
            if (sourceKind === "outsiderExcessSnapshots") {
                withExcessMilestoneSnapshot(payload);
                encodedAnswer = Codec.encode(
                    payload,
                    Type.SyncPayload
                ) as string;
            } else {
                encodedAnswer =
                    sourceKind === "outsiderReusedBytes"
                        ? encodeSyncPayloadReusingBytes(payload, 2_000)
                        : encodeSyncPayloadClaimingMessages(
                              payload,
                              1_000,
                              8_000
                          );
                expect(
                    ethers.dataLength(encodedAnswer),
                    "premise - within the size limit"
                ).to.be.below(config.MAX_SYNC_ANSWER_BYTES);
            }
            await sourceStub.stubSpectatePayload(encodedAnswer).request();
        }
        if (sourceKind === "outsiderStaleProof") {
            const staleHeight = await h
                .control(outsider)
                .query.getLatestBlockHeight(forkId)
                .request();
            await sourceStub.stubSpectateStaleProof(staleHeight!).request();
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, outsider.index],
                waitForFinalization: false
            });
        }
        let encodedBlockConfirmation: string;
        let hash: string;
        if (sourceKind === "memberInvalidProof") {
            const latest = await requesterControl.query
                .getLatestBlockHeight(forkId)
                .request();
            // above the requester's next height: queued, not judged
            const future =
                await h.byzantine.craftUnbackedFutureBlockConfirmation(
                    source.index,
                    forkId,
                    latest! + 3
                );
            ({ encodedBlockConfirmation, hash } = future);
        } else if (
            sourceKind === "outsiderUnknownBlock" ||
            sourceKind === "outsiderExcessSnapshots" ||
            sourceKind === "outsiderOversizedAnswer" ||
            sourceKind === "outsiderReusedBytes" ||
            sourceKind === "outsiderClaimedMessages"
        ) {
            const tip = await requesterControl.query
                .getLatestBlockHeight(forkId)
                .request();
            ({ encodedBlockConfirmation, hash } =
                await h.byzantine.craftUnbackedFutureBlockConfirmation(
                    outsider.index,
                    forkId,
                    tip!
                ));
            expect(
                await requesterControl.query.getBlockByHash(hash).request(),
                "premise - the requester does not hold the announced block"
            ).to.equal(null);
        } else {
            // the valid proof's block stays above the final point: the
            // outsider keeps only its author's signature, so it is not
            // final there, and its proof serves it as a tail block still
            // to be processed
            if (sourceKind === "outsiderValidProof")
                await sourceStub
                    .stubKeepOnlyAuthorSignatures(
                        forkId,
                        await h
                            .control(outsider)
                            .query.getNextBlockHeight(forkId)
                            .request()
                    )
                    .request();
            if (
                sourceKind === "outsiderValidProof" ||
                sourceKind === "outsiderInvalidProof"
            )
                await h.transition.advanceState({
                    count: 1,
                    waitForPeers: [0, 1, outsider.index],
                    waitForFinalization: false
                });
            const stored = await h
                .control(outsider)
                .query.getLatestBlockBundle(forkId)
                .request();
            if (!stored) throw new Error("the outsider holds no block");
            ({ encodedBlockConfirmation, hash } = stored);
        }
        const wasAnnouncedBlockHeld =
            (await requesterControl.query.getBlockByHash(hash).request()) !==
            null;
        if (restoreDrop)
            // the dropped network path is bypassed: a network copy from
            // the outsider, ingested through the requester's own intake
            await requesterControl.transition
                .ingestBlockConfirmation(encodedBlockConfirmation, {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: outsider.address
                })
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
        else
            await h
                .control(source)
                .byzantine.sendBlockConfirmation(
                    encodedBlockConfirmation,
                    requester.address
                )
                .request();
        if (queueTimeouts) {
            await waitFor(
                async () =>
                    await requesterControl.query.isBlockQueued(hash).request(),
                h.event.protocolEventTimeoutMs()
            );
            expect(
                await isBlacklisted(),
                "premise - the source is not blacklisted before its probe"
            ).to.equal(false);
            await queueTimeouts.runHeld();
            await waitFor(isBlacklisted, h.event.protocolEventTimeoutMs());
        }
        if (!queueTimeouts)
            await waitFor(
                async () =>
                    (
                        await requesterControl.stub
                            .getAdmissionObservation()
                            .request()
                    ).completedIntakes === 1,
                h.event.protocolEventTimeoutMs()
            );
        // the source of a block the requester held owes nothing; any other
        // one is judged by its sync, its intake or the stored block's merge
        if (sourceKind !== "outsiderHeldBlock")
            await waitFor(isBlacklisted, h.event.protocolEventTimeoutMs());
        await MathTestSession.settleDetached();
        const observation = await requesterControl.stub
            .getAdmissionObservation()
            .request();
        return {
            syncVerdicts: (
                await h.rpcStub.spectateSyncSettles(requester.index)
            ).map((settle) => settle.result.verdict),
            isBlacklisted: await isBlacklisted(),
            strikes: await requesterControl.query
                .getStrikes(source.address)
                .request(),
            isAborted: requester.eventSpies.onAbort?.called ?? false,
            status: await requesterControl.query.getStatus().request(),
            wasAnnouncedBlockHeld,
            isAnnouncedBlockHeld:
                (await requesterControl.query
                    .getBlockByHash(hash)
                    .request()) !== null,
            announcedBlockHeight: Block.fromBlockConfirmation(
                Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
            ).height,
            requesterFinalHeight: await finalPointHeight(h, requester, forkId),
            rejections: await requesterControl.stub
                .restoreRecordedSyncRejections()
                .request(),
            completedSyncs: observation.completedSyncs,
            syncRequests: observation.syncRequests
        };
    } finally {
        await requesterControl.stub.restoreRecordedSyncRejections().request();
        await restoreDrop?.();
        if (!queueTimeouts)
            await requesterControl.stub.restoreAdmissionObservation().request();
        await queueTimeouts?.release(false);
        await restoreSyncRecorder();
        await releaseDisposal();
        if (isStubbedProof)
            await sourceStub.restoreSpectateStaleProof().request();
        if (sourceKind === "outsiderValidProof")
            await sourceStub.restoreKeepOnlyAuthorSignatures().request();
    }
}

/** What a SYNCED spectator did about a pending joiner that sent it a block from before the join. */
export type PreJoinBlockVerdict = {
    // the joiner's status when it sent the block
    joinerStatus: Status;
    // the block above the spectator's next height waited in its queue
    isQueued: boolean;
    // the spectator holds the block after the probe's sync
    isBlockHeld: boolean;
    // the block's height and the spectator's final point after the probe
    blockHeight: number;
    requesterFinalHeight: number;
    isBlacklisted: boolean;
    strikes: number;
    isAborted: boolean;
};

/**
 * Two participants, a SYNCED spectator blind to gossip (the requester) and
 * a further spectator (the joiner). The participants author two blocks the
 * requester never sees; the joiner follows them, keeping only their
 * authors' signatures, so the latest is not final at the joiner, then
 * joins: its JOIN is on chain, not yet consumed. The joiner sends the requester the latest block,
 * from before its join, which queues above the requester's next height (the
 * pending joiner is an eligible source). The block's queue timeout asks the
 * joiner for the block; the joiner's valid proof carries the block above
 * its final point, still to be processed, and the block's participant
 * union does not include the joiner. The requester's runtime
 * disposal is held, so its control stays reachable after an abort.
 */
export async function preJoinBlockVerdict(
    h: MathPeerTestHarness
): Promise<PreJoinBlockVerdict> {
    await h.lifecycle.start(2, 0, { maxChannelParticipants: 3 });
    const forkId = h.activeForkId!;
    const addSpectator = async () =>
        h.getPeer(
            (
                await h.join.addSpectatorAuthoring({
                    authoringPeerIndices: [0, 1],
                    minimumBlocks: 0,
                    maximumBlocks: 20
                })
            ).peer.index
        );
    const requester = await addSpectator();
    const joiner = await addSpectator();
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const requesterControl = h.control(requester);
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
    const joinerStub = h.control(joiner).stub;
    try {
        await joinerStub
            .stubKeepOnlyAuthorSignatures(
                forkId,
                await h
                    .control(joiner)
                    .query.getNextBlockHeight(forkId)
                    .request()
            )
            .request();
        await h.transition.advanceState({
            count: 2,
            waitForPeers: [0, 1, joiner.index],
            waitForFinalization: false
        });
        const preJoin = await h
            .control(joiner)
            .query.getLatestBlockBundle(forkId)
            .request();
        if (!preJoin) throw new Error("the joiner holds no block");
        await h.join.joinChannelWait({ joiner });
        await h.event.waitUntilPeerStatus(
            joiner.index,
            Status.PENDING_PARTICIPANT
        );
        const joinerStatus = await h
            .control(joiner)
            .query.getStatus()
            .request();
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: requester.index,
            blockConfirmation: Codec.decode(
                preJoin.encodedBlockConfirmation,
                Type.BlockConfirmation
            ),
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: joiner.address
            },
            keepConnection: true,
            waitForProcessed: false
        });
        const isQueued = await requesterControl.query
            .isBlockQueued(preJoin.hash)
            .request();
        await queueTimeouts.runHeld();
        const isBlacklisted = async () =>
            await requesterControl.query
                .isBlacklisted(joiner.address)
                .request();
        await waitFor(isBlacklisted, h.event.protocolEventTimeoutMs());
        // the abort follows the blacklisting
        await h.event.waitForPeers("onAbort", [requester.index], 1);
        await MathTestSession.settleDetached();
        return {
            joinerStatus,
            isQueued,
            isBlockHeld:
                (await requesterControl.query
                    .getBlockByHash(preJoin.hash)
                    .request()) !== null,
            blockHeight: Block.fromBlockConfirmation(
                Codec.decode(
                    preJoin.encodedBlockConfirmation,
                    Type.BlockConfirmation
                )
            ).height,
            requesterFinalHeight: await finalPointHeight(h, requester, forkId),
            isBlacklisted: await isBlacklisted(),
            strikes: await requesterControl.query
                .getStrikes(joiner.address)
                .request(),
            isAborted: requester.eventSpies.onAbort?.called ?? false
        };
    } finally {
        await joinerStub.restoreKeepOnlyAuthorSignatures().request();
        await queueTimeouts.release(false);
        await restoreDrop();
        await releaseDisposal();
    }
}

/** What a SYNCED spectator did about a participant whose block its later finality compacted away. */
export type CompactedBlockVerdict = {
    // the source no longer holds the block when the probe asks
    isCompactedAtSource: boolean;
    // the block above the spectator's next height waited in its queue
    isQueued: boolean;
    // the spectator's next height on the fork after the probe's sync
    nextHeight: number;
    blockHeight: number;
    isBlockHeld: boolean;
    isStillQueued: boolean;
    isBlacklisted: boolean;
    strikes: number;
    isAborted: boolean;
    // the verdicts of the requester's settled syncs toward the source
    syncVerdicts: SyncVerdict[];
    // the requester's status after the verdict
    status: Status;
};

/**
 * Two participants and a SYNCED spectator blind to gossip (the requester).
 * The participants author two blocks the requester never sees, then three
 * final blocks follow, so participant 1's compacted proof no longer holds
 * the second. The requester gets that block from participant 1 above its
 * next height
 * (queued); the block's queue timeout asks participant 1 for its height,
 * which its newer proof meets. The requester's runtime disposal is held,
 * so its control stays reachable after an abort.
 */
export async function compactedBlockVerdict(
    h: MathPeerTestHarness
): Promise<CompactedBlockVerdict> {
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
    const source = h.getPeer(1);
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const requesterControl = h.control(requester);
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
    // the idle channel waits on the held probe: no participant times out
    const restoreTimeoutChecks = [
        await h.rpcStub.suppressTimeoutCheck(0),
        await h.rpcStub.suppressTimeoutCheck(1)
    ];
    const restoreSyncRecorder = await h.rpcStub.recordSpectateSync(
        requester.index,
        { forward: true }
    );
    try {
        // two blocks: the second is above the requester's next height
        await h.transition.advanceState({
            count: 2,
            waitForPeers: [0, 1],
            waitForFinalization: false
        });
        const compacted = await h
            .control(source)
            .query.getLatestBlockBundle(forkId)
            .request();
        if (!compacted) throw new Error("the source holds no block");
        await h.transition.advanceState({
            count: 3,
            waitForPeers: [0, 1],
            waitForFinalization: true
        });
        const isCompactedAtSource =
            (await h
                .control(source)
                .query.getBlockByHash(compacted.hash)
                .request()) === null;
        const blockConfirmation = Codec.decode(
            compacted.encodedBlockConfirmation,
            Type.BlockConfirmation
        );
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: requester.index,
            blockConfirmation,
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: source.address
            },
            keepConnection: true,
            waitForProcessed: false
        });
        const isQueued = await requesterControl.query
            .isBlockQueued(compacted.hash)
            .request();
        await queueTimeouts.runHeld();
        // the probe ends with its sync, then its verdict (detached work)
        await waitFor(
            async () =>
                (await h.rpcStub.spectateSyncSettles(requester.index))
                    .length === 1,
            h.event.protocolEventTimeoutMs()
        );
        await MathTestSession.settleDetached();
        return {
            isCompactedAtSource,
            isQueued,
            nextHeight: await requesterControl.query
                .getNextBlockHeight(forkId)
                .request(),
            blockHeight: Block.fromBlockConfirmation(blockConfirmation).height,
            isBlockHeld:
                (await requesterControl.query
                    .getBlockByHash(compacted.hash)
                    .request()) !== null,
            isStillQueued: await requesterControl.query
                .isBlockQueued(compacted.hash)
                .request(),
            isBlacklisted: await requesterControl.query
                .isBlacklisted(source.address)
                .request(),
            strikes: await requesterControl.query
                .getStrikes(source.address)
                .request(),
            isAborted: requester.eventSpies.onAbort?.called ?? false,
            syncVerdicts: (
                await h.rpcStub.spectateSyncSettles(requester.index)
            ).map((settle) => settle.result.verdict),
            status: await requesterControl.query.getStatus().request()
        };
    } finally {
        await queueTimeouts.release(false);
        await restoreSyncRecorder();
        for (const restore of restoreTimeoutChecks) await restore();
        await restoreDrop();
        await releaseDisposal();
    }
}

/** What a SYNCED spectator did about a participant whose queued block the sync made final history. */
export type FinalHistoryBlockVerdict = {
    // the block above the spectator's next height waited in its queue
    isQueued: boolean;
    // the verdicts of the requester's settled syncs toward the source
    syncVerdicts: SyncVerdict[];
    // the sources whose sync proved the block's fork the latest
    provenSources: number;
    // the requester holds the block after the sync
    isBlockHeld: boolean;
    blockHeight: number;
    // the requester's final point height after the sync
    finalHeight: number | null;
    // the requester holds the snapshot before the block / the one it results in
    hasPreviousSnapshot: boolean;
    hasResultingSnapshot: boolean;
    isBlacklisted: boolean;
    strikes: number;
    isAborted: boolean;
    status: Status;
};

/** Which final-history block the source sends. */
export type FinalHistoryBlockKind =
    /** a run block of the promotion hop, two above it, with no snapshot on either side at the requester */
    | "intermediateRunBlock"
    /** the leaver's exit block, a milestone point whose predecessor the requester does not hold */
    | "exitBlock";

/**
 * A SYNCED spectator blind to gossip (the requester) gets a block from its
 * source above its next height, which queues; the block's queue timeout
 * asks the source for it, and its verified proof installs the block as
 * final history (see {@link FinalHistoryBlockKind}):
 * - `intermediateRunBlock`: two founders, the requester as a sync-only
 *   spectator at genesis and a joiner promoted through `joinChannel`; peer
 *   0 keeps only author signatures from the join on and seven blocks
 *   follow the promotion, so peer 0's proof keeps the promotion hop's run.
 *   Peer 0 sends the run block two above the hop.
 * - `exitBlock`: three founders; founder 2 leaves (its exit snapshot post
 *   held at its send, so the chain's anchor stays), three blocks follow,
 *   and founder 2 sends its exit block.
 * The requester's runtime disposal is held, so its control stays reachable
 * after an abort.
 */
export async function finalHistoryBlockVerdict(
    h: MathPeerTestHarness,
    kind: FinalHistoryBlockKind
): Promise<FinalHistoryBlockVerdict> {
    if (kind === "intermediateRunBlock") {
        const staged = await stagePromotedChannel(h, {
            postPromotionBlocks: 7,
            syncOnlyObserver: true,
            authorSigned: { fromJoin: true }
        });
        return probeFinalHistoryBlock(h, {
            requester: staged.observer!,
            source: h.getPeer(0),
            participants: staged.participants,
            height: staged.changeHeight + 2
        });
    }
    await h.lifecycle.start(3, 0);
    const requester = h.getPeer(
        (
            await h.join.addSpectatorAuthoring({
                authoringPeerIndices: [0, 1, 2],
                minimumBlocks: 0,
                maximumBlocks: 20
            })
        ).peer.index
    );
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const restoreDrop = await h.rpcStub.dropNetworkConfirmations(
        requester.index
    );
    const leaver = h.getPeer(2);
    const leaverStub = h.control(leaver).stub;
    await leaverStub.stubHoldSnapshotPostSend().request();
    try {
        const exit = exitOnLeaveTurn(leaver);
        await leaver.p2pInstance.p2pSigner.leaveChannel();
        await h.transition.keepAuthoringUntil({
            until: () => exit() !== undefined,
            waitForPeers: [0, 1, 2],
            maximumBlocks: 6
        });
        await exit();
        // the exit block is committed at the leaver only: the next writer
        // authors once its own host holds it
        await h.transition.advanceState({
            count: 3,
            waitForPeers: [0, 1],
            waitForTurn: true,
            waitForFinalization: false
        });
        const exitHeight = (
            await h
                .control(h.getPeer(0))
                .query.getParticipantChangeHeights(h.activeForkId!)
                .request()
        ).at(-1);
        if (exitHeight === undefined)
            throw new Error("The exit recorded no participant change");
        return await probeFinalHistoryBlock(h, {
            requester,
            source: leaver,
            participants: [0, 1, 2],
            height: exitHeight
        });
    } finally {
        await leaverStub
            .restoreSnapshotPostSend()
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
        await restoreDrop();
    }
}

/** The queue probe of `source`'s block at `height`, sent to `requester` above its next height. */
async function probeFinalHistoryBlock(
    h: MathPeerTestHarness,
    staged: {
        requester: Peer;
        source: Peer;
        participants: number[];
        height: number;
    }
): Promise<FinalHistoryBlockVerdict> {
    const { requester, source } = staged;
    const forkId = h.activeForkId!;
    const requesterControl = h.control(requester);
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        requester.index
    );
    const queueTimeouts = await h.rpcStub.holdScheduledTasks(
        requester.index,
        "BlockQueueManager.queueTimeout -"
    );
    // the idle channel waits on the held probe: no participant times out
    const restoreTimeoutChecks: (() => Promise<void>)[] = [];
    for (const index of staged.participants)
        restoreTimeoutChecks.push(await h.rpcStub.suppressTimeoutCheck(index));
    const restoreSyncRecorder = await h.rpcStub.recordSpectateSync(
        requester.index,
        { forward: true }
    );
    await requesterControl.stub
        .observeAdmission({ source: source.address })
        .request();
    try {
        const sent = await h
            .control(source)
            .query.getBlockByHeight(forkId, staged.height)
            .request();
        if (!sent) throw new Error("the source holds no block there");
        const blockConfirmation = Codec.decode(
            sent.encodedBlockConfirmation,
            Type.BlockConfirmation
        );
        const block = Block.fromBlockConfirmation(blockConfirmation);
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: requester.index,
            blockConfirmation,
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: source.address
            },
            keepConnection: true,
            waitForProcessed: false
        });
        const isQueued = await requesterControl.query
            .isBlockQueued(sent.hash)
            .request();
        await queueTimeouts.runHeld();
        // the probe ends with its sync, then its verdict (detached work)
        await waitFor(
            async () =>
                (
                    await requesterControl.stub
                        .getAdmissionObservation()
                        .request()
                ).completedSyncs === 1,
            h.event.protocolEventTimeoutMs()
        );
        await MathTestSession.settleDetached();
        const held = await h.execOnHost(
            requester,
            (sm, args) => ({
                finalHeight:
                    sm.stateProof.getFinalPoint(args.forkId)?.block.height ??
                    null,
                hasPreviousSnapshot:
                    sm.stateProof.getPrevious({
                        forkId: args.forkId,
                        height: args.height
                    }).snapshot !== undefined,
                hasResultingSnapshot:
                    sm.stateProof.getSnapshot(args.snapshotHash) !== undefined
            }),
            {
                forkId,
                height: block.height,
                snapshotHash: String(block.stateSnapshotHash)
            }
        );
        const observation = await requesterControl.stub
            .getAdmissionObservation()
            .request();
        return {
            isQueued,
            syncVerdicts: (
                await h.rpcStub.spectateSyncSettles(requester.index)
            ).map((settle) => settle.result.verdict),
            provenSources: observation.provenSources,
            isBlockHeld:
                (await requesterControl.query
                    .getBlockByHash(sent.hash)
                    .request()) !== null,
            blockHeight: block.height,
            finalHeight:
                held.finalHeight === null ? null : Number(held.finalHeight),
            hasPreviousSnapshot: held.hasPreviousSnapshot,
            hasResultingSnapshot: held.hasResultingSnapshot,
            isBlacklisted: await requesterControl.query
                .isBlacklisted(source.address)
                .request(),
            strikes: await requesterControl.query
                .getStrikes(source.address)
                .request(),
            isAborted: requester.eventSpies.onAbort?.called ?? false,
            status: await requesterControl.query.getStatus().request()
        };
    } finally {
        await requesterControl.stub.restoreAdmissionObservation().request();
        await queueTimeouts.release(false);
        await restoreSyncRecorder();
        for (const restore of restoreTimeoutChecks) await restore();
        await releaseDisposal();
    }
}
