// @spec-test-coverage-ignore: block queue drain staging exercised by explicit BlockQueueManager declarations
import * as factory from "../factory";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { QueueIntakeFixture } from "./QueueIntakeFixture";
import { Block } from "@/models";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * A spectator's sync is held with the channel tip in its payload while a
 * copy of that tip queues on its not yet synced fork, with no queue timeout
 * armed to rescue it. The sync then stores the tip, so the drain it
 * schedules dequeues the stored tip copy: the next block must still apply.
 * `next` arrives by direct ingest, which queues it behind the tip copy, or
 * by gossip, which the WaitForSyncStatusGuard retains until the sync ends
 * and then runs through queue intake.
 */
export async function assertStoredTipCopyDrainsNextBlock(
    h: MathPeerTestHarness,
    next: "ingested" | "gossiped"
): Promise<void> {
    // the queued next block is applied well inside its agreement window
    await h.lifecycle.start(3, 1, {
        timeConfig: {
            p2pTime: 2,
            agreementTime: 12,
            chainFallbackTime: 3,
            evidenceTime: 6
        }
    });
    const forkId = h.activeForkId!;
    for (const index of [0, 1, 2]) await h.rpcStub.suppressTimeoutCheck(index);
    const author = h.getPeer(0);
    const spectator = await h.join.createSpectatorPeer();
    const queueTimeouts = await h.rpcStub.recordScheduledTasks(
        spectator.index,
        { suppressPrefix: "BlockQueueManager.queueTimeout" }
    );
    const sync = await h.rpcStub.holdSpectateSyncApplication(spectator.index);
    const stub = h.control(spectator).stub;
    if (next === "gossiped")
        await stub.stubRecordLiveBlockRetention().request();
    const ingest = async (hash: Hash) => {
        const latest = await h
            .control(author)
            .query.getLatestBlockConfirmation(forkId)
            .request();
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: spectator.index,
            blockConfirmation: Codec.decode(
                latest!.encodedBlockConfirmation,
                Type.BlockConfirmation
            ),
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: author.address
            },
            keepConnection: true,
            waitForProcessed: false
        });
        expect(
            await h.control(spectator).query.isBlockQueued(hash).request()
        ).to.equal(true);
    };
    try {
        await h.join.connectSpectator(spectator);
        await waitFor(
            async () => (await sync.entered()) > 0,
            h.event.protocolEventTimeoutMs()
        );
        const tipHeight = (await h
            .control(author)
            .query.getLatestBlockHeight(forkId)
            .request())!;
        await ingest(
            (await h
                .control(author)
                .query.getLatestBlockHash(forkId)
                .request())!
        );
        await h.transition.advanceState({ count: 1, waitForPeers: [0, 1, 2] });
        const nextHash = (await h
            .control(author)
            .query.getLatestBlockHash(forkId)
            .request())!;
        if (next === "ingested") await ingest(nextHash);
        else
            await waitFor(async () => {
                const { deliveries, retainedCount } = await stub
                    .getRecordedLiveBlockRetention()
                    .request();
                return (
                    retainedCount > 0 &&
                    deliveries.some(
                        (delivery) =>
                            delivery.blockHash === nextHash &&
                            delivery.intakes.length === 0
                    )
                );
            }, h.event.protocolEventTimeoutMs());

        await sync.release();
        await waitFor(
            async () =>
                (await h
                    .control(spectator)
                    .query.getLatestBlockHash(forkId)
                    .request()) === nextHash,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            await h
                .control(spectator)
                .query.getLatestBlockHeight(forkId)
                .request()
        ).to.equal(tipHeight + 1);
        expect(
            await h.control(spectator).query.isBlockQueued(nextHash).request()
        ).to.equal(false);
    } finally {
        await sync.release();
        await queueTimeouts.restore();
        if (next === "gossiped")
            await stub.restoreLiveBlockRetention().request();
    }
}

/**
 * Peer 1 opens a valid self-removal dispute (no peer reduces on its own),
 * gossips peer 0 a junk first block on the window's successor fork, and
 * answers every sync request with its real payload, which proves that fork
 * only through the unreduced window. Peer 0's queue timeout asks peer 1
 * inside the window's kill period. Returns, once that sync ended, its
 * verdict, whether the kill period was still open, peer 1's answered request
 * count, and whether peer 0 blacklisted it or still queues the block.
 */
export async function probeJunkSourceAcrossUnreducedWindow(
    f: QueueIntakeFixture
) {
    const h = f.h;
    const forkId = h.activeForkId!;
    const encodedJunkBlock = await stageUnreducedWindowPayload(h, 1);
    const observer = h.getPeer(0);
    const supplier = h.getPeer(1);
    const queueTimeouts = await h.rpcStub.holdScheduledTasks(
        observer.index,
        "BlockQueueManager.queueTimeout"
    );
    const restoreSync = await h.rpcStub.recordSpectateSync(observer.index, {
        forward: true
    });
    try {
        await h
            .control(observer)
            .transition.ingestBlockConfirmation(encodedJunkBlock, {
                origin: BlockOrigin.NETWORK,
                senderAddress: supplier.address
            })
            .request();
        await queueTimeouts.runHeld();
        const settles = () => h.rpcStub.spectateSyncSettles(observer.index);
        await waitFor(
            async () => (await settles()).length === 1,
            h.event.protocolEventTimeoutMs()
        );
        const isKillPeriodOpen = !(await h.query.killPeriod(forkId)).isExpired;
        await MathTestSession.settleDetached();
        const { hash } = Block.fromBlockConfirmation(
            Codec.decode(encodedJunkBlock, Type.BlockConfirmation)
        );
        return {
            verdict: (await settles())[0].result.verdict,
            isKillPeriodOpen,
            supplierRequests: await h
                .control(supplier)
                .stub.getSpectateRequestCount()
                .request(),
            isSupplierBlacklisted: await h
                .control(observer)
                .query.isBlacklisted(supplier.address)
                .request(),
            isQueued: await h
                .control(observer)
                .query.isBlockQueued(hash)
                .request()
        };
    } finally {
        await restoreSync();
        await queueTimeouts.release(false);
    }
}

/**
 * Peer 1 opens a valid self-removal dispute that neither participant
 * reduces on its own (peer 0 still applies the chain's events, the
 * reduction among them). Peer `serverIndex` answers every sync request with peer 1's
 * real payload, which proves the window's successor fork only through the
 * unreduced window, and counts the requests. Returns a junk first block on
 * that successor fork, signed by peer 1.
 */
export async function stageUnreducedWindowPayload(
    h: MathPeerTestHarness,
    serverIndex: number
) {
    const forkId = h.activeForkId!;
    const server = h.getPeer(serverIndex);
    await h.rpcStub.holdReductionRace(1);
    await h.control(h.getPeer(0)).stub.stubHoldReductionTasks().request();
    await h.control(h.getPeer(1)).dispute.setForceExit(true).request();
    await h.tamper.postTamperedDispute(1, () => {}, { markMalicious: false });
    await h.assert.dispute.committedWait({
        expectedCount: 1,
        peersIndices: [0, 1]
    });
    const served = await h
        .control(h.getPeer(1))
        .spectate.generateSyncPayload(h.channelId, forkId, 0)
        .request();
    await h
        .control(server)
        .stub.stubSpectatePayload(served!.encodedSyncPayload)
        .request();
    await h.control(server).stub.stubCountSpectateRequests().request();
    const successorForkId = Codec.decode(
        served!.encodedSyncPayload,
        Type.SyncPayload
    ).disputeWindows[0].reducedForkId;
    return await factory.buildAndEncodeBlock(h.getPeer(1).signer, {
        header: {
            channelId: h.channelId,
            forkId: successorForkId,
            transactionCnt: 0,
            participant: h.getPeer(1).address
        }
    });
}
