// @spec-test-coverage-ignore: signature-variant staging exercised by explicit StoredBlockMergeService and StateProofModule declarations
import { gossipToStoredBlock } from "./LateFinalSignatureStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { signBlockVariant } from "./QueueAdmissionFixture";
import {
    readForceExitRequests,
    recordForceExitRequests
} from "./StateProofModuleStaging";
import { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/** Valid signatures of one key over one block hash, each with other bytes. */
const VARIANT_COUNT = 120;

/** The tracked whole-proof bytes of the fork: what the byte trigger measures. */
async function readTrackedProofBytes(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<number> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) =>
            sm.stateProof["maintained"].get(args.forkId)!.growth.proofBytes,
        { forkId }
    );
}

/**
 * Four participants, none running the participant-timeout check; the
 * silenced one's broadcast is suppressed, so the writer's next block stays
 * above the final point on the observer, which holds every other
 * confirmation of it. Returns the held block and the peers.
 */
async function stageHeldBlockAboveFinal(h: MathPeerTestHarness) {
    await h.lifecycle.start(4, 1);
    // a suppressed broadcast leaves the table without the silenced
    // confirmation: no timeout dispute may cut the staging short
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const forkId = h.activeForkId!;
    const writer = await h.query.getNextPeerToWrite();
    const [silenced, observer, relayer] = h.peers.filter(
        (peer) => peer.index !== writer.index
    );
    const control = h.control(observer);
    await h.byzantine.stubBroadcast(silenced.index);
    await h.getPeer(writer.index).p2pInstance.p2pContractInstance.add(1);
    const written = (await h
        .control(writer)
        .query.getLatestBlockBundle(forkId)
        .request())!;
    await h.event.waitForBlockConfirmationProcessed({
        peerIndex: observer.index,
        blockHash: written.hash,
        keepConnection: true
    });
    // every confirmation but the silenced one reached the observer: its
    // stored block and proof bytes change no further
    const isHeldByAllButSilenced = async () => {
        const block = await control.query
            .getBlockByHeight(forkId, written.height)
            .request();
        return (
            block?.hash === written.hash &&
            [observer, relayer].every((peer) =>
                block.confirmationSignerAddresses.includes(peer.address)
            )
        );
    };
    await waitFor(isHeldByAllButSilenced);
    const held = (await control.query
        .getBlockByHeight(forkId, written.height)
        .request())!;
    const finalHeight = await h.execOnHost(
        observer,
        (sm, args) => sm.stateProof.getFinalPoint(args.forkId)!.block.height,
        { forkId }
    );
    expect(
        finalHeight,
        "premise - the block is above the final point"
    ).to.be.lessThan(held.height);
    const { signedBlock } = Codec.decode(
        held.encodedBlockConfirmation,
        Type.BlockConfirmation
    );
    return { forkId, writer, silenced, observer, relayer, held, signedBlock };
}

function signAs(h: MathPeerTestHarness, peer: { index: number }) {
    return h.signerFor(slotAccountIndex(peer.index));
}

/**
 * A relayer gossips the observer a copy of the held block that carries many
 * valid signatures of the writer (other bytes than its author signature)
 * over the real network, with the observer's snapshot post byte threshold
 * one byte above its tracked proof. The observer keeps one signature per
 * signer and recovers only the signatures within the relayer's allowance:
 * the stored block and the tracked proof bytes are unchanged, no
 * snapshot post and no force exit is requested, and the merge is a
 * duplicate, not relayed. The writer is blacklisted for the double
 * signature; the relayer is not.
 */
export async function assertGossipedSignatureVariantsKeepOne(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, writer, observer, relayer, held, signedBlock } =
        await stageHeldBlockAboveFinal(h);
    const control = h.control(observer);
    const wallet = signAs(h, writer);
    const variants = Array.from({ length: VARIANT_COUNT }, (_, index) =>
        signBlockVariant(wallet, held.hash, index)
    );
    const encoded = String(
        Codec.encode(
            { signedBlock, signatures: variants },
            Type.BlockConfirmation
        )
    );
    const { proofBytes } = await control.stub
        .stubSnapshotPostProofBytesAboveOwnGrowth(forkId)
        .request();
    await control.stub.recordFinalSnapshotPosts().request();
    await recordForceExitRequests(h, [observer.index]);
    // the author signature takes the first place of the sender's allowance
    const confirmationAllowance = await h.execOnHost(
        observer,
        (sm) => sm.storage.queues.maxChannelParticipants - 1
    );
    expect(
        VARIANT_COUNT,
        "premise - the copy exceeds its sender's allowance"
    ).to.be.greaterThan(confirmationAllowance);
    await control.stub.observeDoubleSignatureLogs().request();

    const { merges, broadcasts } = await gossipToStoredBlock(
        h,
        observer,
        relayer,
        encoded,
        held.hash
    );

    expect(merges).to.deep.equal([
        { blockHash: held.hash, result: "DUPLICATE" }
    ]);
    expect(broadcasts, "no variant is relayed").to.deep.equal([]);
    // each recovered variant conflicts with the held author signature
    expect(
        await control.stub.getDoubleSignatureLogs().request(),
        "no signature beyond the allowance is recovered"
    ).to.have.length(confirmationAllowance);
    const merged = (await control.query
        .getBlockByHeight(forkId, held.height)
        .request())!;
    expect(
        merged.confirmationSignatures,
        "no variant is stored"
    ).to.have.members(held.confirmationSignatures);
    expect(
        await readTrackedProofBytes(h, observer.index, forkId),
        "the proof bytes are unchanged"
    ).to.equal(proofBytes);
    expect(
        await control.stub.getFinalSnapshotPostRecords().request()
    ).to.deep.equal([]);
    expect(await readForceExitRequests(h, observer.index)).to.deep.equal([]);
    expect(
        await control.query.isBlacklisted(writer.address).request(),
        "the double signer is reported"
    ).to.equal(true);
    expect(
        await control.query.isBlacklisted(relayer.address).request()
    ).to.equal(false);
}

/**
 * A relayer gossips the observer a copy of the held block whose author
 * signature is another valid signature of the writer, with the silenced
 * participant's missing confirmation. The confirmation merges and the
 * observer relays the block with the author signature it holds: the other
 * author signature is neither stored nor relayed, and the writer is
 * blacklisted for the double signature.
 */
export async function assertOtherAuthorSignatureNotRelayed(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, writer, silenced, observer, relayer, held, signedBlock } =
        await stageHeldBlockAboveFinal(h);
    const control = h.control(observer);
    const otherAuthorSignature = signBlockVariant(
        signAs(h, writer),
        held.hash,
        0
    );
    expect(
        otherAuthorSignature,
        "premise - another author signature"
    ).not.to.equal(String(signedBlock.signature));
    const silencedSignature = signAs(h, silenced).signMessageSync(
        ethers.getBytes(held.hash)
    );
    expect(
        held.confirmationSignatures,
        "premise - the silenced confirmation is missing"
    ).not.to.include(silencedSignature);
    const encoded = String(
        Codec.encode(
            {
                signedBlock: {
                    encodedBlock: signedBlock.encodedBlock,
                    signature: otherAuthorSignature
                },
                signatures: [silencedSignature]
            },
            Type.BlockConfirmation
        )
    );

    const { merges, broadcasts } = await gossipToStoredBlock(
        h,
        observer,
        relayer,
        encoded,
        held.hash
    );

    // the relayed block may come back from its receivers: a duplicate
    expect(merges[0]).to.deep.equal({
        blockHash: held.hash,
        result: "BROADCAST"
    });
    const relayed = broadcasts.filter((record) => record.hash === held.hash);
    expect(relayed).to.have.length(1);
    expect(
        relayed[0].originalSignature,
        "the held author signature is relayed"
    ).to.equal(String(signedBlock.signature));
    expect(relayed[0].confirmationSignatures).to.have.members([
        ...held.confirmationSignatures,
        silencedSignature
    ]);
    const merged = (await control.query
        .getBlockByHeight(forkId, held.height)
        .request())!;
    expect(
        Codec.decode(merged.encodedBlockConfirmation, Type.BlockConfirmation)
            .signedBlock.signature,
        "the held author signature is stored"
    ).to.equal(signedBlock.signature);
    expect(merged.confirmationSignatures).to.have.members([
        ...held.confirmationSignatures,
        silencedSignature
    ]);
    expect(
        await control.query.isBlacklisted(writer.address).request(),
        "the double signer is reported"
    ).to.equal(true);
    expect(
        await control.query.isBlacklisted(relayer.address).request()
    ).to.equal(false);
}
