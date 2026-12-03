// @spec-test-coverage-ignore: shared staging of a stored block missing one real participant signature; executable evidence belongs to its calling test declarations
import { Block } from "@/models";
import { toProvenHistory } from "@/stateProof/storedTail";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { Address, BlockHeight, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { authorUntilTurnOf } from "@test/fixtures/UnpostedExitStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { getBytes } from "ethers";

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

/**
 * The observer audits the dispute of the leaver, peer 3, over its last
 * signed state, the leave block of `stageExitHopMissingSignature` (two
 * blocks after the leave). The leaver, its broadcast suppressed so that no
 * other peer gets it, first takes the silenced signature on its leave
 * block, which its proof then proves alone; its auditing data is posted.
 * The observer's exit hop still runs to the block above the leave block.
 * With `advanceDuringMerge` the compaction write of the accepted proof is
 * held before it is queued while the participants finalize one more block
 * and the observer's stored proof moves to it, then released. Returns the
 * leave height, the audit run, the observer's stored proof before and after
 * it, its latest height before and after it, and whether its stored exit
 * hop then carries the silenced signature.
 */
export async function auditLeaverDisputeOverFullExitBlock(
    h: MathPeerTestHarness,
    options: { advanceDuringMerge: boolean }
) {
    const { forkId, silenced, observer, exitHeight } =
        await stageExitHopMissingSignature(h, { blocksAfter: 2 });
    const leaver = h.getPeer(3);
    // the test constructs its dispute; an exit fallback's own dispute
    // would race that construction on the same leaver
    await h.dispute.suppressDisputeInitiation([leaver.index]);
    await h.byzantine.stubBroadcast(leaver.index);
    const exitBundle = (await h
        .control(silenced)
        .query.getBlockByHeight(forkId, exitHeight)
        .request())!;
    await h.transition.ingestBlockConfirmationWait({
        peerIndex: leaver.index,
        blockConfirmation: {
            signedBlock: Codec.decode(
                exitBundle.encodedSignedBlock,
                Type.SignedBlock
            ),
            signatures: [
                await silenced.signer.signMessage(getBytes(exitBundle.hash))
            ]
        },
        ingestOptions: {
            origin: BlockOrigin.NETWORK,
            senderAddress: silenced.address
        },
        keepConnection: true,
        // its processed event fired when the block was first stored
        waitForProcessed: false
    });
    await waitFor(
        async () =>
            (await blockSignersAt(h, leaver.index, forkId, exitHeight)).has(
                silenced.address as Address
            ),
        h.event.protocolEventTimeoutMs()
    );
    await h.control(leaver).dispute.setForceExit(true).request();
    await h.tamper.stubConstructDispute(
        leaver.index,
        async (dispute, sm, args) => {
            await sm.p2pManager.localRpc.dispute.truncateStateProofToHeight(
                dispute,
                args.height as number
            );
        },
        {
            autoRestore: true,
            markMalicious: false,
            args: { height: exitHeight }
        }
    );
    const { dispute, auditingData } = await h.dispute.fetchConstructedDispute(
        leaver.index
    );
    dispute.postedAuditingData = true;
    const before = (await storedProofView(h, observer.index, forkId))!;
    expect(
        before.hopHeights[0],
        "premise: the observer's exit hop runs to the block above the leave block"
    ).to.deep.equal([exitHeight, exitHeight + 1]);
    expect(
        before.finalized.height,
        "premise: the dispute ends below the observer's final point"
    ).to.be.greaterThan(exitHeight);
    const { query, stub } = h.control(observer);
    const heightBefore = await query.getLatestBlockHeight(forkId).request();
    if (options.advanceDuringMerge)
        await stub.holdStoredProofCompaction().request();
    try {
        const audit = h.dispute.auditDispute(
            observer.index,
            dispute,
            auditingData
        );
        // settled below; a failure before that is not left unhandled
        audit.catch(() => undefined);
        if (options.advanceDuringMerge) {
            await waitFor(
                async () =>
                    (await stub
                        .getStoredProofCompactionHoldEntered()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs()
            );
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            await waitFor(
                async () =>
                    (await storedProofView(h, observer.index, forkId))!
                        .finalized.height > before.finalized.height,
                h.event.protocolEventTimeoutMs()
            );
            await stub.releaseStoredProofCompaction().request();
        }
        const run = await audit;
        return {
            exitHeight,
            run,
            before,
            after: (await storedProofView(h, observer.index, forkId))!,
            heightBefore,
            heightAfter: await query.getLatestBlockHeight(forkId).request(),
            exitHopHasSilencedSignature: (
                await storedHopBlock(h, observer.index, forkId, 0)
            ).allSignerAddresses.has(silenced.address)
        };
    } finally {
        await stub.releaseStoredProofCompaction().request();
    }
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
