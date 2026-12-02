import { LightClientSubscriptions } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { HeldPushes } from "@test/fixtures/lightClient/HeldPushes";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { toBeHex } from "ethers";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const TOPIC = toBeHex(1, 32);
const SUBSCRIPTION = "followed";
const RETRY_DELAY_MS = 20;

describe("LightClientSubscriptions hand-over", function () {
    let node: ScriptedLightClientNode;
    let provider: RpcNodeProvider;
    let subscriptions: LightClientSubscriptions;
    let listener: HeldPushes;

    beforeEach(async function () {
        node = await ScriptedLightClientNode.start();
        const { logger } = recordingLogger("error");
        provider = new RpcNodeProvider(node.url, logger);
        await provider.firstAttempt;
        listener = new HeldPushes();
        subscriptions = new LightClientSubscriptions(
            [provider],
            logger,
            RETRY_DELAY_MS,
            listener
        );
        subscriptions.follow(CONTRACT, TOPIC);
        subscriptions.start();
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply(SUBSCRIPTION);
    });

    afterEach(async function () {
        subscriptions.close();
        provider.destroy();
        await node.close();
    });

    it("hands the next push over only after the listener answered the one before it", async function () {
        node.notify(SUBSCRIPTION, "first");
        node.notify(SUBSCRIPTION, "second");
        await waitFor(() => listener.handed.length === 1);
        // a request's answer shows both notifications were handled
        await provider.send("eth_blockNumber", []);
        expect(listener.handed).to.deep.equal(["first"]);

        listener.answer(0, true);
        await waitFor(() => listener.handed.length === 2);
        expect(listener.handed).to.deep.equal(["first", "second"]);
        expect(listener.resubscriptions).to.equal(0);
    });

    it("opens the subscription again when the answer to a push refuses it, and hands over nothing it pushed after", async function () {
        node.notify(SUBSCRIPTION, "first");
        node.notify(SUBSCRIPTION, "second");
        await waitFor(() => listener.handed.length === 1);

        listener.answer(0, false);
        await waitFor(() => node.subscribes.length === 2);

        expect(listener.resubscriptions).to.equal(1);
        expect(listener.handed).to.deep.equal(["first"]);
    });
});
