// @spec-test-coverage-ignore: snapshot post observation shared by the SnapshotUpdateService declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { recordFinalSnapshotPosts as recordPosts } from "./ProofOwnerStaging";
import { waitFor } from "@test/utils/waitFor";

/**
 * `ProofOwnerStaging`'s record of the growth posts a peer runs;
 * `endedWait(count)` resolves once `count` requests were made and each ended.
 */
export async function recordFinalSnapshotPosts(
    h: MathPeerTestHarness,
    peerIndex: number
) {
    const posts = await recordPosts(h, peerIndex);
    return {
        ...posts,
        endedWait: (count: number) =>
            waitFor(async () => {
                const records = await posts.records();
                return (
                    records.length === count &&
                    records.every((record) => record.outcome !== "pending")
                );
            }, h.event.protocolEventTimeoutMs())
    };
}

/** The hash of the peer's final point on its active fork; undefined when it has none. */
export async function finalPointHash(
    h: MathPeerTestHarness,
    peerIndex: number
) {
    return await h.execOnHost(
        h.getPeer(peerIndex),
        (sm) => sm.stateProof.getFinalPoint(sm.forkId)?.snapshot.hash
    );
}

/** How many snapshot posts landed on chain for the channel. */
export async function countSnapshotPosts(
    h: MathPeerTestHarness
): Promise<number> {
    return (
        await h.channelManager.queryFilter(
            h.channelManager.filters.StateSnapshotUpdated(h.channelId)
        )
    ).length;
}
