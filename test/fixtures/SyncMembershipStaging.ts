// @spec-test-coverage-ignore: membership outcomes of synced and live blocks, shared by the E2E-MembershipOutcomes declarations
import {
    recordHostErrors,
    recordSnapshotPostWaitResults
} from "./BotConnectionFixesStaging";
import {
    authorUntilForceJoinCountingStarted,
    readTrackedJoin
} from "./ForceJoinCountingStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { latestHeight, syncFromResponder } from "./MilestoneSyncStaging";
import { Status } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { RefusedUploadKind } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

const FOUNDERS = [0, 1, 2];

/** The label of a leave's watchdog task. */
export const LEAVE_WATCHDOG_TASK = "channel leave watchdog";

/** No timeout dispute and no posted calldata: a peer learns blocks only by gossip or sync. */
async function isolateChainFallback(h: MathPeerTestHarness): Promise<void> {
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h
            .control(peer)
            .stub.stubSuppressMaybePostBlockOnChain()
            .request();
    }
}

/**
 * Three founders omit a synced spectator's landed join, and the joiner
 * observed it on chain. The joiner's dispute uploads are recorded, and sent
 * unless `refuseUpload` changes them. `includeAgain` lets the founders'
 * blocks consume the join.
 */
export async function stageOmittedJoin(
    h: MathPeerTestHarness,
    options: { holdUpload?: boolean; refuseUpload?: RefusedUploadKind } = {}
) {
    const prepared = await h.scenario.syncSpectatorAndPrepareJoin();
    const forkId = h.activeForkId!;
    const joiner = h.getPeer(prepared.joiner.index);
    await isolateChainFallback(h);
    const restores: (() => Promise<void>)[] = [];
    for (const index of FOUNDERS)
        restores.push(await h.byzantine.stubPendingInboundInclusion(index));
    const uploads = await h.rpcStub.recordDisputeSubmissions(joiner.index, {
        forward: true,
        hold: options.holdUpload,
        refuseUpload: options.refuseUpload
    });
    expect(
        await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
            prepared.confirmation,
            prepared.expectedSnapshotHash,
            prepared.expectedForkId
        )
    ).to.equal(true);
    await waitFor(
        async () =>
            (await readTrackedJoin(h, joiner))?.countingStartsAt !== undefined,
        h.event.protocolEventTimeoutMs()
    );
    return {
        forkId,
        joiner,
        uploads,
        includeAgain: async () => {
            for (const restore of restores) await restore();
        }
    };
}

/**
 * {@link stageOmittedJoin}, and the founders author live blocks until the
 * joiner's block bound is `blocksBelowBound` blocks away.
 */
export async function stageJoinNearBound(
    h: MathPeerTestHarness,
    options: {
        blocksBelowBound: number;
        holdUpload?: boolean;
        refuseUpload?: RefusedUploadKind;
    }
) {
    const staged = await stageOmittedJoin(h, options);
    const bounds = await authorUntilForceJoinCountingStarted(
        h,
        staged.joiner.index,
        FOUNDERS
    );
    const boundHeight =
        bounds.countingFromHeight! + bounds.participantCount + 1;
    const count =
        boundHeight - options.blocksBelowBound - bounds.latestBlockHeight;
    if (count > 0)
        await h.transition.advanceState({
            count,
            waitForPeers: [...FOUNDERS, staged.joiner.index]
        });
    return { ...staged, boundHeight };
}

/**
 * {@link stageOmittedJoin} with a joiner that receives no block. Past its
 * counting grace the founders author one block more than the block bound
 * needs, all without the join; with `isSeated`, one more block consumes it.
 * The joiner's sync from a founder then makes all of them canonical at once.
 */
export async function syncJoinerPastBound(
    h: MathPeerTestHarness,
    options: { isSeated: boolean }
) {
    const staged = await stageOmittedJoin(h);
    const { forkId, joiner, uploads, includeAgain } = staged;
    const founder = h.getPeer(FOUNDERS[0]);
    const restoreConfirmations = await h.rpcStub.dropNetworkConfirmations(
        joiner.index
    );
    const joinerTip = await latestHeight(h, joiner, forkId);
    const { countingStartsAt } = (await readTrackedJoin(h, joiner))!;
    // one turn for each founder and one more
    const boundHeight = joinerTip + 1 + FOUNDERS.length + 1;
    await h.transition.keepAuthoringUntil({
        until: async () =>
            (await h.control(joiner).query.getClockTimeInSeconds().request()) >=
            countingStartsAt!,
        waitForPeers: FOUNDERS,
        maximumBlocks: 10
    });
    const missing = boundHeight + 1 - (await latestHeight(h, founder, forkId));
    if (missing > 0)
        await h.transition.advanceState({
            count: missing,
            waitForPeers: FOUNDERS
        });
    if (options.isSeated) {
        await includeAgain();
        await h.transition.advanceState({ waitForPeers: FOUNDERS });
    }
    const tip = await latestHeight(h, founder, forkId);
    const before = {
        tip: await latestHeight(h, joiner, forkId),
        join: await readTrackedJoin(h, joiner),
        uploads: (await uploads.submissions()).length
    };
    const sync = await syncFromResponder(h, joiner, founder, forkId, tip);
    await restoreConfirmations();
    return { ...staged, joinerTip, boundHeight, tip, before, sync };
}

/**
 * Three participants. The next writer leaves with its exit block, and the
 * next one authors a block after it; the third receives neither, so its
 * signature is missing and the exit is not final. The leaver learns the
 * block after its exit by `path`: from a sync, as gossip does not reach it,
 * or live. Its leave watchdog is held; its snapshot posts and disputes are
 * recorded and sent.
 */
export async function stageLeaverDroppedByTail(
    h: MathPeerTestHarness,
    path: "sync" | "live"
) {
    await h.lifecycle.start(3, 2);
    await h.assert.sync.peersInSyncWait();
    await isolateChainFallback(h);
    const forkId = h.activeForkId!;
    const leaver = h.getPeer((await h.query.getNextPeerToWrite()).index);
    const order = await h.control(leaver).query.getParticipants().request();
    const peerAfterLeaver = (offset: number) =>
        h.peers.find(
            ({ address }) =>
                address ===
                order[(order.indexOf(leaver.address) + offset) % order.length]
        )!;
    const author = peerAfterLeaver(1);
    const absent = peerAfterLeaver(2);

    const watchdog = await h.rpcStub.holdScheduledTasks(
        leaver.index,
        LEAVE_WATCHDOG_TASK
    );
    const posts = await recordSnapshotPostWaitResults(h, leaver);
    const disputes = await h.rpcStub.recordDisputeSubmissions(leaver.index, {
        forward: true
    });
    const hostErrors = recordHostErrors(leaver);
    const restoreAbsent = await h.rpcStub.dropNetworkConfirmations(
        absent.index
    );
    const restoreLeaver =
        path === "sync"
            ? await h.rpcStub.dropNetworkConfirmations(leaver.index)
            : undefined;

    await h.transition.participantLeaveStateTransition({
        leaverIndex: leaver.index,
        waitForPeers: [leaver.index, author.index],
        waitForFinalization: false
    });
    await h.transition.advanceState({
        waitForPeers:
            path === "live" ? [leaver.index, author.index] : [author.index]
    });
    const tip = await latestHeight(h, author, forkId);
    const syncLeaver = () => syncFromResponder(h, leaver, author, forkId, tip);
    const accepted = {
        synced: true,
        rejections: [],
        blacklisted: false,
        latestHeight: tip
    };
    if (path === "sync") expect(await syncLeaver()).to.deep.equal(accepted);
    return {
        forkId,
        leaver,
        author,
        absent,
        tip,
        posts,
        disputes,
        hostErrors: hostErrors.errors,
        /**
         * The third participant syncs both blocks and signs them, which makes
         * them final; the leaver gets its signatures by the same `path`.
         */
        completeFinality: async () => {
            await restoreAbsent();
            expect(
                await syncFromResponder(h, absent, author, forkId, tip)
            ).to.deep.equal(accepted);
            await h.assert.sync.peersInSyncWait({
                peerIndices: [author.index, absent.index],
                waitForFinalization: true
            });
            if (path === "sync")
                expect(await syncLeaver()).to.deep.equal(accepted);
        },
        /** The chain never removes the leaver: its one leave watchdog expires. */
        expireWatchdog: async () => {
            await restoreAbsent();
            expect(await watchdog.heldCount()).to.equal(1);
            await watchdog.release(true);
        },
        restore: async () => {
            await restoreLeaver?.();
            hostErrors.remove();
        }
    };
}

/** The leaver's own view of its leave: status, exit record, chain listing and tip. */
async function readLeaverView(
    h: MathPeerTestHarness,
    peer: ReturnType<MathPeerTestHarness["getPeer"]>
) {
    return {
        ...(await h.execOnHost(peer, async (sm) => ({
            status: sm.status,
            isExitBlockCommitted:
                sm.leaveChannelService.state?.isExitBlockCommitted ?? null,
            isInLocalState: await sm.membershipService.isSignerInLocalState()
        }))),
        isOnChain: (
            await h.channelManager.getParticipants(h.channelId)
        ).includes(peer.address)
    };
}

/**
 * A check of the joiner's pending join, as the install of a fork requests
 * it, after its force-join dispute missed the evidence period of
 * `missedForkId`. Returns whether the chain accepted its dispute.
 */
export async function checkJoinMissedOn(
    h: MathPeerTestHarness,
    joiner: ReturnType<MathPeerTestHarness["getPeer"]>,
    missedForkId: ForkId
): Promise<boolean | undefined> {
    return h.execOnHost(
        joiner,
        async (sm, args) => {
            const joins = sm.storage.forceJoin;
            joins.updateJoin(joins.getJoin()!.id, {
                missedForkId: args.missedForkId,
                isForceJoinDeadlinePassed: true
            });
            sm.channelJoinService["requestCheck"]();
            await sm.channelJoinService["checks"];
            return joins.getJoin()?.isDisputeStarted;
        },
        { missedForkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/**
 * The leave of {@link stageLeaverDroppedByTail}: nothing is posted while its
 * exit is not final; once final, the leaver posts it once, and the chain's
 * removal ends the leave with no dispute.
 */
export async function assertExitPostedOnceFinal(
    h: MathPeerTestHarness,
    path: "sync" | "live"
): Promise<void> {
    const { leaver, posts, disputes, hostErrors, completeFinality, restore } =
        await stageLeaverDroppedByTail(h, path);
    try {
        expect(await readLeaverView(h, leaver)).to.deep.equal({
            status: Status.PARTICIPATING,
            isExitBlockCommitted: true,
            isInLocalState: false,
            isOnChain: true
        });
        expect(await posts.started()).to.equal(0);

        await completeFinality();
        expect(await posts.resultsWait(1)).to.deep.equal(["posted"]);
        await h.event.waitUntilLeftChannel(leaver.index);
        await TestSession.settleDetached();
        expect(await readLeaverView(h, leaver)).to.include({
            status: Status.SYNCED,
            isOnChain: false
        });
        expect(
            h.event.getEventCallCount(leaver.index, "onLeftChannel")
        ).to.equal(1);
        expect(await disputes.submissions()).to.deep.equal([]);
        expect(hostErrors).to.deep.equal([]);
    } finally {
        await restore();
    }
}

/**
 * The leave of {@link stageLeaverDroppedByTail} whose exit never becomes
 * final: the chain does not remove the leaver, so its watchdog's
 * self-removal dispute does, through the reduction.
 */
export async function assertExitForcedByDispute(
    h: MathPeerTestHarness,
    path: "sync" | "live"
): Promise<void> {
    const {
        forkId,
        leaver,
        author,
        absent,
        posts,
        disputes,
        hostErrors,
        expireWatchdog,
        restore
    } = await stageLeaverDroppedByTail(h, path);
    try {
        await expireWatchdog();
        await h.dispute.resolveDisputeWait({
            forkId,
            honestPeerIndices: [author.index, absent.index]
        });
        await h.event.waitUntilLeftChannel(leaver.index);
        await TestSession.settleDetached();

        const submissions = await disputes.submissions();
        expect(submissions).to.have.length(1);
        expect(submissions[0].waited).to.equal(true);
        expect(
            Codec.decode(submissions[0].encodedDispute, Type.Dispute).input
                .selfRemovals.length
        ).to.equal(1);
        // the exit never became final: the leaver posted no snapshot of it
        expect(await posts.results()).to.not.include("posted");
        expect(await readLeaverView(h, leaver)).to.include({
            status: Status.SYNCED,
            isOnChain: false
        });
        expect(
            h.event.getEventCallCount(leaver.index, "onLeftChannel")
        ).to.equal(1);
        expect(hostErrors).to.deep.equal([]);
    } finally {
        await restore();
    }
}
