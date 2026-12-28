// @spec-test-coverage-ignore: real dispute audits staged for the post-audit evidence comparison
import type { EvidenceComparisonFault } from "./customRpc/harnessControl/services/stub/node/EvidenceComparisonRecorder";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { Address, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { redeliverForkDisputes } from "@test/fixtures/EarlyDisputeAtInstallStaging";
import { killStoredDispute } from "@test/fixtures/StoredDisputeKillStaging";
import type { EvidenceComparisonRecording } from "@test/harness/actions/rpcStubActions";
import { waitFor } from "@test/utils/waitFor";
import type {
    DisputeConfirmationStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";

/**
 * Four peers, one invalid state transition. Every honest peer except
 * `auditorIndex` disputes it; the auditor's dispute initiation is suppressed,
 * so it only audits. Each honest peer records its evidence comparisons.
 * Returns once the auditor has audited every dispute.
 */
export async function stageEvidenceAuditsOfDisputeRace(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    const offender = await h.query.getNextPeerToWrite();
    const honest = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== offender.index);
    const auditorIndex = honest[honest.length - 1];
    const disputerIndices = honest.filter((index) => index !== auditorIndex);
    const recorders = new Map(
        await Promise.all(
            honest.map(
                async (index) =>
                    [
                        index,
                        await h.rpcStub.recordEvidenceComparisons(index)
                    ] as const
            )
        )
    );
    await h.dispute.suppressDisputeInitiation([auditorIndex]);

    await h.byzantine.submitInvalidStateTransitionBlock(offender.index);
    await h.assert.dispute.initiatedWait({ peersIndices: disputerIndices });
    await h.assert.dispute.committedWait({
        peersIndices: honest,
        expectedCount: disputerIndices.length
    });
    return { auditorIndex, disputerIndices, recorders };
}

export const EVIDENCE_UPLOAD_FAILURE_MESSAGE =
    "stubbed evidence upload failure";

/** The auditor of the higher-state counter-dispute stagings. */
const HIGHER_STATE_AUDITOR = 0;

/** Peer 2 disputes from the genesis; peers 1 and 3 only audit. */
const GENESIS_DISPUTER = 2;
const QUIET_AUDITORS = [1, 3];

/**
 * Four peers; peer 2 is away before block 0, so its view is the genesis
 * while the others reach block 1. Every peer holds its timeout checks and
 * reductions. Peers 1 and 3 only audit (dispute initiation suppressed), as
 * does the auditor (peer 0) with `suppressAuditor`. The auditor's comparisons
 * are recorded with `fault`, and its uploads recorded (forwarded unless
 * `forward` is false, failed once at send with `failUploadOnce`). Peer 2
 * asks to leave. The caller stages its inputs, then calls
 * {@link uploadGenesisDispute}.
 */
export async function prepareHigherStateCounterDispute(
    h: MathPeerTestHarness,
    options: {
        fault?: EvidenceComparisonFault;
        forward?: boolean;
        failUploadOnce?: boolean;
        suppressAuditor?: boolean;
    } = {}
) {
    await h.scenario.preDisputeSetupDisconnectedPeer({
        disconnectedPeerIndex: GENESIS_DISPUTER
    });
    const forkId = h.activeForkId!;
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h.rpcStub.holdReductionRace(peer.index);
    }
    const recorder = await h.rpcStub.recordEvidenceComparisons(
        HIGHER_STATE_AUDITOR,
        { fault: options.fault }
    );
    const uploads = await h.rpcStub.recordDisputeSubmissions(
        HIGHER_STATE_AUDITOR,
        {
            forward: options.forward ?? true,
            failWith: options.failUploadOnce
                ? {
                      message: EVIDENCE_UPLOAD_FAILURE_MESSAGE,
                      at: "send",
                      times: 1
                  }
                : undefined
        }
    );
    await h.dispute.suppressDisputeInitiation(
        options.suppressAuditor
            ? [...QUIET_AUDITORS, HIGHER_STATE_AUDITOR]
            : QUIET_AUDITORS
    );
    await h
        .control(h.getPeer(GENESIS_DISPUTER))
        .dispute.setForceExit(true)
        .request();
    return {
        forkId,
        auditorIndex: HIGHER_STATE_AUDITOR,
        disputerIndex: GENESIS_DISPUTER,
        quietIndices: QUIET_AUDITORS,
        recorder,
        uploads
    };
}

/**
 * Peer 2 uploads its own genesis-state dispute (a valid self-removal). The
 * auditor's own dispute names the later state, so its comparison answers
 * "more evidence" and it counter-disputes.
 */
export async function uploadGenesisDispute(
    h: MathPeerTestHarness
): Promise<void> {
    await h.tamper.postTamperedDispute(GENESIS_DISPUTER, () => {}, {
        markMalicious: false
    });
}

/**
 * {@link prepareHigherStateCounterDispute} and {@link uploadGenesisDispute}
 * with the auditor's comparison held once its construction is built
 * (`holdBuilt`). Returns while it is held; the release runs the real
 * counter-dispute.
 */
export async function stageHeldHigherStateCounterDispute(
    h: MathPeerTestHarness,
    options: { forward?: boolean } = {}
) {
    const staged = await prepareHigherStateCounterDispute(h, {
        ...options,
        fault: "holdBuilt"
    });
    await uploadGenesisDispute(h);
    await staged.recorder.waitUntilHeld();
    return staged;
}

/**
 * {@link prepareHigherStateCounterDispute} and {@link uploadGenesisDispute}
 * with the auditor's dispute initiation suppressed: returns once its
 * positive comparison is kept and its `dispute()` call was swallowed, so the
 * compared dispute waits for the next `dispute()` of the fork. The caller
 * restores the initiation.
 */
export async function stageKeptHigherStateComparison(h: MathPeerTestHarness) {
    const staged = await prepareHigherStateCounterDispute(h, {
        suppressAuditor: true
    });
    await uploadGenesisDispute(h);
    await waitFor(
        async () => (await staged.recorder.audits())[0]?.outcome === "resolved",
        h.event.protocolEventTimeoutMs()
    );
    return staged;
}

/**
 * A real InvalidStateTransition fraud proof against `offenderIndex` lands in
 * `observerIndex`'s storage: the observer's live strategy handles that
 * deviation for a crafted next block (its dispute and disconnect are only
 * recorded). The strategy hook is driven directly because a disputed fork
 * takes no new block. Returns the offender's address.
 */
async function storeFraudProofOnDisputedFork(
    h: MathPeerTestHarness,
    observerIndex: number,
    offenderIndex: number
): Promise<Address> {
    const { offender, encodedBlock } =
        await h.byzantine.craftInvalidTransitionBlock(observerIndex, {
            offenderIndex
        });
    const validation = await h
        .control(h.getPeer(observerIndex))
        .validation.runBlockValidation(encodedBlock, {
            hook: "invalidStateTransitionDetected"
        })
        .request();
    if (validation.fraudProofType === null)
        throw new Error(`no fraud proof stored (${validation.resultName})`);
    return offender.address;
}

/**
 * Four peers, one invalid state transition, two disputes that land one after
 * the other. The auditor (dispute initiation suppressed) records its evidence
 * comparisons with `fault` on the first one. The second dispute is uploaded
 * only after the first comparison settled, so the auditor's two audits never
 * overlap. Returns once the second comparison settled.
 */
export async function stageSequentialEvidenceAudits(
    h: MathPeerTestHarness,
    fault: EvidenceComparisonFault
) {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    const forkId = h.activeForkId!;
    const offender = await h.query.getNextPeerToWrite();
    const [firstDisputerIndex, secondDisputerIndex, auditorIndex] = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== offender.index);
    const recorder = await h.rpcStub.recordEvidenceComparisons(auditorIndex, {
        fault
    });
    await h.dispute.suppressDisputeInitiation([
        secondDisputerIndex,
        auditorIndex
    ]);

    await h.byzantine.submitInvalidStateTransitionBlock(offender.index);
    await h.assert.dispute.initiatedWait({
        peersIndices: [firstDisputerIndex]
    });
    await recorder.waitUntilSettled(1);
    const first = await recorder.comparisons();

    await h.rpcStub.restoreDisputeInitiationAndDispute(
        secondDisputerIndex,
        forkId
    );
    await recorder.waitUntilSettled(2);
    return { auditorIndex, first, recorder };
}

/**
 * FY1: four peers. A spam dispute opens the window and every peer audits it
 * as invalid, with kills held back. Peer 2 then adds a state-only dispute,
 * which the auditor (peer 3, dispute initiation suppressed) compares its own
 * evidence against: nothing to add, and that answer is cached. The auditor
 * then stores a real fraud proof against peer 0 or 2 (whichever is not the
 * next writer), so its own dispute would now apply a slash the window lacks.
 * Peer 2 kills the spam dispute, the auditor's initiation is restored, and
 * peer 0 adds one more dispute - the first audit after the kill. Every peer
 * holds its reduction timers.
 */
export async function stageEvidenceAuditAfterKill(h: MathPeerTestHarness) {
    const auditorIndex = 3;
    const contributorIndex = 2;
    const lastContributorIndex = 0;
    let recorder: EvidenceComparisonRecording | undefined;
    const { forkId, spammer, killer } =
        await h.scenario.stageUnkilledSpamDispute({
            peerCount: 4,
            killerIndex: contributorIndex,
            spammerIndex: 1,
            // Protocol input: the three uploads and the kill below all land
            // inside one window, with room for a loaded machine.
            timeConfig: { evidenceTime: 20 },
            beforeDispute: async () => {
                for (const peer of h.peers)
                    await h
                        .control(peer)
                        .stub.stubHoldReductionTasks()
                        .request();
                recorder =
                    await h.rpcStub.recordEvidenceComparisons(auditorIndex);
                await h.dispute.suppressDisputeInitiation([
                    lastContributorIndex,
                    contributorIndex,
                    auditorIndex
                ]);
            }
        });
    // the spam dispute's audit failed on the auditor
    await h.event.waitForPeers("onDisputeCommitted", [auditorIndex], 1);
    const afterFailedAudit = await recorder!.comparisons();

    await h.rpcStub.restoreDisputeInitiationAndDispute(
        contributorIndex,
        forkId
    );
    await h.event.waitForPeers("onDisputeCommitted", [auditorIndex], 2);
    const beforeKill = await recorder!.comparisons();

    const nextWriter = await h.query.getNextPeerToWrite();
    const offender = await storeFraudProofOnDisputedFork(
        h,
        auditorIndex,
        [lastContributorIndex, contributorIndex].find(
            (index) => index !== nextWriter.index
        )!
    );

    await killSpamDispute(h, killer.index, spammer.address, forkId);
    await h.event.waitForPeers("onDisputeKilled", [auditorIndex], 1);

    await h.dispute.restoreDisputeInitiation([auditorIndex]);
    await h.rpcStub.restoreDisputeInitiationAndDispute(
        lastContributorIndex,
        forkId
    );
    return {
        auditorIndex,
        afterFailedAudit,
        beforeKill,
        offender,
        recorder: recorder!
    };
}

/**
 * The same four-peer window as {@link stageEvidenceAuditAfterKill}, with the
 * auditor's first comparison (against peer 2's dispute) held. While it waits,
 * peer 2 kills the spam dispute, which drops that comparison, and peer 0's
 * dispute starts and settles the replacement comparison. Returns with the
 * first comparison still held.
 */
export async function stageEvidenceComparisonReplacedAfterKill(
    h: MathPeerTestHarness
) {
    const auditorIndex = 3;
    const contributorIndex = 2;
    const lastContributorIndex = 0;
    let recorder: EvidenceComparisonRecording | undefined;
    const { forkId, spammer, killer } =
        await h.scenario.stageUnkilledSpamDispute({
            peerCount: 4,
            killerIndex: contributorIndex,
            spammerIndex: 1,
            // Protocol input: the three uploads and the kill below all land
            // inside one window, with room for a loaded machine.
            timeConfig: { evidenceTime: 20 },
            beforeDispute: async () => {
                for (const peer of h.peers)
                    await h
                        .control(peer)
                        .stub.stubHoldReductionTasks()
                        .request();
                recorder = await h.rpcStub.recordEvidenceComparisons(
                    auditorIndex,
                    { fault: "hold" }
                );
                await h.dispute.suppressDisputeInitiation([
                    lastContributorIndex,
                    contributorIndex,
                    auditorIndex
                ]);
            }
        });
    // the spam dispute's audit failed on the auditor, without a comparison
    await h.event.waitForPeers("onDisputeCommitted", [auditorIndex], 1);

    await h.rpcStub.restoreDisputeInitiationAndDispute(
        contributorIndex,
        forkId
    );
    await recorder!.waitUntilHeld();

    await killSpamDispute(h, killer.index, spammer.address, forkId);
    await h.event.waitForPeers("onDisputeKilled", [auditorIndex], 1);

    await h.rpcStub.restoreDisputeInitiationAndDispute(
        lastContributorIndex,
        forkId
    );
    // the replacement's audit completed while the first one is still held
    await h.event.waitForPeers("onDisputeCommitted", [auditorIndex], 2);
    return { auditorIndex, recorder: recorder! };
}

/**
 * Peer `spammerIndex` uploads a dispute that names no reason of its own:
 * every auditor finds it invalid and kills it.
 */
export async function postReasonlessDispute(
    h: MathPeerTestHarness,
    spammerIndex: number
): Promise<void> {
    await h.tamper.postTamperedDispute(spammerIndex, (dispute) => {
        dispute.input.timeout.participant =
            "0x0000000000000000000000000000000000000000";
        dispute.input.onChainSlashes = [];
        dispute.input.selfRemoval = false;
        dispute.input.requireExistingDisputeWindow = false;
    });
}

/**
 * Peer `killerIndex` kills the spam dispute `spammer` uploaded on `forkId`,
 * alone: its own dispute adds nothing to the window.
 */
export async function killSpamDispute(
    h: MathPeerTestHarness,
    killerIndex: number,
    spammer: Address,
    forkId: ForkId
) {
    const { rejected } = await killStoredDispute(h, killerIndex, {
        isOwnDisputeAccepted: true,
        disputer: spammer,
        forkId
    });
    if (rejected) throw new Error(rejected);
}

/**
 * Peer `peerIndex` kills `disputer`'s dispute it stored a counter for and
 * disputes `forkId` in one transaction, as its audit would. Returns the
 * message `dispute()` rejected with ("" when it did not) and the peer's
 * dispute marker read right after.
 */
export async function killAndDisputeStoredDispute(
    h: MathPeerTestHarness,
    peerIndex: number,
    disputer: Address,
    forkId: ForkId
): Promise<{ rejected: string; disputed: boolean }> {
    return killStoredDispute(h, peerIndex, {
        isOwnDisputeAccepted: false,
        disputer,
        forkId
    });
}

/** The disputes whose DisputeCommitted event peer `observerIndex` handled. */
export function committedDisputes(
    h: MathPeerTestHarness,
    observerIndex: number,
    forkId?: ForkId
): DisputeStruct[] {
    return h
        .getPeer(observerIndex)
        .eventSpies.onDisputeCommitted!.getCalls()
        .map((call) =>
            Codec.decode(
                (call.args[1] as DisputeConfirmationStruct).signedDispute
                    .encodedDispute,
                Type.Dispute
            )
        )
        .filter(
            (dispute) => forkId === undefined || dispute.input.forkId === forkId
        );
}

/**
 * The dispute `disputer` committed, as peer `observerIndex` handled its
 * DisputeCommitted event; waits for that event.
 */
export async function waitForCommittedDisputeOf(
    h: MathPeerTestHarness,
    observerIndex: number,
    disputer: Address,
    forkId?: ForkId
): Promise<DisputeStruct> {
    const find = () =>
        committedDisputes(h, observerIndex, forkId).find(
            (dispute) => dispute.input.disputer === disputer
        );
    await waitFor(
        async () => find() !== undefined,
        h.event.protocolEventTimeoutMs()
    );
    return find()!;
}

/**
 * Three peers. One is cut off before the latest block; the other two hold the
 * same higher view. No timeout check or reduction runs.
 */
async function stageLowerPeer(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup();
    const forkId = h.activeForkId!;
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h.rpcStub.holdReductionRace(peer.index);
    }
    const latest = await h
        .control(h.getPeer(0))
        .query.getLatestBlockInfo(forkId)
        .request();
    // the latest author writes again only after every other peer
    const lower = h.peers.find((peer) => peer.address === latest!.author)!;
    await h.network.blacklistAndDisconnectPeer(lower.index);
    const holders = h.peers.filter((peer) => peer.index !== lower.index);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: holders.map((peer) => peer.index)
    });
    return { forkId, lower, holders };
}

/** `lower` disputes with its own valid view; returns the end of the evidence period. */
async function disputeLowerView(
    h: MathPeerTestHarness,
    lower: ReturnType<MathPeerTestHarness["getPeer"]>,
    forkId: ForkId
): Promise<number> {
    await h.control(lower).dispute.setForceExit(true).request();
    await h.tamper.postTamperedDispute(lower.index, () => {}, {
        markMalicious: false
    });
    const { evidenceTime } = await h.execOnHost(lower, (sm) => sm.timeConfig);
    const created = Number(
        await h.channelManager.getDisputeWindowCreationTimestamp(
            h.channelId,
            forkId
        )
    );
    return created + evidenceTime;
}

/**
 * `stageLowerPeer`, and the cut-off peer disputes with its lower view. The
 * first holder of the higher view handles that dispute only at `startAudit`, so its audit ends as late as the test decides. The other
 * holder's upload of the same view is held before the chain sees it.
 */
export async function stageHeldAudit(
    h: MathPeerTestHarness,
    { isFraudProofStored = false } = {}
) {
    const { forkId, lower, holders } = await stageLowerPeer(h);
    const [auditor, other] = holders;
    // the auditor stores a fraud proof against the cut-off peer before any
    // dispute, without disputing it: its audit upload carries the proof
    if (isFraudProofStored) {
        await h.dispute.suppressDisputeInitiation([auditor.index]);
        await h.byzantine.storeInvalidTransitionFraudProof(auditor.index, {
            offenderIndex: lower.index
        });
        await h.dispute.restoreDisputeInitiation([auditor.index]);
    }
    const releaseEvents = await h.rpcStub.holdDisputeCommittedEvents(
        auditor.index,
        { passFirst: false }
    );
    const auditorUploads = await h.rpcStub.recordDisputeSubmissions(
        auditor.index,
        { forward: true }
    );
    const otherUploads = await h.rpcStub.recordDisputeSubmissions(other.index, {
        hold: true,
        forward: true
    });
    const evidenceEnd = await disputeLowerView(h, lower, forkId);
    await otherUploads.waitUntilHeld();
    return {
        forkId,
        evidenceEnd,
        auditor,
        auditorUploads,
        other,
        otherUploads,
        lower,
        /** Settles when the auditor handled every dispute the chain holds. */
        startAudit: async () => {
            await releaseEvents(false);
            await redeliverForkDisputes(h, auditor, forkId);
        }
    };
}

/**
 * `stageLowerPeer`, and the cut-off peer disputes with its lower view. The
 * upload each holder of the higher view starts to add it is held before the
 * chain sees it. With `isFirstLeaving` the first of them already started its
 * self-removal dispute, before any dispute window. Returns both held uploads
 * and the end of the evidence period.
 */
export async function stageHeldEvidence(
    h: MathPeerTestHarness,
    { isFirstLeaving = false } = {}
) {
    const { forkId, lower, holders } = await stageLowerPeer(h);
    const uploads = await Promise.all(
        holders.map(async (peer) => ({
            peer,
            recorder: await h.rpcStub.recordDisputeSubmissions(peer.index, {
                hold: true,
                forward: true
            })
        }))
    );
    if (isFirstLeaving) {
        const [{ peer, recorder }] = uploads;
        await h.execOnHost(
            peer,
            (sm, { forkId }) => {
                sm.storage.forceExit.setForceExit(true);
                void sm.disputeManager.dispute(forkId);
            },
            { forkId }
        );
        await recorder.waitUntilHeld();
    }
    const evidenceEnd = await disputeLowerView(h, lower, forkId);
    for (const { recorder } of uploads) await recorder.waitUntilHeld();
    return { forkId, uploads, evidenceEnd };
}
