// @spec-test-coverage-ignore: dispute submission staging (reasonless and refused-timeout attempts, refused uploads of a bundle) shared by the plan-41 submission declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { EARLY_TIMEOUT_RECHECK_REASON } from "@/stateManager/chainFallback/ParticipantTimeoutService";
import type { ForkId } from "@/types/types";
import type { RefusedUploadKind } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { stripDisputeReasons } from "@test/fixtures/DisputeAuditStaging";
import { killAndDisputeStoredDispute } from "@test/fixtures/EvidenceComparisonStaging";
import { stageFinalityFromNextBlock } from "@test/fixtures/ProofOwnerStaging";
import {
    readSyncedProofView,
    reinstallFromOwnProof
} from "@test/fixtures/StateProofModuleStaging";
import type {
    DisputeFraudProofApplyRecording,
    DisputeSubmissionRecording
} from "@test/harness/actions/rpcStubActions";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** An auditor ready to kill and dispute the spammer's stored dispute, with its uploads and lone kills recorded. */
export type RefusedKillAndDispute = {
    forkId: ForkId;
    auditor: Peer;
    spammer: Peer;
    submissions: DisputeSubmissionRecording;
    kills: DisputeFraudProofApplyRecording;
};

/**
 * `dispute(forkId)` on `peer`'s host: its error, the own-upload marker and
 * whether the fork's proof is frozen (cooperation stopped) afterwards.
 */
export function disputeOnHostObserved(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<{ error: string | null; disputed: boolean; stopped: boolean }> {
    return h.execOnHost(
        peer,
        async (sm, args) => {
            let error: string | null = null;
            try {
                await sm.disputeManager.dispute(args.forkId);
            } catch (caught) {
                error =
                    caught instanceof Error ? caught.message : String(caught);
            }
            return {
                error,
                disputed: sm.storage.disputes.didIDispute(args.forkId),
                stopped: sm.stateProof.isFrozen(args.forkId)
            };
        },
        { forkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/**
 * Three peers, two produced blocks, every participant-timeout check held
 * off. Peer 0 stores a fresh timeout against the next writer (a reason of
 * its own), optionally sets its force-exit flag (a second reason), and
 * records its uploads: the first is refused as too early
 * (`RaceConditionDisputeTimeoutNotMinTimestamp`), later ones go through the
 * record-only stand-in. The early-refusal recheck the refusal schedules is
 * recorded, not run.
 */
export async function stageTooEarlyTimeoutRefusal(
    h: MathPeerTestHarness,
    options: { selfRemoval: boolean }
) {
    await h.lifecycle.start(3, 2);
    const peer = h.getPeer(0);
    const forkId = h.activeForkId!;
    for (const p of h.peers) await h.rpcStub.suppressTimeoutCheck(p.index);
    const nextWriter = await h.control(peer).query.getNextToWrite().request();
    await h
        .control(peer)
        .dispute.plantFreshTimeout(forkId, nextWriter)
        .request();
    if (options.selfRemoval)
        await h.control(peer).dispute.setForceExit(true).request();
    const tasks = await h.rpcStub.recordScheduledTasks(peer.index, {
        suppressPrefix: EARLY_TIMEOUT_RECHECK_REASON
    });
    const uploads = await h.rpcStub.recordDisputeSubmissions(peer.index, {
        failWith: {
            customError: "RaceConditionDisputeTimeoutNotMinTimestamp",
            customErrorArgs: ["2", "1"],
            at: "send",
            times: 1
        }
    });
    const rechecks = async () =>
        (await tasks.tasks()).filter((task) =>
            task.taskName.startsWith(EARLY_TIMEOUT_RECHECK_REASON)
        );
    return { peer, forkId, nextWriter, uploads, tasks, rechecks };
}

/**
 * Four peers; peer 1 uploads a reasonless dispute. Peers 1-3 stay out of
 * the kill race; peer 0 stores its counter but its own kill is skipped.
 * Timeout checks and reductions are held. Peer 0's dispute uploads are then
 * recorded and forwarded with the bundle's upload call rewritten as
 * `refuseUpload` says, and its lone kills are recorded.
 */
export async function stageRefusedKillAndDispute(
    h: MathPeerTestHarness,
    refuseUpload: RefusedUploadKind
): Promise<RefusedKillAndDispute> {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    const forkId = h.activeForkId!;
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h.rpcStub.holdReductionRace(peer.index);
    }
    const auditor = h.getPeer(0);
    const spammer = h.getPeer(1);
    for (const index of [1, 2, 3]) await h.rpcStub.suppressDisputeKill(index);
    const skippedKill = await h.rpcStub.suppressDisputeKill(auditor.index);
    await h.tamper.postTamperedDispute(spammer.index, stripDisputeReasons);
    await skippedKill.waitUntilSkipped();
    await skippedKill.restore();
    const submissions = await h.rpcStub.recordDisputeSubmissions(
        auditor.index,
        { forward: true, refuseUpload }
    );
    const kills = await h.rpcStub.recordDisputeFraudProofApplies(auditor.index);
    return { forkId, auditor, spammer, submissions, kills };
}

/**
 * Three peers; peer 2 uploads a reasonless dispute and every kill of it is
 * skipped. Peer 1 stores its counter, then installs its fork again from its
 * own proof with the tail not replayed: its final block was final through
 * the tail block's evidence, so it keeps no provable proof of the fork.
 * Timeout checks and reductions are held. Peer 1's dispute uploads are
 * recorded and forwarded, and its lone kills are recorded.
 */
export async function stageKillWithoutProvableProof(h: MathPeerTestHarness) {
    const { forkId, observerIndex } = await stageFinalityFromNextBlock(h);
    for (const peer of h.peers) await h.rpcStub.holdReductionRace(peer.index);
    const auditor = h.getPeer(observerIndex);
    const spammer = h.getPeer(2);
    for (const index of [0, spammer.index])
        await h.rpcStub.suppressDisputeKill(index);
    const skippedKill = await h.rpcStub.suppressDisputeKill(auditor.index);
    await h.tamper.postTamperedDispute(spammer.index, stripDisputeReasons);
    await skippedKill.waitUntilSkipped();
    await skippedKill.restore();
    await reinstallFromOwnProof(h, auditor.index);
    expect(
        (await readSyncedProofView(h, auditor.index)).isProvable,
        "premise - the auditor keeps no provable proof"
    ).to.equal(false);
    const submissions = await h.rpcStub.recordDisputeSubmissions(
        auditor.index,
        { forward: true }
    );
    const kills = await h.rpcStub.recordDisputeFraudProofApplies(auditor.index);
    return { forkId, auditor, spammer, submissions, kills };
}

/**
 * The staged auditor kills and disputes the staged spam
 * (`killAndDisputeStoredDispute`). Returns the rejection, the recorded
 * bundle, the lone kills, and what the attempt left: the auditor's
 * own-upload marker, the chain's slashes and the window's commitments with
 * their kill marks.
 */
export async function runRefusedKillAndDispute(
    h: MathPeerTestHarness,
    staged: RefusedKillAndDispute
) {
    const { forkId, auditor, spammer, submissions, kills } = staged;
    const { rejected, disputed } = await killAndDisputeStoredDispute(
        h,
        auditor.index,
        spammer.address,
        forkId
    );
    const [window] = await h.channelManager.getDisputeWindows(h.channelId, [
        forkId
    ]);
    return {
        rejected,
        disputed,
        recorded: await submissions.submissions(),
        applies: await kills.applies(),
        slashed: [
            ...(await h.channelManager.getOnChainSlashedParticipants(
                h.channelId
            ))
        ],
        commitments: [...window.evidence.disputeCommitments],
        isKilled: [...window.evidence.isKilled]
    };
}
