// @spec-test-coverage-ignore: past-genesis wrong-genesis staging exercised by explicit ValidationService, DisputeManager and E2E-FraudProofsBlockConfirmation declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { constructOwnDispute } from "./OwnDisputeConstruction";
import { StateSnapshot } from "@/models";
import { BlockConfirmationEthersType } from "@/types/ethers";
import type { Address, ForkId } from "@/types/types";
import * as factory from "@test/factory";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * Three participants author `blocks` final blocks after block zero and peer 0
 * posts the latest snapshot, so the chain holds the genesis fork past its
 * genesis. With one block the anchor is block one, which every participant
 * keeps as its proof start; with more, the re-root prunes block one. Returns
 * the fork and the author of block one, read before the post.
 */
export async function stageChainPastGenesis(
    h: MathPeerTestHarness,
    blocks: number = 1
) {
    await h.lifecycle.start(3, 0);
    const forkId = h.activeForkId!;
    await h.transition.advanceState({ count: 1, waitForFinalization: true });
    // read while it is the tip: a later final block prunes it
    const blockOne = (await h
        .control(h.getPeer(0))
        .query.getBlockByHeight(forkId, 1)
        .request())!;
    if (blocks > 1)
        await h.transition.advanceState({
            count: blocks - 1,
            waitForFinalization: true
        });
    expect(
        await h.transition.postSnapshotWait({
            peerIndex: 0,
            forkId: String(forkId)
        })
    ).to.not.equal(undefined);
    const onChain = StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
    expect(onChain.forkID, "chain on the genesis fork").to.equal(forkId);
    expect(onChain.isGenesis, "chain past genesis").to.equal(false);
    return { forkId, blockOneAuthor: blockOne.author as Address };
}

/**
 * `author`'s block one on `forkId` that does not link to block zero, signed
 * by `signer`: another signer than its author makes the block inauthentic.
 */
export async function encodeUnlinkedBlockOne(
    h: MathPeerTestHarness,
    author: Peer,
    forkId: ForkId,
    signer: Peer = author
): Promise<string> {
    return factory.buildAndEncodeBlock(signer.signer, {
        header: {
            channelId: h.channelId,
            forkId,
            transactionCnt: 1,
            participant: author.address as Address
        },
        previousBlockHash: factory.hash()
    });
}

/** Whose block one a staged WrongGenesis proof is about, and who signed it. */
export type WrongGenesisBlockOne = {
    /** the author of the observer's stored block one by default */
    author?: Peer;
    /** the author by default */
    signer?: Peer;
};

/**
 * `observer` stores a WrongGenesis proof on `forkId` for a block one of
 * `author` that does not link to block zero. Returns the address the proof
 * slashes: the block's signer.
 */
export async function storeWrongGenesisProof(
    h: MathPeerTestHarness,
    observer: Peer,
    forkId: ForkId,
    blockOne: WrongGenesisBlockOne = {}
): Promise<Address> {
    let author = blockOne.author;
    if (!author) {
        const stored = (await h
            .control(observer)
            .query.getBlockByHeight(forkId, 1)
            .request())!;
        author = h.peers.find((peer) => peer.address === stored.author)!;
    }
    const signer = blockOne.signer ?? author;
    await h.execOnHost(
        observer,
        (sm, args, { Block, ethers }) => {
            const [confirmation] = ethers.AbiCoder.defaultAbiCoder().decode(
                [args.blockType],
                args.encodedBlockOne
            );
            sm.fraudProofService.createWrongGenesisProof(
                Block.fromBlockConfirmation(confirmation),
                sm.stateProof.getGenesis(args.forkId)!
            );
            return true;
        },
        {
            forkId,
            blockType: BlockConfirmationEthersType,
            encodedBlockOne: await encodeUnlinkedBlockOne(
                h,
                author,
                forkId,
                signer
            )
        }
    );
    return signer.address as Address;
}

/**
 * `observer` stores a WrongGenesis proof (`storeWrongGenesisProof`) and
 * constructs its dispute of `forkId`. Returns whether the proof was stored
 * before and is stored after the construction, how many fraud proofs the
 * dispute applies and whether it lists the address the proof slashes (the
 * block's signer, its author by default) as slashed.
 */
export async function storeWrongGenesisProofAndConstruct(
    h: MathPeerTestHarness,
    observer: Peer,
    forkId: ForkId,
    blockOne: WrongGenesisBlockOne = {}
) {
    const author = await storeWrongGenesisProof(h, observer, forkId, blockOne);
    const isStored = async () =>
        (await h
            .control(observer)
            .query.getFraudProofType(author)
            .request()) !== null;
    const stored = await isStored();
    const { dispute, fraudProofs } = await constructOwnDispute(
        h,
        observer,
        forkId
    );
    return {
        stored,
        storedAfter: await isStored(),
        fraudProofCount: fraudProofs.length,
        authorMarkedSlashed: dispute.input.onChainSlashes.includes(author)
    };
}

/**
 * A synced spectator, then peer 0 posts the latest snapshot so the chain holds
 * the genesis fork past its genesis. With one block the anchor is block one,
 * which the spectator keeps as its proof start; with more, its re-root prunes
 * block one, so it stores none. The author of the tip feeds it an unlinked
 * block one through the spectating `wrongGenesisDetected` hook. Returns the
 * probe and that author.
 */
export async function runSpectatorWrongGenesisPastGenesis(
    h: MathPeerTestHarness,
    blocks: number = 2
) {
    // exactly `blocks` blocks: nobody authors while the spectator starts, and
    // that idle time must open no participant timeout
    await h.lifecycle.start(3, blocks);
    await suppressTimeoutChecks(
        h,
        h.peers.map(({ index }) => index)
    );
    const spectator = await h.join.addSpectatorWait();
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const tip = (await h
        .control(h.getPeer(0))
        .query.getLatestBlockBundle(forkId)
        .request())!;
    expect(tip.height, "the anchor's height").to.equal(blocks);
    expect(
        await h.transition.postSnapshotWait({
            peerIndex: 0,
            forkId: String(forkId)
        })
    ).to.not.equal(undefined);
    const onChain = StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
    expect(onChain.forkID, "chain on the genesis fork").to.equal(forkId);
    expect(onChain.isGenesis, "chain past genesis").to.equal(false);
    const other = h.peers.find(
        (p) => p.address === tip.author && p.index !== spectator.index
    )!;
    expect(
        (await h
            .control(spectator)
            .query.getBlockByHeight(forkId, 1)
            .request()) !== null,
        "the spectator stores block one only as its proof start"
    ).to.equal(blocks === 1);
    const encoded = await encodeUnlinkedBlockOne(h, other, forkId);
    const probe = await h
        .control(spectator)
        .validation.runBlockValidation(encoded, {
            strategy: "spectating",
            hook: "wrongGenesisDetected"
        })
        .request();
    return { probe, author: other };
}
