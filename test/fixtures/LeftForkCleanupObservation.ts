// @spec-test-coverage-ignore: left-fork cleanup observation shared by the ReductionManager cleanup tests
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { ForkId } from "@/types/types";

/** What a node keeps of a left fork, read before the chain's finality of its reduction. */
export type LeftForkView = {
    holdsFork: boolean;
    isDeleted: boolean;
    storedDisputeCount: number;
    hasTimeout: boolean;
    /** read on chain after the local state above */
    isReductionFinal: boolean;
};

/**
 * Reads on `peerIndex` what it keeps of the left fork `forkId`: its proof or
 * audit results, its stored disputes of the fork's on-chain window and its
 * timeout. The chain's finality of the reduction is read after them, so a
 * view held with `isReductionFinal: false` was held before finality.
 */
export async function observeLeftFork(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<LeftForkView> {
    const commitments = await h.channelManager.getWindowCommitments(
        h.channelId,
        forkId
    );
    return await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, { forkId, commitments }) => {
            const holdsFork = sm.stateProof.holdsFork(forkId);
            const isDeleted = sm.reductionManager.isDeletedReducedFork(forkId);
            const storedDisputeCount = commitments.filter(
                (commitment) =>
                    sm.storage.disputes.getDispute(commitment) !== undefined
            ).length;
            const hasTimeout =
                sm.storage.timeout.getTimeout(forkId) !== undefined;
            const isReductionFinal =
                await sm.stateChannelManagerContract.isReduceChallengePeriodExpired(
                    sm.channelId,
                    forkId
                );
            return {
                holdsFork,
                isDeleted,
                storedDisputeCount,
                hasTimeout,
                isReductionFinal
            };
        },
        { forkId, commitments: [...commitments] }
    );
}
