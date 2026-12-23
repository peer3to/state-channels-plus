// @spec-test-coverage-ignore: sync merge staging exercised by explicit SyncMerge declarations
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import { FraudProofType } from "@/types/sol-enums";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import {
    expectAbortedWithViewUnchanged,
    expectNothingEmitted,
    observedSync,
    observedSyncHeldBeforeMerge,
    observedSyncOnServedPayload,
    retainOwnBlockAboveTip,
    stageRejectedTail,
    TAIL_REJECTED,
    withVerifiedSyncHeldBeforeMerge
} from "@test/fixtures/AtomicSyncStaging";
import { stageLatePostOf } from "@test/fixtures/LatePostStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    chainSnapshot,
    latestHeight,
    nextWriters,
    proofHeights,
    servedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import { joinAsPendingParticipant } from "@test/fixtures/OlderDisputeStaging";
import {
    lowerMilestoneBoundAfterAdmission,
    readProofState,
    readRetainedPoint,
    withEquivocatedBlock
} from "@test/fixtures/StateProofModuleStaging";
import { withEarlyHeldRequester } from "@test/fixtures/SyncProofStaging";
import { stageSpectatorBehindUnfinalizedTail } from "@test/fixtures/SyncReplayBaseStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** The name of the check that times out the author of a rejected post. */
const FORCED_TIMEOUT = "timeoutParticipantAfterPostedBlockRejected";

/** A contract event or turn notice the peer's application gets, in order. */
export type ApplicationNotice =
    | { kind: "Addition"; result: number }
    | { kind: "Roster" }
    | { kind: "turn"; nextToWrite: string };

/** Host state of the notice recorder, kept on the peer's event bus. */
type NoticeRecorder = { applicationNotices?: ApplicationNotice[] };

/**
 * Records, on the peer's event bus, the math state machine's contract
 * events and the turn notices from now on. Returns a reader.
 */
async function recordApplicationNotices(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<() => Promise<ApplicationNotice[]>> {
    await h.execOnHost(peer, (sm) => {
        const notices: ApplicationNotice[] = [];
        (sm.events as typeof sm.events & NoticeRecorder).applicationNotices =
            notices;
        sm.events.on("contractEvents", "Addition", (...args: unknown[]) => {
            notices.push({ kind: "Addition", result: Number(args[2]) });
        });
        sm.events.on("contractEvents", "Roster", () => {
            notices.push({ kind: "Roster" });
        });
        sm.events.on("p2pEventHooks", "onTurn", (nextToWrite) => {
            notices.push({ kind: "turn", nextToWrite: String(nextToWrite) });
        });
        return true;
    });
    return () =>
        h.execOnHost(
            peer,
            (sm) =>
                (sm.events as typeof sm.events & NoticeRecorder)
                    .applicationNotices ?? []
        );
}

/**
 * The spectator holds the served base; its sync's two tail blocks (one
 * `add(1)` each) passed their dry run and wait for the merge. Nothing is
 * published before the merge. The merge publishes each block's events once,
 * in block and emission order, then one turn notice. The participant's
 * gossip of the synced tip then publishes nothing again.
 */
export async function assertSyncedBlocksPublishEventsOnceInOrder(
    h: MathPeerTestHarness
): Promise<void> {
    let sum = 0;
    let readNotices: (() => Promise<ApplicationNotice[]>) | undefined;
    const { observed, forkId, spectator, responder, tip } =
        await withVerifiedSyncHeldBeforeMerge(
            h,
            async () => {
                expect(
                    await readNotices!(),
                    "an unmerged dry run publishes nothing"
                ).to.deep.equal([]);
            },
            async (peer) => {
                sum = Number(await peer.contractInstance.getSum());
                readNotices = await recordApplicationNotices(h, peer);
            },
            0
        );
    expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
    const nextToWrite = await h
        .control(responder)
        .query.getNextToWrite()
        .request();
    const published: ApplicationNotice[] = [
        { kind: "Addition", result: sum + 1 },
        { kind: "Roster" },
        { kind: "Addition", result: sum + 2 },
        { kind: "Roster" },
        { kind: "turn", nextToWrite }
    ];
    expect(await readNotices!()).to.deep.equal(published);

    const tipBlock = (await h
        .control(responder)
        .query.getBlockByHeight(forkId, tip)
        .request())!;
    await h
        .control(responder)
        .byzantine.requestBlockConfirmation(
            tipBlock.encodedBlockConfirmation,
            spectator.address
        )
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    expect(
        await readNotices!(),
        "a later live copy publishes nothing again"
    ).to.deep.equal(published);
}

/**
 * An unrelated peer relays a tail whose first block is valid and whose last
 * is an outsider's. The dry run accepts the first block; its events are
 * never published.
 */
export async function assertRejectedTailPublishesNoEvents(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, tip, unrelated, forged } =
        await stageRejectedTail(h, {
            finalBlocksWhileCutOff: 0,
            withUnrelatedPeer: true
        });
    const readNotices = await recordApplicationNotices(h, spectator);
    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        unrelated!,
        forged,
        forkId,
        tip
    );
    expect(
        observed.replay.map(({ isAccepted }) => isAccepted),
        "premise - the dry run accepted the first tail block"
    ).to.deep.equal([true, false]);
    expect(observed.result).to.deep.equal(TAIL_REJECTED);
    expect(await readNotices()).to.deep.equal([]);
}

/**
 * The spectator, one height below the served base, holds at most the base
 * and one tail block (its milestone bound, lowered to 2 after the proof's
 * admission). The tail block past that bound is invalid: the merge would
 * never take it, and still the whole proof is rejected. Neither the base
 * nor the valid tail block within the bound is kept.
 */
export async function assertInvalidBlockPastBoundRejectsWholeProof(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, tip, unrelated, baseHeight, forged } =
        await stageRejectedTail(h, {
            finalBlocksWhileCutOff: 1,
            withUnrelatedPeer: true
        });
    await lowerMilestoneBoundAfterAdmission(h, spectator.index, 2);
    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        unrelated!,
        forged,
        forkId,
        tip
    );
    expect(
        observed.replay,
        "premise - the block at the bound passed, the one past it did not"
    ).to.deep.equal([
        { isAccepted: true, tipHeight: baseHeight + 1 },
        { isAccepted: false, tipHeight: baseHeight + 1 }
    ]);
    expect(observed.result).to.deep.equal(TAIL_REJECTED);
    expect(observed.blacklisted).to.equal(true);
    expect(observed.after).to.deep.equal(observed.before);
    expect(observed.after.latestHeight).to.equal(baseHeight - 1);
    expectNothingEmitted(observed);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * While the verified sync waits for its merge, the author of the served
 * base gossips another block of its own at that height, which the live
 * pipeline accepts: the spectator holds nothing there yet. The merge finds
 * the conflict; the author signed both blocks, so the spectator aborts. The
 * longer proof does not replace the accepted block, and the responder gets
 * no verdict.
 */
export async function assertEquivocationAcceptedBeforeMergeAborts(
    h: MathPeerTestHarness
): Promise<void> {
    let releaseDisposal: (() => Promise<void>) | undefined;
    let equivocatedHash = "";
    try {
        const { observed, spectator, responder, baseHeight } =
            await withVerifiedSyncHeldBeforeMerge(
                h,
                async ({ forkId, spectator, responder, baseHeight }) => {
                    releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
                        spectator.index
                    );
                    equivocatedHash = await gossipEquivocationAt(
                        h,
                        spectator,
                        responder,
                        forkId,
                        baseHeight
                    );
                }
            );
        expect(observed.conflictHeights).to.deep.equal([baseHeight]);
        expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Aborted });
        expect(observed.rejections).to.deep.equal([]);
        expect(observed.blacklisted).to.equal(false);
        expect(observed.after.latestHeight).to.equal(baseHeight);
        expect(
            await h
                .control(spectator)
                .query.getLatestBlockHash(observed.after.forkId)
                .request(),
            "the accepted live block stays"
        ).to.equal(equivocatedHash);
        expect(equivocatedHash).to.not.equal(
            await h
                .control(responder)
                .query.getBlockHashAt(observed.after.forkId, baseHeight)
                .request()
        );
        await h.event.waitForPeers("onAbort", [spectator.index], 1);
    } finally {
        await releaseDisposal?.();
    }
}

/** Another valid block that the author of the responder's block at `height` signed at that height. */
async function craftEquivocationAt(
    h: MathPeerTestHarness,
    responder: Peer,
    forkId: ForkId,
    height: number
) {
    const bundle = (await h
        .control(responder)
        .query.getBlockByHeight(forkId, height)
        .request())!;
    const author = h.peers.find((peer) => peer.address === bundle.author)!;
    const { encodedSnapshot, state } = await readRetainedPoint(
        h,
        responder.index,
        forkId,
        height
    );
    const equivocated = await withEquivocatedBlock(
        {
            confirmation: Codec.decode(
                bundle.encodedBlockConfirmation,
                Type.BlockConfirmation
            ),
            encodedSnapshot,
            state: state!
        },
        author.signer
    );
    return {
        author,
        encodedConfirmation: Codec.encode(
            equivocated,
            Type.BlockConfirmation
        ) as string,
        genuineHash: bundle.hash
    };
}

/**
 * The author of the responder's block at `height` sends `spectator` another
 * valid block it signed at that height; returns that block's hash once it is
 * the spectator's tip.
 */
async function gossipEquivocationAt(
    h: MathPeerTestHarness,
    spectator: Peer,
    responder: Peer,
    forkId: ForkId,
    height: number
): Promise<string> {
    const { author, encodedConfirmation, genuineHash } =
        await craftEquivocationAt(h, responder, forkId, height);
    await h
        .control(author)
        .byzantine.sendBlockConfirmation(encodedConfirmation, spectator.address)
        .request();
    await waitFor(
        async () => (await latestHeight(h, spectator, forkId)) === height,
        h.event.protocolEventTimeoutMs()
    );
    const accepted = String(
        await h.control(spectator).query.getLatestBlockHash(forkId).request()
    );
    expect(accepted, "premise - another block at that height").to.not.equal(
        genuineHash
    );
    return accepted;
}

/**
 * A spectator blind to gossip holds another block 1 than the participants,
 * with its author's signature alone. The participants finalize block 2 and
 * prune block 1, so the served proof starts at final block 2. The sync
 * installs it, the held block 1 is dropped, and nobody is judged.
 */
export async function assertProofStartAboveHeldBlockDropsIt(
    h: MathPeerTestHarness
): Promise<void> {
    await withEarlyHeldRequester(
        h,
        { blockCount: 1, gossip: "drop" },
        async (spectator, forkId) => {
            const responder = h.getPeer(0);
            const { query, transition } = h.control(spectator);
            const { author, encodedConfirmation, genuineHash } =
                await craftEquivocationAt(h, responder, forkId, 1);
            await transition
                .ingestBlockConfirmation(encodedConfirmation, {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: author.address
                })
                .request();
            await waitFor(
                async () => (await latestHeight(h, spectator, forkId)) === 1,
                h.event.protocolEventTimeoutMs()
            );
            expect(
                await query.getBlockHashAt(forkId, 1).request(),
                "premise - another block 1 is held"
            ).to.not.equal(genuineHash);
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            expect(
                proofHeights(await servedPayload(h, responder, forkId)),
                "premise - the served proof holds no block 1"
            ).to.deep.equal([[2]]);

            const observed = await observedSync(
                h,
                spectator,
                responder.address,
                forkId,
                2
            );

            expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
            expect(observed.conflictHeights).to.deep.equal([]);
            expect(observed.before.finalized!.height).to.equal(0);
            expect(observed.after.finalized!.height).to.equal(2);
            expect(observed.after.latestHeight).to.equal(2);
            expect(
                await query.getBlockHashAt(forkId, 1).request(),
                "the held block is dropped"
            ).to.equal(null);
            for (const { address } of [responder, author])
                expect(await query.isBlacklisted(address).request()).to.equal(
                    false
                );
            expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(
                false
            );
        }
    );
}

/**
 * While the verified sync waits for its merge, the spectator comes to
 * retain a block at the served base's height that shares no signer with the
 * served history. The merge finds the conflict, which proves no fraud: the
 * spectator keeps its view, takes nothing, keeps spectating, and the
 * responder gets no verdict.
 */
export async function assertUnprovableConflictBeforeMergeAbstains(
    h: MathPeerTestHarness
): Promise<void> {
    let retainedHash = "";
    const { observed, forkId, spectator, baseHeight } =
        await withVerifiedSyncHeldBeforeMerge(
            h,
            async ({ forkId, spectator }) => {
                await retainOwnBlockAboveTip(h, spectator, forkId);
                retainedHash = String(
                    await h
                        .control(spectator)
                        .query.getLatestBlockHash(forkId)
                        .request()
                );
            }
        );
    expect(observed.conflictHeights).to.deep.equal([baseHeight]);
    expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Abstained });
    expect(observed.rejections).to.deep.equal([]);
    expect(observed.blacklisted).to.equal(false);
    expect(observed.after.status).to.equal(Status.SYNCED);
    expect(observed.after.latestHeight).to.equal(baseHeight);
    expect(
        await h.control(spectator).query.getLatestBlockHash(forkId).request()
    ).to.equal(retainedHash);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/** Peer 0 posts its final snapshot of the fork; the chain's snapshot after it. */
async function postFinalSnapshot(h: MathPeerTestHarness, forkId: ForkId) {
    expect(
        await h
            .control(h.getPeer(0))
            .transition.postStateSnapshot(forkId)
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() }),
        "premise - the snapshot lands on chain"
    ).to.not.equal(null);
    return await chainSnapshot(h);
}

const startHash = async (h: MathPeerTestHarness, peer: Peer, forkId: ForkId) =>
    (await readProofState(h, peer.index, forkId)).record?.startSnapshotHash;

/**
 * While the verified sync waits for its merge, a participant posts the
 * served base's snapshot, whose event has not reached the spectator. The
 * proof was verified against the earlier chain snapshot and still
 * succeeds; the spectator follows the newer one: its proof starts there.
 * The event, handled last, changes nothing.
 */
export async function assertSnapshotPostedDuringSyncFollowedByIt(
    h: MathPeerTestHarness
): Promise<void> {
    let anchorHash = "";
    const { observed, forkId, spectator, tip } =
        await withVerifiedSyncHeldBeforeMerge(
            h,
            async ({ forkId, spectator, baseHeight }) => {
                await h
                    .control(spectator)
                    .stub.stubHoldContractLogs()
                    .request();
                const anchor = await postFinalSnapshot(h, forkId);
                anchorHash = String(anchor.hash);
                expect(anchor.blockHeight, "premise - the base").to.equal(
                    baseHeight
                );
                expect(
                    await latestHeight(h, spectator, forkId),
                    "premise - the canonical tip is below the new anchor"
                ).to.equal(baseHeight - 1);
            }
        );
    expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
    expect(observed.after.latestHeight).to.equal(tip);
    const afterSync = await readProofState(h, spectator.index, forkId);
    expect(afterSync.record?.startSnapshotHash).to.equal(anchorHash);

    expect(
        await h.control(spectator).stub.releaseContractLogs().request()
    ).to.deep.equal([]);
    expect(await readProofState(h, spectator.index, forkId)).to.deep.equal(
        afterSync
    );
    expect(await h.control(spectator).query.getStatus().request()).to.equal(
        Status.SYNCED
    );
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * While the verified sync waits for its merge, a participant posts the
 * served base's snapshot and its event reaches the spectator, whose
 * canonical tip is below it: the spectator aborts at once, and the sync
 * merges nothing and gives no verdict.
 */
export async function assertSnapshotAheadDuringSyncAborts(
    h: MathPeerTestHarness
): Promise<void> {
    let releaseDisposal: (() => Promise<void>) | undefined;
    try {
        const { observed, spectator } = await withVerifiedSyncHeldBeforeMerge(
            h,
            async ({ forkId, spectator }) => {
                releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
                    spectator.index
                );
                await postFinalSnapshot(h, forkId);
                await h.event.waitForPeers("onAbort", [spectator.index], 1);
            }
        );
        expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Aborted });
        expect(observed.rejections).to.deep.equal([]);
        expect(observed.blacklisted).to.equal(false);
        await expectAbortedWithViewUnchanged(h, spectator, observed);
    } finally {
        await releaseDisposal?.();
    }
}

/**
 * The spectator holds the served base. While its verified sync, which
 * started from an older anchor, waits for its merge, a participant posts
 * the base's snapshot and the spectator re-roots its proof at it. The merge
 * takes the tail and keeps the newer start: the start is read while the
 * install's first commit effect is held, before anything after the install
 * can adopt the anchor again.
 */
export async function assertAnchorAdoptedDuringSyncSurvivesMerge(
    h: MathPeerTestHarness
): Promise<void> {
    let anchorHash = "";
    const { observed, forkId, spectator, tip } =
        await withVerifiedSyncHeldBeforeMerge(
            h,
            async ({ forkId, spectator, tip }) => {
                anchorHash = String((await postFinalSnapshot(h, forkId)).hash);
                await waitFor(
                    async () =>
                        (await startHash(h, spectator, forkId)) === anchorHash,
                    h.event.protocolEventTimeoutMs()
                );
                const { stub } = h.control(spectator);
                await stub.holdStagedCommitEffects().request();
                try {
                    await stub.releaseSyncAtomicEntry().request();
                    await waitFor(
                        async () =>
                            (await stub
                                .getStagedCommitEffectEntered()
                                .request()) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                    expect(
                        await latestHeight(h, spectator, forkId),
                        "premise - the install committed the synced tip"
                    ).to.equal(tip);
                    expect(
                        await startHash(h, spectator, forkId),
                        "the install keeps the newer start"
                    ).to.equal(anchorHash);
                } finally {
                    await stub.restoreStagedCommitEffectHold().request();
                }
            },
            undefined,
            0
        );
    expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
    expect(observed.after.latestHeight).to.equal(tip);
    expect(await startHash(h, spectator, forkId)).to.equal(anchorHash);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * Three participants. The one that writes third from now misses the next
 * two blocks, which the two others author and hold unfinalized. Returns it,
 * the two authors in order, its tip (`head`) and the authors' tip.
 */
async function stageParticipantBehindTail(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 0, { timeConfig: { chainFallbackTime: 60 } });
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const [first, second, silent] = await nextWriters(h, 0, 3);
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    const participant = h.getPeer(silent);
    const restoreGossip = await h.rpcStub.dropNetworkConfirmations(silent);
    for (const index of [first, second])
        await h
            .control(h.getPeer(index))
            .stub.stubSuppressMaybePostBlockOnChain()
            .request();
    const head = await latestHeight(h, participant, forkId);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [first, second],
        waitForFinalization: false
    });
    const authors = [h.getPeer(first), h.getPeer(second)];
    const tip = await latestHeight(h, authors[0], forkId);
    expect(tip, "premise - two missed blocks").to.equal(head + 2);
    return { forkId, participant, authors, head, tip, restoreGossip };
}

/**
 * {@link stageParticipantBehindTail}: the participant's sync of the two
 * missed blocks from the second author waits for its merge, while the first
 * author gossips it another block of its own at the first missed height; the
 * live pipeline accepts it. The first author signed both histories: the
 * participant keeps the accepted block, takes nothing of the sync, stores
 * the conflicting-histories proof against that author and disputes with it
 * (the upload is recorded, not sent). The honest responder gets no verdict.
 */
export async function assertProvableConflictBeforeMergeDisputed(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, participant, authors, head, tip, restoreGossip } =
        await stageParticipantBehindTail(h);
    const [equivocator, responder] = authors;
    const uploads = await h.rpcStub.recordDisputeSubmissions(participant.index);
    let equivocatedHash = "";
    const observed = await observedSyncHeldBeforeMerge(
        h,
        participant,
        responder,
        forkId,
        tip,
        async () => {
            // only the participant learns of the second block: no other
            // peer disputes the fork
            for (const { index } of authors)
                await h.rpcStub.dropNetworkConfirmations(index);
            await restoreGossip();
            equivocatedHash = await gossipEquivocationAt(
                h,
                participant,
                responder,
                forkId,
                head + 1
            );
            expect(
                await uploads.submissions(),
                "premise - the live block alone starts no dispute"
            ).to.deep.equal([]);
        }
    );
    expect(
        observed.replay,
        "premise - the dry run passed the whole tail"
    ).to.deep.equal([
        { isAccepted: true, tipHeight: head + 1 },
        { isAccepted: true, tipHeight: tip }
    ]);
    expect(observed.conflictHeights).to.deep.equal([head + 1]);
    expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Abstained });
    expect(observed.rejections).to.deep.equal([]);
    expect(observed.blacklisted).to.equal(false);
    expect(observed.after.status).to.equal(Status.PARTICIPATING);
    expect(observed.after.latestHeight).to.equal(head + 1);
    expect(
        await h.control(participant).query.getLatestBlockHash(forkId).request(),
        "the accepted live block stays"
    ).to.equal(equivocatedHash);
    await h.assert.storage.honestPeersStoredFraudProof({
        fraudProofType: FraudProofType.ConflictingHistories,
        peerIndices: [participant.index],
        maliciousPeerIndex: equivocator.index
    });
    await waitFor(
        async () => (await uploads.submissions()).length > 0,
        h.event.protocolEventTimeoutMs()
    );
    expect(
        (await uploads.submissions()).map(
            ({ fraudProofParticipants }) => fraudProofParticipants
        )
    ).to.deep.equal([[equivocator.address]]);
    expect(participant.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/** How far a resync of the runtime clock with the chain can move it back. */
const CLOCK_RESYNC_SECONDS = 1;

/**
 * {@link stageParticipantBehindTail}: the participant knows that the first
 * missed block was posted after its author's deadline, and syncs both blocks
 * from the second author. Returns the verdict, what the participant gained,
 * signed and relayed, and whether it forced the late author's timeout.
 */
export async function syncTailWithLatePost(h: MathPeerTestHarness) {
    const { forkId, participant, authors, head, tip } =
        await stageParticipantBehindTail(h);
    const late = await stageLatePostOf(
        h,
        participant,
        authors[1],
        forkId,
        head + 1
    );
    const tasks = await h.rpcStub.recordScheduledTasks(participant.index, {
        suppressPrefix: FORCED_TIMEOUT
    });
    const observed = await observedSync(
        h,
        participant,
        authors[1].address,
        forkId,
        tip
    );
    const forced = (await tasks.tasks()).filter(({ taskName }) =>
        taskName.startsWith(FORCED_TIMEOUT)
    );
    await tasks.restore();
    return {
        verdict: observed.result.verdict,
        isResponderBlacklisted: observed.blacklisted,
        gainedBlocks: observed.after.latestHeight! - head,
        signatures: observed.emissions.signedDigests.length,
        relayed: observed.emissions.broadcasts.length,
        hasForcedAuthorAtOnce:
            forced.length === 1 &&
            forced[0].delayMs === 0 &&
            forced[0].taskName.endsWith(
                `block ${late.height} - participant ${late.author}`
            )
    };
}

/**
 * A pending joiner one height below the served base syncs a tail whose last
 * block it knows as posted after its author's deadline: the dry run stops
 * there, the sync abstains and keeps nothing, and the joiner stays pending.
 */
export async function assertLatePostStopsPendingJoinerSync(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    await joinAsPendingParticipant(h, spectator.index, [0, 1, 2]);
    await stageLatePostOf(h, spectator, responder, forkId, tip);

    const observed = await observedSync(
        h,
        spectator,
        responder.address,
        forkId,
        tip
    );

    expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Abstained });
    expect(
        observed.replay,
        "the dry run appended the block below the late one only"
    ).to.deep.equal([
        { isAccepted: true, tipHeight: tip - 1 },
        { isAccepted: true, tipHeight: tip - 1 }
    ]);
    expect(observed.after).to.deep.equal(observed.before);
    expect(observed.after.status).to.equal(Status.PENDING_PARTICIPANT);
    expect(observed.blacklisted).to.equal(false);
    expectNothingEmitted(observed);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/** The blocks a synced participant relayed: whether it signed each. */
export type RelayedTail = { height: number; isSignedBySelf: boolean }[];

/**
 * {@link stageParticipantBehindTail}. With `isPosted`, their authors post both on chain and the
 * participant's post notices are lost, so its dry run finds the posts on
 * the chain (the blocks are older than the agreement time). It then syncs
 * both from the first author. It is the next writer after the second block
 * alone. Its own queue does not run meanwhile. Returns what it relayed,
 * with heights counted from its tip, and how many messages it signed.
 */
export async function syncTailBeforeOwnTurn(
    h: MathPeerTestHarness,
    isPosted: boolean
): Promise<{ relayed: RelayedTail; signatures: number }> {
    const { forkId, participant, authors, head, tip } =
        await stageParticipantBehindTail(h);
    const [responder] = authors;
    const { stub, query } = h.control(participant);
    await stub.stubHoldCalldataPostedEvents().request();
    const queue = await h.rpcStub.holdScheduledTasks(
        participant.index,
        "BlockQueueManager."
    );
    if (isPosted) {
        for (const [offset, author] of authors.entries()) {
            const block = (await h
                .control(responder)
                .query.getBlockByHeight(forkId, head + 1 + offset)
                .request())!;
            await h.transition.postBlockCalldataOnChainWait(
                author,
                block.encodedSignedBlock
            );
        }
        await waitFor(
            () =>
                h.execOnHost(
                    responder,
                    (sm, args, { Clock }) =>
                        Clock.getTimeInSeconds() >
                        sm.stateProof.getTip(args.forkId)!.block.timestamp +
                            sm.timeConfig.agreementTime +
                            args.clockResyncSeconds,
                    { forkId, clockResyncSeconds: CLOCK_RESYNC_SECONDS }
                ),
            h.event.protocolEventTimeoutMs()
        );
    }
    try {
        const observed = await observedSync(
            h,
            participant,
            responder.address,
            forkId,
            tip
        );
        expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
        expect(observed.after.latestHeight).to.equal(tip);
        expect(await query.getNextToWrite().request()).to.equal(
            participant.address
        );
        return {
            relayed: observed.emissions.broadcasts.map(
                ({ height, isSignedBySelf }) => ({
                    height: height - head,
                    isSignedBySelf
                })
            ),
            signatures: observed.emissions.signedDigests.length
        };
    } finally {
        await queue.release(false);
        await stub.restoreCalldataPostedEvents().request();
    }
}
