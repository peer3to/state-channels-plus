// @spec-test-coverage-ignore: staging for the commit step's signing, observed on the stored blocks; executable evidence belongs to its calling test declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { Address } from "@/types/types";
import { blockSignersAt } from "@test/fixtures/LateSignatureStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * Three peers; the next writer authors its block off-wire, and an observer
 * runs it through its full ingest pipeline. With `blacklistAuthor` the
 * observer blacklists the author first. Returns whether the observer's
 * stored copy carries the observer's own signature.
 */
export async function observerSignsIngestedBlock(
    h: MathPeerTestHarness,
    options: { blacklistAuthor: boolean }
): Promise<boolean> {
    await h.lifecycle.start(3, 1);
    const { leader, observer, authored, startHeight, forkId } =
        await h.transition.authorNextBlockOffWireWait();
    if (options.blacklistAuthor)
        await h
            .control(observer)
            .network.blacklistAndDisconnectPeerByAddress(leader.address)
            .request();

    const ingested = await h
        .control(observer)
        .validation.runBlockIngest(authored.encodedBlockConfirmation)
        .request();

    expect(ingested.resultName, "the observer stores the block").to.equal(
        "SUCCESS"
    );
    const signers = await blockSignersAt(
        h,
        observer.index,
        forkId,
        startHeight
    );
    expect(signers.has(leader.address as Address), "premise").to.equal(true);
    return signers.has(observer.address as Address);
}

/**
 * Three peers; the next writer authors its block off-wire and posts it as
 * calldata, and the other two learn it only from the chain event, with
 * their own broadcasts suppressed so neither gets it as a copy first.
 * Returns whether the writer after that block and the third peer each
 * carry their own signature on their stored copy.
 */
export async function ownSignaturesOnBlockPostedOnChain(
    h: MathPeerTestHarness
): Promise<{ nextWriterSigned: boolean; otherSigned: boolean }> {
    await h.lifecycle.start(3, 1);
    const leader = await h.query.getNextPeerToWrite();
    const observers = h.peers.filter((peer) => peer.index !== leader.index);
    for (const peer of observers) await h.byzantine.stubBroadcast(peer.index);
    const { forkId, startHeight } =
        await h.transition.postNextBlockOnlyOnChainWait();
    for (const peer of observers)
        await waitFor(
            async () =>
                (await h
                    .control(peer)
                    .query.getBlockByHeight(forkId, startHeight)
                    .request()) !== null,
            h.event.protocolEventTimeoutMs()
        );
    const nextWriterAddress = await h
        .control(observers[0])
        .query.getNextToWrite()
        .request();
    const nextWriter = observers.find(
        (peer) => peer.address === nextWriterAddress
    );
    expect(nextWriter, "premise: an observer writes next").to.not.equal(
        undefined
    );
    const other = observers.find((peer) => peer !== nextWriter)!;
    const signs = async (peer: (typeof observers)[number]) =>
        (await blockSignersAt(h, peer.index, forkId, startHeight)).has(
            peer.address as Address
        );
    return {
        nextWriterSigned: await signs(nextWriter!),
        otherSigned: await signs(other)
    };
}
