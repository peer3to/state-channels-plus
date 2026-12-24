// @spec-test-coverage-ignore: conflicting sync proof staging exercised by explicit SpectateService declarations
import { Block } from "@/models";
import type { SyncPayload } from "@/types";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import type { BlockHeight, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { buildAndEncodeBlock } from "@test/factory";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { applyServedSyncPayload } from "@test/fixtures/PinnedSyncStaging";
import {
    applyPayloads,
    servedRunPayload,
    stageAnchoredHistory,
    stageConflictingOverlapPayload,
    withHeldFreshRequester
} from "@test/fixtures/SyncProofStaging";
import { waitFor } from "@test/utils/waitFor";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { getBytes, type Signer, Wallet } from "ethers";

/** Where the served proof holds the second block of the height. */
export type ConflictPlacement =
    /** next to the first one, in the only milestone */
    | "sameMilestone"
    /** in a milestone of its own */
    | "otherMilestone"
    /** both blocks in a milestone wholly below the chain's anchor, which no walk checks */
    | "skippedPrefix"
    /** no conflict: the skipped milestone holds two blocks of the double signer at different heights that are one JavaScript number */
    | "skippedUnsafeHeights";

/** Who signed the second block. */
export type ConflictSigners =
    /** the double signer, as the author of both blocks */
    | "sharedAuthor"
    /** a key outside the channel as author, the double signer as confirmer of both blocks */
    | "sharedConfirmer"
    /** a key outside the channel only */
    | "outsider";

/** 2^53: a JavaScript number cannot tell it from the next height. */
const UNSAFE_HEIGHT = 2n ** 53n;

/** A block at `height` of the fork with random contents, by `author`, with `confirmer`'s confirmation. */
async function craftBlock(
    h: MathPeerTestHarness,
    { forkId, height }: { forkId: ForkId; height: BlockHeight | bigint },
    author: Signer,
    confirmer?: Signer
): Promise<BlockConfirmationStruct> {
    const { signedBlock } = Codec.decode(
        await buildAndEncodeBlock(author, {
            header: { channelId: h.channelId, forkId, transactionCnt: height }
        }),
        Type.BlockConfirmation
    );
    const { hash } = Block.fromSignedBlock(signedBlock);
    return {
        signedBlock,
        signatures: confirmer
            ? [await confirmer.signMessage(getBytes(hash))]
            : []
    };
}

/**
 * Three participants with final blocks above the chain's anchor. Participant
 * 2 (the requester) syncs on participant 0's proof of them, which holds two
 * different blocks at one height. The double signer is participant 1: with
 * `signers` "sharedAuthor" or "sharedConfirmer" it signed both, with
 * "outsider" it signed at most the genuine one. Timeout checks are
 * suppressed, so only the proof can start a dispute.
 */
export async function applyConflictingSyncProof(
    h: MathPeerTestHarness,
    placement: ConflictPlacement,
    signers: ConflictSigners
) {
    const { forkId, anchor, latestHeight, payload } =
        await stageAnchoredHistory(h, { blocksAfter: 3 });
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const [responder, doubleSigner, requester] = h.peers;
    const { run, payload: served } = await servedRunPayload(
        h,
        forkId,
        payload,
        { from: anchor.blockHeight, to: latestHeight },
        anchor.toStruct()
    );
    const outsider = Wallet.createRandom();
    const isAuthorShared = signers === "sharedAuthor";
    // the double signer authored the genuine block, or confirmed it
    const index = run.findIndex(
        ({ author }, at) =>
            at > 0 && (author === doubleSigner.address) === isAuthorShared
    );
    const genuine = Block.fromBlockConfirmation(run[index].confirmation);
    expect(
        genuine.didSign(doubleSigner.address),
        "premise: the double signer signed the genuine block"
    ).to.equal(true);
    const conflicting = await craftBlock(
        h,
        genuine.coordinates,
        isAuthorShared ? doubleSigner.signer : outsider,
        signers === "sharedConfirmer" ? doubleSigner.signer : undefined
    );
    const skipped = [
        await craftBlock(h, { forkId, height: 1 }, outsider),
        await craftBlock(h, { forkId, height: 1 }, outsider)
    ];
    if (placement === "skippedUnsafeHeights") {
        expect(Number(UNSAFE_HEIGHT + 1n)).to.equal(Number(UNSAFE_HEIGHT));
        // the last block alone makes the walk skip the milestone
        skipped.splice(
            0,
            1,
            await craftBlock(
                h,
                { forkId, height: UNSAFE_HEIGHT },
                doubleSigner.signer
            ),
            await craftBlock(
                h,
                { forkId, height: UNSAFE_HEIGHT + 1n },
                doubleSigner.signer
            )
        );
    }
    addConflict(served, placement, index, conflicting, skipped);

    const { query } = h.control(requester);
    const headBefore = await query.getLatestBlockHeight(forkId).request();
    const { result, rejections } = await applyServedSyncPayload(
        h,
        requester,
        responder,
        forkId,
        served
    );
    return {
        forkId,
        responder,
        doubleSigner,
        requester,
        verdict: result.verdict,
        rejections,
        isResponderBlacklisted: await query
            .isBlacklisted(responder.address)
            .request(),
        isHeadKept:
            (await query.getLatestBlockHeight(forkId).request()) === headBefore,
        isConflictStored: await h.execOnHost(
            requester,
            (sm, { hash }) => sm.stateProof.getBlock(hash) !== undefined,
            { hash: String(Block.fromBlockConfirmation(conflicting).hash) }
        ),
        fraudProofTypes: await Promise.all(
            h.peers.map((peer) =>
                query.getFraudProofType(peer.address).request()
            )
        )
    };
}

/**
 * A spectator syncs on a proof with two different blocks at one height:
 * signed by the same two participants, or, with `isMemberDoubleSigner`
 * false, the second one by a key outside the channel alone. A peer outside
 * the channel serves it: its rejection alone never aborts a spectator.
 * `isAborted` is read after the verdict.
 */
export async function applyConflictingSyncProofOnSpectator(
    h: MathPeerTestHarness,
    { isMemberDoubleSigner = true } = {}
) {
    const { forkId, payload, first, support, tail } =
        await stageConflictingOverlapPayload(h);
    if (!isMemberDoubleSigner)
        payload.stateProof.milestones[1].blockConfirmations[0] =
            await craftBlock(
                h,
                { forkId, height: support.height },
                Wallet.createRandom()
            );
    const participants = [...h.peers];
    for (const { index } of participants)
        await h.rpcStub.suppressTimeoutCheck(index);
    const outsider = await h.join.createSpectatorPeer();
    return await withHeldFreshRequester(h, async (spectator) => {
        const outcome = await applyPayloads(h, spectator, forkId, [payload], {
            responderIndex: outsider.index,
            inspect: { heights: [first.height, support.height, tail.height] }
        });
        if (isMemberDoubleSigner)
            await h.event.waitForPeers("onAbort", [spectator.index], 1);
        const { query } = h.control(spectator);
        return {
            ...outcome,
            isAborted: spectator.eventSpies.onAbort?.called ?? false,
            fraudProofTypes: await Promise.all(
                participants.map((peer) =>
                    query.getFraudProofType(peer.address).request()
                )
            )
        };
    });
}

/** Puts the second block of the height into `payload`'s proof; `skipped`: the blocks of a skipped milestone. */
function addConflict(
    payload: SyncPayload,
    placement: ConflictPlacement,
    index: number,
    conflicting: BlockConfirmationStruct,
    skipped: BlockConfirmationStruct[]
): void {
    const { milestones } = payload.stateProof;
    const [snapshot] = payload.milestoneSnapshots;
    if (placement === "sameMilestone")
        milestones[0].blockConfirmations.splice(index + 1, 0, conflicting);
    else if (placement === "otherMilestone") {
        milestones.push({ blockConfirmations: [conflicting] });
        payload.milestoneSnapshots.push(snapshot);
    } else {
        milestones.unshift({ blockConfirmations: skipped });
        payload.milestoneSnapshots.unshift(snapshot);
    }
}

/** The stored type of the double-sign proof. */
export const DOUBLE_SIGN_PROOF = String(
    toSolidityFraudProofType(FraudProofType.BlockDoubleSign)
);

/** Waits for the first slash on chain, then expects `address` as the only one. */
export async function assertOnlySlashed(
    h: MathPeerTestHarness,
    address: string
): Promise<void> {
    await waitFor(
        async () =>
            (await h.channelManager.getOnChainSlashedParticipants(h.channelId))
                .length > 0,
        h.event.protocolEventTimeoutMs()
    );
    await h.assert.dispute.slashedOnChainExactly([address]);
}
