// @spec-test-coverage-ignore: past-block intake staging exercised by explicit BlockQueueManager declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { servedPayload } from "./MilestoneSyncStaging";
import { applyPayloads, withEarlyHeldRequester } from "./SyncProofStaging";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { Hash } from "@/types/types";
import type { HeldScheduledTasks } from "@test/harness/actions/rpcStubActions";
import { waitFor } from "@test/utils/waitFor";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * Without `stripStoredHead`: three participants author three final blocks
 * (1, 2, 3); the observer (peer 0) records its confirmation operations from
 * the start. The genuine block one is captured while it is the tip; the
 * observer's proof then prunes every block below its final point 3, so
 * heights 1 and 2 are free below its next height 4.
 *
 * With `stripStoredHead`: four participants, peer 3 signs nothing, so the
 * final point stays at block zero and blocks one and two stay stored above
 * it (at or below the final point a late confirmation is merged as a
 * duplicate, with no relay or verdict). The
 * observer's state proof keeps only the author's signature of block 2
 * (`stubKeepOnlyAuthorSignatures` while it arrives; the real ingest is back
 * once the confirmations it admitted settled and gossiped ones are
 * dropped), so a full copy of it (`head`, from a peer other than its
 * author) carries new signatures; its next height is 3.
 */
export async function stagePrunedObserver(
    h: MathPeerTestHarness,
    options: { stripStoredHead: boolean }
) {
    await h.lifecycle.start(options.stripStoredHead ? 4 : 3, 0);
    const observer = h.getPeer(0);
    const source = h.getPeer(1);
    const control = h.control(observer);
    await control.stub.recordConfirmationOperations().request();
    if (options.stripStoredHead) {
        await h.network.blacklistAndDisconnectPeer(3);
        await control.stub
            .stubKeepOnlyAuthorSignatures(h.activeForkId!, 2)
            .request();
        await h.transition.advanceState({
            count: 2,
            waitForPeers: [0, 1, 2]
        });
    } else {
        await h.transition.advanceState({
            count: 1,
            waitForFinalization: true
        });
    }
    const forkId = h.activeForkId!;
    const pruned = (await control.query.getBlockByHeight(forkId, 1).request())!;
    if (!options.stripStoredHead) {
        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        await h.assert.sync.peersInSyncWait();
    }
    const copyAtTwo = (peer: Peer) =>
        h.control(peer).query.getBlockByHeight(forkId, 2).request();
    // a full copy from a peer that did not author block 2: its author's copy
    // also lists the author signature as a confirmation, which every other
    // peer holds only as the author signature
    const holder =
        (await copyAtTwo(source))?.author === source.address
            ? h.getPeer(2)
            : source;
    // the peers agreed on the block, not on its signatures: a full copy also
    // has those of the two signers that did not author it
    if (options.stripStoredHead)
        await waitFor(
            async () =>
                (await copyAtTwo(holder))!.confirmationSignerAddresses
                    .length === 2,
            h.event.protocolEventTimeoutMs()
        );
    const head = (await copyAtTwo(holder))!;
    // the heights below the tip the observer no longer holds
    const prunedHeights: number[] = [];
    const tipHeight =
        (await control.query.getNextBlockHeight(forkId).request()) - 1;
    for (let height = 0; height < tipHeight; height++)
        if (
            (await control.query.getBlockHashAt(forkId, height).request()) ===
            null
        )
            prunedHeights.push(height);
    if (options.stripStoredHead) {
        await h.rpcStub.dropNetworkConfirmations(observer.index);
        const strippedHash = await control.query
            .getBlockHashAt(forkId, 2)
            .request();
        if (strippedHash === null) throw new Error("No stored block at 2");
        await control.stub
            .settleConfirmationOperations([strippedHash as Hash])
            .request();
        await control.stub.restoreKeepOnlyAuthorSignatures().request();
    }
    return { observer, source, forkId, pruned, head, prunedHeights };
}

/** The queued block's height: above the requester's next height 1, then made free by its sync. */
export const QUEUED_HEIGHT = 2;
/** The prefixes of the queue timeout, of queued-entry execution and of every queue drain task. */
const QUEUE_TIMEOUT = "BlockQueueManager.queueTimeout -";
const QUEUED_EXECUTION = "BlockQueueManager.executeQueuedEntry -";
const QUEUE_DRAINS = ["BlockQueueManager.tryExecuteFromQueue -"];

/**
 * A queued block whose height becomes free under it. An early requester
 * whose gossip is dropped (see `withEarlyHeldRequester`) holds only the
 * genesis block zero after three final blocks. Block 2 is read from peer 1
 * while it is the tip (the third final block prunes it there). The
 * requester's queue timeouts, queued-entry executions and queue drains are
 * held. The genuine block 2, ingested from peer 1, queues above the next
 * height 1. The requester then installs peer 0's served compact sync proof:
 * the next height is 4 and height 2 holds no block. No drain ran, so the
 * entry is still queued and its timeout still held when `run` starts. The
 * holds are dropped at the end.
 */
export async function withQueuedBlockMadePast<T>(
    h: MathPeerTestHarness,
    run: (staged: {
        requester: Peer;
        forkId: string;
        hash: string;
        premise: {
            beforeSync: { queued: boolean; nextHeight: number };
            syncAccepted: boolean;
            queued: boolean;
            heldTimeouts: number;
            nextHeight: number;
            storedAtHeight: string | null;
        };
        queueTimeouts: HeldScheduledTasks;
        executions: HeldScheduledTasks;
    }) => Promise<T>
): Promise<T> {
    return await withEarlyHeldRequester(
        h,
        { blockCount: 2, gossip: "drop" },
        async (requester, forkId) => {
            const control = h.control(requester);
            const source = h.getPeer(1);
            const block = (await h
                .control(source)
                .query.getBlockByHeight(forkId, QUEUED_HEIGHT)
                .request())!;
            await h.transition.advanceState({
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            const queueTimeouts = await h.rpcStub.holdScheduledTasks(
                requester.index,
                QUEUE_TIMEOUT
            );
            const executions = await h.rpcStub.holdScheduledTasks(
                requester.index,
                QUEUED_EXECUTION
            );
            const drains: HeldScheduledTasks[] = [];
            try {
                for (const prefix of QUEUE_DRAINS)
                    drains.push(
                        await h.rpcStub.holdScheduledTasks(
                            requester.index,
                            prefix
                        )
                    );
                await control.transition
                    .ingestBlockConfirmation(block.encodedBlockConfirmation, {
                        origin: BlockOrigin.NETWORK,
                        senderAddress: source.address
                    })
                    .request();
                const beforeSync = {
                    queued: await control.query
                        .isBlockQueued(block.hash)
                        .request(),
                    nextHeight: await control.query
                        .getNextBlockHeight(forkId)
                        .request()
                };
                const { outcomes } = await applyPayloads(h, requester, forkId, [
                    "served"
                ]);
                return await run({
                    requester,
                    forkId,
                    hash: block.hash,
                    premise: {
                        beforeSync,
                        syncAccepted: outcomes[0].accepted,
                        queued: await control.query
                            .isBlockQueued(block.hash)
                            .request(),
                        heldTimeouts: await queueTimeouts.heldCount(),
                        nextHeight: await control.query
                            .getNextBlockHeight(forkId)
                            .request(),
                        storedAtHeight: await control.query
                            .getBlockHashAt(forkId, QUEUED_HEIGHT)
                            .request()
                    },
                    queueTimeouts,
                    executions
                });
            } finally {
                await queueTimeouts.release(false);
                await executions.release(false);
                for (const drain of drains) await drain.release(false);
            }
        }
    );
}

/**
 * A queued block stored by a sync while it waits out its queue timeout.
 * The requester's queue timeouts and queue drains are held, `queue` puts
 * the block in its queue, and the requester applies `responder`'s served
 * sync payload of `forkId`, which stores it. Then the held queue timeouts
 * run, so the timeout, not a drain, settles the stored block. Returns
 * whether the sync was accepted, whether the block was still queued after
 * it, and the timeouts run. The drains are dropped at the end.
 */
export async function storeQueuedBlockBySync(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    forkId: string,
    blockHash: Hash,
    queue: () => Promise<void>
): Promise<{
    syncAccepted: boolean;
    queuedAfterSync: boolean;
    timeouts: { ran: number; errors: string[] };
}> {
    const queueTimeouts = await h.rpcStub.holdScheduledTasks(
        requester.index,
        QUEUE_TIMEOUT
    );
    const drains: HeldScheduledTasks[] = [];
    try {
        for (const prefix of QUEUE_DRAINS)
            drains.push(
                await h.rpcStub.holdScheduledTasks(requester.index, prefix)
            );
        await queue();
        const { outcomes } = await applyPayloads(
            h,
            requester,
            forkId,
            [await servedPayload(h, responder, forkId)],
            { responderIndex: responder.index }
        );
        const queuedAfterSync = await h
            .control(requester)
            .query.isBlockQueued(blockHash)
            .request();
        return {
            syncAccepted: outcomes[0].accepted,
            queuedAfterSync,
            timeouts: await queueTimeouts.runHeld()
        };
    } finally {
        await queueTimeouts.release(false);
        for (const drain of drains) await drain.release(false);
    }
}

/**
 * Put the queued entry `hash` back the way a strategy hook does after
 * `onBlockConfirmation` dequeued it: dequeue it, then hand it to the real
 * `restoreQueuedEntry`. Returns whether the entry is queued after it.
 */
export async function restoreDequeuedEntry(
    h: MathPeerTestHarness,
    requester: Peer,
    hash: string
): Promise<{ queued: boolean }> {
    return await h.execOnHost(
        requester,
        async (sm, a) => {
            const entry = sm.storage.queues.removeBlock(a.hash as Hash);
            if (!entry) throw new Error("the entry is not queued");
            sm.blockQueueManager.restoreQueuedEntry(
                { entry },
                sm.getActiveValidationStrategy(entry.block)
            );
            return { queued: !!sm.storage.queues.getQueuedEntry(a.hash) };
        },
        { hash }
    );
}
