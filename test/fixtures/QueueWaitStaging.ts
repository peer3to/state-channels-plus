// @spec-test-coverage-ignore: queue staging across a freeze and a pending opening, exercised by explicit BlockQueueManager declarations
import { Block } from "@/models";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import type { Address, Hash } from "@/types/types";
import { Codec, sleep, Type } from "@/utils";
import * as factory from "@test/factory";
import { INITIAL_SYNC_CONNECTION_TASK } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import type { QueueIntakeFixture } from "@test/fixtures/QueueIntakeFixture";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

export const QUEUE_TIMEOUT = "BlockQueueManager.queueTimeout";

/** How long the fork stays frozen: a visible part of the agreement time. */
const FROZEN_MS = 2_000;

/** The queue's blocks and its timeouts around a freeze. */
export type FreezeQueueOutcome = {
    /** the queue timeouts armed while the fork is frozen */
    timeoutsWhileFrozen: number;
    /** the delays of the queue timeouts armed after the unfreeze */
    delaysAfterMs: number[];
    queuedWhileFrozen: boolean[];
    queuedAfter: boolean[];
    syncRequests: number;
};

/**
 * A participant's future block waits at the observer with its timeout
 * running. The observer's own dispute marker freezes the fork, another
 * future block arrives during the freeze, and the failed dispute's release of
 * the marker ends it. The queue timeouts are recorded and never run.
 */
export async function queueThroughFreeze(
    f: QueueIntakeFixture
): Promise<FreezeQueueOutcome> {
    const { h } = f;
    const observer = h.getPeer(0);
    const source = h.getPeer(1).address;
    const recorder = await h.rpcStub.recordScheduledTasks(observer.index, {
        suppressPrefix: QUEUE_TIMEOUT
    });
    const timeouts = async () =>
        (await recorder.tasks()).filter(({ taskName }) =>
            taskName.startsWith(QUEUE_TIMEOUT)
        );
    const late = await f.encodeFutureBlock(21);
    const readQueued = () =>
        Promise.all(
            [f.block.hash, late.hash].map((hash) =>
                f.control.query.isBlockQueued(hash).request()
            )
        );
    await f.receive(source);
    const before = (await timeouts()).length;
    await h.execOnHost(observer, (sm) =>
        sm.withMutex(
            () => sm.storage.disputes.storeDisputedFork(sm.forkId, true),
            { taskName: "test freeze" }
        )
    );
    await f.control.transition
        .ingestBlockConfirmation(late.encoded, {
            origin: BlockOrigin.NETWORK,
            senderAddress: source
        })
        .request();
    await sleep(FROZEN_MS);
    const whileFrozen = (await timeouts()).length;
    const queuedWhileFrozen = await readQueued();
    await h.execOnHost(observer, (sm) =>
        sm.disputeManager["releaseMarker"](sm.forkId)
    );
    await waitFor(
        async () => (await timeouts()).length >= whileFrozen + 2,
        h.event.protocolEventTimeoutMs()
    );
    return {
        timeoutsWhileFrozen: whileFrozen - before,
        delaysAfterMs: (await timeouts())
            .slice(whileFrozen)
            .map(({ delayMs }) => delayMs),
        queuedWhileFrozen,
        queuedAfter: await readQueued(),
        syncRequests: (await f.observation()).syncRequests
    };
}

/**
 * Four participants; the leader authors its next block off the wire, so the
 * others time it out, dispute the fork and reduce it. Before that the
 * observer queues a later block of the leader. Returns whether the block was
 * queued before the reduction and after it, the forks the queue still holds
 * paused, and the observer's sync requests.
 */
export async function queueThroughReduction(h: MathPeerTestHarness) {
    await h.lifecycle.start(4, 2);
    const leaderIndex = (await h.query.getNextPeerToWrite()).index;
    const observerIndex = h.peers.find(
        (peer) => peer.index !== leaderIndex
    )!.index;
    // the queue's own timeout never ends the wait
    const timeouts = await h.rpcStub.holdScheduledTasks(
        observerIndex,
        QUEUE_TIMEOUT
    );
    const restoreSync = await h.rpcStub.recordSpectateSync(observerIndex, {
        forward: true
    });
    const { leader, observer, startHeight, forkId } =
        await h.transition.authorNextBlockOffWireWait({ observerIndex });
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: leader.index });
    const encoded = await factory.buildAndEncodeBlock(leader.signer, {
        header: {
            channelId: h.channelId,
            forkId,
            transactionCnt: startHeight + 1,
            participant: leader.address
        }
    });
    const { hash } = Block.fromBlockConfirmation(
        Codec.decode(encoded, Type.BlockConfirmation)
    );
    const { transition, query } = h.control(observer);
    await transition
        .ingestBlockConfirmation(encoded, {
            origin: BlockOrigin.NETWORK,
            senderAddress: leader.address
        })
        .request();
    const isQueuedBefore = await query.isBlockQueued(hash).request();
    const honest = h.peers.filter((peer) => peer.index !== leader.index);
    await h.dispute.resolveDisputeWait({
        forkId,
        maliciousPeerIndices: [leader.index],
        honestPeerIndices: honest.map((peer) => peer.index)
    });
    try {
        return {
            isQueuedBefore,
            isQueuedAfter: await query.isBlockQueued(hash).request(),
            pausedForks: await h.execOnHost(
                observer,
                (sm) => sm.blockQueueManager["pausedEntries"].size
            ),
            syncRequests: await h.rpcStub.spectateSyncCallCount(observerIndex)
        };
    } finally {
        await restoreSync();
        await timeouts.release(false);
    }
}

/** The waiting initial participant's view of the block. */
async function readWaitingView(
    h: MathPeerTestHarness,
    peer: Peer,
    hash: Hash,
    source: Address
) {
    const { query } = h.control(peer);
    return {
        status: await query.getStatus().request(),
        isQueued: await query.isBlockQueued(hash).request(),
        syncRequests: await h.rpcStub.spectateSyncCallCount(peer.index),
        isSourceBlacklisted: await query.isBlacklisted(source).request()
    };
}

/**
 * Two initial participants. Participant 1 selected the channel and its
 * opening event is held; it reaches no peer, so its initial sync only waits for one.
 * Participant 0's block 1 is put back in participant 1's queue past its
 * agreement time: its queue timeout runs while the opening is pending. Then
 * participant 1 handles the opening. Returns its view after the timeout, and
 * the heights and view after the opening.
 */
export async function queueTimeoutBeforeOpening(h: MathPeerTestHarness) {
    await h.setup(2, { autoConnect: false });
    const [author, waiting] = [h.getPeer(0), h.getPeer(1)];
    const releaseLogs = await h.rpcStub.holdContractLogs(waiting.index);
    // the initial sync's time to connect never ends the wait
    await h.rpcStub.holdScheduledTasks(
        waiting.index,
        INITIAL_SYNC_CONNECTION_TASK
    );
    const forkId = await h.lifecycle.openChannelForParticipants([0, 1], {
        observePeerIndices: [author.index]
    });
    await h.rpcStub.suppressTimeoutCheck(author.index);
    await h.rpcStub.recordSpectateSync(waiting.index, { forward: true });
    const connecting = waiting.p2pInstance.p2pSigner.connectToChannel(
        h.channelId
    );
    await h.event.waitUntilPeerStatus(waiting.index, Status.OPENED);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [author.index],
        waitForFinalization: false
    });
    const block = (await h
        .control(author)
        .query.getLatestBlockBundle(forkId)
        .request())!;
    const { stub, query } = h.control(waiting);
    const timeouts = await h.rpcStub.holdScheduledTasks(
        waiting.index,
        QUEUE_TIMEOUT
    );
    await stub
        .putBackExpiredNetworkEntry(
            block.encodedBlockConfirmation,
            author.address
        )
        .request();
    const timeout = await timeouts.runNext();
    await timeouts.release(false);
    const pending = await readWaitingView(
        h,
        waiting,
        block.hash as Hash,
        author.address as Address
    );
    const openingErrors = await releaseLogs();
    await waitFor(
        async () =>
            (await query.getLatestBlockHash(forkId).request()) === block.hash,
        h.event.protocolEventTimeoutMs()
    );
    const opened = await readWaitingView(
        h,
        waiting,
        block.hash as Hash,
        author.address as Address
    );
    await connecting;
    await MathTestSession.settleDetached();
    return { timeout, pending, openingErrors, opened };
}
