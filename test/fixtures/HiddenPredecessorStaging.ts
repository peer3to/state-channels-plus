// @spec-test-coverage-ignore: hidden-predecessor timeout staging exercised by the E2E-HiddenPredecessorTimeout declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import { Status } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import {
    type DueWriter,
    fireWriterTimeout,
    waitPastWriterDeadline
} from "@test/fixtures/AcceptedOwnDisputeStaging";
import {
    committedDisputeLogs,
    holdReductions
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { assertHeldWindowOutcome } from "@test/fixtures/HeldWindowReduction";
import {
    addFreshSpectator,
    joinAsPendingParticipant,
    readLocalFinalizedHeight,
    waitForChainInboundHead
} from "@test/fixtures/OlderDisputeStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** Alice's block that seats Charlie, which Bob does not hold. */
export type HiddenPredecessor = {
    forkId: ForkId;
    alice: Peer;
    bob: Peer;
    charlie: Peer;
    /** The hidden block and the block before it, the last one Bob holds. */
    hidden: Block;
    encodedHiddenBlock: string;
    known: Block;
    /** Bob takes in blocks again, posted ones included. */
    restoreBobIntake: () => Promise<void>;
};

/** The latest block `peer` holds on `forkId`. */
export async function latestBlockOf(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<{ block: Block; encodedSignedBlock: string }> {
    const { encodedSignedBlock } = (await h
        .control(peer)
        .query.getLatestBlockBundle(forkId)
        .request())!;
    return {
        block: Block.fromSignedBlock(
            Codec.decode(encodedSignedBlock, Type.SignedBlock)
        ),
        encodedSignedBlock
    };
}

/**
 * Alice (peer 0) and Bob (peer 1) write in turn and Charlie, a synced
 * spectator, joined: his JOIN is on chain. `omitting` leave it out of their
 * blocks. Bob wrote the latest block, which all three hold, at a height
 * where the turn order after Alice's next block, with Charlie seated by
 * it, is Bob's. Every timeout timer, reduction and Alice's own calldata
 * post and disputes are held off.
 */
export async function stageJoinBeforeAlicesTurn(
    h: MathPeerTestHarness,
    omitting: number[],
    { isCosigned = false }: { isCosigned?: boolean } = {}
): Promise<{
    forkId: ForkId;
    alice: Peer;
    bob: Peer;
    charlie: Peer;
    known: Block;
}> {
    await h.lifecycle.start(2, 0, { isCosigned });
    const [alice, bob] = [h.getPeer(0), h.getPeer(1)];
    const forkId = h.activeForkId!;
    const charlie = h.getPeer(
        await addFreshSpectator(h, { authoringPeerIndices: [0, 1] })
    );
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    await holdReductions(h);
    await h.rpcStub.holdScheduledTasks(alice.index, "maybePostBlockOnChain");
    // the turn is the number of blocks modulo the seats: two before the
    // JOIN is consumed, three after
    const cycle = 2 * 3;
    const nextHeight = await h
        .control(bob)
        .query.getNextBlockHeight(forkId)
        .request();
    const blocksToBob = (cycle - (nextHeight % cycle)) % cycle;
    if (blocksToBob > 0)
        await h.transition.advanceState({ count: blocksToBob });
    for (const index of omitting)
        await h.byzantine.stubPendingInboundInclusion(index);
    await joinAsPendingParticipant(h, charlie.index, [0, 1]);
    await waitForChainInboundHead(
        h,
        h.peers.map(({ index }) => index)
    );
    await h.transition.peerWrite({ peer: bob.index });
    const { block: known } = await latestBlockOf(h, alice, forkId);
    expect(
        known.author,
        "premise - Bob's block is the last shared one"
    ).to.equal(bob.address);
    await waitFor(
        async () =>
            (await readLocalFinalizedHeight(h, charlie.index, forkId)) ===
            known.height,
        h.event.protocolEventTimeoutMs()
    );
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: alice.index });
    await h.control(alice).stub.stubSuppressDisputeInitiation().request();
    return { forkId, alice, bob, charlie, known };
}

/**
 * `stageJoinBeforeAlicesTurn` with Bob's block leaving the JOIN out. Alice's
 * next block consumes it and seats Charlie, who receives it, while Bob does
 * not: Bob still expects that block, Charlie expects Bob's next one. With
 * `isSameTimestamp`, Alice's block carries its predecessor's timestamp.
 */
export async function stageHiddenPredecessor(
    h: MathPeerTestHarness,
    options: { isSameTimestamp: boolean; isCosigned?: boolean }
): Promise<HiddenPredecessor> {
    const { forkId, alice, bob, charlie, known } =
        await stageJoinBeforeAlicesTurn(h, [1], options);
    if (options.isSameTimestamp) await stampPredecessorTime(h, alice);
    else await h.event.waitUntilTimestamp(known.timestamp + 1);
    // Charlie relays nothing: Bob gets the block from the chain or not at all
    await h.byzantine.stubBroadcast(charlie.index);
    const restoreBobIntake = await h.rpcStub.dropNetworkConfirmations(
        bob.index
    );
    await h.transition.peerWrite({
        peer: alice.index,
        waitForPeers: [alice.index, charlie.index]
    });
    await h.event.waitUntilPeerStatus(charlie.index, Status.PARTICIPATING);

    const { block: hidden, encodedSignedBlock } = await latestBlockOf(
        h,
        charlie,
        forkId
    );
    expect(hidden.author).to.equal(alice.address);
    expect(hidden.inboundHeight, "the block consumed the JOIN").to.equal(
        known.inboundHeight + 1
    );
    expect(hidden.timestamp === known.timestamp).to.equal(
        options.isSameTimestamp
    );
    expect(
        await h.control(bob).query.getNextBlockHeight(forkId).request(),
        "Bob does not hold the block"
    ).to.equal(hidden.height);
    return {
        forkId,
        alice,
        bob,
        charlie,
        hidden,
        encodedHiddenBlock: encodedSignedBlock,
        known,
        restoreBobIntake
    };
}

/** `author`'s blocks carry the timestamp of the block before them. */
async function stampPredecessorTime(
    h: MathPeerTestHarness,
    author: Peer
): Promise<void> {
    await h.execOnHost(author, (sm) => {
        const production = sm.blockProductionService;
        const adjust = production["adjustTimestampIfNeeded"].bind(production);
        production["adjustTimestampIfNeeded"] = (tx, previousBlock) => {
            adjust(tx, previousBlock);
            tx.header.timestamp = BigInt(previousBlock.timestamp);
        };
        return true;
    });
}

/**
 * Both timers fired after both deadlines: Bob times out Alice at the hidden
 * block's height and Charlie times out Bob right after it. `first` uploads
 * first; the other's upload, already built with its own timeout, lands after
 * it. The reduction takes Bob's earlier timeout: Alice leaves, Bob and
 * Charlie stay on the state after the hidden block, nobody is killed or
 * slashed.
 */
export async function assertEarlierTimeoutWins(
    h: MathPeerTestHarness,
    options: { first: "bob" | "charlie"; isSameTimestamp: boolean }
): Promise<void> {
    const { forkId, alice, bob, charlie, hidden } =
        await stageHiddenPredecessor(h, options);
    const dueAlice = await waitPastWriterDeadline(h, bob.index);
    const dueBob = await waitPastWriterDeadline(h, charlie.index);
    expect(dueAlice).to.deep.equal({
        writer: alice.address,
        height: hidden.height
    });
    expect(dueBob).to.deep.equal({
        writer: bob.address,
        height: hidden.height + 1
    });
    const claims: { peer: Peer; due: DueWriter }[] = [
        { peer: bob, due: dueAlice },
        { peer: charlie, due: dueBob }
    ];
    if (options.first === "charlie") claims.reverse();
    const [first, second] = claims;

    const upload = await h.rpcStub.recordDisputeSubmissions(second.peer.index, {
        hold: true,
        forward: true
    });
    await fireWriterTimeout(h, second.peer.index, second.due);
    await upload.waitUntilHeld();
    await fireWriterTimeout(h, first.peer.index, first.due);
    await waitFor(
        async () =>
            (await committedDisputeLogs(h)).some(
                ({ disputer }) => disputer === first.peer.address
            ),
        h.event.protocolEventTimeoutMs()
    );
    await upload.release();

    for (const { peer, due } of claims) {
        const { input } = await waitForCommittedDisputeOf(
            h,
            alice.index,
            peer.address
        );
        expect(input.timeout.participant).to.equal(due.writer);
        expect(Number(input.timeout.blockHeight)).to.equal(due.height);
    }
    const reduction = await assertHeldWindowOutcome(h, forkId, {
        timedOut: alice.address,
        seated: [bob, charlie]
    });
    expect(reduction.disputers).to.deep.equal(
        claims.map(({ peer }) => peer.address)
    );
    expect(reduction.latestBlockHeight).to.equal(hidden.height);
}
