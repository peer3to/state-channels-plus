// @spec-test-coverage-ignore: final-history counter staging shared by the conflict and regression slash-set cases
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import { postAuditingData } from "@test/fixtures/ChallengeBoundaryStaging";
import {
    blockConfirmationAt,
    localFinalizedHeight,
    replaceStateProof,
    stageColludersForkAfterAnchor
} from "@test/fixtures/DisputeAuditStaging";
import { craftCoSignedBlock } from "@test/fixtures/DoubleSignStaging";
import {
    constructJoinerBypassDispute,
    type JoinerBypassDispute,
    readLocalFinalSnapshot,
    type SeatedJoinerHistory,
    stageSeatedJoinerHistory
} from "@test/fixtures/OmittedInboundJoinerStaging";
import { leaveUnposted } from "@test/fixtures/UnpostedExitStaging";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type { DisputeConflictsWithFinalStateStruct } from "@typechain-types/contracts/V1/types/DisputeFraudProofTypes";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";

/**
 * A block at `height` of the active fork, linked to peer 0's stored block
 * below it, authored by `authorIndex` and confirmed by each of
 * `confirmerIndices`. It commits a snapshot nobody holds.
 */
export async function forgeBlockSignedBy(
    h: MathPeerTestHarness,
    options: {
        height: number;
        authorIndex: number;
        confirmerIndices: number[];
    }
): Promise<BlockConfirmationStruct> {
    const previous = Block.fromBlockConfirmation(
        await blockConfirmationAt(h, 0, options.height - 1)
    );
    const forged = await craftCoSignedBlock(h, {
        forkId: h.activeForkId!,
        height: options.height,
        author: h.getPeer(options.authorIndex).address,
        coSigners: options.confirmerIndices.map(
            (index) => h.getPeer(index).address
        ),
        previousBlockHash: previous.hash
    });
    return forged.blockConfirmationStruct;
}

/**
 * The slash set of a conflict kill `counter` at a tail block of `dispute`,
 * read from the dispute's own blocks: every signer of the conflicting block
 * and of the blocks after it in its milestone (the staged runs are linked),
 * that is also in the signer set of the counter's final point.
 */
export async function tailConflictSlashes(
    h: MathPeerTestHarness,
    dispute: DisputeStruct,
    counter: DisputeConflictsWithFinalStateStruct
): Promise<string[]> {
    const run = dispute.input.stateProof.milestones[
        Number(counter.milestoneIndex)
    ]!.blockConfirmations.slice(Number(counter.blockIndex));
    const runSigners = new Set(
        run.flatMap((confirmation) =>
            [
                ...Block.fromBlockConfirmation(confirmation).allSignerAddresses
            ].map((address) => String(address).toLowerCase())
        )
    );
    const finalWalk = await h.channelManager.verifyMilestones.staticCall(
        counter.finalProof
    );
    return [...finalWalk.finalizedSignerSet].filter((address) =>
        runSigners.has(address.toLowerCase())
    );
}

/**
 * {@link stageColludersForkAfterAnchor}, then the colluders' omitted-data
 * dispute also carries a forged final point at pending Charlie's final
 * height, authored by colluder 1 and confirmed by colluder 2 but not signed
 * by the disputer (peer 0). It is the first block of an earlier milestone,
 * whose threshold the chain cannot check from the dispute, so its counter
 * slashes nobody; the tail block at that height in the last milestone gives
 * the counter that slashes. Only Charlie's kill may land: the colluders'
 * kills are suppressed. `beforeDispute` runs right before the upload with
 * Charlie's index. Returns the staging, Charlie's final height, the forged
 * final point, the posted dispute and what `beforeDispute` returned.
 */
export async function postForgedFinalPointConflict<TPrepared = undefined>(
    h: MathPeerTestHarness,
    beforeDispute?: (charlieIndex: number) => Promise<TPrepared>
) {
    const staged = await stageColludersForkAfterAnchor(h);
    const finalHeight = await localFinalizedHeight(h, staged.charlieIndex);
    expect(finalHeight ?? -1).to.be.greaterThan(staged.anchor.blockHeight);
    // the colluders hold every state: only Charlie's kill may land
    await Promise.all(
        [0, 1, 2].map((peerIndex) => h.rpcStub.suppressDisputeKill(peerIndex))
    );
    const forgedFinalPoint = await forgeBlockSignedBy(h, {
        height: finalHeight!,
        authorIndex: 1,
        confirmerIndices: [2]
    });
    const prepared = await beforeDispute?.(staged.charlieIndex);
    // the forged block is the first block of its own milestone before the
    // last one, which keeps the anchor
    const { dispute } = await h.tamper.postTamperedDispute(0, (tampered) =>
        replaceStateProof(tampered, [
            { blockConfirmations: [forgedFinalPoint] },
            ...staged.dispute.input.stateProof.milestones
        ])
    );
    return {
        staged,
        finalHeight: finalHeight!,
        forgedFinalPoint,
        dispute,
        prepared
    };
}

/**
 * Bob's block right above the bypass hop, linked to it and committing the
 * hop's state at its own height, appended to the hop's milestone. Its
 * snapshot becomes the dispute's latest state and the posted data is
 * committed again. Returns the appended block.
 */
export async function appendTailAboveBypassHop(
    h: MathPeerTestHarness,
    history: SeatedJoinerHistory,
    bypass: JoinerBypassDispute
): Promise<Block> {
    const { dispute, auditingData, hopBlock, hopSnapshot } = bypass;
    const bob = h.getPeer(history.bobIndex);
    const height = hopBlock.height + 1;
    const tailSnapshot = StateSnapshot.from({
        ...hopSnapshot.toStruct(),
        blockHeight: height
    });
    const { transaction } = hopBlock.blockStruct;
    const tailBlock = await Block.fromBlockStruct(
        {
            ...hopBlock.blockStruct,
            transaction: {
                ...transaction,
                header: {
                    ...transaction.header,
                    participant: bob.address,
                    transactionCnt: height
                }
            },
            previousBlockHash: hopBlock.hash,
            stateSnapshotHash: tailSnapshot.hash
        },
        bob.signer
    );
    dispute.input.stateProof = {
        milestones: [
            {
                blockConfirmations: [
                    hopBlock.blockConfirmationStruct,
                    tailBlock.blockConfirmationStruct
                ]
            }
        ]
    };
    dispute.input.latestStateSnapshotHash = tailSnapshot.hash;
    auditingData.latestStateSnapshot = tailSnapshot.toStruct();
    postAuditingData(dispute, auditingData);
    return tailBlock;
}

/**
 * Bob leaves above Charlie's JOIN and his exit snapshot is never posted: the
 * exit hop stays in Charlie's minimal stored proof, so the exit is a final
 * point past the JOIN below every later one. Bob still signs the colluders'
 * hops as a member of the chain anchor. Returns the exit's height.
 */
export async function stageExitPointAboveJoin(
    h: MathPeerTestHarness,
    history: SeatedJoinerHistory
): Promise<number> {
    const { exitHeight } = await leaveUnposted(h, history.bobIndex, [
        history.aliceIndex,
        history.bobIndex,
        history.charlieIndex
    ]);
    return exitHeight;
}

/**
 * `stageSeatedJoinerHistory`, Bob's exit above the JOIN
 * (`stageExitPointAboveJoin`), three more final blocks, then the bypass hop
 * one block below Charlie's latest final point, whose conflict he cannot
 * prove, and a tail block at that final point
 * (`appendTailAboveBypassHop`). The dispute carries two counters: the tail
 * block's conflict, which slashes nobody (its only signer Bob left before
 * that final point, so he is outside its signer set), and the hop's
 * regression.
 */
export async function stageTailConflictAboveBypassHop(h: MathPeerTestHarness) {
    const history = await stageSeatedJoinerHistory(h);
    const charlie = h.getPeer(history.charlieIndex);
    const exitHeight = await stageExitPointAboveJoin(h, history);
    await h.transition.advanceState({
        count: 3,
        waitForPeers: [history.aliceIndex, charlie.index],
        waitForFinalization: true
    });
    const latestFinal = await readLocalFinalSnapshot(
        h,
        charlie.index,
        history.forkId
    );
    const hopHeight = latestFinal.blockHeight - 1;
    expect(
        hopHeight - 1,
        "a final point past the JOIN lies below G"
    ).to.be.at.least(exitHeight);
    const bypass = await constructJoinerBypassDispute(h, history, {
        height: hopHeight
    });
    const tailBlock = await appendTailAboveBypassHop(h, history, bypass);
    expect(
        tailBlock.height,
        "the tail block is at Charlie's final point"
    ).to.equal(latestFinal.blockHeight);
    await h.rpcStub.makeFinalPointUnprovable(charlie.index, hopHeight);
    return { history, charlie, bypass, tailBlock };
}
