import { LightClientSubscriptions } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { DeliveredPushes } from "@test/fixtures/lightClient/DeliveredPushes";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { restoreClock, stageBlockTime } from "@test/fixtures/StagedClock";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { toBeHex } from "ethers";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const OTHER_CONTRACT = "0xe7f1725e7734ce288f8367e1bb143e90bb3f0512";
const TOPIC = toBeHex(1, 32);
/** The message a node pushes after the subscribe's answer, to tell when the answer was handled. */
const LIVE = "live";
/** Notifications the subscriptions keep for one unknown id, and how many unknown ids. */
const MAX_EARLY_NOTIFICATIONS = 64;
const MAX_EARLY_SUBSCRIPTIONS = 4;
const RETRY_DELAY_MS = 20;

describe("LightClientSubscriptions early pushes", function () {
    let node: ScriptedLightClientNode;
    let provider: RpcNodeProvider;
    let subscriptions: LightClientSubscriptions;
    let delivered: DeliveredPushes;

    beforeEach(async function () {
        await stageBlockTime(RETRY_DELAY_MS);
        node = await ScriptedLightClientNode.start();
        const { logger } = recordingLogger("error");
        provider = new RpcNodeProvider(node.url, logger);
        await provider.firstAttempt;
        delivered = new DeliveredPushes();
        subscriptions = new LightClientSubscriptions(
            [provider],
            logger,
            delivered
        );
    });

    afterEach(async function () {
        await restoreClock();
        subscriptions.close();
        provider.destroy();
        await node.close();
    });

    /** Waits until the subscribe's answer for `subscriptionId` was handled: a push to it is then delivered. */
    async function answerHandled(subscriptionId: string): Promise<void> {
        await waitFor(
            () => {
                node.notify(subscriptionId, LIVE);
                return delivered.messagesOf(CONTRACT).includes(LIVE);
            },
            undefined,
            10
        );
    }

    /** What the subscription of `contract` was handed before the subscribe's answer was handled. */
    function replayed(contract: string): unknown[] {
        return delivered.messagesOf(contract).filter((m) => m !== LIVE);
    }

    it("keeps no notification that arrives while no subscribe waits for its id", async function () {
        node.notify("unwanted", "early");
        // the answer to a request that follows shows the notification was handled
        await provider.send("eth_blockNumber", []);
        subscriptions.follow(CONTRACT, TOPIC);
        subscriptions.serve(provider);
        await waitFor(() => node.subscribes.length === 1);

        node.subscribes[0].reply("unwanted");
        await answerHandled("unwanted");

        expect(replayed(CONTRACT)).to.deep.equal([]);
    });

    it("replays the notifications that arrive before the subscribe's answer, in order", async function () {
        subscriptions.follow(CONTRACT, TOPIC);
        subscriptions.serve(provider);
        await waitFor(() => node.subscribes.length === 1);
        node.notify("first", "a");
        node.notify("first", "b");

        node.subscribes[0].reply("first");
        await answerHandled("first");

        expect(replayed(CONTRACT)).to.deep.equal(["a", "b"]);
    });

    it("refuses the notifications of the fifth unknown id that arrives before the subscribe's answer", async function () {
        subscriptions.follow(CONTRACT, TOPIC);
        subscriptions.serve(provider);
        await waitFor(() => node.subscribes.length === 1);
        for (let id = 1; id <= MAX_EARLY_SUBSCRIPTIONS + 1; id++)
            node.notify(`unknown ${id}`, `from ${id}`);

        node.subscribes[0].reply(`unknown ${MAX_EARLY_SUBSCRIPTIONS + 1}`);
        await answerHandled(`unknown ${MAX_EARLY_SUBSCRIPTIONS + 1}`);

        expect(replayed(CONTRACT)).to.deep.equal([]);
    });

    it("replays the first 64 of 65 notifications that arrive for one id before the subscribe's answer", async function () {
        subscriptions.follow(CONTRACT, TOPIC);
        subscriptions.serve(provider);
        await waitFor(() => node.subscribes.length === 1);
        for (let order = 0; order <= MAX_EARLY_NOTIFICATIONS; order++)
            node.notify("busy", order);

        node.subscribes[0].reply("busy");
        await answerHandled("busy");

        const orders = replayed(CONTRACT);
        expect(orders).to.have.length(MAX_EARLY_NOTIFICATIONS);
        expect(orders[0]).to.equal(0);
        expect(orders[MAX_EARLY_NOTIFICATIONS - 1]).to.equal(
            MAX_EARLY_NOTIFICATIONS - 1
        );
    });

    it("replays nothing of a refused subscribe when it is made again", async function () {
        subscriptions.follow(CONTRACT, TOPIC);
        subscriptions.serve(provider);
        await waitFor(() => node.subscribes.length === 1);
        node.notify("stale", "from the refused subscribe");
        // the answer to a request that follows shows the notification was handled
        await provider.send("eth_blockNumber", []);
        node.subscribes[0].fail("refused");
        await waitFor(() => node.subscribes.length === 2);

        node.subscribes[1].reply("stale");
        await answerHandled("stale");

        expect(replayed(CONTRACT)).to.deep.equal([]);
    });

    it("replays nothing of an id the earlier subscribe's answer did not name", async function () {
        subscriptions.follow(CONTRACT, TOPIC);
        subscriptions.serve(provider);
        await waitFor(() => node.subscribes.length === 1);
        node.notify("named", "for the first subscription");
        node.notify("leftover", "for no subscription");
        node.subscribes[0].reply("named");
        await answerHandled("named");
        expect(replayed(CONTRACT)).to.deep.equal([
            "for the first subscription"
        ]);

        subscriptions.follow(OTHER_CONTRACT, TOPIC);
        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("leftover");
        await waitFor(
            () => {
                node.notify("leftover", LIVE);
                return delivered.messagesOf(OTHER_CONTRACT).includes(LIVE);
            },
            undefined,
            10
        );

        expect(
            delivered.messagesOf(OTHER_CONTRACT).filter((m) => m !== LIVE)
        ).to.deep.equal([]);
    });
});
