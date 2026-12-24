// @spec-test-coverage-ignore: frozen-fork sync staging exercised by explicit FrozenForkSync declarations
import type { ForkId } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { latestHeight, nextWriters } from "@test/fixtures/MilestoneSyncStaging";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** A participant whose proof of `forkId` is frozen by its own dispute. */
export type FrozenParticipant = {
    forkId: ForkId;
    /** The frozen participant; it learns blocks and anchors only by sync. */
    requester: Peer;
    /** The next writer: it serves the requester's syncs. */
    responder: Peer;
    /** The participant that is neither. */
    other: Peer;
    /** The requester's head when its proof froze. */
    head: number;
};

/**
 * Three participants and three final blocks. One participant that does
 * not write next (the requester) stops taking network blocks, calldata
 * and live snapshot events, then starts its own self-removal dispute: the
 * signing-stop barrier freezes its proof. The upload is recorded and never
 * reaches the chain, so the fork stays undisputed on chain and the other
 * participants go on. No participant runs its timeout check.
 */
export async function stageFrozenParticipant(
    h: MathPeerTestHarness
): Promise<FrozenParticipant> {
    await h.lifecycle.start(3, 0);
    await h.transition.advanceState({ count: 3, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const [writer] = await nextWriters(h, 0, 1);
    const [requesterIndex, otherIndex] = [0, 1, 2].filter(
        (index) => index !== writer
    );
    const requester = h.getPeer(requesterIndex);
    for (const index of [0, 1, 2]) await h.rpcStub.suppressTimeoutCheck(index);
    await h.rpcStub.dropNetworkConfirmations(requester.index);
    await h.byzantine.stubCalldataHandler(requester.index);
    // it handles no chain event: only a sync's own anchor read can bring a
    // new anchor
    await h.rpcStub.holdContractLogs(requester.index);
    const recorder = await h.rpcStub.recordDisputeSubmissions(requester.index);
    try {
        expect(
            await h
                .control(requester)
                .dispute.startSelfRemovalDispute(forkId)
                .request()
        ).to.equal(true);
        // premise - the dispute stayed off chain
        expect(await recorder.submissions()).to.have.length(1);
    } finally {
        await recorder.restore();
    }
    expect(await h.query.killPeriod(forkId)).to.include({
        windowExists: false
    });
    return {
        forkId,
        requester,
        responder: h.getPeer(writer),
        other: h.getPeer(otherIndex),
        head: await latestHeight(h, requester, forkId)
    };
}

/**
 * The requester's stored proof record of `forkId` (hashes only), its next
 * height and whether it is frozen.
 */
export async function proofRecord(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
) {
    return await h.execOnHost(
        peer,
        (sm, args) => ({
            record: sm.storage.stateProof.getProof(args.forkId) ?? null,
            nextHeight: sm.stateProof.getNextBlockHeight(args.forkId),
            isFrozen: sm.stateProof.isFrozen(args.forkId)
        }),
        { forkId }
    );
}
