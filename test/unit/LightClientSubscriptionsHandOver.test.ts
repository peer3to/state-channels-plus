import { LightClientSubscriptions } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import type { LogEntry } from "@/utils/logging/Logger";
import { HeldPushes } from "@test/fixtures/lightClient/HeldPushes";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { restoreClock, stageBlockTime } from "@test/fixtures/StagedClock";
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
    let entries: () => LogEntry[];

    beforeEach(async function () {
        await stageBlockTime(RETRY_DELAY_MS);
        node = await ScriptedLightClientNode.start();
        const recorded = recordingLogger("error");
        const { logger } = recorded;
        entries = recorded.entries;
        provider = new RpcNodeProvider(node.url, logger);
        await provider.firstAttempt;
        listener = new HeldPushes();
        subscriptions = new LightClientSubscriptions(
            [provider],
            logger,
            listener
        );
        subscriptions.follow(CONTRACT, TOPIC);
        subscriptions.start();
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply(SUBSCRIPTION);
    });

    afterEach(async function () {
        await restoreClock();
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

    it("hands over the pushes that arrived before a node's error notification, then opens the subscription again", async function () {
        node.notify(SUBSCRIPTION, "first");
        node.notify(SUBSCRIPTION, "second");
        node.notifyError(SUBSCRIPTION, "fell behind");
        await waitFor(() => listener.handed.length === 1);
        // a request's answer shows all three notifications were handled
        await provider.send("eth_blockNumber", []);
        expect(node.subscribes.length).to.equal(1);

        listener.answer(0, true);
        await waitFor(() => listener.handed.length === 2);
        await provider.send("eth_blockNumber", []);
        expect(node.subscribes.length).to.equal(1);
        expect(listener.resubscriptions).to.equal(0);

        listener.answer(1, true);
        await waitFor(() => node.subscribes.length === 2);
        expect(listener.handed).to.deep.equal(["first", "second"]);
        expect(listener.resubscriptions).to.equal(1);
    });

    it("hands over nothing more of a subscription that was unfollowed while a push was held", async function () {
        node.notify(SUBSCRIPTION, "first");
        node.notify(SUBSCRIPTION, "second");
        await waitFor(() => listener.handed.length === 1);

        subscriptions.unfollow(CONTRACT, TOPIC);
        await waitFor(
            () => node.requestCount(LIGHT_CLIENT_METHODS.unsubscribe) === 1
        );
        listener.answer(0, true);
        // a request's answer shows the second push was handled too
        await provider.send("eth_blockNumber", []);

        expect(listener.handed).to.deep.equal(["first"]);
        expect(listener.resubscriptions).to.equal(0);
    });

    it("logs one error and opens the subscription again when the listener fails a push", async function () {
        node.notify(SUBSCRIPTION, "first");
        await waitFor(() => listener.handed.length === 1);

        listener.fail(0, new Error("the root's request failed"));
        await waitFor(() => node.subscribes.length === 2);

        const logged = entries().filter(
            ({ level, message }) =>
                level === "error" &&
                message === "Light client could not take a pushed message"
        );
        expect(logged.length).to.equal(1);
        expect(listener.resubscriptions).to.equal(1);
    });
});
