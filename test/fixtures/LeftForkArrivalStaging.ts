// @spec-test-coverage-ignore: left-fork arrival staging exercised by explicit BlockQueueManager declarations
import * as factory from "../factory";
import { Block } from "@/models";
import { Status, type TimeConfig } from "@/types";
import type { ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { waitFor } from "@test/utils/waitFor";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** The role of the node that left the fork and receives its block. */
export type LeftForkTargetRole = "participant" | "spectator";

/** What a block on a fork the target left did at the target. */
export type LeftForkBlockVerdict = {
    isSenderBlacklisted: boolean;
    senderStrikes: number;
    syncRequests: number;
    isQueued: boolean;
    isTargetAborted: boolean;
    targetStatus: Status;
};

type LeftForkStaging = {
    target: Peer;
    sender: Peer;
    leftForkId: ForkId;
    encodedBlockConfirmation: string;
    blockHash: Hash;
};

/** Height above the left fork's tip: a block nobody holds. */
const HEIGHT_ABOVE_LEFT_TIP = 5;

/** A fork nobody holds and the chain does not know. */
const UNKNOWN_FORK_ID = ethers.id("fork nobody holds") as ForkId;

/**
 * Four participants; the leader authors its next block off the wire, the
 * others time it out, dispute the fork and reduce it to a successor. A
 * spectator target is added before the dispute. It misses the dispute (it
 * would abort on it) and its reduction, and moves to the successor by an
 * open-ended sync from an honest participant once the window is reduced,
 * which makes it leave the fork. The sender is an honest participant on the successor; its block on
 * the left fork sits above the left fork's tip, so nobody holds it.
 */
export async function leaveForkByTimeoutDispute(
    h: MathPeerTestHarness,
    role: LeftForkTargetRole,
    timeConfig?: Partial<TimeConfig>
): Promise<LeftForkStaging> {
    await h.lifecycle.start(4, 2, { timeConfig });
    const spectator =
        role === "spectator"
            ? h.getPeer((await h.join.addSpectatorWait()).index)
            : undefined;
    await h.assert.sync.peersInSyncWait();
    if (spectator)
        await h.rpcStub.holdDisputeCommittedEvents(spectator.index, {
            passFirst: false
        });
    const spectatorRace = spectator
        ? await h.rpcStub.holdReductionRace(spectator.index)
        : undefined;
    const leftForkId = h.activeForkId!;
    const { leader, startHeight } =
        await h.transition.authorNextBlockOffWireWait();
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: leader.index });
    const honest = h.peers.filter(
        (peer) => peer.index !== leader.index && peer.index !== spectator?.index
    );
    const { newForkId } = await h.dispute.resolveDisputeWait({
        forkId: leftForkId,
        maliciousPeerIndices: [leader.index],
        honestPeerIndices: honest.map((peer) => peer.index)
    });
    if (spectator) {
        await h.execOnHost(
            spectator,
            async (sm, args) => {
                await sm.p2pManager.localRpc.spectateService.requestSync(
                    args.responder,
                    sm.channelId
                );
            },
            { responder: honest[0].address }
        );
        await spectatorRace!.release({
            replayEvents: false,
            runHeldTasks: false,
            keepTasksHeld: true
        });
    }
    const target = spectator ?? honest[0];
    await waitFor(
        async () => (await h.peerForkIds([target]))[0] === newForkId,
        h.event.protocolEventTimeoutMs()
    );
    const sender = honest[1];
    const encodedBlockConfirmation = await factory.buildAndEncodeBlock(
        sender.signer,
        {
            header: {
                channelId: h.channelId,
                forkId: leftForkId,
                transactionCnt: startHeight + HEIGHT_ABOVE_LEFT_TIP,
                participant: sender.address
            }
        }
    );
    const blockHash = Block.fromBlockConfirmation(
        Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
    ).hash;
    return { target, sender, leftForkId, encodedBlockConfirmation, blockHash };
}

/** Records the target's sync requests and keeps an aborting target reachable while `act` runs. */
export async function observeVerdict(
    h: MathPeerTestHarness,
    staging: LeftForkStaging,
    act: () => Promise<void>
): Promise<LeftForkBlockVerdict> {
    const { target, sender, blockHash } = staging;
    const restoreSync = await h.rpcStub.recordSpectateSync(target.index, {
        forward: true
    });
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(target.index);
    try {
        await act();
        const query = h.control(target).query;
        return {
            isSenderBlacklisted: await query
                .isBlacklisted(sender.address)
                .request(),
            senderStrikes: await query.getStrikes(sender.address).request(),
            syncRequests: await h.rpcStub.spectateSyncCallCount(target.index),
            isQueued: await query.isBlockQueued(blockHash).request(),
            isTargetAborted: target.eventSpies.onAbort?.called ?? false,
            targetStatus: await query.getStatus().request()
        };
    } finally {
        await restoreSync();
        await releaseDisposal();
    }
}

/**
 * The sender sends the target its block over the network; returns once the
 * target's intake of it ended. The answer alone does not show that: a
 * blacklist cuts the connection before the intake ends.
 */
async function sendBlockUntilHandled(
    h: MathPeerTestHarness,
    { target, sender, encodedBlockConfirmation }: LeftForkStaging
): Promise<void> {
    const { stub } = h.control(target);
    await stub.observeAdmission({ source: sender.address }).request();
    try {
        await h
            .control(sender)
            .byzantine.requestBlockConfirmation(
                encodedBlockConfirmation,
                target.address
            )
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
        await waitFor(
            async () =>
                (await stub.getAdmissionObservation().request())
                    .completedIntakes === 1,
            h.event.protocolEventTimeoutMs()
        );
    } finally {
        await stub.restoreAdmissionObservation().request();
    }
}

/**
 * The target left the fork; the sender then sends it a block on that fork
 * over the network, once the old fork's grace period (one agreement time
 * from the successor's genesis) ended at the target: the block was not in
 * flight at the fork change. With `isLeftForkAtBound`, the target's retained proof of the left fork reads
 * as full at the chain's milestone block bound while the block is sent:
 * the block is at a new height on that fork.
 */
export async function sendLeftForkBlockAfterChange(
    h: MathPeerTestHarness,
    role: LeftForkTargetRole,
    isLeftForkAtBound = false
): Promise<LeftForkBlockVerdict> {
    const staging = await leaveForkByTimeoutDispute(h, role);
    await waitFor(
        () =>
            h.execOnHost(
                staging.target,
                (sm, _args, { Clock }) =>
                    Clock.getTimeInSeconds() >
                    sm.stateProof.getGenesis(sm.forkId)!.timestamp +
                        sm.timeConfig.agreementTime
            ),
        h.event.protocolEventTimeoutMs()
    );
    const setLeftForkAtBound = (isAtBound: boolean) =>
        h.execOnHost(
            staging.target,
            (sm, args) => {
                const { stateProof } = sm;
                // the instance's method shadows the class's until deleted
                Reflect.deleteProperty(stateProof, "isAtMilestoneBound");
                if (!args.isAtBound) return false;
                const original = stateProof.isAtMilestoneBound.bind(stateProof);
                stateProof.isAtMilestoneBound = (forkId) =>
                    forkId === args.forkId || original(forkId);
                return sm.stateProof.isAtMilestoneBound(args.forkId);
            },
            { forkId: staging.leftForkId, isAtBound }
        );
    return observeVerdict(h, staging, async () => {
        if (isLeftForkAtBound && !(await setLeftForkAtBound(true)))
            throw new Error("premise - the left fork reads as at its bound");
        try {
            await sendBlockUntilHandled(h, staging);
        } finally {
            if (isLeftForkAtBound) await setLeftForkAtBound(false);
        }
    });
}

/**
 * The target left the fork; the sender then sends it a block on that fork
 * over the network, while the target's clock reads one second after the
 * successor's genesis: within the old fork's grace period. With
 * `isBlockZeroPruned`, a snapshot of the successor past its genesis landed
 * on chain before, so the target's proof no longer holds block zero.
 */
export async function sendLeftForkBlockWithinGrace(
    h: MathPeerTestHarness,
    isBlockZeroPruned = false
): Promise<LeftForkBlockVerdict> {
    const staging = await leaveForkByTimeoutDispute(h, "participant");
    const { target, sender } = staging;
    const isBlockZeroHeld = () =>
        h.execOnHost(
            target,
            (sm) => sm.stateProof.getBlock(sm.forkId, 0) !== undefined
        );
    if (isBlockZeroPruned) {
        const successor = await h.control(target).query.getForkId().request();
        const members = (
            await h.control(target).query.getParticipants().request()
        ).map(
            (address) => h.peers.find((peer) => peer.address === address)!.index
        );
        // the next writer does not sign a posted block, so it would not finalize
        for (const index of members)
            await h
                .control(h.getPeer(index))
                .stub.stubSuppressMaybePostBlockOnChain()
                .request();
        await h.transition.advanceState({
            count: 1,
            waitForPeers: members,
            waitForFinalization: true
        });
        await h
            .control(sender)
            .transition.postStateSnapshot(successor as ForkId)
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
        await waitFor(
            async () => !(await isBlockZeroHeld()),
            h.event.protocolEventTimeoutMs()
        );
    } else if (!(await isBlockZeroHeld()))
        throw new Error(
            "premise - the target holds the successor's block zero"
        );
    const secondsIntoGrace = await h.execOnHost(
        target,
        (sm, _args, { Clock }) =>
            sm.stateProof.getGenesis(sm.forkId)!.timestamp +
            1 -
            Clock.getTimeInSeconds()
    );
    return observeVerdict(h, staging, async () => {
        const { stub } = h.control(target);
        await stub.holdClockOffset(secondsIntoGrace).request();
        try {
            await sendBlockUntilHandled(h, staging);
        } finally {
            await stub.releaseClockOffset().request();
        }
    });
}

/**
 * The sender's block on the fork arrived while the fork was still the
 * target's current one, was dequeued, and is put back only after the target
 * left the fork, its queue window passed: its queue timeout judges it after
 * the change. It is put back once the target deleted the fork at
 * its reduction's cleanup boundary.
 */
export async function processLeftForkBlockArrivedBeforeChange(
    h: MathPeerTestHarness
): Promise<LeftForkBlockVerdict & { timeoutsRun: number }> {
    const staging = await leaveForkByTimeoutDispute(h, "participant");
    const prefix = "BlockQueueManager.queueTimeout (restore past deadline)";
    const timeouts = await h.rpcStub.holdScheduledTasks(
        staging.target.index,
        prefix
    );
    let timeoutsRun = 0;
    try {
        await waitFor(
            async () =>
                await h.execOnHost(
                    staging.target,
                    (sm, args) =>
                        sm.reductionManager.isDeletedReducedFork(args.forkId),
                    { forkId: staging.leftForkId }
                ),
            h.event.protocolEventTimeoutMs()
        );
        const verdict = await observeVerdict(h, staging, async () => {
            await h
                .control(staging.target)
                .stub.putBackExpiredNetworkEntry(
                    staging.encodedBlockConfirmation,
                    staging.sender.address
                )
                .request();
            const { ran, errors } = await timeouts.runNext();
            if (errors.length > 0)
                throw new Error(`queue timeout failed: ${errors.join("; ")}`);
            timeoutsRun = ran;
        });
        return { ...verdict, timeoutsRun };
    } finally {
        await timeouts.release(false);
    }
}

/**
 * The sender's block on a fork nobody holds arrived at a spectator while
 * the left fork was still its current one, was dequeued, and is put back
 * only after the spectator moved to the successor, its queue window passed.
 * Its queue timeout asks the sender to prove that fork; the honest sender
 * serves its verified latest fork, the successor.
 */
export async function processUnknownForkBlockArrivedBeforeChange(
    h: MathPeerTestHarness
): Promise<LeftForkBlockVerdict> {
    const staging = await leaveForkByTimeoutDispute(h, "spectator");
    const { target, sender } = staging;
    const encodedBlockConfirmation = await factory.buildAndEncodeBlock(
        sender.signer,
        {
            header: {
                channelId: h.channelId,
                forkId: UNKNOWN_FORK_ID,
                transactionCnt: 1,
                participant: sender.address
            }
        }
    );
    const blockHash = Block.fromBlockConfirmation(
        Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
    ).hash;
    const timeouts = await h.rpcStub.holdScheduledTasks(
        target.index,
        "BlockQueueManager.queueTimeout (restore past deadline)"
    );
    const stub = h.control(target).stub;
    const probe = () => stub.getQueueProbeObservation().request();
    try {
        return await observeVerdict(
            h,
            { ...staging, encodedBlockConfirmation, blockHash },
            async () => {
                await stub.holdQueueProbe().request();
                try {
                    await stub
                        .putBackExpiredNetworkEntry(
                            encodedBlockConfirmation,
                            sender.address
                        )
                        .request();
                    const { errors } = await timeouts.runNext();
                    if (errors.length > 0)
                        throw new Error(
                            `queue timeout failed: ${errors.join("; ")}`
                        );
                    await waitFor(
                        async () => (await probe()).entered === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                } finally {
                    await stub.releaseQueueProbe().request();
                }
                await waitFor(
                    async () => (await probe()).completed === 1,
                    h.event.protocolEventTimeoutMs()
                );
                // the verdict on the sender follows its sync
                await h.event.waitForPeers("onAbort", [target.index], 1);
            }
        );
    } finally {
        await timeouts.release(false);
    }
}
