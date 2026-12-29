// @spec-test-coverage-ignore: real dispute-window workflows (kill then dispute, late challenges, evidence at window opening, frozen-view replay, fatal audits) staged for the plan-35 E2E declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { DELAYED_UPLOAD_REASON } from "@/disputeManager/DisputeManager";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { ForkId, Hash } from "@/types/types";
import { Codec, Type, hash } from "@/utils";
import type { DisputeSubmissionFailureSpec } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { stripDisputeReasons } from "@test/fixtures/DisputeAuditStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { waitFor } from "@test/utils/waitFor";
import type {
    DisputeAuditingDataStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { ZeroHash } from "ethers";

/** The window commitment of `dispute`, as the chain stores it. */
export function commitmentOf(dispute: DisputeStruct): Hash {
    return hash(Codec.encode(dispute, Type.Dispute)) as Hash;
}

/** The latest block of a dispute's state proof. */
export function latestProofBlock(dispute: DisputeStruct): Block {
    const last = dispute.input.stateProof.milestones
        .at(-1)
        ?.blockConfirmations.at(-1);
    if (!last) throw new Error("The dispute's state proof is empty");
    return Block.fromBlockConfirmation(last);
}

/** The first block of a dispute's last milestone. */
export function lastMilestoneFirstBlock(dispute: DisputeStruct): Block {
    const first =
        dispute.input.stateProof.milestones.at(-1)?.blockConfirmations[0];
    if (!first) throw new Error("The dispute's state proof is empty");
    return Block.fromBlockConfirmation(first);
}

/**
 * `spammerIndex` uploads its own dispute with every enforcement basis
 * removed (no timeout, slash or self-removal, no existing-window claim):
 * an honest auditor proves InvalidDisputeReason against it.
 */
export async function postSpamDispute(
    h: MathPeerTestHarness,
    spammerIndex: number
): Promise<DisputeStruct> {
    const { dispute } = await h.tamper.postTamperedDispute(
        spammerIndex,
        stripDisputeReasons
    );
    return dispute;
}

/** Hold every peer's `reduction-*` timers: the window stays as staged. */
export async function holdReductions(h: MathPeerTestHarness): Promise<void> {
    for (const peer of h.peers)
        await h.control(peer).stub.stubHoldReductionTasks().request();
}

/** Restore every peer's reduction timers and run the held ones. */
export async function releaseReductions(h: MathPeerTestHarness): Promise<void> {
    for (const peer of h.peers)
        await h.control(peer).stub.restoreReductionTasks(true).request();
}

/**
 * Wait until the chain's kill period of `forkId` is over and return the
 * chain's kill-period state. Time is the input here: the next step must run
 * after the period, as the chain measures it.
 */
export async function waitPastKillPeriod(
    h: MathPeerTestHarness,
    forkId: ForkId,
    observerIndex: number
) {
    const { killPeriodEnd } = await h.query.killPeriod(forkId, observerIndex);
    await h.event.waitUntilTimestamp(killPeriodEnd + 2);
    return h.query.killPeriod(forkId, observerIndex);
}

/** The DisputeCommitted logs (both kinds) of the channel, or of `forkId` alone, in chain order. */
export async function committedDisputeLogs(
    h: MathPeerTestHarness,
    forkId?: ForkId
) {
    const manager = h.channelManager;
    const plain = await manager.queryFilter(
        manager.filters.DisputeCommitted(h.channelId)
    );
    const withData = await manager.queryFilter(
        manager.filters.DisputeCommittedWithAuditingData(h.channelId)
    );
    return [...plain, ...withData]
        .map((log) => {
            const { signedDispute, signatures } = log.args.disputeConfirmation;
            const dispute = Codec.decode(
                signedDispute.encodedDispute,
                Type.Dispute
            );
            return {
                dispute,
                isFinal: log.args.isFinal,
                disputer: dispute.input.disputer,
                forkId: dispute.input.forkId,
                commitment: commitmentOf(dispute),
                confirmation: {
                    signedDispute: {
                        encodedDispute: signedDispute.encodedDispute,
                        signature: signedDispute.signature
                    },
                    signatures: [...signatures]
                },
                transactionHash: log.transactionHash,
                blockNumber: log.blockNumber,
                logIndex: log.index
            };
        })
        .filter((log) => forkId === undefined || log.forkId === forkId)
        .sort(
            (a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex
        );
}

/** The auditing data `dispute` was committed with; its log alone holds it. */
export async function postedAuditingDataOf(
    h: MathPeerTestHarness,
    dispute: DisputeStruct
): Promise<DisputeAuditingDataStruct | undefined> {
    const manager = h.channelManager;
    const encodedDispute = Codec.encode(dispute, Type.Dispute);
    const logs = await manager.queryFilter(
        manager.filters.DisputeCommittedWithAuditingData(h.channelId)
    );
    return logs.find(
        ({ args }) =>
            args.disputeConfirmation.signedDispute.encodedDispute ===
            encodedDispute
    )?.args.disputeAuditingData;
}

/** The channel's DisputeKilled logs, in chain order, with their block time. */
export async function killedDisputeLogs(h: MathPeerTestHarness) {
    const manager = h.channelManager;
    const logs = await manager.queryFilter(
        manager.filters.DisputeKilled(h.channelId)
    );
    return Promise.all(
        logs.map(async (log) => ({
            disputer: log.args.disputer,
            disputeHash: log.args.disputeHash,
            transactionHash: log.transactionHash,
            blockNumber: log.blockNumber,
            logIndex: log.index,
            timestamp: (await log.getBlock()).timestamp
        }))
    );
}

/**
 * A window settled directly by a threshold-final dispute after an ordinary
 * one: peer 1 double-signs, peers 0 and 2 dispute it, then peer 3 uploads
 * the threshold-final dispute. Every peer's reduction entry points and
 * adoption post are held until the session ends: the window stays on chain
 * and its disputes in storage. Waits until peer 0 stores the final dispute,
 * or, with `observerLosesFinalEvent`, until peer 0 loses the final
 * DisputeCommitted delivery (it holds the ordinary disputes only). The
 * window's fork and its commitments, in order (the final one last).
 */
export async function stageFinalDisputeAfterOrdinary(
    h: MathPeerTestHarness,
    options: { observerLosesFinalEvent?: boolean } = {}
): Promise<{
    forkId: ForkId;
    commitments: Hash[];
    releaseAdoptions: () => Promise<void>;
}> {
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        // the ordinary window stays open while the final payload is built
        timeConfig: { evidenceTime: 15 }
    });
    // no peer reduces, deletes the fork at the final reduced result's
    // cleanup boundary, or adopts the successor (its post would clear the
    // window on chain)
    const adoptions = await Promise.all(
        h.peers.map((peer) =>
            h.rpcStub.holdSnapshotPostSend(peer.index, { adoptionOnly: true })
        )
    );
    for (const peer of h.peers) await h.rpcStub.holdReductionRace(peer.index);
    const forkId = await h.dispute.openOrdinaryDisputeWindow({
        maliciousPeerIndex: 1,
        excludedPeerIndex: 3
    });
    if (options.observerLosesFinalEvent)
        await h.rpcStub.holdDisputeCommittedEvents(0, { passFirst: false });
    const { disputeConfirmation } =
        await h.dispute.submitFinalDisputeFromStoredEvidence({
            forkId,
            finalAuthorPeerIndex: 3
        });
    const commitments = (
        await h.channelManager.getWindowCommitments(h.channelId, forkId)
    ).map((commitment) => String(commitment) as Hash);
    const final = hash(
        disputeConfirmation.signedDispute.encodedDispute
    ) as Hash;
    expect(commitments.at(-1), "the final upload is the last").to.equal(final);
    const observer = h.control(h.getPeer(0)).query;
    await waitFor(
        async () =>
            options.observerLosesFinalEvent
                ? (await h.rpcStub.getHeldDisputeCommittedCount(0)) > 0
                : await observer.hasDisputeConfirmation(final).request(),
        h.event.protocolEventTimeoutMs()
    );
    return {
        forkId,
        commitments,
        /** Release every parked adoption post: none is left in flight. */
        releaseAdoptions: async () => {
            for (const adoption of adoptions) await adoption.release();
        }
    };
}

/**
 * An ordinary window reduced on chain and kept there: peer 1 double-signs,
 * peers 0 and 2 dispute it, the reduction commits its result, peer 0 stays
 * on the fork (its reduction entry points are held until the session ends)
 * and every peer's adoption post is held (its post would clear the window). The
 * window's fork, its surviving commitments in order and the release of the
 * held posts.
 */
export async function stageReducedOrdinaryWindow(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    // peer 0 does not adopt the reduction: a node that left the fork deletes
    // it, with its disputes, once the reduction is final on chain
    await h.rpcStub.holdReductionRace(0);
    const adoptions = await Promise.all(
        h.peers.map((peer) =>
            h.rpcStub.holdSnapshotPostSend(peer.index, { adoptionOnly: true })
        )
    );
    const forkId = await h.dispute.openOrdinaryDisputeWindow({
        maliciousPeerIndex: 1,
        excludedPeerIndex: 3
    });
    const readWindow = async () =>
        (await h.channelManager.getDisputeWindows(h.channelId, [forkId]))[0];
    await waitFor(
        async () =>
            String((await readWindow()).reducedResult.forkId) !== ZeroHash,
        h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
    );
    const window = await readWindow();
    const { disputeCommitments, isKilled } = window.evidence;
    const commitments = disputeCommitments
        .filter((_, index) => !isKilled[index])
        .map((commitment) => String(commitment) as Hash);
    return {
        forkId,
        commitments,
        /** Release every parked adoption post: none is left in flight. */
        releaseAdoptions: async () => {
            for (const adoption of adoptions) await adoption.release();
        }
    };
}

/**
 * `loadSynchronizedWindow` on the peer, with its real storage: the
 * commitments it returns (null when the window is unreadable).
 */
export async function loadWindowCommitments(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<string[] | null> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) =>
            (
                await sm.eventSyncService.loadSynchronizedWindow(
                    sm.channelId,
                    args.forkId
                )
            )?.commitments.map(String) ?? null,
        { forkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/**
 * The reduction `peerIndex` computes from its own storage for the committed
 * window of `forkId` (the same computation its reduction submits). Fails
 * when the peer lacks the data the reduction needs.
 */
export async function computeLocalReduction(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
) {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const window = await sm.eventSyncService.loadSynchronizedWindow(
                sm.channelId,
                args.forkId
            );
            if (!window)
                throw new Error("The window commitments are not available");
            const disputes = sm.agreementManager.getForkDisputes(
                window.commitments
            );
            const computation = await sm.reductionManager.computeReduction(
                args.forkId,
                disputes
            );
            if (!computation)
                throw new Error("The peer cannot compute the reduction");
            const output = computation.reduceData.reducedOutput;
            return {
                disputeCount: disputes.length,
                latestBlockHeight: Number(
                    output.latestBlock.transaction.header.transactionCnt
                ),
                latestBlockStateSnapshotHash: String(
                    output.latestBlock.stateSnapshotHash
                ),
                latestStateSnapshotHeight: Number(
                    computation.reduceData.latestStateSnapshot.blockHeight
                ),
                slashedParticipants: [...output.slashedParticipants],
                selfRemovals: [...output.selfRemovals],
                timeoutParticipant: output.timeout.participant,
                reducedForkId: computation.reducedForkId
            };
        },
        { forkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/**
 * E49: four peers. Spammer 1 opens the window with a spam dispute. Peer 0 is
 * the only peer in the kill race: it audits the spam, and its kill rides in
 * front of its own dispute in one transaction. That bundle is recorded and
 * forwarded; with `holdReplacement` it parks at its send (built, estimated
 * and signed inside the kill window) and every reduction is held. Peer 0's
 * lone kills (the fallback when no upload carried the kill) are recorded.
 */
export async function stageKillAndReplacement(
    h: MathPeerTestHarness,
    options: {
        holdReplacement: boolean;
        failWith?: DisputeSubmissionFailureSpec;
    }
) {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    const forkId = h.activeForkId!;
    const replacer = h.getPeer(0);
    const spammer = h.getPeer(1);
    for (const index of [1, 2, 3]) await h.rpcStub.suppressDisputeKill(index);
    if (options.holdReplacement || options.failWith) await holdReductions(h);
    const delayedUpload = await h.rpcStub.holdScheduledTasks(
        replacer.index,
        DELAYED_UPLOAD_REASON
    );
    const replacement = await h.rpcStub.recordDisputeSubmissions(
        replacer.index,
        {
            forward: true,
            hold: options.holdReplacement,
            failWith: options.failWith
        }
    );
    const loneKills = await h.rpcStub.recordDisputeFraudProofApplies(
        replacer.index
    );
    const spam = await postSpamDispute(h, spammer.index);
    return {
        forkId,
        replacer,
        spammer,
        spam,
        replacement,
        delayedUpload,
        loneKills
    };
}

/**
 * Evidence window (seconds) for the E22 staging, widened from the default 8
 * (approved by Luka 2026-10-14; see "Test timing inputs" in
 * docs/spec/audit/verification.md). A protocol input, not a wait budget.
 */
const SPAM_AFTER_OWN_DISPUTE_EVIDENCE_TIME = 12;

/**
 * E22: four peers, reductions held. Peer 0 opens the window with its own
 * self-removal dispute, so it audits the later spam dispute of peer 1 as a
 * peer that already disputed: its kill goes alone. The other
 * peers neither dispute nor kill. Peer 0's kill is recorded and forwarded;
 * with `holdKill` it parks at its send, after the audit and the kill-period
 * pre-check passed inside the window.
 */
export async function stageSpamAfterOwnDispute(
    h: MathPeerTestHarness,
    options: { holdKill: boolean; countStateProofBuilds?: boolean }
) {
    // The spam upload must land inside peer 0's evidence window, after the
    // three peers' full commit handling, one estimate and send, and one 1 s
    // interval-mining block; under load it was mined 1 s after the default
    // 8 s window.
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        timeConfig: { evidenceTime: SPAM_AFTER_OWN_DISPUTE_EVIDENCE_TIME }
    });
    const forkId = h.activeForkId!;
    const killer = h.getPeer(0);
    const spammer = h.getPeer(1);
    const others = [1, 2, 3];
    await holdReductions(h);
    for (const index of others) await h.rpcStub.suppressDisputeKill(index);
    await h.dispute.suppressDisputeInitiation(others);
    const ownUploads = await h.rpcStub.recordDisputeSubmissions(killer.index, {
        forward: true
    });
    await h.control(killer).dispute.setForceExit(true).request();
    // the spam is built and signed before the window opens: inside it only its
    // upload races the evidence period, not the peers' audits
    const submitSpam = await h.tamper.prepareTamperedDispute(
        spammer.index,
        stripDisputeReasons
    );
    await disputeOnHost(h, killer.index, forkId);
    const [ownSubmission] = await ownUploads.submissions();
    const own = Codec.decode(ownSubmission.encodedDispute, Type.Dispute);
    await h.event.waitForPeers("onDisputeCommitted", [0, 2, 3], 1, {
        mode: "atLeast"
    });
    const kills = await h.rpcStub.recordDisputeFraudProofApplies(killer.index, {
        hold: options.holdKill
    });
    const stateProofBuilds = options.countStateProofBuilds
        ? await h.rpcStub.countStateProofBuilds(killer.index)
        : undefined;
    const { dispute: spam } = await submitSpam();
    return { forkId, killer, spammer, own, spam, kills, stateProofBuilds };
}

/**
 * Four peers, reductions held, every participant-timeout check stopped (no
 * timeout dispute cuts the staging short). The next writer authors block
 * `height` off-wire: no other peer holds it.
 */
export async function stageOffWireBlock(
    h: MathPeerTestHarness,
    options?: { evidenceTime?: number }
) {
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        timeConfig:
            options?.evidenceTime !== undefined
                ? { evidenceTime: options.evidenceTime }
                : undefined
    });
    await holdReductions(h);
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const { leader, authored, startHeight, forkId } =
        await h.transition.authorNextBlockOffWireWait();
    const others = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== leader.index);
    return { forkId, leader, others, authored, height: startHeight };
}

/**
 * E19/E47: {@link stageOffWireBlock}, then the leader turns blind to gossip
 * (it reacts to chain events only). Roles among the other peers: an
 * offender, an opener and a late peer whose dispute initiation is
 * suppressed. The caller submits the offender's invalid block: the opener
 * disputes it from height - 1 and the leader then adds its own dispute from
 * its audit of the opener.
 */
export async function stageHigherStateOverOpener(
    h: MathPeerTestHarness,
    options?: { evidenceTime?: number }
) {
    const staged = await stageOffWireBlock(h, options);
    const restoreLeaderNetwork = await h.rpcStub.dropNetworkConfirmations(
        staged.leader.index
    );
    const [offenderIndex, openerIndex, lateIndex] = staged.others;
    await h.dispute.suppressDisputeInitiation([lateIndex]);
    return {
        ...staged,
        offender: h.getPeer(offenderIndex),
        opener: h.getPeer(openerIndex),
        late: h.getPeer(lateIndex),
        restoreLeaderNetwork
    };
}

/**
 * E47/E48: `disputerIndex` (dispute initiation suppressed so far) asks to
 * leave and uploads its own dispute from its frozen view late in the
 * evidence period. The upload is built and parked at its send, then released
 * `marginSeconds` before the evidence period ends.
 */
export async function uploadLateLowerStateDispute(
    h: MathPeerTestHarness,
    disputerIndex: number,
    forkId: ForkId,
    marginSeconds: number
) {
    const disputer = h.getPeer(disputerIndex);
    await h.control(disputer).dispute.setForceExit(true).request();
    const upload = await h.rpcStub.recordDisputeSubmissions(disputerIndex, {
        hold: true,
        forward: true
    });
    await h.dispute.restoreDisputeInitiation([disputerIndex]);
    const attempt = disputeOnHost(h, disputerIndex, forkId);
    // observed below; keeps a failure from being an unhandled rejection meanwhile
    attempt.catch(() => undefined);
    await upload.waitUntilHeld();
    const [created, evidenceTime] = await Promise.all([
        h.channelManager.getDisputeWindowCreationTimestamp(h.channelId, forkId),
        h.execOnHost(disputer, (sm) => sm.timeConfig.evidenceTime)
    ]);
    const evidenceEnd = Number(created) + evidenceTime;
    // time is the input: the lower-state dispute arrives shortly before the
    // evidence period closes
    await h.event.waitUntilTimestamp(evidenceEnd - marginSeconds);
    await upload.release();
    await attempt;
    const [submission] = await upload.submissions();
    return {
        dispute: Codec.decode(submission.encodedDispute, Type.Dispute),
        waited: submission.waited,
        evidenceEnd
    };
}

/**
 * E47: `disputerIndex` uploads a lower-state dispute late in the evidence
 * period whose only claim is a false timeout: it names `accused` as the
 * writer that failed to produce the next block after the disputer's frozen
 * view. Its timeout is planted on the disputer's host, dated at the window
 * creation (so the upload's own window guard admits it), and the dispute is
 * built by the real `constructDispute` before the window opens. The returned
 * upload re-signs it and sends directly `marginSeconds` before evidence ends. The disputer is marked
 * malicious.
 */
export async function prepareLateFalseTimeoutDispute(
    h: MathPeerTestHarness,
    disputerIndex: number,
    accused: string,
    forkId: ForkId
) {
    const disputer = h.getPeer(disputerIndex);
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: disputerIndex });
    await h.tamper.plantFreshTimeoutForParticipant(disputerIndex, accused);
    const { dispute, disputeConfirmation, auditingData } =
        await h.dispute.fetchConstructedDispute(disputerIndex, forkId);
    // Construct the frozen lower-state claim before the opener starts the window.
    return async (marginSeconds: number) => {
        const [created, evidenceTime] = await Promise.all([
            h.channelManager.getDisputeWindowCreationTimestamp(
                h.channelId,
                forkId
            ),
            h.execOnHost(disputer, (sm) => sm.timeConfig.evidenceTime)
        ]);
        // the timeout is the dispute's only reason
        dispute.input.timeout.minTimeStamp = created;
        dispute.input.onChainSlashes = [];
        dispute.input.selfRemovals = [];
        await h.tamper.resignDispute(
            disputer.signer,
            dispute,
            disputeConfirmation
        );
        const evidenceEnd = Number(created) + evidenceTime;
        const contract = disputer.p2pInstance.stateChannelManagerContract;
        // Complete the real estimation before waiting near the admission deadline.
        const gasLimit = dispute.postedAuditingData
            ? await contract.uploadDisputeWithCalldata.estimateGas(
                  disputeConfirmation,
                  auditingData
              )
            : await contract.uploadDispute.estimateGas(disputeConfirmation);
        const request = dispute.postedAuditingData
            ? await contract.uploadDisputeWithCalldata.populateTransaction(
                  disputeConfirmation,
                  auditingData,
                  { gasLimit }
              )
            : await contract.uploadDispute.populateTransaction(
                  disputeConfirmation,
                  { gasLimit }
              );
        // Fee and chain metadata reads also belong before the deadline wait.
        // The real host signer still owns nonce assignment and broadcasting.
        const signer = disputer.p2pInstance.chainSigner;
        const populated = await signer.populateTransaction(request);
        // time is the input: the lower-state dispute arrives shortly before the
        // evidence period closes
        await h.event.waitUntilTimestamp(evidenceEnd - marginSeconds);
        const transaction = await signer.sendTransaction(populated);
        await transaction.wait();
        return { dispute, evidenceEnd };
    };
}

/** The state-machine state hash a peer's stored snapshot at `height` commits to. */
export async function storedStateHashAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    height: number
): Promise<Hash> {
    const stored = await h
        .control(h.getPeer(peerIndex))
        .query.getStateSnapshotStructAt(forkId, height)
        .request();
    if (!stored)
        throw new Error(`Peer ${peerIndex} holds no snapshot at ${height}`);
    return StateSnapshot.from(
        Codec.decode(stored.encodedSnapshot, Type.StateSnapshot)
    ).stateMachineStateHash;
}

/**
 * E21: four peers, reductions held, participant timeouts stopped. The
 * auditor (not the next writer) is blind to gossip; the writer authors
 * block `height` for the others. The auditor then gets that block from its
 * author alone through the control port and signs it: its signature reaches
 * the others, theirs never reaches it. Block `height` is final for every
 * peer except the auditor, whose latest final point stays below it.
 */
export async function stageAuditorBehindLastFinalBlock(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    const forkId = h.activeForkId!;
    await holdReductions(h);
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const writer = await h.query.getNextPeerToWrite();
    const auditor = h.peers.find((peer) => peer.index !== writer.index)!;
    const others = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== auditor.index);
    await h.rpcStub.dropNetworkConfirmations(auditor.index);
    const height = await h
        .control(writer)
        .query.getNextBlockHeight(forkId)
        .request();
    await h.transition.advanceState({
        count: 1,
        waitForPeers: others,
        waitForFinalization: false
    });
    const authored = await h
        .control(writer)
        .query.getBlockByHeight(forkId, height)
        .request();
    if (!authored)
        throw new Error(`Writer ${writer.index} did not author ${height}`);
    const { signedBlock } = Codec.decode(
        authored.encodedBlockConfirmation,
        Type.BlockConfirmation
    );
    await h.transition.ingestBlockConfirmationWait({
        peerIndex: auditor.index,
        blockConfirmation: { signedBlock, signatures: [] },
        ingestOptions: {
            origin: BlockOrigin.NETWORK,
            senderAddress: writer.address
        }
    });
    await waitFor(async () => {
        for (const index of others) {
            const isFinal = await h
                .control(h.getPeer(index))
                .query.didEveryoneSignBlockAt(forkId, height)
                .request();
            if (!isFinal) return false;
        }
        return true;
    }, h.event.protocolEventTimeoutMs());
    return { forkId, writer, auditor, others, authored, height };
}
