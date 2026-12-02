// @spec-test-coverage-ignore: shared staging of a stored block missing one real participant signature; executable evidence belongs to its calling test declarations
import { Block } from "@/models";
import { toProvenHistory } from "@/stateProof/storedTail";
import type { Address, BlockHeight, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { authorUntilTurnOf } from "@test/fixtures/UnpostedExitStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * A three-peer channel where the writer's stored latest block lacks one
 * participant's valid confirmation signature. No peer runs the
 * participant-timeout check, so staging is not cut short by a timeout
 * dispute. One non-writer's broadcast is suppressed while the writer authors
 * the block; the writer's block is read once the other non-writer's
 * signature merged, and the silenced peer's own signed copy is read before
 * its broadcast is restored. Returns the writer, the silenced peer, the block as the writer stored it, the
 * silenced peer's signatures on it and the ones the writer lacks. With
 * `silenceNextWriter` the silenced peer is the one whose turn follows the
 * writer's; with `suppressWriterCalldataPost` the writer never posts its
 * block's calldata on its own.
 */
export async function stageMissingParticipantSignature(
    h: MathPeerTestHarness,
    options: {
        silenceNextWriter?: boolean;
        suppressWriterCalldataPost?: boolean;
    } = {}
) {
    await h.lifecycle.start(3, 1);
    const forkId = h.activeForkId!;
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);

    const writer = await h.query.getNextPeerToWrite();
    const silenced = options.silenceNextWriter
        ? await nextInTurnOrder(h, writer)
        : h.peers.find((peer) => peer.index !== writer.index)!;
    const third = h.peers.find(
        (peer) => peer.index !== writer.index && peer.index !== silenced.index
    )!;
    const height = await h
        .control(writer)
        .query.getNextBlockHeight(forkId)
        .request();
    if (options.suppressWriterCalldataPost)
        await h
            .control(writer)
            .stub.stubSuppressMaybePostBlockOnChain()
            .request();
    await h.byzantine.stubBroadcast(silenced.index);
    // add() resolves after the writer's own commit, so the block is stored
    await h.getPeer(writer.index).p2pInstance.p2pContractInstance.add(1);
    const readBundle = async (peer: { index: number }) =>
        (await h
            .control(h.getPeer(peer.index))
            .query.getLatestBlockBundle(forkId)
            .request())!;
    // the third peer's signature reaches the writer as usual; only the
    // silenced one stays missing, so wait for that merge before reading
    // the writer's block
    const committed = await readBundle(writer);
    await h.event.waitForBlockConfirmationProcessed({
        peerIndex: third.index,
        blockHash: committed.hash,
        keepConnection: true
    });
    const thirdSignatures = (await readBundle(third)).confirmationSignatures;
    await waitFor(async () => {
        const { confirmationSignatures } = await readBundle(writer);
        return thirdSignatures.every((signature) =>
            confirmationSignatures.includes(signature)
        );
    }, h.event.protocolEventTimeoutMs());
    const writerBundle = await readBundle(writer);
    expect(writerBundle.height).to.equal(height);
    // the silenced peer signed its own copy; the writer never saw it
    await h.event.waitForBlockConfirmationProcessed({
        peerIndex: silenced.index,
        blockHash: writerBundle.hash,
        keepConnection: true
    });
    const silencedBundle = (await h
        .control(silenced)
        .query.getLatestBlockBundle(forkId)
        .request())!;
    await h.control(silenced).stub.restoreBroadcast().request();

    expect(silencedBundle.hash).to.equal(writerBundle.hash);
    const missingSignatures = silencedBundle.confirmationSignatures.filter(
        (signature) => !writerBundle.confirmationSignatures.includes(signature)
    );
    expect(
        missingSignatures.length,
        "the silenced signature is missing on the writer"
    ).to.be.greaterThan(0);
    return {
        forkId,
        writer: h.getPeer(writer.index),
        silenced: h.getPeer(silenced.index),
        height,
        signedBlock: Codec.decode(
            writerBundle.encodedSignedBlock,
            Type.SignedBlock
        ),
        lateSignatures: silencedBundle.confirmationSignatures.map(String),
        missingSignatures
    };
}

/** The peer whose turn follows `writer`'s in the state machine's turn order. */
async function nextInTurnOrder(
    h: MathPeerTestHarness,
    writer: { index: number; address: string }
) {
    const turnOrder = await h
        .control(h.getPeer(writer.index))
        .query.getParticipants()
        .request();
    const nextAddress =
        turnOrder[(turnOrder.indexOf(writer.address) + 1) % turnOrder.length];
    return h.peers.find((peer) => peer.address === nextAddress)!;
}

/**
 * Four peers with every snapshot post and timeout check off, so the chain
 * anchor stays at the genesis and the stored proofs keep their exit hops.
 * Peer 3 leaves on its next turn while peer 1's broadcast is suppressed:
 * peer 1 signs the leave block, and no other peer receives that signature.
 * Its broadcast is restored only once it holds every other signature on the
 * leave block, so nothing relays that block again. Then `blocksAfter` blocks finalize the
 * leave, and peer 1's signature reaches the others on the blocks above it
 * only. Returns the fork, the silenced peer 1, the observer peer 0 and the
 * height of the leave block.
 */
export async function stageExitHopMissingSignature(
    h: MathPeerTestHarness,
    options: { blocksAfter: number }
) {
    await h.lifecycle.start(4, 2);
    const forkId = h.activeForkId!;
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h.control(peer).stub.stubPostStateSnapshot().request();
    }
    const leaverIndex = 3;
    const silenced = h.getPeer(1);
    const observer = h.getPeer(0);
    await authorUntilTurnOf(h, leaverIndex, [0, 1, 2, leaverIndex]);
    await h.byzantine.stubBroadcast(silenced.index);
    await h.transition.participantLeaveStateTransition({
        leaverIndex,
        waitForFinalization: false
    });
    const exitHeight = (await h
        .control(silenced)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    const otherSigners = [0, 2, leaverIndex].map(
        (index) => h.getPeer(index).address as Address
    );
    await waitFor(async () => {
        const signers = await blockSignersAt(
            h,
            silenced.index,
            forkId,
            exitHeight
        );
        return otherSigners.every((address) => signers.has(address));
    }, h.event.protocolEventTimeoutMs());
    await h.control(silenced).stub.restoreBroadcast().request();
    await h.transition.advanceState({
        count: options.blocksAfter,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    return { forkId, silenced, observer, exitHeight };
}

/** The block of hop `hopIndex` (the first block of its run) in peer `peerIndex`'s stored proof of `forkId`. */
export async function storedHopBlock(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    hopIndex: number
): Promise<Block> {
    const view = (await storedProofView(h, peerIndex, forkId))!;
    const { hops } = toProvenHistory(
        Codec.decode(view.encoded, Type.StoredProof)
    );
    return Block.fromBlockConfirmation(
        hops[hopIndex].milestone.blockConfirmations[0]
    );
}

/** The signers of the block peer `peerIndex` holds at `height` of `forkId`; empty when it holds none. */
export async function blockSignersAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    height: BlockHeight
): Promise<Set<Address>> {
    const bundle = await h
        .control(h.getPeer(peerIndex))
        .query.getBlockByHeight(forkId, height)
        .request();
    if (!bundle) return new Set();
    return Block.fromBlockConfirmation(
        Codec.decode(bundle.encodedBlockConfirmation, Type.BlockConfirmation)
    ).allSignerAddresses;
}
