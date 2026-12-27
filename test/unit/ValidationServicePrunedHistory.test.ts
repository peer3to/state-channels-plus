import type { Address } from "@/types/types";
import * as factory from "@test/factory";
import { storedBlocks } from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// crafted confirmations run through validateBlockConfirmation host-side via
// validation.runBlockValidation (record-only side effects) on a peer whose
// stored history below its latest block is pruned, as the maintained proof
// leaves it below its final point. A free height below the next height never reaches validation
// (BlockQueueManager settles it as past); a stored or next height still
// takes the normal paths.

describe("Unit: ValidationService pruned history", function () {
    it("live strategy, a participant that signed the stored final block authors another block at its height → provable conflicting signing: the fork is disputed at once", async function () {
        const h = TestSession.getHarness();
        // final blocks 1..3 on the genesis block zero: the observer keeps
        // block 3, its final point, and has pruned 0..2
        await h.lifecycle.start(3, 3);
        const observer = h.getPeer(0);
        const forkId = h.activeForkId!;
        const latestHeight = 3;
        const nextHeight = await h
            .control(observer)
            .query.getNextBlockHeight(forkId)
            .request();
        // premise - the history below is pruned, the same height still
        // holds the stored block
        expect(
            await storedBlocks(h, observer, String(forkId), [0, 1, 2])
        ).to.deep.equal([null, null, null]);
        expect(latestHeight).to.be.lessThan(nextHeight);

        const stored = await h
            .control(observer)
            .query.getBlockByHeight(forkId, latestHeight)
            .request();
        // every participant signed the final stored block: authoring another
        // block at its height is signing two conflicting histories
        const other = h.peers.find((p) => p.address !== stored!.author)!;
        const encoded = await factory.buildAndEncodeBlock(other.signer, {
            header: {
                channelId: h.channelId,
                forkId,
                transactionCnt: latestHeight,
                participant: other.address as Address
            },
            previousBlockHash: factory.hash()
        });

        const r = await h
            .control(observer)
            .validation.runBlockValidation(encoded)
            .request();

        // provable fraud is acted on immediately, not only disconnected
        expect(r.resultName).to.equal("DISPUTE");
        expect(r.disputedForkIds).to.deep.equal([String(forkId)]);
    });

    it("live strategy, an unlinked block at the next height → still blockIsNotLinkedAndIsNotFirstBlock → DISCONNECT", async function () {
        const h = TestSession.getHarness();
        // final blocks 1..3 on the genesis block zero: the observer keeps
        // block 3, its final point, and has pruned 0..2
        await h.lifecycle.start(3, 3);
        const observer = h.getPeer(0);
        const forkId = h.activeForkId!;
        const nextHeight = await h
            .control(observer)
            .query.getNextBlockHeight(forkId)
            .request();
        // premise - the pruned history leaves the next height unchanged
        expect(
            await storedBlocks(h, observer, String(forkId), [0, 1, 2])
        ).to.deep.equal([null, null, null]);
        expect(nextHeight).to.equal(4);

        const encoded = await factory.buildAndEncodeBlock(observer.signer, {
            header: {
                channelId: h.channelId,
                forkId,
                transactionCnt: nextHeight,
                participant: observer.address as Address
            },
            previousBlockHash: factory.hash()
        });

        const r = await h
            .control(observer)
            .validation.runBlockValidation(encoded)
            .request();

        expect(r.resultName).to.equal("DISCONNECT");
        expect(r.disputedForkIds).to.deep.equal([]);
        expect(r.firedHooks).to.include("blockIsNotLinkedAndIsNotFirstBlock");
    });
});
