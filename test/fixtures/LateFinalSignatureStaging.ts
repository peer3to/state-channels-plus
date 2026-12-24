// @spec-test-coverage-ignore: late final-signature staging exercised by explicit StoredBlockMergeService declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    reconstructedProof,
    stagePromotedChannel
} from "./MilestoneSyncStaging";
import { Codec, Type } from "@/utils";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/**
 * {@link stagePromotedChannel} with six blocks after the promotion, peer 0
 * keeping only author signatures from the join on: its JOIN milestone (the
 * change hop) is proven by a run of the change block and the blocks whose
 * authors complete its signers, and its later final point's run starts
 * above that run. The participants stop running writer-timeout checks and
 * peer 0's real ingest is put back. Peer 1 holds the change block with its
 * direct signatures. Returns the observer (peer 0), the relayer (peer 1),
 * the change height, peer 0's runs and peer 1's copy of the change block.
 */
async function stageJoinRunWithSupport(h: MathPeerTestHarness) {
    const staged = await stagePromotedChannel(h, {
        postPromotionBlocks: 6,
        authorSigned: { fromJoin: true }
    });
    const { forkId, changeHeight } = staged;
    for (const index of staged.participants)
        await h.rpcStub.suppressTimeoutCheck(index);
    const observer = h.getPeer(0);
    const relayer = h.getPeer(1);
    await h.control(observer).stub.restoreKeepOnlyAuthorSignatures().request();
    const runs = (await reconstructedProof(h, observer.index, forkId))
        .milestoneConfirmationHeights;
    const changeCopy = (await h
        .control(relayer)
        .query.getBlockByHeight(forkId, changeHeight)
        .request())!;
    return { ...staged, observer, relayer, runs, changeCopy };
}

/**
 * `relayer` gossips `encodedBlockConfirmation` to `observer` over the real
 * network; the stored-block merge it schedules on the observer, once run,
 * and what the observer broadcast meanwhile.
 */
export async function gossipToStoredBlock(
    h: MathPeerTestHarness,
    observer: ReturnType<MathPeerTestHarness["getPeer"]>,
    relayer: ReturnType<MathPeerTestHarness["getPeer"]>,
    encodedBlockConfirmation: string,
    blockHash: string
) {
    const control = h.control(observer);
    await control.stub.recordStoredMerges().request();
    await control.stub.recordSyncEmissions().request();
    try {
        await h
            .control(relayer)
            .byzantine.sendBlockConfirmation(
                encodedBlockConfirmation,
                observer.address
            )
            .request();
        await waitFor(
            async () =>
                (await control.stub.getStoredMergeRecords().request()).some(
                    (record) => record.blockHash === blockHash
                ),
            h.event.protocolEventTimeoutMs()
        );
        return {
            merges: await control.stub.getStoredMergeRecords().request(),
            broadcasts: (await control.stub.getSyncEmissionRecords().request())
                .broadcasts
        };
    } finally {
        await control.stub.restoreStoredMergeRecording().request();
        await control.stub.restoreSyncEmissionRecording().request();
    }
}

/**
 * A retained JOIN milestone whose run on peer 0 needs supporting blocks
 * gets the change block's missing direct signatures by gossip from peer 1:
 * the late signatures at or below the final point are merged, the change
 * run shrinks to the change block alone and the supporting blocks no other
 * milestone keeps are pruned. The merge is a duplicate: not relayed, no
 * verdict on the relayer.
 */
export async function assertLateFinalSignatureShrinksJoinRun(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, changeHeight, observer, relayer, runs, changeCopy } =
        await stageJoinRunWithSupport(h);
    const control = h.control(observer);
    const changeRun = runs.at(-2)!;
    const finalHeight = runs.at(-1)![0];
    expect(changeRun[0], "premise - the change hop is a milestone").to.equal(
        changeHeight
    );
    expect(
        changeRun.length,
        "premise - the change run needs supporting blocks"
    ).to.be.greaterThan(1);
    expect(
        changeHeight,
        "premise - the change block is below the final point"
    ).to.be.lessThan(finalHeight);
    const held = (await control.query
        .getBlockByHeight(forkId, changeHeight)
        .request())!;
    const missing = changeCopy.confirmationSignerAddresses.filter(
        (signer) => !held.confirmationSignerAddresses.includes(signer)
    );
    expect(
        missing,
        "premise - the relayer's copy carries direct signatures the observer lacks"
    ).to.not.deep.equal([]);
    // the supporting blocks of the change run no later milestone keeps
    const lastRun = runs.at(-1)!;
    const supportOnly = changeRun
        .slice(1)
        .filter((height) => !lastRun.includes(height));
    expect(
        supportOnly,
        "premise - a supporting block belongs to the change run alone"
    ).to.not.deep.equal([]);

    const { merges, broadcasts } = await gossipToStoredBlock(
        h,
        observer,
        relayer,
        changeCopy.encodedBlockConfirmation,
        changeCopy.hash
    );

    expect(merges).to.deep.equal([
        { blockHash: changeCopy.hash, result: "DUPLICATE" }
    ]);
    expect(broadcasts, "a duplicate is not relayed").to.deep.equal([]);
    const after = (await reconstructedProof(h, observer.index, forkId))
        .milestoneConfirmationHeights;
    expect(
        after.at(-2),
        "the change run is the change block alone"
    ).to.deep.equal([changeHeight]);
    // confirmations of the tip still in flight can advance the final point
    expect(
        after.at(-1)![0],
        "the final point did not move down"
    ).to.be.at.least(lastRun[0]);
    const merged = (await control.query
        .getBlockByHeight(forkId, changeHeight)
        .request())!;
    expect(merged.confirmationSignerAddresses).to.include.members(missing);
    for (const height of supportOnly)
        expect(
            await control.query.getBlockHashAt(forkId, height).request(),
            `the supporting block ${height} is pruned`
        ).to.equal(null);
    expect(
        await control.query.isBlacklisted(relayer.address).request()
    ).to.equal(false);
    expect(
        await control.query.isConnectedTo(relayer.address).request()
    ).to.equal(true);
}

/**
 * The same staging; peer 1 gossips its copy of the change block with an
 * added signature of a signer outside the channel (neither in the block's
 * participant union nor in a required hop set). At or below the final
 * point that signature is not merged and not judged: the merge is a
 * duplicate with no verdict, the relayer stays connected and not
 * blacklisted; the eligible signatures it carried are merged.
 */
export async function assertIneligibleLateFinalSignatureNotMergedNorPunished(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, changeHeight, observer, relayer, runs, changeCopy } =
        await stageJoinRunWithSupport(h);
    const control = h.control(observer);
    expect(
        changeHeight,
        "premise - the change block is below the final point"
    ).to.be.lessThan(runs.at(-1)![0]);
    const outsider = ethers.Wallet.createRandom();
    const confirmation = Codec.decode(
        changeCopy.encodedBlockConfirmation,
        Type.BlockConfirmation
    );
    const encoded = String(
        Codec.encode(
            {
                ...confirmation,
                signatures: [
                    ...confirmation.signatures.map(String),
                    await outsider.signMessage(ethers.getBytes(changeCopy.hash))
                ]
            },
            Type.BlockConfirmation
        )
    );

    const { merges, broadcasts } = await gossipToStoredBlock(
        h,
        observer,
        relayer,
        encoded,
        changeCopy.hash
    );

    expect(merges).to.deep.equal([
        { blockHash: changeCopy.hash, result: "DUPLICATE" }
    ]);
    expect(broadcasts).to.deep.equal([]);
    const merged = (await control.query
        .getBlockByHeight(forkId, changeHeight)
        .request())!;
    expect(
        merged.confirmationSignerAddresses,
        "the outsider's signature is not merged"
    ).to.not.include(outsider.address);
    expect(
        merged.confirmationSignerAddresses,
        "the eligible signatures it carried are merged"
    ).to.include.members(changeCopy.confirmationSignerAddresses);
    expect(
        await control.query.isBlacklisted(relayer.address).request()
    ).to.equal(false);
    expect(
        await control.query.isConnectedTo(relayer.address).request()
    ).to.equal(true);
}
