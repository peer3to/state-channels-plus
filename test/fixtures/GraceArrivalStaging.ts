// @spec-test-coverage-ignore: old-fork grace staging exercised by explicit E2E-BlockQueueManager declarations
import {
    leaveForkByTimeoutDispute,
    observeVerdict,
    type LeftForkBlockVerdict
} from "@test/fixtures/LeftForkArrivalStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/** Keeps the grace period open while the successor's first block becomes final. */
const LONG_GRACE_SECONDS = 20;

const RESTORED_TIMEOUT =
    "BlockQueueManager.queueTimeout (restore past deadline)";

/** The seconds left of the target's grace period by time alone, and whether it retains block zero. */
async function readGrace(h: MathPeerTestHarness, peerIndex: number) {
    return h.execOnHost(h.getPeer(peerIndex), (sm, _args, { Clock }) => ({
        secondsLeft:
            sm.stateProof.getGenesis(sm.forkId)!.timestamp +
            sm.timeConfig.agreementTime -
            Clock.getTimeInSeconds(),
        isBlockZeroRetained: sm.stateProof.getBlock(sm.forkId, 0) !== undefined
    }));
}

/**
 * The target left the fork and a final block on the successor pruned its
 * block zero, with grace time left. The sender then sends a block on the
 * left fork.
 */
export async function sendLeftForkBlockAfterBlockZeroPruned(
    h: MathPeerTestHarness
): Promise<LeftForkBlockVerdict> {
    const staging = await leaveForkByTimeoutDispute(h, "participant", {
        agreementTime: LONG_GRACE_SECONDS
    });
    const { target, sender } = staging;
    const participants = await h
        .control(target)
        .query.getParticipants()
        .request();
    await h.transition.advanceState({
        waitForPeers: h.peers
            .filter(({ address }) => participants.includes(address))
            .map(({ index }) => index),
        waitForFinalization: true
    });
    await waitFor(
        async () => !(await readGrace(h, target.index)).isBlockZeroRetained,
        h.event.protocolEventTimeoutMs()
    );
    const verdict = await observeVerdict(h, staging, async () => {
        await h
            .control(sender)
            .byzantine.requestBlockConfirmation(
                staging.encodedBlockConfirmation,
                target.address
            )
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    });
    expect(
        (await readGrace(h, target.index)).secondsLeft,
        "premise - the grace period had time left"
    ).to.be.greaterThan(0);
    return verdict;
}

/**
 * Two participants send the target one block on the fork it left. The
 * first copy arrived before the change and is processed after it; the
 * second arrives once the grace period ended. Whether each was blacklisted.
 */
export async function sendLeftForkBlockBeforeAndAfterChange(
    h: MathPeerTestHarness
) {
    const staging = await leaveForkByTimeoutDispute(h, "participant");
    const { target, sender: early, encodedBlockConfirmation } = staging;
    const { query, stub } = h.control(target);
    const participants = await query.getParticipants().request();
    const late = h.peers.find(
        ({ address }) =>
            participants.includes(address) &&
            address !== target.address &&
            address !== early.address
    )!;
    const timeouts = await h.rpcStub.holdScheduledTasks(
        target.index,
        RESTORED_TIMEOUT
    );
    try {
        await stub
            .putBackExpiredNetworkEntry(encodedBlockConfirmation, early.address)
            .request();
        await waitFor(
            async () => (await readGrace(h, target.index)).secondsLeft < 0,
            h.event.protocolEventTimeoutMs()
        );
        await h
            .control(late)
            .byzantine.requestBlockConfirmation(
                encodedBlockConfirmation,
                target.address
            )
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
        const processed = await timeouts.runNext();
        return {
            processed,
            isEarlyBlacklisted: await query
                .isBlacklisted(early.address)
                .request(),
            isLateBlacklisted: await query.isBlacklisted(late.address).request()
        };
    } finally {
        await timeouts.release(false);
    }
}
