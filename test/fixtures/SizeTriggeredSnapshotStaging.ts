// @spec-test-coverage-ignore: staging for the size-triggered snapshot post, exercised by explicit unit and E2E declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { StateSnapshot } from "@/models";
import {
    isSnapshotPoster,
    type StoredProofSize
} from "@/stateManager/snapshotUpdate/sizeTrigger";
import type { SizeTriggeredPost } from "@/stateManager/snapshotUpdate/SnapshotUpdateService";
import type { Address, ForkId } from "@/types/types";
import { authorUntilTurnOf } from "@test/fixtures/UnpostedExitStaging";

/**
 * A dispute upload cap whose half is below the encoded size of one hop of
 * a three-peer channel, so the hop count alone decides whether the size
 * trigger is due.
 */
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
 * the exit hop and the last hop. With `suppressRemainingPosts` their posts send nothing either.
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

/** Peer `peerIndex`'s `getStoredProofSize` of `forkId`, with its final point's height and participants; null without a stored proof. */
export async function storedProofSize(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<
    (StoredProofSize & { finalHeight: number; participants: Address[] }) | null
> {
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
                finalHeight: size.finalizedSnapshot.blockHeight,
                participants: (
                    size.finalizedSnapshot.snapshotData.participants as string[]
                ).map((address) => String(address) as Address)
            };
        },
        { forkId }
    );
}

/**
 * The index of the peer among `peerIndices` that posts the final point of
 * peer `readerIndex`'s stored proof on `forkId` (`isSnapshotPoster`).
 */
export async function findSizeTriggerPoster(
    h: MathPeerTestHarness,
    readerIndex: number,
    peerIndices: number[],
    forkId: ForkId
): Promise<number> {
    const size = await storedProofSize(h, readerIndex, forkId);
    if (!size) throw new Error(`peer ${readerIndex} holds no stored proof`);
    const poster = peerIndices.find((peerIndex) =>
        isSnapshotPoster(
            size.participants,
            size.finalHeight,
            h.getPeer(peerIndex).address as Address
        )
    );
    if (poster === undefined)
        throw new Error("no peer of the set posts this final point");
    return poster;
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
