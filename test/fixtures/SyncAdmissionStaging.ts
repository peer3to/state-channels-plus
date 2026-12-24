// @spec-test-coverage-ignore: sync admission staging exercised by explicit SpectateService declarations
import StateSnapshot from "@/models/StateSnapshot";
import { isResponderSyncingResponse } from "@/rpc/network/services/spectate/syncMessages";
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { getProofBytes } from "@/stateProof/ProofBuilder";
import { Status, type SyncPayload } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { Config } from "@/utils/config";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    applyServedSyncPayload,
    fetchServedSyncPayload
} from "@test/fixtures/PinnedSyncStaging";
import { stageHeldSuccessorAdoption } from "@test/fixtures/SettledAdoptionStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** What a requester did with a reshaped served payload. */
export type SyncAdmissionOutcome = {
    accepted: boolean;
    rejections: string[];
    isResponderBlacklisted: boolean;
    /** the sync's first chain read (the on-chain snapshot) */
    snapshotReads: number;
    /** the state-proof walks: the chain tier's and the one from a trusted start */
    walkReads: number;
    /** the reshaped payload's last milestone index */
    lastMilestoneIndex: number;
};

/**
 * Three peers, three blocks. Peer 0 serves its sync payload of the active
 * fork; `reshape` changes it; peer 2 applies it as peer 0's answer while its
 * on-chain snapshot reads (the sync's first chain read) and its state-proof
 * walks (the chain tier's and the one from a trusted start) are observed,
 * locally and on chain.
 */
export async function applyReshapedSyncPayload(
    h: MathPeerTestHarness,
    reshape: (payload: SyncPayload) => void,
    configOverrides?: Partial<Config>
): Promise<SyncAdmissionOutcome> {
    await h.lifecycle.start(3, 3, { configOverrides });
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const requester = h.getPeer(2);
    const payload = await fetchServedSyncPayload(
        h,
        requester,
        responder,
        forkId
    );
    reshape(payload);
    const snapshotReads = await h.chainReads.observe(
        requester.index,
        "getStateSnapshot"
    );
    const walkReads = await h.chainReads.observe(
        requester.index,
        "verifyMilestones"
    );
    const trustedStartWalkReads = await h.chainReads.observe(
        requester.index,
        "verifyMilestonesFromTrustedStart"
    );
    try {
        const { accepted, rejections } = await applyServedSyncPayload(
            h,
            requester,
            responder,
            forkId,
            payload
        );
        const reads = async (observed: typeof snapshotReads) => {
            const { local, chain } = await observed.observation();
            return local.reads + chain.reads;
        };
        return {
            accepted,
            rejections,
            isResponderBlacklisted: await h
                .control(requester)
                .query.isBlacklisted(responder.address)
                .request(),
            snapshotReads: await reads(snapshotReads),
            walkReads:
                (await reads(walkReads)) + (await reads(trustedStartWalkReads)),
            lastMilestoneIndex: payload.stateProof.milestones.length - 1
        };
    } finally {
        await snapshotReads.restore();
        await walkReads.restore();
        await trustedStartWalkReads.restore();
    }
}

/** The last milestone padded to `blocks` blocks with copies of its last block. */
export function withLastMilestoneBlocks(
    blocks: number
): (payload: SyncPayload) => void {
    return (payload) => {
        const run = payload.stateProof.milestones.at(-1)!.blockConfirmations;
        expect(run.length, "premise: a shorter served milestone").to.be.below(
            blocks
        );
        while (run.length < blocks) run.push(run.at(-1)!);
    };
}

/**
 * The proof's first block padded with zero bytes until the whole encoded
 * proof (`getProofBytes`, the measure the requester admits) is `proofBytes`
 * bytes.
 */
export function withProofBytes(
    proofBytes: number
): (payload: SyncPayload) => void {
    return (payload) => {
        const { milestones } = payload.stateProof;
        const padding = proofBytes - getProofBytes(milestones);
        expect(padding, "premise: a smaller served proof").to.be.above(0);
        const signedBlock = milestones[0].blockConfirmations[0].signedBlock;
        signedBlock.encodedBlock = ethers.concat([
            signedBlock.encodedBlock,
            new Uint8Array(padding)
        ]);
        expect(getProofBytes(milestones), "premise: the staged proof").to.equal(
            proofBytes
        );
    };
}

/**
 * The start snapshot filled with extra participants until its encoding is
 * `snapshotBytes` bytes (one ABI word each).
 */
export function withStartSnapshotBytes(
    snapshotBytes: number
): (payload: SyncPayload) => void {
    return (payload) => {
        const snapshot = payload.latestForkGenesisSnapshot;
        const encodedBytes = () =>
            ethers.dataLength(Codec.encode(snapshot, Type.StateSnapshot));
        const extra =
            (snapshotBytes - encodedBytes()) /
            ethers.getBytes(ethers.ZeroHash).length;
        expect(extra, "premise: a smaller served snapshot").to.be.above(0);
        snapshot.snapshotData.participants = [
            ...snapshot.snapshotData.participants,
            ...Array.from({ length: extra }, (_, index) =>
                ethers.zeroPadValue(ethers.toBeHex(index + 1), 20)
            )
        ];
        expect(encodedBytes(), "premise: the staged snapshot").to.equal(
            snapshotBytes
        );
    };
}

/**
 * Three peers, three blocks. Peer 0's own proof stands above the sync
 * admission limits (its byte limit lowered to one byte below its built
 * proof, as an over-grown proof whose snapshot post is still on its way
 * stands). Peer 2 asks it for the fork's state: it answers still syncing
 * with no proof, and peer 2's sync from it ends with no verdict and its
 * view unchanged. Peer 2 then syncs from peer 1. Back within the limits,
 * peer 0 serves its proof again.
 */
export async function assertOverLimitResponderAnswersStillSyncing(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 3);
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const other = h.getPeer(1);
    const requester = h.getPeer(2);
    const stub = h.control(responder).stub;
    const timeoutMs = h.event.protocolEventTimeoutMs();
    const limit = await stub.stubSyncProofBytesBelowOwnProof(forkId).request();
    try {
        expect(
            limit.proofBytes,
            "premise - the responder's own proof is above its admission limit"
        ).to.be.above(limit.syncProofBytes);

        expect(
            await requestLatestState(h, requester, responder),
            "still syncing, no proof sent"
        ).to.equal(undefined);

        const observed = await h
            .control(requester)
            .stub.observeSync(responder.address, forkId, null)
            .request({ timeoutMs });
        expect(observed.result.verdict).to.equal(SyncVerdict.ResponderSyncing);
        expect(observed.rejections).to.deep.equal([]);
        expect(observed.blacklisted).to.equal(false);
        expect(observed.replay).to.deep.equal([]);
        expect(observed.after).to.deep.equal(observed.before);

        const fromOther = await h
            .control(requester)
            .stub.observeSync(other.address, forkId, null)
            .request({ timeoutMs });
        expect(
            fromOther.result.verdict,
            "another responder serves the state"
        ).to.equal(SyncVerdict.Verified);
        expect(fromOther.blacklisted).to.equal(false);
    } finally {
        await stub.restoreSyncProofBytes().request();
    }
    expect(
        await requestLatestState(h, requester, responder),
        "back within the limits, the responder serves its proof"
    ).to.not.equal(undefined);
    expect(
        await h
            .control(requester)
            .query.isBlacklisted(responder.address)
            .request()
    ).to.equal(false);
}

/**
 * Three peers, three blocks. Peer 0's own proof stands above the sync
 * admission limits, as in {@link assertOverLimitResponderAnswersStillSyncing}.
 * Participant 2 asks it for the fork pinned to peer 0's tip height: peer 0
 * answers still syncing, which fails the requested height whatever the
 * reason. Participant 2 rejects and blacklists peer 0 with no strike, keeps
 * its view and does not abort.
 */
export async function assertOverLimitResponderFailsPinnedTarget(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 3);
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const requester = h.getPeer(2);
    const stub = h.control(responder).stub;
    const timeoutMs = h.event.protocolEventTimeoutMs();
    const height = await h.execOnHost(
        responder,
        async (sm) => sm.stateProof.getNextBlockHeight(sm.forkId) - 1
    );
    const limit = await stub.stubSyncProofBytesBelowOwnProof(forkId).request();
    try {
        expect(
            limit.proofBytes,
            "premise - the responder's own proof is above its admission limit"
        ).to.be.above(limit.syncProofBytes);
        const requesterQuery = h.control(requester).query;
        expect(
            await requesterQuery.isBlacklisted(responder.address).request(),
            "premise - the responder is not blacklisted before the sync"
        ).to.equal(false);

        const observed = await h
            .control(requester)
            .stub.observeSync(responder.address, forkId, height)
            .request({ timeoutMs });
        expect(observed.result.verdict).to.equal(SyncVerdict.Rejected);
        expect(observed.rejections).to.deep.equal([
            "still syncing against the requested height"
        ]);
        expect(observed.blacklisted).to.equal(true);
        expect(observed.replay).to.deep.equal([]);
        expect(observed.after).to.deep.equal(observed.before);
        expect(
            await requesterQuery.getStrikes(responder.address).request()
        ).to.equal(0);
        expect(await requesterQuery.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
        expect(requester.eventSpies.onAbort?.called ?? false).to.equal(false);
    } finally {
        await stub.restoreSyncProofBytes().request();
    }
}

/** `count` made-up dispute windows on the active fork: only their count is judged. */
export function withDisputeWindows(
    count: number
): (payload: SyncPayload) => void {
    return (payload) => {
        const { forkId } = payload.latestForkGenesisSnapshot;
        payload.disputeWindows = Array.from({ length: count }, () => ({
            forkId: String(forkId),
            reducedForkId: ethers.id("a reduced fork"),
            reduction: []
        }));
    };
}

/**
 * The encoded state padded with zero bytes until the whole encoded answer is
 * `answerBytes` bytes.
 */
export function withAnswerBytes(
    answerBytes: number
): (payload: SyncPayload) => void {
    return (payload) => {
        const encodedBytes = () =>
            ethers.dataLength(Codec.encode(payload, Type.SyncPayload));
        const padding = answerBytes - encodedBytes();
        expect(padding, "premise: a smaller served answer").to.be.above(0);
        payload.latestFinalizedEncodedState = ethers.concat([
            payload.latestFinalizedEncodedState,
            new Uint8Array(padding)
        ]);
        expect(encodedBytes(), "premise: the staged answer").to.equal(
            answerBytes
        );
    };
}

/**
 * Three peers, three blocks. Peer 0's own encoded answer is one byte above
 * its limit: it answers still syncing. With the limit at exactly its size it
 * serves the answer.
 */
export async function assertResponderAboveAnswerLimitAnswersStillSyncing(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 3);
    const [responder, requester] = [h.getPeer(0), h.getPeer(2)];
    const { stub } = h.control(responder);
    const served = await requestLatestState(h, requester, responder);
    expect(served, "premise - served within the default limit").to.not.equal(
        undefined
    );
    const answerBytes = ethers.dataLength(
        Codec.encode(served!, Type.SyncPayload)
    );
    const limit = await stub.setMaxSyncAnswerBytes(answerBytes - 1).request();
    try {
        expect(
            await requestLatestState(h, requester, responder),
            "still syncing"
        ).to.equal(undefined);
        await stub.setMaxSyncAnswerBytes(answerBytes).request();
        expect(
            await requestLatestState(h, requester, responder),
            "served at exactly the limit"
        ).to.not.equal(undefined);
    } finally {
        await stub.setMaxSyncAnswerBytes(limit).request();
    }
}

/** One milestone snapshot more than the proof has milestones. */
export function withExcessMilestoneSnapshot(payload: SyncPayload): void {
    payload.milestoneSnapshots.push(payload.latestForkGenesisSnapshot);
}

/** `responder`'s answer to `requester` for the channel's latest state: its payload, undefined when it answers still syncing. */
async function requestLatestState(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer
): Promise<SyncPayload | undefined> {
    const timeoutMs = h.event.protocolEventTimeoutMs();
    const response = await h.execOnHost(
        requester,
        (sm, args) =>
            sm.p2pManager.remoteRpc.spectateService
                .onSpectateRequest({ channelId: sm.channelId })
                .request(args.responder, { timeoutMs: args.timeoutMs }),
        { responder: responder.address, timeoutMs },
        { timeoutMs }
    );
    if (isResponderSyncingResponse(response)) {
        expect(
            response,
            "still syncing carries no payload"
        ).to.not.have.property("encodedSyncPayload");
        return undefined;
    }
    return Codec.decode(response.encodedSyncPayload!, Type.SyncPayload);
}

async function readChainForkId(h: MathPeerTestHarness): Promise<ForkId> {
    return StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    ).forkID;
}

/**
 * No dispute window is allowed in a sync answer. The chain reduced a fork,
 * and the reducer's post of the successor's snapshot is held at its send,
 * so one window stands above the chain's snapshot. A participant asked for
 * its state answers still syncing and posts that snapshot itself; asked
 * again, it serves its proof with no window.
 */
export async function assertResponderAboveWindowLimitAdoptsFork(
    h: MathPeerTestHarness
): Promise<void> {
    const held = await stageHeldSuccessorAdoption(h, {
        configOverrides: { MAX_SYNC_DISPUTE_WINDOWS: 0 }
    });
    const [requester, responder] = [h.getPeer(2), h.getPeer(3)];
    const timeoutMs = h.event.protocolEventTimeoutMs();
    try {
        await waitFor(
            async () =>
                (await h.control(responder).query.getForkId().request()) ===
                held.successorForkId,
            timeoutMs
        );
        expect(await readChainForkId(h), "premise - not adopted yet").to.equal(
            held.sourceForkId
        );

        expect(
            await requestLatestState(h, requester, responder),
            "still syncing"
        ).to.equal(undefined);

        await waitFor(
            async () => (await readChainForkId(h)) === held.successorForkId,
            timeoutMs
        );
        const payload = await requestLatestState(h, requester, responder);
        expect(payload?.disputeWindows).to.deep.equal([]);
        expect(payload?.latestForkGenesisSnapshot.forkId).to.equal(
            held.successorForkId
        );
    } finally {
        await held.release();
    }
}

/**
 * As in {@link assertResponderAboveWindowLimitAdoptsFork}, one window stands
 * above the chain's snapshot. A spectator synced through that window; then
 * its limit drops to none. Asked for its state, it answers still syncing
 * and sends no snapshot post: only a participant moves the chain.
 */
export async function assertSpectatorAboveWindowLimitPostsNothing(
    h: MathPeerTestHarness
): Promise<void> {
    const held = await stageHeldSuccessorAdoption(h);
    let restoreLimit: (() => Promise<unknown>) | undefined;
    try {
        const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
        const sends = await h.rpcStub.failFirstAdoptionPost(spectator.index, 0);
        expect(
            await h.control(spectator).query.getForkId().request(),
            "premise - the spectator is on the successor"
        ).to.equal(held.successorForkId);
        expect(
            (await requestLatestState(h, h.getPeer(2), spectator))
                ?.disputeWindows,
            "premise - within the limit the spectator serves the window"
        ).to.have.length(1);

        const { stub } = h.control(spectator);
        const limit = await stub.setMaxSyncDisputeWindows(0).request();
        restoreLimit = () => stub.setMaxSyncDisputeWindows(limit).request();
        expect(
            await requestLatestState(h, h.getPeer(2), spectator),
            "still syncing"
        ).to.equal(undefined);
        // a post is marked as pending before the answer is sent
        expect(
            await h.execOnHost(
                spectator,
                (sm) =>
                    sm.reductionManager["reductionExecutor"]["adoptingForks"]
                        .size
            ),
            "no pending snapshot post"
        ).to.equal(0);
        expect(await sends.recorded(), "no snapshot post").to.deep.equal([]);
        expect(await readChainForkId(h)).to.equal(held.sourceForkId);
        expect(await h.control(spectator).query.getStatus().request()).to.equal(
            Status.SYNCED
        );
    } finally {
        await restoreLimit?.();
        await held.release();
    }
}
