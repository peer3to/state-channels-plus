// @spec-test-coverage-ignore: staging for the size-triggered snapshot post, exercised by explicit unit and E2E declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { StateSnapshot } from "@/models";
import type { StoredProofSize } from "@/stateManager/snapshotUpdate/sizeTrigger";
import type { SizeTriggeredPost } from "@/stateManager/snapshotUpdate/SnapshotUpdateService";
import type { ForkId } from "@/types/types";
import { authorUntilTurnOf } from "@test/fixtures/UnpostedExitStaging";

/** A dispute upload cap whose half is below the encoded size of one hop of a three-peer channel. */
export const ONE_HOP_ABOVE_HALF_CAP = 1_024;

/**
 * A dispute upload cap whose half is below two hops of a four-peer channel
 * (each hop holds a signed block and a snapshot), and above a dispute that
 * carries no milestone: such a dispute still opens a window.
 */
export const TWO_HOPS_ABOVE_HALF_CAP = 2_048;

/**
 * Starts four peers with `TWO_HOPS_ABOVE_HALF_CAP` and no idle-writer
 * timeout. Peer 3 leaves on its next turn with its snapshot posts
 * suppressed, so no post of its own lands its exit, and the other three
 * author blocks to a final point above the exit: their stored proofs hold
 * the exit hop and the last hop. With `suppressRemainingPosts` their posts send nothing either,
 * and no advance schedules a size-triggered post.
 */
export async function stageKeptExitHop(
    h: MathPeerTestHarness,
    options: { suppressRemainingPosts: boolean }
): Promise<{
    forkId: ForkId;
    leaverIndex: number;
    remainingPeerIndices: number[];
}> {
    await h.lifecycle.start(4, 2, {
        maxDisputeUploadBytes: TWO_HOPS_ABOVE_HALF_CAP
    });
    const forkId = h.activeForkId!;
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const leaverIndex = 3;
    const remainingPeerIndices = [0, 1, 2];
    const suppressed = options.suppressRemainingPosts
        ? h.peers
        : [h.getPeer(leaverIndex)];
    for (const peer of suppressed)
        await h.control(peer).stub.stubPostStateSnapshot().request();
    if (options.suppressRemainingPosts) await suppressSizeTriggeredPosts(h);
    await authorUntilTurnOf(h, leaverIndex, [
        ...remainingPeerIndices,
        leaverIndex
    ]);
    await h.transition.participantLeaveStateTransition({
        leaverIndex,
        waitForFinalization: true
    });
    await h.transition.advanceState({
        count: 3,
        waitForPeers: remainingPeerIndices,
        waitForFinalization: true
    });
    return { forkId, leaverIndex, remainingPeerIndices };
}

/** Peer `peerIndex`'s `getStoredProofSize` of `forkId`, with its final point's height; null without a stored proof. */
export async function storedProofSize(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<(StoredProofSize & { finalHeight: number }) | null> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const size = await sm.stateProofModule.getStoredProofSize(
                args.forkId
            );
            if (!size) return null;
            return {
                hopCount: size.hopCount,
                encodedHopBytes: size.encodedHopBytes,
                finalHeight: size.finalizedSnapshot.blockHeight
            };
        },
        { forkId }
    );
}

/** No advance of any peer's stored proof schedules a size-triggered post; a direct `postWhenStoredProofGrown` still runs. */
export async function suppressSizeTriggeredPosts(
    h: MathPeerTestHarness
): Promise<void> {
    for (const peer of h.peers)
        await h.control(peer).stub.stubSizeTriggeredPost().request();
}

/**
 * Lets the peers of `peerIndices` post again, then runs their
 * `postWhenStoredProofGrown` of `forkId` at once and returns what each did,
 * in the order of `peerIndices`.
 */
export async function postAtOnce(
    h: MathPeerTestHarness,
    peerIndices: number[],
    forkId: ForkId
): Promise<SizeTriggeredPost[]> {
    for (const peerIndex of peerIndices)
        await h
            .control(h.getPeer(peerIndex))
            .stub.restorePostStateSnapshot()
            .request();
    return Promise.all(
        peerIndices.map((peerIndex) =>
            postWhenStoredProofGrown(h, peerIndex, forkId)
        )
    );
}

/** Runs peer `peerIndex`'s `postWhenStoredProofGrown` of `forkId` and returns what it did. */
export function postWhenStoredProofGrown(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<SizeTriggeredPost> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) =>
            sm.snapshotUpdateService.postWhenStoredProofGrown(args.forkId),
        { forkId }
    );
}

/** The chain's current state snapshot of the harness channel: hash, height, fork and participants. */
export async function onChainSnapshot(h: MathPeerTestHarness): Promise<{
    hash: string;
    height: number;
    forkId: string;
    participants: string[];
}> {
    const snapshot = StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
    return {
        hash: String(snapshot.hash),
        height: snapshot.blockHeight,
        forkId: String(snapshot.forkID),
        participants: [...snapshot.snapshotData.participants].map(String)
    };
}
