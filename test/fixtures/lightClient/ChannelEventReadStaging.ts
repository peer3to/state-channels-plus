// @spec-test-coverage-ignore: staging of a chain read after a channel event; executable evidence belongs to its calling test declarations
import { withoutNewHeads } from "./LightClientProxyRecords";
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import StateSnapshot from "@/models/StateSnapshot";
import { Codec, sleep, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/** Long enough for a peer to handle an event it received. */
const UNHANDLED_EVENT_WAIT_MS = 1_000;

/**
 * Peer `reader` reads the channel's snapshot at a block its endpoint pushed.
 * From then on neither new heads nor pushed blocks reach it, and peer 0 posts
 * a newer snapshot, so only the event's log shows `reader` the newer block:
 * it does not handle the event, and its read does not end, until the block is
 * pushed, and the read answers the posted snapshot. With
 * `isReconnected` its endpoint's socket was dropped and reopened before.
 */
export async function assertEventWaitsForItsBlock(
    h: MathPeerTestHarness,
    reader: number,
    { isReconnected = false }: { isReconnected?: boolean } = {}
): Promise<void> {
    await h.lifecycle.start(2, 2, { rpcNodeProxiesByPeer: { [reader]: 1 } });
    const [proxy] = h.getRpcNodeProxies(reader);
    const { query, lightClient } = h.control(h.getPeer(reader));
    const acceptedBlocks = async () =>
        (await lightClient.getCounts().request())!.pushedState.acceptedBlocks;
    const onChainSnapshot = async () =>
        Codec.encode(
            StateSnapshot.from(
                await h.channelManager.getStateSnapshot(h.channelId)
            ).toStruct(),
            Type.StateSnapshot
        );
    const readSnapshot = async () =>
        (await query.getChainStateSnapshotStruct().request()).encodedSnapshot;
    if (isReconnected) {
        const acceptedBefore = await acceptedBlocks();
        proxy.cut();
        proxy.restore();
        // the light client holds no block of the reopened socket before this
        await waitFor(async () => (await acceptedBlocks()) > acceptedBefore);
    }
    expect(
        await acceptedBlocks(),
        "premise - the light client holds a pushed block"
    ).to.be.greaterThan(0);
    const before = await onChainSnapshot();
    expect(await readSnapshot(), "premise - the read works").to.equal(before);
    proxy.changeNotifications("eth_subscription", withoutNewHeads);
    const pushes = proxy.holdNotifications(LIGHT_CLIENT_METHODS.notification);

    await h
        .control(h.getPeer(0))
        .transition.postStateSnapshot(h.activeForkId!)
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    const posted = await onChainSnapshot();
    expect(posted, "premise - the snapshot moved").to.not.equal(before);
    const [log] = await h.channelManager.queryFilter(
        h.channelManager.filters.StateSnapshotUpdated(h.channelId),
        -1
    );
    await waitFor(() =>
        proxy.sentNotifications.some(({ params }) =>
            JSON.stringify(params).includes(log.transactionHash)
        )
    );
    const ended: string[] = [];
    const handled = h.event
        .waitForSnapshotLogHandled([reader])
        .then(() => ended.push("event"));
    const read = readSnapshot().then((snapshot) => {
        ended.push("read");
        return snapshot;
    });
    await sleep(UNHANDLED_EVENT_WAIT_MS);
    expect(ended).to.deep.equal([]);
    pushes.release();

    expect(await read).to.equal(posted);
    await handled;
}
