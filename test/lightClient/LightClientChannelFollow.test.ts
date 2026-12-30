// @distributed-requires: lightClient
import { contractStorageKey } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys";
import type { ChecksumAddress } from "@/types/types";
import { channelKey } from "@/utils/channelKey";
import { getFixedManagerSlots } from "@/utils/stateChannelManager";
import { assertEventWaitsForItsBlock } from "@test/fixtures/lightClient/ChannelEventReadStaging";
import {
    assertLightClientSlotNode,
    firstSubscribedKeys,
    followRequests,
    nextFollowRequests,
    stateMachineOnChain
} from "@test/fixtures/lightClient/LightClientFollowWire";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";
import { hexlify, randomBytes } from "ethers";

/** The participant whose endpoint requests the tests record. */
const PEER = 1;

/**
 * A participant with the light client on, over a peer3 slot node that serves
 * the light client endpoints: a proxy in front of the node records the
 * subscriptions the participant asks for as it starts reading the chain and
 * selects, clears, switches and disposes its channel listener. The
 * participant keeps one subscription of its state channel manager and
 * subscribes it again whenever the followed topics change.
 */
describe("Light client channel follow on a peer3 node", function () {
    before(function () {
        assertLightClientSlotNode();
    });

    it("subscribes its state channel manager with no topic, and with it the whole state machine contract its audits run and the manager's fixed slots, when it starts reading the chain", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0, { rpcNodeProxiesByPeer: { [PEER]: 1 } });
        const [proxy] = h.getRpcNodeProxies(PEER);
        const peer = h.getPeer(PEER);
        const { query } = h.control(peer);
        const manager = (
            await query.getStateChannelManagerAddress().request()
        ).toLowerCase();
        const wholeContracts = [await stateMachineOnChain(h.channelManager)];

        expect(await nextFollowRequests(proxy, 0, 1)).to.deep.equal([
            { call: "subscribe", address: manager, topics: [], wholeContracts }
        ]);
        expect(firstSubscribedKeys(proxy)).to.include.members(
            getFixedManagerSlots(h.channelManager.interface).map((slot) =>
                contractStorageKey(manager as ChecksumAddress, slot)
            )
        );
    });

    it("subscribes the channel contract with the channel's id as topic when it selects the channel", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0, { rpcNodeProxiesByPeer: { [PEER]: 1 } });
        const [proxy] = h.getRpcNodeProxies(PEER);
        const peer = h.getPeer(PEER);
        const { query, validation } = h.control(peer);
        const channelId = await query.getChannelId().request();
        const manager = (
            await query.getStateChannelManagerAddress().request()
        ).toLowerCase();
        const wholeContracts = [await stateMachineOnChain(h.channelManager)];
        await validation.clearChannelListener().request();
        await nextFollowRequests(proxy, 0, 5);
        const from = followRequests(proxy).length;

        await validation.restoreChannelListener().request();

        expect(await nextFollowRequests(proxy, from, 2)).to.deep.equal([
            { call: "unsubscribe" },
            {
                call: "subscribe",
                address: manager,
                topics: [channelKey(channelId)],
                wholeContracts
            }
        ]);
    });

    it("ends the channel's subscription when the selection is cleared", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0, { rpcNodeProxiesByPeer: { [PEER]: 1 } });
        const [proxy] = h.getRpcNodeProxies(PEER);
        const peer = h.getPeer(PEER);
        const { query, validation } = h.control(peer);
        const manager = (
            await query.getStateChannelManagerAddress().request()
        ).toLowerCase();
        const wholeContracts = [await stateMachineOnChain(h.channelManager)];
        // premise: the selected channel is subscribed
        await nextFollowRequests(proxy, 0, 3);
        const from = followRequests(proxy).length;

        await validation.clearChannelListener().request();

        expect(await nextFollowRequests(proxy, from, 2)).to.deep.equal([
            { call: "unsubscribe" },
            { call: "subscribe", address: manager, topics: [], wholeContracts }
        ]);
    });

    it("ends the channel's subscription when the channel listener is disposed", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0, { rpcNodeProxiesByPeer: { [PEER]: 1 } });
        const [proxy] = h.getRpcNodeProxies(PEER);
        const peer = h.getPeer(PEER);
        const { query, validation } = h.control(peer);
        const manager = (
            await query.getStateChannelManagerAddress().request()
        ).toLowerCase();
        const wholeContracts = [await stateMachineOnChain(h.channelManager)];
        await nextFollowRequests(proxy, 0, 3);
        const from = followRequests(proxy).length;

        await validation.disposeChannelListener().request();

        expect(await nextFollowRequests(proxy, from, 2)).to.deep.equal([
            { call: "unsubscribe" },
            { call: "subscribe", address: manager, topics: [], wholeContracts }
        ]);
    });

    it("ends the channel's subscription before it subscribes another channel it selects", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0, { rpcNodeProxiesByPeer: { [PEER]: 1 } });
        const [proxy] = h.getRpcNodeProxies(PEER);
        const peer = h.getPeer(PEER);
        const { query, validation } = h.control(peer);
        const manager = (
            await query.getStateChannelManagerAddress().request()
        ).toLowerCase();
        const wholeContracts = [await stateMachineOnChain(h.channelManager)];
        const other = hexlify(randomBytes(32));
        await nextFollowRequests(proxy, 0, 3);
        const from = followRequests(proxy).length;

        await validation.selectChannelListener(other).request();

        expect(await nextFollowRequests(proxy, from, 4)).to.deep.equal([
            { call: "unsubscribe" },
            { call: "subscribe", address: manager, topics: [], wholeContracts },
            { call: "unsubscribe" },
            {
                call: "subscribe",
                address: manager,
                topics: [channelKey(other)],
                wholeContracts
            }
        ]);
    });

    it("handles a channel event only once its block was pushed, and a read made meanwhile answers from that block, though no new head arrived", async function () {
        await assertEventWaitsForItsBlock(TestSession.getHarness(), PEER);
    });

    it("handles a channel event a reopened socket delivered only once its block was pushed, and a read made meanwhile answers from that block, though no new head arrived", async function () {
        await assertEventWaitsForItsBlock(TestSession.getHarness(), PEER, {
            isReconnected: true
        });
    });
});
