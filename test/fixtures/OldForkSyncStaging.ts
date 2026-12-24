// @spec-test-coverage-ignore: old-fork sync staging exercised by explicit SpectateService and BlockQueueManager declarations
import type { SyncResult } from "@/rpc/network/services/spectate/syncVerdict";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { ForkId } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { waitFor } from "@test/utils/waitFor";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * A fork the chain does not link and the requester does not hold: what a
 * left fork is to the requester once a snapshot post on its successor
 * cleared its dispute window.
 */
const UNLINKED_LEFT_FORK_ID = ethers.id("left fork the chain no longer links");

/** The height a request pinned to a left fork names: an owed block's. */
const LEFT_FORK_HEIGHT = 1;

/** What a sync pinned to a left fork did at the requester and the responder. */
export type LeftForkSync = {
    result: SyncResult;
    rejections: string[];
    isResponderBlacklisted: boolean;
    strikes: number;
    requesterForkId: string;
    // the responder's verdict on the requester for asking
    isRequesterBlacklisted: boolean;
};

async function syncLeftFork(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    leftForkId: ForkId
): Promise<LeftForkSync> {
    const control = h.control(requester);
    const observed = await control.stub
        .observeSync(responder.address, leftForkId, LEFT_FORK_HEIGHT)
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    return {
        result: observed.result,
        rejections: observed.rejections,
        isResponderBlacklisted: observed.blacklisted,
        strikes: await control.query.getStrikes(responder.address).request(),
        requesterForkId: await control.query.getForkId().request(),
        isRequesterBlacklisted: await h
            .control(responder)
            .query.isBlacklisted(requester.address)
            .request()
    };
}

/**
 * Three peers on a fresh genesis fork, right after it started (block zero
 * retained). Participant 0's own proof stands above its sync admission
 * limits, so it answers still syncing: it cannot prove a block on the
 * latest fork. Participant 2 asks it for a left fork the chain does not
 * link, at a height.
 */
export async function syncLeftForkFromStillSyncingResponder(
    h: MathPeerTestHarness
): Promise<LeftForkSync> {
    await h.lifecycle.start(3, 0);
    const requester = h.getPeer(2);
    const responder = h.getPeer(0);
    const stub = h.control(responder).stub;
    await stub.stubSyncProofBytesBelowOwnProof(h.activeForkId!).request();
    try {
        return await syncLeftFork(
            h,
            requester,
            responder,
            UNLINKED_LEFT_FORK_ID as ForkId
        );
    } finally {
        await stub.restoreSyncProofBytes().request();
    }
}

/**
 * Four peers: a dispute reduces the left fork to its successor, the
 * successor finalizes blocks and gets a same-fork snapshot post, which
 * clears every dispute window of the channel: nothing on chain links the
 * left fork to its successor any more. An honest participant asks another
 * for the left fork at a height.
 */
export async function syncLeftForkAfterWindowCleared(
    h: MathPeerTestHarness
): Promise<{
    isLeftWindowCleared: boolean;
    sync: LeftForkSync;
    successor: string;
}> {
    await h.lifecycle.start(4, 2);
    await h.assert.sync.peersInSyncWait();
    const maliciousPeerIndex = (await h.query.getNextPeerToWrite()).index;
    const { originalForkId, newForkId, honestPeers } =
        await h.scenario.disputeWithReduction({ maliciousPeerIndex });
    const honestIndices = honestPeers.map((peer) => peer.index);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: honestIndices,
        waitForFinalization: true
    });
    await waitFor(
        async () =>
            (await h.channelManager.getStateSnapshot(h.channelId)).forkId ===
            newForkId,
        h.event.protocolEventTimeoutMs()
    );
    await h.transition.advanceState({
        count: 1,
        waitForPeers: honestIndices,
        waitForFinalization: true
    });
    await h.transition.postSnapshotWait({
        peerIndex: honestIndices[0],
        forkId: newForkId as string
    });
    const [leftWindow] = await h.channelManager.getDisputeWindows(h.channelId, [
        originalForkId
    ]);
    return {
        isLeftWindowCleared: leftWindow.evidence.creationTimestamp === 0n,
        sync: await syncLeftFork(
            h,
            h.getPeer(honestIndices[1]),
            h.getPeer(honestIndices[0]),
            originalForkId
        ),
        successor: String(newForkId)
    };
}

/** What the queue-expiry probe of an old-fork block did to its sender. */
export type OldForkBlockProbe = {
    // the sync rejections the requester recorded while the probe ran
    rejections: string[];
    provenSources: number;
    isSenderBlacklisted: boolean;
    senderStrikes: number;
    authorStrikes: number;
    // the sender's verdict on the requester for asking
    isRequesterBlacklistedBySender: boolean;
    isRequesterAborted: boolean;
};

/**
 * `author` signs block zero of a fork nobody has; `sender` sends it to
 * `requester`, which already holds its current fork: the block arrives
 * after the fork change that made the requester's fork current.
 * The queue entry expires and its probe asks `sender` to prove that fork.
 * An honest `sender` serves its verified latest fork, not the block's fork. The probe is held until it starts and observed until it ends.
 */
export async function probeOldForkBlockSentAfterForkChange(
    h: MathPeerTestHarness,
    peers: { requester: Peer; sender: Peer; author: Peer },
    options: { waitForAbort?: boolean } = {}
): Promise<OldForkBlockProbe> {
    const { requester } = peers;
    const control = h.control(requester);
    const probe = () => control.stub.getQueueProbeObservation().request();
    // an aborting spectator keeps its control reachable until it is read
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        requester.index
    );
    try {
        const observed = await observeOldForkBlockProbe(h, peers, probe);
        if (!options.waitForAbort) return observed;
        // the abort follows a chain read after the sender's blacklisting
        await h.event.waitForPeers("onAbort", [requester.index], 1);
        return { ...observed, isRequesterAborted: true };
    } finally {
        await releaseDisposal();
    }
}

async function observeOldForkBlockProbe(
    h: MathPeerTestHarness,
    peers: { requester: Peer; sender: Peer; author: Peer },
    probe: () => Promise<{ entered: number; completed: number; proven: number }>
): Promise<OldForkBlockProbe> {
    const { requester, sender, author } = peers;
    const control = h.control(requester);
    await control.stub.holdQueueProbe().request();
    await control.stub.recordSyncRejections().request();
    let rejections: string[];
    try {
        try {
            const { blockConfirmation } =
                await h.byzantine.craftBogusForkBlockZero(author.index);
            await h.transition.ingestBlockConfirmationWait({
                peerIndex: requester.index,
                blockConfirmation,
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: sender.address
                },
                keepConnection: true,
                waitForProcessed: false
            });
            await waitFor(
                async () => (await probe()).entered === 1,
                h.event.protocolEventTimeoutMs()
            );
        } finally {
            await control.stub.releaseQueueProbe().request();
        }
        await waitFor(
            async () => (await probe()).completed === 1,
            h.event.protocolEventTimeoutMs()
        );
    } finally {
        rejections = await control.stub
            .restoreRecordedSyncRejections()
            .request();
    }
    return {
        rejections,
        provenSources: (await probe()).proven,
        isSenderBlacklisted: await control.query
            .isBlacklisted(sender.address)
            .request(),
        senderStrikes: await control.query.getStrikes(sender.address).request(),
        authorStrikes: await control.query.getStrikes(author.address).request(),
        isRequesterBlacklistedBySender: await h
            .control(sender)
            .query.isBlacklisted(requester.address)
            .request(),
        isRequesterAborted: requester.eventSpies.onAbort?.called ?? false
    };
}
