// @spec-test-coverage-ignore: work found around a peer's own accepted or refused upload, shared by the OwnDisputeAcceptance declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import { Status } from "@/types";
import type { Address } from "@/types/types";
import { Codec, Type } from "@/utils";
import { blockStructWithTransactionHeader } from "@test/factory";
import type { DisputeValidationRun } from "@test/fixtures/customRpc/harnessControl/services/dispute/DisputeService";
import { holdReductions } from "@test/fixtures/DisputeWindowWorkflowStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * Only `disputerIndex` disputes: the other peers' own disputes and kills,
 * every reduction and every timeout check are held off.
 */
export async function isolateDisputer(
    h: MathPeerTestHarness,
    disputerIndex: number
): Promise<void> {
    await holdReductions(h);
    for (const { index } of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(index);
        if (index === disputerIndex) continue;
        await h.rpcStub.suppressDisputeKill(index);
        await h.dispute.suppressDisputeInitiation([index]);
    }
}

/** `disputerIndex` uploads its self-removal dispute of the active fork and the chain accepts it. */
export async function acceptOwnSelfRemoval(
    h: MathPeerTestHarness,
    disputerIndex: number
): Promise<void> {
    await h
        .control(h.getPeer(disputerIndex))
        .dispute.setForceExit(true)
        .request();
    await disputeOnHost(h, disputerIndex);
}

/** The writer due next on the active fork and the height it owes. */
export type DueWriter = { writer: Address; height: number };

/**
 * The writer due next, once its timeout deadline passed on chain, as
 * `peerIndex` computes it from its latest block.
 */
export async function waitPastWriterDeadline(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<DueWriter> {
    const { deadline, ...due } = await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm) => {
            const height = sm.stateProof.getNextBlockHeight(sm.forkId);
            const writer = await sm.diamondStateMachine.getNextToWrite();
            const { block } = sm.stateProof.getPrevious({
                forkId: sm.forkId,
                height
            });
            const { p2pTime, agreementTime, chainFallbackTime } = sm.timeConfig;
            return {
                writer,
                height,
                deadline:
                    block!.getRelevantTimestamp(writer) +
                    p2pTime +
                    agreementTime +
                    chainFallbackTime
            };
        }
    );
    await h.event.waitUntilTimestamp(deadline + 1);
    return due;
}

/**
 * `peerIndex`'s held-off timeout timer of `due` fires now: the real check
 * runs. Returns once it stored its timeout.
 */
export async function fireWriterTimeout(
    h: MathPeerTestHarness,
    peerIndex: number,
    due: DueWriter
): Promise<void> {
    const peer = h.getPeer(peerIndex);
    const forkId = h.activeForkId!;
    await h.control(peer).stub.restoreSuppressTimeoutCheck().request();
    await h.execOnHost(
        peer,
        (sm, args) => {
            sm.participantTimeoutService.scheduleCheck(
                args.forkId,
                args.height,
                args.writer,
                0,
                "participantTimeout(late timer)"
            );
            return true;
        },
        { forkId, ...due }
    );
    await waitFor(
        async () =>
            (await h.control(peer).query.getTimeout(forkId).request()) !== null,
        h.event.protocolEventTimeoutMs()
    );
}

/** The real timeout check of `due` runs on `peerIndex` and returns, whatever it decides. */
export async function runWriterTimeoutCheck(
    h: MathPeerTestHarness,
    peerIndex: number,
    due: DueWriter
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) =>
            sm.participantTimeoutService["tryTimeoutParticipant"](
                args.forkId,
                args.height,
                args.writer
            ),
        { forkId: h.activeForkId!, ...due }
    );
}

/** The method of each transaction that slashed on chain, with its sender and the address slashed, in chain order. */
export async function readSlashingCalls(
    h: MathPeerTestHarness
): Promise<{ method: string; from: string; slashed: string }[]> {
    const manager = h.channelManager;
    const logs = await manager.queryFilter(
        manager.filters.ChainSlashed(h.channelId)
    );
    return Promise.all(
        logs.map(async (log) => {
            const transaction = await log.getTransaction();
            return {
                method: manager.interface.parseTransaction(transaction)!.name,
                from: transaction.from,
                slashed: log.args.participant
            };
        })
    );
}

/** The author of the latest block, and another peer to dispute. */
export async function pickLatestAuthor(
    h: MathPeerTestHarness
): Promise<{ offender: Peer; disputer: Peer }> {
    const latest = await h
        .control(h.getPeer(0))
        .query.getLatestBlockInfo(h.activeForkId!)
        .request();
    const offender = h.peers.find(({ address }) => address === latest!.author)!;
    const disputer = h.peers.find(({ index }) => index !== offender.index)!;
    return { offender, disputer };
}

/** Final blocks are authored until one of a peer outside `authors` is the latest. */
export async function advanceUntilOtherAuthor(
    h: MathPeerTestHarness,
    authors: string[]
): Promise<void> {
    do await h.transition.advanceState({ count: 1, waitForFinalization: true });
    while (authors.includes((await pickLatestAuthor(h)).offender.address));
}

/** The number of fraud proofs `peer` stores against `offender`. */
export async function countStoredProofs(
    h: MathPeerTestHarness,
    peer: Peer,
    offender: Peer
): Promise<number> {
    return h.execOnHost(
        peer,
        (sm, args) =>
            sm.storage.fraudProofs.getFraudProofsForParticipant(args.offender)
                .length,
        { offender: offender.address }
    );
}

/**
 * `auditor` audits a dispute of `offender` whose last block is a second one
 * `offender` signed at the height of its latest block, one second later:
 * `auditor` holds the first, so `offender` signed two histories.
 */
export async function auditConflictingHistory(
    h: MathPeerTestHarness,
    auditor: Peer,
    offender: Peer
): Promise<void> {
    const { dispute, auditingData } = await h.dispute.fetchConstructedDispute(
        offender.index
    );
    const run = dispute.input.stateProof.milestones.at(-1)!.blockConfirmations;
    const latest = Block.fromBlockConfirmation(run.at(-1)!);
    expect(latest.author, "premise - the offender's own block").to.equal(
        offender.address
    );
    const second = await Block.fromBlockStruct(
        blockStructWithTransactionHeader(latest.blockStruct, {
            timestamp: latest.timestamp + 1
        }),
        offender.signer
    );
    run[run.length - 1] = second.blockConfirmationStruct;
    dispute.postedAuditingData = true;
    const { outcome } = await h.dispute.auditDispute(
        auditor.index,
        dispute,
        auditingData
    );
    expect(outcome).to.equal("returned");
}

/** Right before `peer`'s next upload retry loads its inbound run, `peer` loses its participant role. */
export async function endRoleBeforeRetry(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<void> {
    await h.execOnHost(
        peer,
        (sm, args) => {
            const eventSync = sm.eventSyncService;
            const load = eventSync.loadSynchronizedInboundRun;
            eventSync.loadSynchronizedInboundRun = async (...parameters) => {
                eventSync.loadSynchronizedInboundRun = load;
                const run = await load.apply(eventSync, parameters);
                sm.setStatus(args.synced);
                return run;
            };
            return true;
        },
        { synced: Status.SYNCED }
    );
}

/** The height pair a timeout of the next writer targets: the latest block's inbound height and the next height. */
export type TimeoutPair = { inboundHeight: number; height: number };

/** The pair a timeout would target now, from peer 0's latest block. */
export async function readTimeoutPair(
    h: MathPeerTestHarness
): Promise<TimeoutPair> {
    return h.execOnHost(h.getPeer(0), (sm) => {
        const { block } = sm.stateProof.getTip(sm.forkId)!;
        return { inboundHeight: block.inboundHeight, height: block.height + 1 };
    });
}

/**
 * The next writer stays silent past its deadline; another peer's real check
 * times it out and its dispute lands. The pair that timeout targets, the
 * inbound height the dispute names, and a third peer's audit of it.
 */
export async function disputeSilentWriter(h: MathPeerTestHarness): Promise<{
    pair: TimeoutPair;
    namedInboundHeight: number;
    audit: DisputeValidationRun;
}> {
    const writer = await h.query.getNextPeerToWrite();
    const [disputer, auditor] = h.peers.filter(
        ({ index }) => index !== writer.index
    );
    await isolateDisputer(h, disputer.index);
    const uploads = await h.rpcStub.recordDisputeSubmissions(disputer.index, {
        forward: true
    });
    const due = await waitPastWriterDeadline(h, disputer.index);
    await fireWriterTimeout(h, disputer.index, due);
    await h.rpcStub.waitUntilDisputeMutexIdle(disputer.index);
    const [{ encodedDispute, encodedAuditingData, revert }] =
        await uploads.submissions();
    expect(revert).to.equal(null);
    const dispute = Codec.decode(encodedDispute, Type.Dispute);
    const latest = Block.fromBlockConfirmation(
        dispute.input.stateProof.milestones.at(-1)!.blockConfirmations.at(-1)!
    );
    expect(dispute.input.timeout.participant).to.equal(writer.address);
    return {
        pair: {
            inboundHeight: latest.inboundHeight,
            height: Number(dispute.input.timeout.blockHeight)
        },
        namedInboundHeight: Number(dispute.input.lastInboundMessageBlockHeight),
        audit: await h.dispute.auditDispute(
            auditor.index,
            dispute,
            encodedAuditingData
                ? Codec.decode(encodedAuditingData, Type.DisputeAuditingData)
                : undefined
        )
    };
}
