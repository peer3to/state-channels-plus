// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import Clock from "@/Clock";
import StateSnapshot from "@/models/StateSnapshot";
import type { PreparedJoinChannelConfirmation } from "@/rpc/network/services/joinChannel/JoinChannelService";
import { moveChainSnapshot } from "@test/fixtures/JoinSnapshotRetryStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import type { TestPeer } from "@test/harness/core/types";
import { waitFor } from "@test/utils/waitFor";

/** The three participants that countersign the joiner's collection. */
const MEMBER_INDICES = [0, 1, 2];

/**
 * A synced joiner collects its join while a snapshot post lands after it
 * pinned the snapshot and before any countersigner reads the chain: the
 * collection is held at its threshold read, the participants move the chain
 * snapshot, then the collection continues. With `movesAgain` the collection's
 * second round is held at its threshold read too and the snapshot moves once
 * more. `requests` counts the signature requests each member got.
 */
export async function collectAcrossSnapshotMove(
    h: MathPeerTestHarness,
    options: {
        movesAgain?: boolean;
        /** Runs on the held first round, after the snapshot moved. */
        beforeRelease?: (joiner: TestPeer) => Promise<unknown>;
    } = {}
) {
    const joiner = await h.scenario.syncSpectator();
    const pinnedSnapshotHash = String(
        StateSnapshot.from(await h.channelManager.getStateSnapshot(h.channelId))
            .hash
    );
    for (const index of MEMBER_INDICES)
        await h
            .control(h.getPeer(index))
            .stub.stubCountJoinSignatureRequests()
            .request();
    const stub = h.control(joiner).stub;
    await stub.holdJoinThresholdRead().request();
    const chainTime = await Clock.getBlockchainTime();
    const collecting =
        joiner.p2pInstance.p2pSigner.collectJoinChannelConfirmation({
            participant: joiner.address,
            channelId: h.channelId,
            balance: { amount: 500n, data: "0x00" },
            deadlineTimestamp: BigInt(chainTime.timestamp + 120)
        });
    // settled below; keep an early rejection from going unhandled meanwhile
    collecting.catch(() => undefined);
    let movedSnapshotHash: string;
    try {
        await waitFor(
            async () =>
                (await stub.getJoinThresholdReadEntered().request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        movedSnapshotHash = await moveChainSnapshot(h);
        await options.beforeRelease?.(joiner);
        if (options.movesAgain) {
            // releases the first round and holds the threshold read of the next
            await stub.holdJoinThresholdRead().request();
            await waitFor(
                async () =>
                    (await stub.getJoinThresholdReadEntered().request()) === 1,
                h.event.protocolEventTimeoutMs()
            );
            await moveChainSnapshot(h);
        }
    } finally {
        await stub.releaseJoinThresholdRead().request();
    }
    return {
        joiner,
        pinnedSnapshotHash,
        movedSnapshotHash,
        ...(await settleCollection(h, collecting))
    };
}

/**
 * A synced joiner collects its join on an unchanged snapshot while one
 * member's chain snapshot read fails once.
 */
export async function collectWithMemberSnapshotReadFailure(
    h: MathPeerTestHarness
) {
    const joiner = await h.scenario.syncSpectator();
    const member = h.getPeer(MEMBER_INDICES[0]);
    for (const index of MEMBER_INDICES)
        await h
            .control(h.getPeer(index))
            .stub.stubCountJoinSignatureRequests()
            .request();
    await h.control(member).stub.failNextChainSnapshotRead().request();
    const chainTime = await Clock.getBlockchainTime();
    const collecting =
        joiner.p2pInstance.p2pSigner.collectJoinChannelConfirmation({
            participant: joiner.address,
            channelId: h.channelId,
            balance: { amount: 500n, data: "0x00" },
            deadlineTimestamp: BigInt(chainTime.timestamp + 120)
        });
    return { member, ...(await settleCollection(h, collecting)) };
}

/** The collection's confirmation or error, and how many signature requests each member got. */
async function settleCollection(
    h: MathPeerTestHarness,
    collecting: Promise<PreparedJoinChannelConfirmation>
) {
    let prepared: PreparedJoinChannelConfirmation | undefined;
    let error: Error | undefined;
    try {
        prepared = await collecting;
    } catch (caught) {
        error = caught instanceof Error ? caught : new Error(String(caught));
    }
    const requests: number[] = [];
    for (const index of MEMBER_INDICES) {
        const member = h.control(h.getPeer(index)).stub;
        requests.push(await member.getJoinSignatureRequestCount().request());
        await member.restoreJoinSignatureRequests().request();
    }
    return { prepared, error, requests };
}
