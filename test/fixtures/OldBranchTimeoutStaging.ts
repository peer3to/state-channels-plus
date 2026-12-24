// @spec-test-coverage-ignore: old-branch timeout staging exercised by an explicit E2E-HiddenPredecessorTimeout declaration
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import { BlockEthersType } from "@/types/ethers";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import {
    fireWriterTimeout,
    waitPastWriterDeadline
} from "@test/fixtures/AcceptedOwnDisputeStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import {
    latestBlockOf,
    stageJoinBeforeAlicesTurn
} from "@test/fixtures/HiddenPredecessorStaging";
import { readLocalFinalizedHeight } from "@test/fixtures/OlderDisputeStaging";
import {
    mergeSignaturesInto,
    signBlockHash
} from "@test/fixtures/StateProofModuleStaging";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** Alice's second history: a side block Bob never saw, disputed by the joiner. */
export type OldBranchTimeout = {
    forkId: ForkId;
    alice: Peer;
    bob: Peer;
    charlie: Peer;
    /** Alice's side block; `honest` is the one she signed at its height for Bob. */
    side: Block;
    honest: Block;
    /** Bob's final height when the dispute lands, above both. */
    bobFinalHeight: number;
};

/**
 * The block `author` signs after `host`'s latest one, with the transaction
 * body of `encodedModel` and `host`'s pending inbound run: built by `host`'s
 * own block production, whose state is put back.
 */
async function craftNextBlock(
    h: MathPeerTestHarness,
    host: Peer,
    author: Peer,
    encodedModel: string
): Promise<Block> {
    const encoded = await h.execOnHost(
        host,
        async (sm, args, { Block: HostBlock, ethers }) =>
            sm.withMutex(
                async () => {
                    const production = sm.blockProductionService;
                    const forkId = sm.forkId;
                    const height = sm.stateProof.getNextBlockHeight(forkId);
                    const { header, body } = HostBlock.fromSignedBlock({
                        encodedBlock: args.encodedModel,
                        signature: "0x"
                    }).blockStruct.transaction;
                    const tx = {
                        header: {
                            ...header,
                            timestamp: 0n,
                            transactionCnt: BigInt(height)
                        },
                        body: { ...body }
                    };
                    const previous = sm.stateProof.getPrevious({
                        forkId,
                        height
                    });
                    production["adjustTimestampIfNeeded"](tx, previous.block!);
                    const inbound = production[
                        "getPendingInboundMessageBlocks"
                    ](previous.snapshot!);
                    const before = await sm.diamondStateMachine.getState();
                    const assembled =
                        await sm.snapshotAssemblyService.assembleFromTransaction(
                            { forkId, height },
                            tx,
                            previous.snapshot!,
                            inbound,
                            Number(tx.header.timestamp),
                            sm.diamondStateMachine
                        );
                    await sm.snapshotAssemblyService.restoreState(
                        before,
                        "a block crafted for another author"
                    );
                    if (!assembled.success)
                        throw new Error(
                            "The crafted block's transaction failed"
                        );
                    return ethers.AbiCoder.defaultAbiCoder().encode(
                        [args.blockType],
                        [
                            production["createBlock"](
                                tx,
                                assembled.stateSnapshot,
                                inbound,
                                previous.block!
                            )
                        ]
                    );
                },
                { taskName: "craft a side block" }
            ),
        { blockType: BlockEthersType, encodedModel }
    );
    return Block.fromBlockStruct(
        Codec.decode(encoded, Type.Block),
        author.signer
    );
}

/**
 * Alice signs a second block at the height of `honest`, on `charlie`'s
 * latest block, and `charlie` alone receives it.
 */
export async function deliverSideBlock(
    h: MathPeerTestHarness,
    peers: { alice: Peer; charlie: Peer },
    honest: Block
): Promise<Block> {
    const { alice, charlie } = peers;
    const side = await craftNextBlock(
        h,
        charlie,
        alice,
        String(honest.encode())
    );
    await h.transition.ingestBlockConfirmationWait({
        peerIndex: charlie.index,
        blockConfirmation: side.blockConfirmationStruct,
        ingestOptions: {
            origin: BlockOrigin.NETWORK,
            senderAddress: alice.address
        },
        keepConnection: true
    });
    return side;
}

/**
 * `stageJoinBeforeAlicesTurn` with Alice and Bob leaving Charlie's JOIN
 * unconsumed. After the last block all three share, Alice signs two blocks:
 * one for Bob, and a side block that consumes the JOIN and seats Charlie, for
 * Charlie alone. `goOn` lets Alice and Bob author and finalize more blocks.
 */
async function stageSideBlock(h: MathPeerTestHarness) {
    const pair = [0, 1];
    const {
        forkId,
        alice,
        bob,
        charlie,
        known: shared
    } = await stageJoinBeforeAlicesTurn(h, pair);

    await h.rpcStub.dropNetworkConfirmations(charlie.index);
    await h.byzantine.stubBroadcast(charlie.index);
    // Alice's block for Bob
    await h.transition.peerWrite({ peer: alice.index, waitForPeers: pair });
    const { block: honest } = await latestBlockOf(h, bob, forkId);
    // her side block, for Charlie
    const side = await deliverSideBlock(h, { alice, charlie }, honest);
    await h.event.waitUntilPeerStatus(charlie.index, Status.PARTICIPATING);
    const goOn = (count: number) =>
        h.transition.advanceState({
            count,
            waitForPeers: pair,
            waitForFinalization: true
        });
    return { forkId, alice, bob, charlie, shared, honest, side, goOn };
}

/** Two final histories of one fork: the side one consumed more inbound at a lower height. */
export type FinalSideBranch = {
    forkId: ForkId;
    /** Holds the higher history only; its key also signed `side`. */
    bob: Peer;
    /** Holds `side` as its final tip. */
    charlie: Peer;
    side: Block;
    /** Bob's final tip. */
    bobTip: Block;
};

/**
 * {@link stageSideBlock}, and Bob's key also signs the side block, outside
 * his runtime: it is final for Charlie. Alice and Bob go on above it, so Bob
 * finalized and pruned its height. Bob disputes nothing.
 */
export async function stageFinalSideBranch(
    h: MathPeerTestHarness
): Promise<FinalSideBranch> {
    const { forkId, bob, charlie, side, goOn } = await stageSideBlock(h);
    const sideHash = String(side.hash);
    await mergeSignaturesInto(h, charlie.index, sideHash, [
        await signBlockHash(h, bob.index, sideHash)
    ]);
    await h.dispute.suppressDisputeInitiation([bob.index]);
    await h.rpcStub.suppressDisputeKill(bob.index);
    await goOn(4);
    // the harness reads the next writer from honest peers: marked after that
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: bob.index });
    const { block: bobTip } = await latestBlockOf(h, bob, forkId);
    // premise - both are final: Bob's is higher, Charlie's consumed more
    expect(await readLocalFinalizedHeight(h, bob.index, forkId)).to.equal(
        bobTip.height
    );
    expect(await readLocalFinalizedHeight(h, charlie.index, forkId)).to.equal(
        side.height
    );
    expect(bobTip.height).to.be.greaterThan(side.height);
    expect(bobTip.inboundHeight).to.be.lessThan(side.inboundHeight);
    expect(
        await h
            .control(bob)
            .query.getBlockByHeight(forkId, side.height)
            .request(),
        "premise - Bob pruned his own block at the side block's height"
    ).to.equal(null);
    return { forkId, bob, charlie, side, bobTip };
}

/**
 * {@link stageSideBlock}, on which Alice and Bob go on until Bob finalized
 * and pruned that height. Charlie, who signed nothing on Bob's history, times
 * Bob out right after the side block once its deadline passed; the honest
 * history is live until then. Bob answers with his real timeout service,
 * audit and dispute; reductions and Alice's own disputes are held off.
 */
export async function stageOldBranchTimeout(
    h: MathPeerTestHarness
): Promise<OldBranchTimeout> {
    const { forkId, alice, bob, charlie, shared, honest, side, goOn } =
        await stageSideBlock(h);

    // Bob goes on, finalizes and prunes that height
    await goOn(2);
    await h.control(bob).stub.restoreSuppressTimeoutCheck().request();
    const { p2pTime } = await h.execOnHost(bob, (sm) => sm.timeConfig);
    // the honest history stays live up to the side block's deadline
    await h.event.waitUntilTimestamp(side.timestamp + p2pTime + 1);
    await goOn(2);
    const due = await waitPastWriterDeadline(h, charlie.index);
    expect(due).to.deep.equal({
        writer: bob.address,
        height: side.height + 1
    });
    const bobFinalHeight = (await readLocalFinalizedHeight(
        h,
        bob.index,
        forkId
    ))!;
    await assertOldBranchPremises(h, { shared, honest, side, bobFinalHeight });

    await fireWriterTimeout(h, charlie.index, due);
    const { input } = await waitForCommittedDisputeOf(
        h,
        bob.index,
        charlie.address
    );
    expect(input.timeout.participant).to.equal(bob.address);
    expect(Number(input.timeout.blockHeight)).to.equal(side.height + 1);
    return {
        forkId,
        alice,
        bob,
        charlie,
        side,
        honest,
        bobFinalHeight
    };
}

async function assertOldBranchPremises(
    h: MathPeerTestHarness,
    blocks: {
        shared: Block;
        honest: Block;
        side: Block;
        bobFinalHeight: number;
    }
): Promise<void> {
    const { shared, honest, side, bobFinalHeight } = blocks;
    const bob = h.getPeer(1);
    const charlie = h.getPeer(2);
    const forkId = h.activeForkId!;
    const { p2pTime } = await h.execOnHost(bob, (sm) => sm.timeConfig);
    expect(side.height).to.equal(honest.height);
    expect(side.hash).to.not.equal(honest.hash);
    expect(side.previousBlockHash).to.equal(shared.hash);
    expect(side.inboundHeight, "the side block consumed the JOIN").to.equal(
        honest.inboundHeight + 1
    );
    expect(side.timestamp).to.be.at.least(shared.timestamp);
    expect(side.timestamp).to.be.at.most(shared.timestamp + p2pTime);
    expect(bobFinalHeight).to.be.greaterThan(side.height + 1);
    for (const height of [side.height, side.height + 1])
        expect(
            await h
                .control(bob)
                .query.getBlockByHeight(forkId, height)
                .request(),
            "Bob pruned his own history there"
        ).to.equal(null);
    expect(
        (await latestBlockOf(h, charlie, forkId)).block.hash,
        "Charlie signed nothing after the side block"
    ).to.equal(side.hash);
}
