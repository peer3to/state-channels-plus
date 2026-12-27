// @spec-test-coverage-ignore: staging for the trimmed dispute proof, exercised by explicit DisputeManager declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { Block } from "@/models";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { nextWriters } from "@test/fixtures/MilestoneSyncStaging";
import { constructOwnDispute } from "@test/fixtures/OwnDisputeConstruction";
import { waitFor } from "@test/utils/waitFor";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type { MilestoneProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** A block of a dispute proof's last milestone: its height, author and confirmation signers (sorted). */
export type ProofRunBlock = {
    height: number;
    author: string;
    signers: string[];
};

/**
 * Three participants author `finalBlocks` final blocks, then `tailBlocks`
 * (default two) blocks the third writer neither sees nor signs: an
 * unfinalized tail whose blocks carry one confirmation signature each, from
 * the other of the first two writers. The third writer's calldata handler
 * is stubbed and no participant timeout disputes the fork. Returns the
 * first tail writer, once it holds the tail blocks with these signatures, and
 * the other two.
 */
export async function stageUnfinalizedTail(
    h: MathPeerTestHarness,
    finalBlocks: 0 | 2,
    tailBlocks: 1 | 2 = 2
) {
    await h.lifecycle.start(3, 0);
    const participants = [0, 1, 2];
    if (finalBlocks > 0)
        await h.transition.advanceState({
            count: finalBlocks,
            waitForPeers: participants,
            waitForFinalization: true
        });
    const [first, second, silent] = await nextWriters(h, 0, 3);
    for (const index of participants)
        await h.rpcStub.suppressTimeoutCheck(index);
    await h.rpcStub.dropNetworkConfirmations(silent);
    await h.byzantine.stubCalldataHandler(silent);
    await h.transition.advanceState({
        count: tailBlocks,
        waitForPeers: [first, second],
        waitForFinalization: false
    });
    const forkId = h.activeForkId!;
    const disputer = h.getPeer(first);
    const tip = (await h
        .control(disputer)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    // the other writer's signature arrives after the block
    const tailSigners = [first, second].map(
        (index) => h.getPeer(index).address
    );
    for (let height = tip - tailBlocks + 1; height <= tip; height++)
        await waitFor(async () => {
            const block = await storedRunBlock(h, disputer, forkId, height);
            const signers = new Set([block.author, ...block.signers]);
            return tailSigners.every((address) => signers.has(address));
        }, h.event.protocolEventTimeoutMs());
    return {
        forkId,
        disputer,
        second: h.getPeer(second),
        silent: h.getPeer(silent)
    };
}

/**
 * `peer` constructs its dispute of the active fork. Returns the blocks of
 * the dispute proof's last milestone, the same heights as the proof module
 * stores them, the proof's milestone count, whether the chain walks the
 * proof and accepts its latest state, and whether it posts auditing data.
 */
export async function constructDisputeAgainstStoredBlocks(
    h: MathPeerTestHarness,
    peer: Peer
) {
    const forkId = h.activeForkId!;
    const { dispute, auditingData } = await constructOwnDispute(
        h,
        peer,
        forkId
    );
    const milestones = dispute.input.stateProof.milestones;
    const proved = milestones
        .at(-1)!
        .blockConfirmations.map((confirmation) => toRunBlock(confirmation));
    const stored: ProofRunBlock[] = [];
    for (const { height } of proved)
        stored.push(await storedRunBlock(h, peer, forkId, height));
    const chain = h.channelManager;
    const walk = await chain.verifyMilestones.staticCall({
        channelId: dispute.input.channelId,
        forkId: dispute.input.forkId,
        stateProof: dispute.input.stateProof,
        genesisStateSnapshotData: auditingData.genesisStateSnapshotData,
        milestoneSnapshots: auditingData.milestoneSnapshots
    });
    return {
        proved,
        stored,
        milestoneCount: milestones.length,
        isWalked: walk.valid,
        isLatestStateCorrect:
            walk.valid &&
            (await chain.isCorrectLatestState.staticCall(dispute)),
        postedAuditingData: dispute.postedAuditingData
    };
}

/**
 * `disputer` disputes the active fork for real (its own force exit as the
 * reason) and the chain commits it. Returns the upload method it used and
 * the last milestone's confirmation signature counts of the dispute the
 * chain committed, as `observer` saw it.
 */
export async function uploadOwnDispute(
    h: MathPeerTestHarness,
    disputer: Peer,
    observer: Peer
) {
    const forkId = h.activeForkId! as ForkId;
    await h.control(disputer).dispute.setForceExit(true).request();
    const probe = await h.rpcStub.recordDisputeSubmissions(disputer.index, {
        forward: true
    });
    await h.execOnHost(
        disputer,
        async (sm, args) => {
            await sm.disputeManager.dispute(args.forkId);
            return true;
        },
        { forkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
    const [submission] = await probe.submissions();
    const committed = await waitForCommittedDisputeOf(
        h,
        observer.index,
        disputer.address,
        forkId
    );
    const submitted = Codec.decode(submission.encodedDispute, Type.Dispute);
    const lastRunSignatureCounts = (milestones: MilestoneProofStruct[]) =>
        milestones
            .at(-1)!
            .blockConfirmations.map(
                (confirmation) => confirmation.signatures.length
            );
    return {
        method: submission.method,
        submittedSignatureCounts: lastRunSignatureCounts(
            submitted.input.stateProof.milestones
        ),
        committedSignatureCounts: lastRunSignatureCounts(
            committed.input.stateProof.milestones
        )
    };
}

async function storedRunBlock(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId,
    height: number
): Promise<ProofRunBlock> {
    const bundle = (await h
        .control(peer)
        .query.getBlockByHeight(forkId, height)
        .request())!;
    return {
        height: bundle.height,
        author: bundle.author,
        signers: bundle.confirmationSignerAddresses.sort()
    };
}

function toRunBlock(confirmation: BlockConfirmationStruct): ProofRunBlock {
    const block = Block.fromBlockConfirmation(confirmation);
    return {
        height: block.height,
        author: String(block.author),
        signers: confirmation.signatures
            .map((signature) =>
                String(block.signatureToAddress(String(signature)))
            )
            .sort()
    };
}
