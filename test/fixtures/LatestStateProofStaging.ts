// @spec-test-coverage-ignore: staging for the dispute construction's single read of the maintained proof
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { ProofScope } from "@/stateProof/StateProofModule";

/**
 * Peer `peerIndex` constructs its dispute from its maintained proof.
 * Returns how many dispute-scope proofs (through the tip, trimmed for
 * upload) construction read, how many proofs of another scope it read, and
 * whether the chain accepts the dispute.
 */
export async function constructDisputeCountingProofBuilds(
    h: MathPeerTestHarness,
    peerIndex: number
) {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const forkId = sm.forkId;
            // record-only: count the proofs construction reads
            const stateProof = sm.stateProof;
            const getProof = stateProof.getProof;
            let builds = 0;
            let otherBuilds = 0;
            stateProof.getProof = (...callArgs) => {
                if (callArgs[1] === args.dispute) builds++;
                else otherBuilds++;
                return getProof.apply(stateProof, callArgs);
            };
            try {
                const { dispute, auditingData } =
                    (await sm.disputeManager["disputeBuilder"].constructDispute(
                        forkId
                    ))!;
                const chain = sm.stateChannelManagerContract;
                const walk = await chain.verifyMilestones.staticCall({
                    channelId: dispute.input.channelId,
                    forkId: dispute.input.forkId,
                    stateProof: dispute.input.stateProof,
                    genesisStateSnapshotData:
                        auditingData.genesisStateSnapshotData,
                    milestoneSnapshots: auditingData.milestoneSnapshots
                });
                const verified =
                    walk.valid &&
                    (await chain.isCorrectLatestState.staticCall(dispute));
                return { builds, otherBuilds, verified };
            } finally {
                stateProof.getProof = getProof;
            }
        },
        { dispute: ProofScope.Dispute },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}
