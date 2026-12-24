// @spec-test-coverage-ignore: staging of an initial participant without the opening event, exercised by explicit E2E-InitialParticipantSync declarations
import { Status } from "@/types";
import type { ForkId } from "@/types/types";
import { stageLatePostOf } from "@test/fixtures/LatePostStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    chainSnapshot,
    nextWriters,
    restartPeerRuntime
} from "@test/fixtures/MilestoneSyncStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroHash } from "ethers";

/** The participant that misses the opening. */
const LATE_INDEX = 2;

/**
 * Three participants open a channel; participant 2 gets none of its chain
 * events and holds nothing of it. It connects to the channel only when
 * `connect` runs. `deliverEvents` hands it the held events, the opening
 * first, and resolves with the error of each that failed.
 */
export async function openWithoutLateParticipant(h: MathPeerTestHarness) {
    await h.setup(3, { autoConnect: false });
    const deliverEvents = await h.rpcStub.holdContractLogs(LATE_INDEX);
    const forkId = await h.lifecycle.openChannelForParticipants([0, 1, 2], {
        observePeerIndices: [0, 1]
    });
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    await h.network.joinSelectedKey([0, 1], String(h.channelId));
    // a block sent before both sides completed the handshake is lost
    await h.rpc.waitForHandshakeCompleted(0, h.getPeer(1).address);
    await h.rpc.waitForHandshakeCompleted(1, h.getPeer(0).address);
    const late = h.getPeer(LATE_INDEX);
    expect(
        await h.control(late).query.getForkId().request(),
        "premise - the late participant holds no fork"
    ).to.equal(ZeroHash);
    return {
        forkId,
        late,
        connect: () => h.join.connectSpectator(late),
        deliverEvents
    };
}

/**
 * {@link openWithoutLateParticipant}: the others then hold block 1, which the
 * late participant knows as posted after its author's deadline. The late
 * participant is not the next writer.
 */
export async function stageLatePostForLateParticipant(h: MathPeerTestHarness) {
    const staged = await openWithoutLateParticipant(h);
    for (const index of [0, 1])
        await h
            .control(h.getPeer(index))
            .stub.stubSuppressMaybePostBlockOnChain()
            .request();
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1],
        waitForFinalization: false
    });
    const holder = h.getPeer(0);
    const block = await stageLatePostOf(
        h,
        staged.late,
        holder,
        staged.forkId,
        1
    );
    expect(
        await h.control(holder).query.getNextToWrite().request(),
        "premise - the block's next writer would not sign it anyway"
    ).to.not.equal(staged.late.address);
    return {
        ...staged,
        signers: async () =>
            (await h
                .control(holder)
                .query.getBlockByHash(block.hash)
                .request())!.confirmationSignerAddresses
    };
}

/**
 * Each of the three participants authors on its turn and all three sign: the
 * blocks become final.
 */
export async function expectEveryoneTakesPart(
    h: MathPeerTestHarness,
    forkId: ForkId,
    participantIndices: readonly number[] = [0, 1, 2]
): Promise<void> {
    const participants = participantIndices.map((index) => h.getPeer(index));
    const head = (peer: ReturnType<MathPeerTestHarness["getPeer"]>) =>
        h.control(peer).query.getLatestBlockHeight(forkId).request();
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...participantIndices]
    });
    const before = Number(await head(participants[0]));
    await h.transition.advanceState({
        count: 3,
        waitForPeers: [...participantIndices],
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...participantIndices],
        waitForFinalization: true
    });
    for (const peer of participants) {
        expect(await h.control(peer).query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
        expect(await head(peer)).to.equal(before + 3);
    }
}

/**
 * Restarts, with no saved state, the participant whose turn comes last and
 * waits until it is PARTICIPATING again. The others author until then, so its
 * turn does not pass while it is away.
 */
export async function restartLastWriter(
    h: MathPeerTestHarness,
    participantIndices: readonly number[]
) {
    const writers = await nextWriters(
        h,
        participantIndices[0]!,
        participantIndices.length
    );
    const last = writers.at(-1)!;
    const others = participantIndices.filter((index) => index !== last);
    await restartPeerRuntime(h, last, others);
    await suppressTimeoutChecks(h, [last]);
    await h.transition.keepAuthoringUntilPeersStatus({
        peerIndices: [last],
        status: Status.PARTICIPATING,
        waitForPeers: others,
        excludePeerIndices: [last]
    });
}

/** Waits until the chain's snapshot is the genesis of `forkId`, a reduced fork. */
export async function waitForChainAtReducedGenesis(
    h: MathPeerTestHarness,
    forkId: ForkId
): Promise<void> {
    await waitFor(
        async () => (await chainSnapshot(h)).forkID === forkId,
        h.event.protocolEventTimeoutMs()
    );
    expect(
        (await chainSnapshot(h)).isGenesis,
        "premise - the chain is at the reduced fork's genesis"
    ).to.equal(true);
}
