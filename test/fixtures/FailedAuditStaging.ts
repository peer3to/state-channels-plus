// @spec-test-coverage-ignore: failed-audit staging exercised by explicit DisputeValidationService declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { ForkId } from "@/types/types";
import { committedDisputes } from "@test/fixtures/EvidenceComparisonStaging";
import { observeLeftFork } from "@test/fixtures/LeftForkCleanupObservation";
import type { ReductionAttemptHold } from "@test/harness/actions/rpcStubActions";
import { waitFor } from "@test/utils/waitFor";

/**
 * `auditorIndex` audits a committed dispute of `forkId` marked as posted with
 * auditing data that it is not given: the audit fails on every node.
 */
export async function auditWithoutPostedData(
    h: MathPeerTestHarness,
    auditorIndex: number,
    forkId: ForkId
) {
    const [dispute] = committedDisputes(h, auditorIndex, forkId);
    return h.dispute.auditDispute(auditorIndex, {
        ...dispute,
        postedAuditingData: true
    });
}

/**
 * A four-peer fork disputed for peer 1's invalid block. Peers 0, 2 and 3
 * compute and install the successor while every reduction submission is held,
 * so the chain holds no result. `commitReduction` sends the submissions and
 * waits until peer 0 finds the reduction final and has deleted the fork.
 */
export async function installSuccessorBeforeItsReduction(
    h: MathPeerTestHarness
): Promise<{ forkId: ForkId; commitReduction: () => Promise<void> }> {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    const forkId = h.activeForkId! as ForkId;
    for (const peer of h.peers)
        await h.control(peer).stub.failStateSnapshotPost().request();
    const holds: ReductionAttemptHold[] = [];
    for (const peer of h.peers)
        holds.push(await h.rpcStub.holdReductionAttempt(peer.index, "submit"));
    await h.byzantine.submitInvalidStateTransitionBlock(1);
    await h.dispute.resolveDisputeWait({
        forkId,
        maliciousPeerIndices: [1],
        honestPeerIndices: [0, 2, 3]
    });
    return {
        forkId,
        commitReduction: async () => {
            for (const hold of holds) await hold.release();
            await waitFor(async () => {
                const view = await observeLeftFork(h, 0, forkId);
                return view.isReductionFinal && view.isDeleted;
            }, h.event.protocolEventTimeoutMs());
        }
    };
}
