// @spec-test-coverage-ignore: genuine inbound consumed by a same-fork snapshot as its inbound head, shared by the unit and E2E declarations
import type { ForkId } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import * as factory from "@test/factory";
import { MathTestSession as TestSession } from "@test/harness";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";

/** a top-up lands, honest blocks consume it, then a posted snapshot makes it the inbound head S and prunes its ancestors on chain */
export async function stagePrunedGenuineInbound() {
    const h = TestSession.getHarness();
    await h.lifecycle.start(3, 1);
    const observer = h.getPeer(1);
    await h.join.forceInboundJoinWait({ participant: h.getPeer(0).address });
    const prunedHash = await h
        .control(observer)
        .query.getLatestInboundMessageHash()
        .request();
    expect(prunedHash, "top-up stored").to.not.equal(null);
    const prunedInbound: MessageBlockStruct = Codec.decode(
        (await h
            .control(observer)
            .query.getInboundMessageBlock(prunedHash!)
            .request())!.encodedMessageBlock,
        Type.MessageBlock
    );

    // one final block consumes the top-up and becomes the posted anchor, so
    // its carrier stays held as the proof start (blocks below it are pruned)
    await h.transition.advanceState({ count: 1, waitForFinalization: true });
    await h.transition.postSnapshotWait();

    // premise - the posted snapshot consumed the top-up -> it is the snapshot's inbound head S
    const snapshot = await h.channelManager.getStateSnapshot(h.channelId);
    expect(snapshot.snapshotData.latestInboundMessageBlockHash).to.equal(
        prunedHash
    );
    const snapshotInboundHeight = Number(
        snapshot.snapshotData.latestInboundMessageBlockHeight
    );
    expect(Number(prunedInbound.blockHeight)).to.equal(snapshotInboundHeight);
    const forkId = h.activeForkId!;
    return {
        prunedInbound,
        snapshotInboundHeight,
        forkId,
        carrier: await findCarrier(forkId, String(prunedHash))
    };
}

/** the honest signed block that consumed the inbound block `inboundHash` */
export async function findCarrier(forkId: ForkId, inboundHash: string) {
    const h = TestSession.getHarness();
    const observer = h.getPeer(1);
    const latest = await h
        .control(observer)
        .query.getLatestBlockHeight(forkId)
        .request();
    for (let height = 0; height <= latest!; height++) {
        const bundle = await h
            .control(observer)
            .query.getBlockByHeight(forkId, height)
            .request();
        // pruned below the final point
        if (!bundle) continue;
        const signedBlock = Codec.decode(
            bundle.encodedSignedBlock,
            Type.SignedBlock
        );
        const block = Codec.decode(signedBlock.encodedBlock, Type.Block);
        const carries = block.messageBlocks.some(
            (mb) => hash(Codec.encode(mb, Type.MessageBlock)) === inboundHash
        );
        if (carries) {
            return {
                signedBlock,
                author: bundle.author,
                hash: bundle.hash
            };
        }
    }
    throw new Error("no honest block carried the pruned inbound block");
}

/** the next writer authors a block carrying a fabricated inbound block one above the snapshot's inbound head; another peer ingests it and stores the forged-inbound proof */
export async function storeForgedInboundProofAboveHead(
    prunedInbound: MessageBlockStruct
) {
    const h = TestSession.getHarness();
    const forkId = h.activeForkId!;
    const writer = await h.query.getNextPeerToWrite();
    const observer = h.peers.find((peer) => peer.index !== writer.index)!;
    const latest = await h
        .control(observer)
        .query.getLatestBlockBundle(forkId)
        .request();
    const height = await h
        .control(observer)
        .query.getNextBlockHeight(forkId)
        .request();
    const timestamp = latest!.timestamp + 1;
    const call = await h
        .getPeer(writer.index)
        .p2pInstance.p2pContractInstance.add.populateTransaction(1);
    const fabricated = factory.messageBlock({
        previousBlockHash: hash(Codec.encode(prunedInbound, Type.MessageBlock)),
        blockHeight: BigInt(prunedInbound.blockHeight) + 1n,
        timestamp: BigInt(timestamp)
    });
    const encoded = await factory.buildAndEncodeBlock(
        h.getPeer(writer.index).signer,
        {
            header: {
                channelId: h.channelId,
                forkId,
                transactionCnt: height,
                timestamp
            },
            transaction: factory.transaction({
                body: { data: call.data }
            }),
            previousBlockHash: latest!.hash,
            messageBlocks: [fabricated]
        }
    );
    const probe = await h
        .control(observer)
        .validation.runBlockIngest(encoded)
        .request();
    expect(probe.firedHooks).to.include("forgedInboundMessageBlockDetected");
    return { author: writer.address, observer };
}

/**
 * `observer` stores a forged-inbound proof citing the inbound block at
 * `inboundHeight` that its retained block `carrierHash` consumed, a genuine
 * one. Returns the carrier's author and how many proofs it now stores
 * against that author.
 */
export async function storeForgedInboundProof(
    h: ReturnType<typeof TestSession.getHarness>,
    observer: ReturnType<typeof h.getPeer>,
    carrierHash: string,
    inboundHeight: number
): Promise<{ author: string; storedCount: number }> {
    return h.execOnHost(
        observer,
        (sm, args) => {
            const block = sm.stateProof.getBlock(args.carrierHash)!;
            sm.fraudProofService.createForgedInboundMessageBlockProof(
                block,
                block.messageBlocks.find(
                    (messageBlock) =>
                        Number(messageBlock.blockHeight) === args.inboundHeight
                )!
            );
            return {
                author: String(block.author),
                storedCount:
                    sm.storage.fraudProofs.getFraudProofsForParticipant(
                        block.author
                    ).length
            };
        },
        { carrierHash, inboundHeight }
    );
}
