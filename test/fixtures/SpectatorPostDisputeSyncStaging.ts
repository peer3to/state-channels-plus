// @spec-test-coverage-ignore: post-reduction initial-sync staging exercised by explicit SpectatorPostDisputeSync declarations
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status } from "@/types";
import type { Bytes, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { INITIAL_SYNC_RETRY_TASK } from "@test/fixtures/AbortDuringInitialSyncStaging";
import { INITIAL_SYNC_DEADLINE_TASK } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    openSelfRemovalDispute,
    reduceWindowOnChain
} from "@test/fixtures/PinnedSyncStaging";
import type { HeldScheduledTasks } from "@test/harness/actions/rpcStubActions";
import { MIN_TEST_TIME_CONFIG } from "@test/harness/core/testTimeConfig";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** The participants the reduction keeps, in peer order. */
const REMAINING_INDICES = [0, 2, 3];

/** A fresh spectator, not connected yet, whose initial sync will cross a reduction. */
export type SpectatorAcrossReduction = {
    /** The disputed fork, still the chain's snapshot fork. */
    forkId: ForkId;
    /** The fork the chain reduced it to; every remaining participant installed it. */
    reducedForkId: ForkId;
    joiner: Peer;
    remaining: Peer[];
    /**
     * Each remaining participant's encoded payload for the disputed fork's
     * head, served before the dispute: it names no dispute window.
     */
    stalePayloads: string[];
    /** The arrival times (ms) of the spectate requests at each remaining participant. */
    arrivals: () => Promise<number[][]>;
    aborts: () => number;
    /** Which remaining participants the joiner blacklisted. */
    blacklistedByJoiner: () => Promise<boolean[]>;
    agreementMs: number;
    /** Lets the initial-sync deadline run; call it before the spectator connects. */
    allowDeadline: () => Promise<void>;
    /** Sends the parked adoption posts and ends the joiner's held disposal. */
    release: () => Promise<void>;
};

/**
 * Four participants and two final blocks. Peer 1's self-removal dispute is
 * reduced on chain and the others install the reduced fork, but every post
 * that would move the chain's snapshot onto it is parked at its send: the
 * chain's snapshot stays on the disputed fork, so an initial sync that
 * starts now crosses a reduction. A fresh spectator is created, isolated
 * from peer 1: the chain's snapshot still lists it as a participant. Its
 * initial-sync deadline runs only after `allowDeadline`, so the sync flow
 * alone decides whether it aborts; the disposal an abort starts is held.
 */
export async function stageSpectatorAcrossReduction(
    h: MathPeerTestHarness
): Promise<SpectatorAcrossReduction> {
    await h.lifecycle.start(4, 0);
    await h.transition.advanceState({ count: 2 });
    await h.assert.sync.peersInSyncWait();
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const forkId = h.activeForkId!;
    const remaining = REMAINING_INDICES.map((index) => h.getPeer(index));
    const head = await h
        .control(remaining[0])
        .query.getLatestBlockHeight(forkId)
        .request();
    const stalePayloads: string[] = [];
    for (const peer of remaining) {
        const served = await h
            .control(peer)
            .spectate.generateSyncPayload(h.channelId, forkId, head!)
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
        expect(served, "each participant serves its head").to.not.equal(null);
        stalePayloads.push(served!.encodedSyncPayload);
    }
    for (const peer of h.peers)
        await h.control(peer).stub.stubHoldSnapshotPostSend(true).request();
    const joiner = h.getPeer((await h.join.createSpectatorPeer()).index);
    const removed = h.getPeer(1);
    for (const [from, to] of [
        [joiner, removed],
        [removed, joiner]
    ])
        await h
            .control(from)
            .network.blacklistAndDisconnectPeerByAddress(to.address)
            .request();
    await openSelfRemovalDispute(h);
    const reducedForkId = await reduceAndInstall(h, forkId, remaining);
    expect(
        String((await h.channelManager.getStateSnapshot(h.channelId)).forkId),
        "premise - the chain's snapshot stays on the disputed fork"
    ).to.equal(forkId);
    const readArrivals = await Promise.all(
        remaining.map((peer) => recordSpectateRequestArrivals(h, peer))
    );
    const suppressedDeadline = await h.rpcStub.recordScheduledTasks(
        joiner.index,
        { suppressPrefix: INITIAL_SYNC_DEADLINE_TASK }
    );
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(joiner.index);
    return {
        forkId,
        reducedForkId,
        joiner,
        remaining,
        stalePayloads,
        arrivals: () => Promise.all(readArrivals.map((read) => read())),
        aborts: () => joiner.eventSpies.onAbort?.callCount ?? 0,
        blacklistedByJoiner: () =>
            Promise.all(
                remaining.map((peer) =>
                    h
                        .control(joiner)
                        .query.isBlacklisted(peer.address)
                        .request()
                )
            ),
        agreementMs: await h.execOnHost(
            joiner,
            (sm) => sm.timeConfig.agreementTime * 1000
        ),
        allowDeadline: suppressedDeadline.restore,
        release: async () => {
            for (const peer of h.peers.slice(0, 4))
                await h
                    .control(peer)
                    .stub.restoreSnapshotPostSend()
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            await releaseDisposal();
        }
    };
}

/** Hold the spectator's next asks and its sync deadline, for a chosen order. */
export async function holdFinalAskAndDeadline(
    h: MathPeerTestHarness,
    { joiner }: Pick<SpectatorAcrossReduction, "joiner">
): Promise<Record<"retry" | "deadline", HeldScheduledTasks>> {
    return {
        retry: await h.rpcStub.holdScheduledTasks(
            joiner.index,
            INITIAL_SYNC_RETRY_TASK
        ),
        deadline: await h.rpcStub.holdScheduledTasks(
            joiner.index,
            INITIAL_SYNC_DEADLINE_TASK
        )
    };
}

/** Every participant was asked once, and the first replier's final ask is held. */
export async function waitForFinalAskHeld(
    h: MathPeerTestHarness,
    staged: Pick<SpectatorAcrossReduction, "arrivals">,
    retry: HeldScheduledTasks
): Promise<void> {
    await waitFor(
        async () =>
            (await staged.arrivals()).every((atMs) => atMs.length === 1) &&
            (await retry.heldCount()) === 1,
        h.event.protocolEventTimeoutMs()
    );
}

/** The spectator aborted once and blacklisted `blacklisted` participants. */
export async function expectSpectatorAbortedOnce(
    h: MathPeerTestHarness,
    staged: Pick<SpectatorAcrossReduction, "aborts" | "blacklistedByJoiner">,
    blacklisted = 0
): Promise<void> {
    await waitFor(() => staged.aborts() > 0, h.event.protocolEventTimeoutMs());
    expect(staged.aborts()).to.equal(1);
    expect((await staged.blacklistedByJoiner()).filter(Boolean)).to.have.length(
        blacklisted
    );
}

/** When the staged reduction replaced the disputed fork (chain seconds). */
export async function changedAt(
    h: MathPeerTestHarness,
    staged: SpectatorAcrossReduction
): Promise<number> {
    return Number((await h.query.killPeriod(staged.forkId)).killPeriodEnd);
}

/**
 * Every participant serves the replaced fork. The spectator connects, its
 * syncs end with `verdicts` in order, the last one a rejection: it
 * blacklists that peer alone and aborts once. `whileInGrace` runs once
 * every participant was asked.
 */
export async function expectOutdatedForkVerdicts(
    h: MathPeerTestHarness,
    staged: Pick<
        SpectatorAcrossReduction,
        | "joiner"
        | "remaining"
        | "stalePayloads"
        | "aborts"
        | "blacklistedByJoiner"
    >,
    verdicts: SyncVerdict[],
    whileInGrace?: () => Promise<void>
): Promise<void> {
    const restore = await serveDisputedFork(h, staged);
    const { index } = staged.joiner;
    const restoreRecorder = await h.rpcStub.recordSpectateSync(index, {
        forward: true
    });
    const settles = () => h.rpcStub.spectateSyncSettles(index);
    try {
        await h.join.connectSpectator(staged.joiner);
        if (whileInGrace) {
            await waitFor(
                async () => (await settles()).length === verdicts.length - 1,
                h.event.protocolEventTimeoutMs()
            );
            await whileInGrace();
        }
        await expectSpectatorAbortedOnce(h, staged, 1);
        expect(
            (await settles()).map(({ result }) => result.verdict)
        ).to.deep.equal(verdicts);
    } finally {
        await restoreRecorder();
        await restore();
    }
}

/**
 * Sets the agreement time of `requester` alone so that its grace period for
 * the fork replaced at `changedAt` (chain seconds) ends `seconds` from now.
 * Returns the runtime-clock time (ms) before which it cannot end.
 */
export async function endGracePeriodIn(
    h: MathPeerTestHarness,
    requester: Peer,
    changedAt: number,
    seconds: number
): Promise<number> {
    return h.execOnHost(
        requester,
        (sm, args, { Clock }) => {
            const now = Clock.getTimeInSeconds();
            sm.timeConfig = {
                ...sm.timeConfig,
                agreementTime: now + args.seconds - args.changedAt
            };
            return Math.floor(Date.now() / 1000 + args.seconds) * 1000;
        },
        { changedAt, seconds }
    );
}

/** `peers` answer every sync request with their payload of the disputed fork. Returns the restore. */
export async function serveDisputedFork(
    h: MathPeerTestHarness,
    staged: Pick<SpectatorAcrossReduction, "remaining" | "stalePayloads">,
    blocksAhead = 0
): Promise<(peers?: Peer[]) => Promise<void>> {
    for (const [offset, peer] of staged.remaining.entries()) {
        const payload = Codec.decode(
            staged.stalePayloads[offset] as Bytes,
            Type.SyncPayload
        );
        payload.chainBlock = BigInt(payload.chainBlock) + BigInt(blocksAhead);
        await h
            .control(peer)
            .stub.stubSpectatePayload(
                String(Codec.encode(payload, Type.SyncPayload))
            )
            .request();
    }
    return async (peers = staged.remaining) => {
        for (const peer of peers)
            await h.control(peer).stub.restoreSpectateStaleProof().request();
    };
}

/**
 * Four participants; a dispute removes one, the others finalize blocks on
 * the successor fork and post its snapshot past genesis, which clears the
 * replaced fork's window. A fresh spectator is created, not connected, with
 * its initial-sync deadline and disposal held. `postAgain` posts one more
 * snapshot of the successor.
 */
export async function stageSpectatorAfterClearedWindow(h: MathPeerTestHarness) {
    await h.lifecycle.start(4, 2);
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const removedIndex = (await h.query.getNextPeerToWrite()).index;
    const payloads = await Promise.all(
        h.peers.map((peer) =>
            h
                .control(peer)
                .spectate.generateSyncPayload(h.channelId, forkId, 2)
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() })
        )
    );
    const joiner = h.getPeer((await h.join.createSpectatorPeer()).index);
    h.contextApi.markAfkPeer({ afkPeerIndex: joiner.index });
    const remaining = h.peers.filter(
        ({ index }) => index !== removedIndex && index !== joiner.index
    );
    const waitForPeers = remaining.map(({ index }) => index);
    const { newForkId } = await h.scenario.disputeWithReduction({
        maliciousPeerIndex: removedIndex,
        honestPeerIndices: waitForPeers
    });
    for (const index of waitForPeers)
        await h.rpcStub.suppressTimeoutCheck(index);
    const readSnapshot = () => h.channelManager.getStateSnapshot(h.channelId);
    await waitFor(
        async () => (await readSnapshot()).forkId === newForkId,
        h.event.protocolEventTimeoutMs()
    );
    const postAgain = async () => {
        await h.transition.advanceState({
            count: 1,
            waitForPeers,
            waitForFinalization: true
        });
        await h.transition.postSnapshotWait({
            peerIndex: waitForPeers[0],
            forkId: String(newForkId)
        });
        return Number((await readSnapshot()).timestamp);
    };
    const postedAt = await postAgain();
    expect(
        (await h.query.killPeriod(forkId)).windowExists,
        "premise - the replaced fork's window is cleared"
    ).to.equal(false);
    await h.rpcStub.recordScheduledTasks(joiner.index, {
        suppressPrefix: INITIAL_SYNC_DEADLINE_TASK
    });
    const release = await h.rpcStub.holdRuntimeDisposal(joiner.index);
    return {
        joiner,
        remaining,
        stalePayloads: remaining.map(
            ({ index }) => payloads[index]!.encodedSyncPayload
        ),
        postedAt,
        postAgain,
        aborts: () => joiner.eventSpies.onAbort?.callCount ?? 0,
        blacklistedByJoiner: () =>
            Promise.all(
                remaining.map((peer) =>
                    h
                        .control(joiner)
                        .query.isBlacklisted(peer.address)
                        .request()
                )
            ),
        release
    };
}

/**
 * The peers answer every sync request that they are still syncing (a
 * responder in OPENED does). Returns the restore of their status.
 */
export async function answerStillSyncing(
    h: MathPeerTestHarness,
    peers: Peer[]
): Promise<() => Promise<void>> {
    const statuses = await Promise.all(
        peers.map((peer) => h.control(peer).query.getStatus().request())
    );
    for (const peer of peers)
        await h.rpcStub.setPeerStatus(peer.index, Status.OPENED);
    return async () => {
        for (const [offset, peer] of peers.entries())
            await h.rpcStub.setPeerStatus(peer.index, statuses[offset]);
    };
}

/**
 * Wait until the kill period of `forkId` ended, reduce it on chain and wait
 * until each of `remaining` installed the reduced fork; returns it.
 */
async function reduceAndInstall(
    h: MathPeerTestHarness,
    forkId: ForkId,
    remaining: Peer[]
): Promise<ForkId> {
    await waitFor(
        async () => (await h.query.killPeriod(forkId)).isExpired,
        h.event.protocolEventTimeoutMs() * 2
    );
    await reduceWindowOnChain(h, 0, forkId);
    const reducedForkId = (await h.query.reducedForkOnChain(forkId)) as ForkId;
    await waitFor(
        async () =>
            (
                await Promise.all(
                    remaining.map((peer) =>
                        h.control(peer).query.getForkId().request()
                    )
                )
            ).every((id) => id === reducedForkId),
        h.event.protocolEventTimeoutMs()
    );
    return reducedForkId;
}

/**
 * Three participants and a synced spectator that sends its JOIN: the
 * submission is held before it reaches the chain, so the joiner is a
 * locally pending participant that the chain does not hold yet. Peer 1
 * opens a valid self-removal dispute, still in its kill period. Returns the
 * joiner, peer 0 (the responder), the held JOIN and its release.
 */
export async function stagePendingJoinerOnDisputedFork(h: MathPeerTestHarness) {
    // the responder audits the dispute before it can serve the open window
    const prepared = await h.scenario.syncSpectatorAndPrepareJoin(2, {
        timeConfig: { evidenceTime: MIN_TEST_TIME_CONFIG.evidenceTime }
    });
    const joiner = h.getPeer(prepared.joiner.index);
    const forkId = h.activeForkId!;
    const releaseJoin = await h.rpcStub.holdMembershipSubmission(
        joiner.index,
        "joinChannel"
    );
    const join = joiner.p2pInstance.p2pSigner
        .joinChannel(
            prepared.confirmation,
            prepared.expectedSnapshotHash,
            prepared.expectedForkId
        )
        .catch(() => false);
    const { query, stub } = h.control(joiner);
    await waitFor(
        async () =>
            (await stub.getHeldMembershipReceiptCount().request()) === 1,
        h.event.protocolEventTimeoutMs()
    );
    // premise - the local status is pending; the chain holds no JOIN
    expect(await query.getStatus().request()).to.equal(
        Status.PENDING_PARTICIPANT
    );
    await openSelfRemovalDispute(h);
    expect(
        await h.query.killPeriod(forkId),
        "premise - the kill period is open"
    ).to.include({ isExpired: false });
    return { forkId, joiner, responder: h.getPeer(0), join, releaseJoin };
}

/**
 * Peer `peerIndex` opens a valid self-removal dispute on `forkId` (a
 * reduced fork it installed); returns once the chain holds the window.
 */
export async function openSelfRemovalDisputeOn(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<void> {
    await h.control(h.getPeer(peerIndex)).dispute.setForceExit(true).request();
    await h.tamper.postTamperedDispute(peerIndex, () => {}, {
        markMalicious: false,
        forkId
    });
    await waitFor(
        async () => (await h.query.killPeriod(forkId)).windowExists,
        h.event.protocolEventTimeoutMs()
    );
}

/** Host state of the spectate-request arrival recorder on a responder. */
type RequestArrivals = { atMs: number[] };

/**
 * Record when each spectate request reaches `responder` (its runtime
 * clock, in ms); the answer is unchanged. Returns a reader.
 */
async function recordSpectateRequestArrivals(
    h: MathPeerTestHarness,
    responder: Peer
): Promise<() => Promise<number[]>> {
    await h.execOnHost(responder, (sm) => {
        const service = sm.p2pManager.localRpc
            .spectateService as typeof sm.p2pManager.localRpc.spectateService & {
            requestArrivals?: RequestArrivals;
        };
        const arrivals: RequestArrivals = { atMs: [] };
        service.requestArrivals = arrivals;
        const create = service.createRPCMethods.bind(service);
        service.createRPCMethods = (transport) => {
            const methods = create(transport);
            const answer = methods.onSpectateRequest.bind(methods);
            methods.onSpectateRequest = (syncRequest) => {
                arrivals.atMs.push(Date.now());
                return answer(syncRequest);
            };
            return methods;
        };
        return true;
    });
    return () =>
        h.execOnHost(
            responder,
            (sm) =>
                (
                    sm.p2pManager.localRpc
                        .spectateService as typeof sm.p2pManager.localRpc.spectateService & {
                        requestArrivals?: RequestArrivals;
                    }
                ).requestArrivals?.atMs ?? []
        );
}

/** The first pass of a spectator's initial sync with each participant's answer under the test's control. */
export type HeldFirstPass = {
    /** The participant the spectator asked first; its request is parked. */
    first: Peer;
    /** The other remaining participants, in peer order. */
    others: Peer[];
    /** The participants whose request is parked or was answered. */
    asked: () => Promise<Peer[]>;
    /** Let `peer` answer its parked request and every later one from its state now. */
    answer: (peer: Peer) => Promise<void>;
};

/**
 * Every participant answers a sync request only once the test lets it, from
 * its state at that time. The spectator connects; returns once its first
 * request is parked at a participant.
 */
export async function connectWithHeldFirstPass(
    h: MathPeerTestHarness,
    staged: SpectatorAcrossReduction
): Promise<HeldFirstPass> {
    for (const peer of staged.remaining)
        await h.control(peer).stub.holdSpectateResponses(false, true).request();
    const answered = new Set<Peer>();
    const asked = async () => {
        const counts = await Promise.all(
            staged.remaining.map((peer) =>
                h.control(peer).stub.getHeldSpectateResponseCount().request()
            )
        );
        return staged.remaining.filter(
            (peer, offset) => counts[offset] > 0 || answered.has(peer)
        );
    };
    await h.join.connectSpectator(staged.joiner);
    await waitFor(
        async () => (await asked()).length > 0,
        h.event.protocolEventTimeoutMs()
    );
    const [first, ...more] = await asked();
    expect(more, "one participant is asked at a time").to.deep.equal([]);
    return {
        first,
        others: staged.remaining.filter((peer) => peer !== first),
        asked,
        answer: async (peer) => {
            answered.add(peer);
            await h.control(peer).stub.releaseSpectateResponses().request();
        }
    };
}
