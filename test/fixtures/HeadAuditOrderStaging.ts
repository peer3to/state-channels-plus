// @spec-test-coverage-ignore: forged-head and real-head audit order staging shared by the balance-invariant E2E declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { DisputeFraudProofType } from "@/types/sol-enums";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import {
    prepareForgedDepositsHead,
    stageBlindPendingAuditor
} from "@test/fixtures/DisputeAuditStaging";
import { readDisputeKill } from "@test/fixtures/OmittedInboundJoinerStaging";
import {
    readAuditResults,
    readReductionState
} from "@test/fixtures/StateProofModuleStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/** A dispute head: the block's hash and its encoding. */
export type AuditedHead = { hash: string; encodedBlock: string };

/** The auditor's active proof at the head's height: what no audit may move. */
export type AuditorProofView = {
    latestBlockHash: string | null;
    blockHashAtHead: string | null;
};

/** `head`'s height and the snapshot hash it commits to. */
export function headPoint(head: AuditedHead) {
    const block = Codec.decode(head.encodedBlock, Type.Block);
    return {
        height: Number(block.transaction.header.transactionCnt),
        stateSnapshotHash: String(block.stateSnapshotHash)
    };
}

/** The auditor's active proof: its tip and the block it holds at `headHeight`. */
export async function readAuditorProofView(
    h: MathPeerTestHarness,
    auditorIndex: number,
    forkId: ForkId,
    headHeight: number
): Promise<AuditorProofView> {
    const control = h.control(h.getPeer(auditorIndex));
    const latest = await control.query.getLatestBlockHash(forkId).request();
    return {
        latestBlockHash: latest === null ? null : String(latest),
        blockHashAtHead: await control.query
            .getBlockHashAt(forkId, headHeight)
            .request()
    };
}

/** Until `auditorIndex` keeps `head`'s latest state as a reduction state of `forkId`. */
export async function waitUntilAuditorKeptHeadState(
    h: MathPeerTestHarness,
    auditorIndex: number,
    forkId: ForkId,
    head: AuditedHead
): Promise<void> {
    const { stateSnapshotHash } = headPoint(head);
    await waitFor(
        async () =>
            (await readReductionState(
                h,
                auditorIndex,
                forkId,
                stateSnapshotHash
            )) !== null,
        h.event.protocolEventTimeoutMs()
    );
}

/**
 * Three participants and a blind pending auditor (`stageBlindPendingAuditor`)
 * whose audit proof walks are parked. Peer 0 opens the window with its
 * real-head self-removal dispute, peer 1 adds its real-head dispute to that
 * window, and peer 2 posts the forged-head dispute (`postForgedDepositsHead`):
 * all three audits park before the walk. The participants' kills and their
 * other disputes are suppressed: only the auditor's counters land.
 */
export async function stageParallelHeadAudits(h: MathPeerTestHarness) {
    // The window opens before the audits are parked, so the evidence period
    // covers the two later uploads, the held walks and their release, the
    // three audits, and the auditor's own kill-and-dispute upload. Use the
    // approved balance-invariant evidence window, as the other audit orders.
    await h.scenario.preDisputeSetup({ timeConfig: { evidenceTime: 15 } });
    const forkId = h.activeForkId!;
    const { auditorIndex, restoreGossip } = await stageBlindPendingAuditor(
        h,
        [0, 1, 2]
    );
    await Promise.all(
        [0, 1, 2].map((index) => h.rpcStub.suppressDisputeKill(index))
    );
    await h.dispute.suppressDisputeInitiation([0, 1, 2]);
    const walks = await h.rpcStub.holdProofWalks(auditorIndex);

    const realHead = (await h
        .control(h.getPeer(0))
        .query.getLatestBlockInfo(forkId)
        .request())!;
    const forged = await prepareForgedDepositsHead(h, 2, [auditorIndex]);
    await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
    h.context.leftChannelPeerIndices = [...h.context.leftChannelPeerIndices, 0];
    const [openWindow, postRealHead, postForgedHead] = await Promise.all([
        h.tamper.prepareTamperedDispute(0, () => {}, { markMalicious: false }),
        // the open window is peer 1's reason
        h.tamper.prepareTamperedDispute(
            1,
            (dispute) => {
                dispute.input.requireExistingDisputeWindow = true;
            },
            { markMalicious: false }
        ),
        h.tamper.prepareTamperedDispute(2, forged.tamper)
    ]);
    const headHeight = headPoint(realHead).height;
    const proofBefore = await readAuditorProofView(
        h,
        auditorIndex,
        forkId,
        headHeight
    );
    await openWindow();
    // Both later submissions depend on that opening, not on each other.
    await Promise.all([postRealHead(), postForgedHead()]);
    const forgedHead = forged.head;
    await walks.waitUntilHeld([realHead.hash, realHead.hash, forgedHead.hash]);
    return {
        forkId,
        auditorIndex,
        restoreGossip,
        walks,
        realHead,
        forgedHead,
        headHeight,
        proofBefore
    };
}

/**
 * The outcome every audit order of the forged-head dispute (peer 2) and the
 * real-head disputes must reach: the auditor kills the forged dispute once,
 * with DisputeInvalidBalanceInvariant; the real-head disputes stand (no
 * other kill); its active proof is the one it held before the audits
 * (`proofBefore`); it keeps the real head's latest state for the reduction
 * and not the forged one. Gossip is restored, and the channel reduces to
 * peer 1 and the auditor: peer 0 leaves by its self-removal and only peer 2
 * is slashed.
 */
export async function assertForgedKilledRealHeadReduces(
    h: MathPeerTestHarness,
    options: {
        forkId: ForkId;
        auditorIndex: number;
        realHead: AuditedHead;
        forgedHead: AuditedHead;
        proofBefore: AuditorProofView;
        restoreGossip: () => Promise<void>;
    }
): Promise<void> {
    const { forkId, auditorIndex } = options;
    const auditor = h.getPeer(auditorIndex);
    const submitter = h.getPeer(2);
    await h.eventCountsBarrier.waitFor(
        () =>
            auditor.eventSpies.onDisputeKilled
                ?.getCalls()
                .some(
                    ({ args }) =>
                        args[1] === forkId && args[2] === submitter.address
                ) ?? false,
        {
            timeoutMs: h.event.protocolEventTimeoutMs(),
            timeoutMessage:
                "The auditor did not observe the forged submitter's dispute kill"
        }
    );
    const kill = await readDisputeKill(h, submitter.address);
    expect(kill.killer).to.equal(auditor.address);
    expect(kill.appliedProofTypes).to.deep.equal([
        DisputeFraudProofType.DisputeInvalidBalanceInvariant
    ]);

    const { height, stateSnapshotHash: realHash } = headPoint(options.realHead);
    const forgedHash = headPoint(options.forgedHead).stateSnapshotHash;
    await waitUntilAuditorKeptHeadState(
        h,
        auditorIndex,
        forkId,
        options.realHead
    );
    expect(
        await readAuditorProofView(h, auditorIndex, forkId, height),
        "the audits leave the auditor's active proof unchanged"
    ).to.deep.equal(options.proofBefore);
    const kept = await readAuditResults(h, auditorIndex, forkId);
    expect(
        kept.map((result) => result.snapshotHash),
        "the forged state is not kept for the reduction"
    ).to.not.include(forgedHash);
    expect(
        kept.find((result) => result.snapshotHash === realHash),
        "the real head's state is kept readable for the reduction"
    ).to.deep.equal({ snapshotHash: realHash, isReadable: true });

    await options.restoreGossip();
    await h.dispute.resolveDisputeWait({
        forkId,
        honestPeerIndices: [1, auditorIndex]
    });
    await h.assert.dispute.slashedOnChainExactly([submitter.address]);
    // the real-head disputes stand: the forged dispute is the only kill
    const kills = await h.channelManager.queryFilter(
        h.channelManager.filters.DisputeKilled(h.channelId)
    );
    expect(kills.map((log) => log.args.disputer)).to.deep.equal([
        submitter.address
    ]);
    expect(
        [
            ...(await h.control(auditor).query.getParticipants().request())
        ].sort(),
        "the reduced fork keeps peer 1 and the auditor"
    ).to.deep.equal([h.getPeer(1).address, auditor.address].sort());
}
