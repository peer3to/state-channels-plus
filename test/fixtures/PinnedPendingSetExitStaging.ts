// @spec-test-coverage-ignore: staging for the pinned pending-set read, exercised by explicit MembershipService declarations
import { fundForGas, randomAddress } from "../factory";
import type { MembershipRead } from "./customRpc/harnessControl/services/chainReads/ChainReadsService";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    stagePendingJoinHandledByJoiner,
    stagePendingJoinMissedByJoinerHandler
} from "./PendingJoinEligibilityStaging";
import Clock from "@/Clock";
import { readTrackedJoin } from "@test/fixtures/ForceJoinCountingStaging";
import { waitFor } from "@test/utils/waitFor";

type Joiner = Awaited<ReturnType<typeof stagePendingJoinHandledByJoiner>>;
// a peer of any state machine: the e2e joiner is spawned without one
type HarnessPeer = Parameters<MathPeerTestHarness["control"]>[0];

// the blocks above the head that the JOIN of a staged joiner can land in
const JOIN_LANDING_BLOCKS = 4;

const ALWAYS = Number.MAX_SAFE_INTEGER;

/** The block of the JOIN's InboundMessagesProcessed log, the last one the channel emitted. */
async function readJoinBlock(h: MathPeerTestHarness): Promise<number> {
    const [joinLog] = (
        await h.channelManager.queryFilter(
            h.channelManager.filters.InboundMessagesProcessed(h.channelId)
        )
    ).slice(-1);
    return joinLog.blockNumber;
}

/** Normal transactions of a peer other than the joiner: each mines a block. */
async function mineBlocks(
    h: MathPeerTestHarness,
    joiner: HarnessPeer,
    count = 1
) {
    const funder = h.getPeer(joiner.index === 0 ? 1 : 0);
    for (let i = 0; i < count; i++)
        await fundForGas(funder.p2pInstance.chainSigner, randomAddress());
}

/** The joiner's pending-set pin and the chain's head block, read on its host. */
function readPinAndHead(h: MathPeerTestHarness, joiner: Joiner) {
    return h.execOnHost(joiner, async (sm) => ({
        pin: Reflect.get(sm.membershipService, "lastPendingSetChangeBlock") as
            | number
            | undefined,
        head: (await sm.eventSyncService.readAtHead(async () => 0)).blockNumber
    }));
}

/**
 * The pin is unreadable: the joiner's reads pinned at or below `block` fail
 * until restore (a node that discarded the state there).
 */
async function discardStateBelow(
    h: MathPeerTestHarness,
    joiner: HarnessPeer,
    block: number
) {
    await h
        .control(joiner)
        .stub.stubFailChainReads("getPendingParticipants", ALWAYS, {
            atOrBelowBlock: block
        })
        .request();
}

/**
 * The joiner handled its JOIN (the pin is its block) and the node then
 * discards the state at the pin. A later block exists. The lookup is the
 * pinned read that no step before the synchronization answers.
 */
export async function lookUpAfterPinDiscarded(h: MathPeerTestHarness) {
    const joiner = await stagePendingJoinHandledByJoiner(h);
    const joinBlock = await readJoinBlock(h);
    await mineBlocks(h, joiner);
    const stub = h.control(joiner).stub;
    await discardStateBelow(h, joiner, joinBlock);
    try {
        const before = await readPinAndHead(h, joiner);
        const isPending = await h.execOnHost(joiner, (sm) =>
            sm.membershipService.isSignerPendingAtLastPendingSetChange()
        );
        return {
            joinBlock,
            before,
            isPending,
            after: await readPinAndHead(h, joiner)
        };
    } finally {
        await stub.restoreChainReadFailures().request();
    }
}

/**
 * The JOIN was consumed by a handled snapshot, the node then discards the
 * state at the snapshot's block, and a later block exists.
 */
export async function lookUpAfterConsumedPinDiscarded(h: MathPeerTestHarness) {
    const joiner = await stagePendingJoinHandledByJoiner(h);
    const joinBlock = await readJoinBlock(h);
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    if (!(await h.transition.postSnapshotWait()))
        throw new Error("the snapshot post must land");
    // the joiner's handler moves its pin to the snapshot's block
    await waitFor(
        async () => ((await readPinAndHead(h, joiner)).pin ?? 0) > joinBlock
    );
    const snapshotBlock = (await readPinAndHead(h, joiner)).pin!;
    await mineBlocks(h, joiner);
    const stub = h.control(joiner).stub;
    await discardStateBelow(h, joiner, snapshotBlock);
    try {
        const isPending = await h.execOnHost(joiner, (sm) =>
            sm.membershipService.isSignerPendingAtLastPendingSetChange()
        );
        return {
            snapshotBlock,
            isPending,
            after: await readPinAndHead(h, joiner)
        };
    } finally {
        await stub.restoreChainReadFailures().request();
    }
}

/**
 * The chain lists a JOIN whose inbound block the joiner never received; the
 * pin is the block before it, discarded by the node. A later block exists.
 * `isRunServed` says whether the node serves the block's log.
 */
async function stageMissedJoinUnderDiscardedPin(
    h: MathPeerTestHarness,
    isRunServed: boolean
) {
    const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
    const joinBlock = await readJoinBlock(h);
    await mineBlocks(h, joiner);
    const blinded = isRunServed
        ? undefined
        : await h.rpcStub.hideChainLogs(joiner.index);
    await discardStateBelow(h, joiner, joinBlock - 1);
    await h.execOnHost(
        joiner,
        (sm, args) => sm.membershipService.observePendingSetChangedAt(args.pin),
        { pin: joinBlock - 1 }
    );
    return {
        joiner,
        joinBlock,
        restore: async () => {
            await h.control(joiner).stub.restoreChainReadFailures().request();
            await blinded?.restore();
        }
    };
}

/**
 * The log of the JOIN's block is served: the synchronization recovers it
 * through the handlers, which run at the pin of the chain's head block.
 */
export async function lookUpWithRecoverableRun(h: MathPeerTestHarness) {
    const { joiner, joinBlock, restore } =
        await stageMissedJoinUnderDiscardedPin(h, true);
    const stub = h.control(joiner).stub;
    await stub.stubRecordPendingSetPinAtEvents().request();
    try {
        const before = await readPinAndHead(h, joiner);
        const isPending = await h.execOnHost(joiner, (sm) =>
            sm.membershipService.isSignerPendingAtLastPendingSetChange()
        );
        // the recovery dispatches the JOIN's log at its own block's pin; the
        // synchronization then replays the run at the head block's pin
        await waitFor(async () =>
            (await stub.getPendingSetPinAtEvents().request()).some(
                (entry) =>
                    entry.event === "onInboundMessagesProcessed" &&
                    entry.pinBlock === before.head
            )
        );
        return {
            joinBlock,
            before,
            isPending,
            after: await readPinAndHead(h, joiner),
            events: await stub.getPendingSetPinAtEvents().request()
        };
    } finally {
        await stub.restorePendingSetPinRecording().request();
        await restore();
    }
}

/**
 * The JOIN's log is not served, so the run cannot be recovered. The
 * authorization deadline has passed, so the join check arms its recheck.
 */
export async function lookUpWithUnrecoverableRun(h: MathPeerTestHarness) {
    const { joiner, restore } = await stageMissedJoinUnderDiscardedPin(
        h,
        false
    );
    const stub = h.control(joiner).stub;
    await stub.stubRecordPendingReadRechecks().request();
    try {
        const before = await readPinAndHead(h, joiner);
        const observed = await h.execOnHost(joiner, async (sm) => {
            const isPending =
                await sm.membershipService.isSignerPendingAtLastPendingSetChange();
            const forceJoin = sm.storage.forceJoin;
            // the authorization deadline passed on chain and by the clock, the time bound not yet
            forceJoin.startJoin(
                forceJoin.getJoin()!.submissionHeight,
                (await sm.stateChannelManagerContract.runner!.provider!.getBlock(
                    "latest"
                ))!.timestamp - 10
            );
            const service = sm.channelJoinService;
            await Reflect.apply(Reflect.get(service, "checkJoin"), service, []);
            return {
                isPending,
                isCounting: forceJoin.getJoin()?.countingStartsAt !== undefined
            };
        });
        return {
            before,
            ...observed,
            after: await readPinAndHead(h, joiner),
            delays: await stub.getPendingReadRecheckDelays().request(),
            readsAtDiscardedBlocks: (
                await stub.getChainReadObservation().request()
            ).failed
        };
    } finally {
        await stub.restorePendingReadRecheckRecording().request();
        await restore();
    }
}

/**
 * The head block read (or the multicall) of the synchronization gets no
 * answer while the pin is discarded; the lookup is run three times.
 */
export async function lookUpWhileHeadReadFails(
    h: MathPeerTestHarness,
    read: MembershipRead
) {
    const joiner = await stagePendingJoinHandledByJoiner(h);
    const joinBlock = await readJoinBlock(h);
    await mineBlocks(h, joiner);
    const control = h.control(joiner);
    await discardStateBelow(h, joiner, joinBlock);
    await control.chainReads.failMembershipReads(read, ALWAYS).request();
    await control.stub.stubRecordMembershipWarnings().request();
    try {
        const before = await readPinAndHead(h, joiner);
        const results = await h.execOnHost(joiner, async (sm) => {
            const lookups: (boolean | "not observed")[] = [];
            for (let i = 0; i < 3; i++)
                lookups.push(
                    (await sm.membershipService.isSignerPendingAtLastPendingSetChange()) ??
                        "not observed"
                );
            return lookups;
        });
        return {
            before,
            results,
            after: await readPinAndHead(h, joiner),
            warnings: await control.stub.getMembershipWarningCount().request()
        };
    } finally {
        await control.stub.restoreMembershipWarningRecording().request();
        await control.chainReads.restoreMembershipReads().request();
        await control.stub.restoreChainReadFailures().request();
    }
}

/**
 * The synchronization recovers the JOIN's block and its inbound handler
 * fails: the lookup rejects, it is not a failed read.
 */
export async function lookUpWhileRunHandlerFails(h: MathPeerTestHarness) {
    const { joiner, restore } = await stageMissedJoinUnderDiscardedPin(h, true);
    const control = h.control(joiner);
    await control.stub.stubRecordMembershipWarnings().request();
    const failing = await h.rpcStub.failInboundMessagesProcessedHandler(
        joiner.index
    );
    try {
        const before = await readPinAndHead(h, joiner);
        const outcome = await h.execOnHost(joiner, async (sm) => {
            try {
                await sm.membershipService.isSignerPendingAtLastPendingSetChange();
                return { rejected: false, name: "", message: "" };
            } catch (error) {
                return {
                    rejected: true,
                    name: error instanceof Error ? error.name : "",
                    message: error instanceof Error ? error.message : ""
                };
            }
        });
        return {
            before,
            ...outcome,
            warnings: await control.stub.getMembershipWarningCount().request()
        };
    } finally {
        await failing.restore();
        await control.stub.restoreMembershipWarningRecording().request();
        await restore();
    }
}

/**
 * The watermark is past the pin, and the read at `watermark - 1` is
 * discarded too; the head block is later.
 */
export async function lookUpWhenWatermarkReadFails(h: MathPeerTestHarness) {
    const joiner = await stagePendingJoinHandledByJoiner(h);
    const joinBlock = await readJoinBlock(h);
    await mineBlocks(h, joiner, 2);
    const { head } = await readPinAndHead(h, joiner);
    // every block below the head is fully handled; the node discards what is below it
    await h.execOnHost(
        joiner,
        (sm, args) =>
            sm.storage.eventSync.storeLatestProcessedBlock(
                sm.channelId,
                args.head
            ),
        { head }
    );
    await discardStateBelow(h, joiner, head - 1);
    try {
        const isPending = await h.execOnHost(joiner, (sm) =>
            sm.membershipService.isSignerPendingAtLastPendingSetChange()
        );
        return {
            joinBlock,
            head,
            isPending,
            after: await readPinAndHead(h, joiner)
        };
    } finally {
        await h.control(joiner).stub.restoreChainReadFailures().request();
    }
}

/** The pin is readable: the lookup reads at the pin and makes no synchronization read. */
export async function lookUpWithReadablePin(h: MathPeerTestHarness) {
    const joiner = await stagePendingJoinHandledByJoiner(h);
    await mineBlocks(h, joiner);
    const recorded = await h.rpcStub.recordChainCalls(joiner.index);
    try {
        const before = await readPinAndHead(h, joiner);
        const isPending = await h.execOnHost(joiner, (sm) =>
            sm.membershipService.isSignerPendingAtLastPendingSetChange()
        );
        return {
            before,
            isPending,
            after: await readPinAndHead(h, joiner),
            calls: await recorded.calls()
        };
    } finally {
        await recorded.restore();
    }
}

/**
 * The pinned pending-set read is answered by a revert: the lookup rejects
 * with the revert, it is not a failed read, and no later step reads again.
 */
export async function lookUpWhilePinnedReadReverts(h: MathPeerTestHarness) {
    const joiner = await stagePendingJoinHandledByJoiner(h);
    await mineBlocks(h, joiner);
    const observed = await h.chainReads.observe(
        joiner.index,
        "getPendingParticipants"
    );
    try {
        await h.chainReads.failNextChainRead(
            joiner.index,
            "getPendingParticipants",
            "revert"
        );
        const outcome = await h.execOnHost(joiner, async (sm) => {
            try {
                await sm.membershipService.isSignerPendingAtLastPendingSetChange();
                return { rejected: false, name: "", code: "" };
            } catch (error) {
                return {
                    rejected: true,
                    name: error instanceof Error ? error.name : "",
                    code:
                        typeof error === "object" &&
                        error !== null &&
                        "code" in error &&
                        typeof error.code === "string"
                            ? error.code
                            : ""
                };
            }
        });
        return { ...outcome, observation: await observed.observation() };
    } finally {
        await observed.restore();
    }
}

/** Two lookups at once over a discarded pin: one synchronization answers both. */
export async function lookUpConcurrentlyAfterPinDiscarded(
    h: MathPeerTestHarness
) {
    const joiner = await stagePendingJoinHandledByJoiner(h);
    const joinBlock = await readJoinBlock(h);
    await mineBlocks(h, joiner);
    await discardStateBelow(h, joiner, joinBlock);
    const recorded = await h.rpcStub.recordChainCalls(joiner.index);
    try {
        const results = await h.execOnHost(joiner, (sm) =>
            Promise.all([
                sm.membershipService.isSignerPendingAtLastPendingSetChange(),
                sm.membershipService.isSignerPendingAtLastPendingSetChange()
            ])
        );
        return {
            results,
            calls: await recorded.calls()
        };
    } finally {
        await recorded.restore();
        await h.control(joiner).stub.restoreChainReadFailures().request();
    }
}

/**
 * Peer 0 reads its channel's pinned chain membership while `fault` fails
 * that read of the provider or the contract once. Returns the error it rejected with, or null.
 */
export async function readPinnedMembershipOutcome(
    h: MathPeerTestHarness,
    options: { fault?: MembershipRead } = {}
) {
    const peer = h.getPeer(0);
    const control = h.control(peer);
    if (options.fault)
        await control.chainReads
            .failMembershipReads(options.fault, 1)
            .request();
    try {
        return await h.execOnHost(peer, async (sm) => {
            try {
                await sm.eventSyncService.readPinnedChainMembership(
                    sm.channelId
                );
                return null;
            } catch (error) {
                return error instanceof Error
                    ? {
                          name: error.name,
                          message: error.message,
                          code: Reflect.get(error, "code") as unknown,
                          hasRevertData:
                              typeof Reflect.get(error, "data") === "string"
                      }
                    : null;
            }
        });
    } finally {
        await control.chainReads.restoreMembershipReads().request();
    }
}

/**
 * The joiner's node discards the state at every block the joiner's coming
 * JOIN can land in: its pending-set reads pinned at or below the returned
 * block fail until the session ends.
 */
export async function discardJoinerStateAhead(
    h: MathPeerTestHarness,
    joiner: HarnessPeer
): Promise<number> {
    const head = await h
        .getPeer(0)
        .p2pInstance.chainSigner.provider!.getBlockNumber();
    const discardedUpTo = head + JOIN_LANDING_BLOCKS;
    await discardStateBelow(h, joiner, discardedUpTo);
    return discardedUpTo;
}

/** The chain time `seconds` ahead: a join authorization that ends soon after the join. */
export async function joinDeadlineIn(seconds: number): Promise<bigint> {
    return BigInt((await Clock.getBlockchainTime()).timestamp + seconds);
}

/** The block of the JOIN's inbound log: it must be at or below the discarded range. */
export async function readLandedJoinBlock(h: MathPeerTestHarness) {
    return readJoinBlock(h);
}

/**
 * The writers keep authoring until the joiner's force-join counting starts;
 * each wait step also mines one block while the chain's head is not past
 * `block`, so the node still holds the state at the head the joiner reads
 * and no blocking setup idles the authoring window. Returns the head.
 */
export async function authorWhileMiningPast(
    h: MathPeerTestHarness,
    joinerIndex: number,
    writers: number[],
    block: number
) {
    const joiner = h.getPeer(joinerIndex);
    const provider = h.getPeer(0).p2pInstance.chainSigner.provider!;
    await h.transition.keepAuthoringUntil({
        until: async () => {
            if ((await provider.getBlockNumber()) <= block)
                await mineBlocks(h, joiner);
            return (
                (await readTrackedJoin(h, joiner))?.countingFromHeight !==
                undefined
            );
        },
        waitForPeers: [...writers, joinerIndex],
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...writers, joinerIndex]
    });
    return await provider.getBlockNumber();
}
