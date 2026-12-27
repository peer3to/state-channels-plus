// @spec-test-coverage-ignore: early next-fork dispute staging exercised by explicit EarlyDisputeAtInstall declarations
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import type { Address, ForkId } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    openSelfRemovalDispute,
    reduceWindowOnChain
} from "@test/fixtures/PinnedSyncStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * How the node behind installs the successor: the ordinary reduction
 * completion, the threshold-final dispute event, or a sync. A sync that
 * reads the dispute on chain gives no verdict, so the staged one verified
 * the successor before the dispute and is held before its merge.
 */
export type InstallPath = "reduction" | "thresholdFinal" | "sync";

/** A dispute of a fork that one honest node has not installed yet. */
export type DisputeBeforeInstall = {
    forkId: ForkId;
    /** The successor, disputed by `alice` before `bob` installs it. */
    successor: ForkId;
    /** The block of `alice`'s dispute of the successor. */
    uploadBlock: number;
    alice: Peer;
    bob: Peer;
    carol: Peer;
    /**
     * Let `bob` install `successor` through the staged path. On the
     * reduction path, `runHeldTimers` also runs his held reduction timer,
     * which competes with the replayed reduced-result event.
     */
    installOnBob: (options?: { runHeldTimers?: boolean }) => Promise<void>;
};

/**
 * Four participants and two final blocks. Bob (peer 3) holds every
 * reduction entry point; every other node audits without sending kills,
 * so a kill can only come from Bob. The fork is settled into its successor:
 * on the reduction path peer 1 opens a valid self-removal dispute
 * and, once its kill period ended, the window is reduced on chain; on the
 * threshold-final path peer 1 double-signs and Carol uploads the
 * threshold-final dispute, whose event Bob holds; the sync path settles as
 * the reduction path, and Bob syncs the successor from Carol up to its
 * merge, where the sync is held. Alice and Carol install
 * the successor while Bob stays on the old fork. Alice then uploads a
 * dispute of the successor with an empty state proof (invalid structure).
 * Bob handles its log while still on the old fork, so that event leaves the
 * dispute unaudited; nobody killed it.
 */
export async function stageEarlyDisputeBeforeInstall(
    h: MathPeerTestHarness,
    path: InstallPath = "reduction",
    options: {
        /** Runs once Alice and Carol installed the successor, before Alice disputes it. */
        beforeUpload?: (carol: Peer) => Promise<void>;
    } = {}
): Promise<DisputeBeforeInstall> {
    await h.lifecycle.start(4, 0);
    await h.transition.advanceState({ count: 2 });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const alice = h.getPeer(0);
    const carol = h.getPeer(2);
    const bob = h.getPeer(3);
    const bobRace = await h.rpcStub.holdReductionRace(bob.index);
    // only Bob kills: Alice's own node, Carol and peer 1 (removed by the
    // settlement, but still auditing until the chain drops it) audit
    // without sending their kills
    for (const index of [alice.index, 1, carol.index])
        await h.rpcStub.suppressDisputeKill(index);
    const successor =
        path === "thresholdFinal"
            ? await settleByThresholdFinalDispute(h, bob, carol)
            : await settleByReduction(h, alice, forkId);
    await waitFor(
        async () =>
            (await h.control(alice).query.getForkId().request()) ===
                successor &&
            (await h.control(carol).query.getForkId().request()) === successor,
        h.event.protocolEventTimeoutMs()
    );
    // premise - Bob is still on the old fork
    expect(await h.control(bob).query.getForkId().request()).to.equal(forkId);

    const heldSync =
        path === "sync" ? await holdSyncBeforeMerge(h, bob, carol) : undefined;
    await options.beforeUpload?.(carol);
    await h.tamper.postTamperedDispute(
        alice.index,
        (dispute) => {
            dispute.input.stateProof.milestones = [];
        },
        { forkId: successor }
    );
    const uploadBlock = Math.max(
        ...(
            await h.channelManager.queryFilter(
                h.channelManager.filters.DisputeCommitted(h.channelId)
            )
        ).map((log) => log.blockNumber)
    );
    await waitUntilProcessed(h, bob, uploadBlock);
    // premise - the dispute is on chain, unkilled, and Bob is still behind
    expect(await h.query.killPeriod(successor)).to.include({
        windowExists: true,
        isExpired: false
    });
    expect(await disputeKillers(h, successor, alice.address)).to.deep.equal([]);
    expect(await h.control(bob).query.getForkId().request()).to.equal(forkId);
    const installOnBob = async (options: { runHeldTimers?: boolean } = {}) => {
        if (heldSync) return heldSync.complete();
        if (path === "reduction")
            return bobRace.release({ runHeldTasks: options.runHeldTimers });
        await h
            .control(bob)
            .stub.restoreFinalDisputeCommittedEvents(true)
            .request();
    };
    return {
        forkId,
        successor,
        uploadBlock,
        alice,
        bob,
        carol,
        installOnBob
    };
}

/**
 * `requester` syncs the latest state from `responder`: the proof passes its
 * checks, and the sync is held before its merge. `complete` lets it merge
 * and requires that it did.
 */
async function holdSyncBeforeMerge(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer
): Promise<{ complete: () => Promise<void> }> {
    const { stub } = h.control(requester);
    await stub.holdSyncAtomicEntry().request();
    const sync = h.execOnHost(
        requester,
        async (sm, args) =>
            sm.p2pManager.localRpc.spectateService.requestSync(
                args.responder,
                sm.channelId
            ),
        { responder: responder.address },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
    await waitFor(
        async () => (await stub.getSyncAtomicEntryEntered().request()) === 1,
        h.event.protocolEventTimeoutMs()
    );
    return {
        complete: async () => {
            await stub.restoreSyncAtomicEntryHold().request();
            expect((await sync).verdict).to.equal(SyncVerdict.Verified);
        }
    };
}

/** Peer 1's self-removal dispute, reduced on chain once its kill period ended. */
async function settleByReduction(
    h: MathPeerTestHarness,
    reducer: Peer,
    forkId: ForkId
): Promise<ForkId> {
    await openSelfRemovalDispute(h);
    await waitFor(
        async () => (await h.query.killPeriod(forkId)).isExpired,
        h.event.protocolEventTimeoutMs() * 2
    );
    await reduceWindowOnChain(h, reducer.index, forkId);
    return (await h.query.reducedForkOnChain(forkId)) as ForkId;
}

/**
 * Peer 1 double-signs and `author` uploads the threshold-final dispute;
 * `holder` holds its event. Every honest node's own dispute initiation is
 * suppressed (a kill still lands alone).
 */
async function settleByThresholdFinalDispute(
    h: MathPeerTestHarness,
    holder: Peer,
    author: Peer
): Promise<ForkId> {
    await h
        .control(holder)
        .stub.stubHoldFinalDisputeCommittedEvents()
        .request();
    const submitted = await h.dispute.submitFinalDispute({
        maliciousPeerIndex: 1,
        finalAuthorPeerIndex: author.index
    });
    await waitFor(
        async () =>
            (await h
                .control(holder)
                .stub.getHeldFinalDisputeCommittedCount()
                .request()) === 1,
        h.event.protocolEventTimeoutMs()
    );
    return submitted.finalResolution.forkId;
}

/** The senders of every on-chain kill of `disputer`'s dispute of `forkId`. */
export async function disputeKillers(
    h: MathPeerTestHarness,
    forkId: ForkId,
    disputer: Address | string
): Promise<string[]> {
    const logs = await h.channelManager.queryFilter(
        h.channelManager.filters.DisputeKilled(h.channelId)
    );
    const killers: string[] = [];
    for (const log of logs) {
        if (log.args.forkId !== forkId || log.args.disputer !== disputer)
            continue;
        killers.push((await log.getTransaction()).from);
    }
    return killers;
}

/**
 * Resolve once a kill of `disputer`'s dispute of `forkId` is on chain and
 * `peer` handled every dispute log up to it. Bob's kill uploads his own
 * dispute, which his node audits like any other; its audit is done only
 * when his processed block reaches that log.
 */
export async function waitUntilKillHandled(
    h: MathPeerTestHarness,
    forkId: ForkId,
    disputer: Address | string,
    peer: Peer
): Promise<void> {
    await waitFor(
        async () => (await disputeKillers(h, forkId, disputer)).length > 0,
        h.event.protocolEventTimeoutMs()
    );
    const manager = h.channelManager;
    const logs = [
        ...(await manager.queryFilter(
            manager.filters.DisputeCommitted(h.channelId)
        )),
        ...(await manager.queryFilter(
            manager.filters.DisputeCommittedWithAuditingData(h.channelId)
        )),
        ...(await manager.queryFilter(
            manager.filters.DisputeKilled(h.channelId)
        ))
    ];
    await waitUntilProcessed(
        h,
        peer,
        Math.max(...logs.map((log) => log.blockNumber))
    );
}

/** Until `peer` handled every channel log up to `blockNumber`. */
async function waitUntilProcessed(
    h: MathPeerTestHarness,
    peer: Peer,
    blockNumber: number
): Promise<void> {
    await waitFor(
        async () =>
            (await h.execOnHost(
                peer,
                (sm) =>
                    sm.storage.eventSync.getLatestProcessedBlock(
                        sm.channelId
                    ) ?? -1
            )) >= blockNumber,
        h.event.protocolEventTimeoutMs()
    );
}

/**
 * `stageEarlyDisputeBeforeInstall` on the reduction path, then Carol's valid
 * self-removal dispute of the successor lands in a later block: `bob`
 * completed the block of Alice's dispute, so he dropped its delivery record.
 */
export async function stageEarlyDisputeDeliveryForgotten(
    h: MathPeerTestHarness
): Promise<DisputeBeforeInstall> {
    const staged = await stageEarlyDisputeBeforeInstall(h, "reduction", {
        beforeUpload: async (carol) => {
            await h.dispute.suppressDisputeInitiation([carol.index]);
            await h.control(carol).dispute.setForceExit(true).request();
        }
    });
    const { successor, uploadBlock, bob, carol } = staged;
    await h.tamper.postTamperedDispute(carol.index, () => {}, {
        forkId: successor,
        markMalicious: false
    });
    await waitUntilProcessed(h, bob, uploadBlock + 1);
    // premise - no delivery record of that block is left
    expect(
        await h.execOnHost(
            bob,
            (sm, args) =>
                [...sm.eventSyncService["eventBlockNumbers"].values()].includes(
                    args.uploadBlock
                ),
            { uploadBlock }
        )
    ).to.equal(false);
    return staged;
}

/** Whether `peer` stores the dispute of `forkId`'s first commitment. */
export async function hasFirstCommittedDispute(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<boolean> {
    const [commitment] = await h.channelManager.getWindowCommitments(
        h.channelId,
        forkId
    );
    return (
        (await h.control(peer).query.getDispute(commitment).request()) !== null
    );
}

/** `peer` runs the install's recovery of `forkId`'s disputes once more: every dispute the chain holds is handled again. */
export async function redeliverForkDisputes(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<void> {
    await h.execOnHost(
        peer,
        async (sm, args) => {
            await sm.eventSyncService.auditForkDisputes(
                sm.channelId,
                args.forkId
            );
            return true;
        },
        { forkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/**
 * Record the disputer of every dispute `peer` audits from now on; each
 * audit runs. Returns the reader and the restore.
 */
export async function recordAuditedDisputers(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<{
    disputers: () => Promise<string[]>;
    restore: () => Promise<void>;
}> {
    const stub = h.control(peer).stub;
    await stub.stubRecordAuditedDisputers().request();
    return {
        disputers: () => stub.getAuditedDisputers().request(),
        restore: async () => {
            await stub.restoreDisputeAudits().request();
        }
    };
}

/**
 * Bob installs the successor through `path`: the install audits Alice's
 * invalid dispute, which the chain already holds, and Bob kills it inside
 * its kill period.
 */
export async function assertInstallKillsEarlyDispute(
    h: MathPeerTestHarness,
    path: InstallPath
): Promise<void> {
    const { successor, alice, bob, installOnBob } =
        await stageEarlyDisputeBeforeInstall(h, path);
    await installOnBob();
    await waitFor(
        async () =>
            (await disputeKillers(h, successor, alice.address)).length > 0,
        h.event.protocolEventTimeoutMs()
    );
    expect(await disputeKillers(h, successor, alice.address)).to.deep.equal([
        bob.address
    ]);
    expect(await h.control(bob).query.getForkId().request()).to.equal(
        successor
    );
}
