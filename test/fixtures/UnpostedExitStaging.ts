// @spec-test-coverage-ignore: unposted-exit staging shared by proof construction, sync and dispute audit cases
import type { MathPeerTestHarness } from "./MathPeerTestHarness";

/** The height `peerIndex` authors or accepts next on the active fork. */
async function nextHeight(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<number> {
    return Number(
        await h
            .control(h.getPeer(peerIndex))
            .query.getNextBlockHeight(h.activeForkId!)
            .request()
    );
}

/**
 * The members author final blocks until it is `writerIndex`'s turn. `members`
 * are the current participants.
 */
export async function authorUntilTurnOf(
    h: MathPeerTestHarness,
    writerIndex: number,
    members: number[]
): Promise<void> {
    const query = h.control(h.getPeer(members[0])).query;
    const writer = h.getPeer(writerIndex).address;
    for (const _member of members) {
        if ((await query.getNextToWrite().request()) === writer) return;
        await h.transition.advanceState({
            count: 1,
            waitForPeers: members,
            waitForFinalization: true
        });
    }
    if ((await query.getNextToWrite().request()) !== writer)
        throw new Error(`Peer ${writerIndex}'s turn did not come`);
}

/**
 * `leaverIndex` leaves on its next turn and its exit snapshot post never
 * runs: the chain anchor stays below the exit, so the exit hop stays in the
 * stored proofs. `members` are the participants before the exit; the rest of
 * them holds the exit block fully signed. Returns the exit block's height
 * and the remaining participants.
 */
export async function leaveUnposted(
    h: MathPeerTestHarness,
    leaverIndex: number,
    members: number[],
    options: { waitForFinalization?: boolean } = {}
): Promise<{ exitHeight: number; remaining: number[] }> {
    const remaining = members.filter((index) => index !== leaverIndex);
    await authorUntilTurnOf(h, leaverIndex, members);
    const exitHeight = await nextHeight(h, remaining[0]);
    await h.rpcStub.recordScheduledTasks(leaverIndex, {
        suppressPrefix: "exit snapshot post"
    });
    await h.transition.participantLeaveStateTransition({
        leaverIndex,
        waitForPeers: remaining,
        waitForFinalization: options.waitForFinalization
    });
    return { exitHeight, remaining };
}
