import { LightClientSubscriptions } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { sleep } from "@/utils";
import { HeldPushes } from "@test/fixtures/lightClient/HeldPushes";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { restoreClock, stageBlockTime } from "@test/fixtures/StagedClock";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { toBeHex } from "ethers";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const OTHER_CONTRACT = "0xe7f1725e7734ce288f8367e1bb143e90bb3f0512";
const TOPIC = toBeHex(1, 32);
const RETRY_DELAY_MS = 20;
/** Long enough that a subscription opened again after a block time would have been. */
const PAST_RETRY_MS = 5 * RETRY_DELAY_MS;

describe("LightClientSubscriptions pause", function () {
    let node: ScriptedLightClientNode;
    let provider: RpcNodeProvider;
    let subscriptions: LightClientSubscriptions;
    let listener: HeldPushes;

    beforeEach(async function () {
        await stageBlockTime(RETRY_DELAY_MS);
        node = await ScriptedLightClientNode.start();
        const { logger } = recordingLogger("error");
        provider = new RpcNodeProvider(node.url, logger);
        await provider.firstAttempt;
        listener = new HeldPushes();
        subscriptions = new LightClientSubscriptions(
            [provider],
            logger,
            listener
        );
        subscriptions.followContract(CONTRACT);
        subscriptions.start();
        await waitFor(() => node.subscribes.length === 1);
    });

    afterEach(async function () {
        await restoreClock();
        subscriptions.close();
        provider.destroy();
        await node.close();
    });

    /** The subscriptions `asked` was told to end, in order. */
    function unsubscribedIds(asked = node): unknown[] {
        return asked.requests
            .filter(({ method }) => method === LIGHT_CLIENT_METHODS.unsubscribe)
            .map(({ params }) => params[0]);
    }

    it("ends each held subscription once and hands over nothing pushed after, then opens it again without a wait", async function () {
        node.subscribes[0].reply("held");
        node.notify("held", "first");
        await waitFor(() => listener.handed.length === 1);

        subscriptions.pause();
        subscriptions.pause();
        await waitFor(() => unsubscribedIds().length > 0);
        node.notify("held", "second");
        listener.answer(0, true);
        await sleep(PAST_RETRY_MS);

        expect(unsubscribedIds()).to.deep.equal(["held"]);
        expect(node.subscribes).to.have.length(1);
        expect(listener.handed).to.deep.equal(["first"]);

        // a wait for a block time would not end within this test
        await stageBlockTime(60_000);
        subscriptions.reopenAll();
        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("opened again");
        node.notify("opened again", "third");
        await waitFor(() => listener.handed.length === 2);
        expect(listener.handed).to.deep.equal(["first", "third"]);
        expect(listener.resubscriptions).to.equal(0);
    });

    it("opens nothing for a push refused before the pause", async function () {
        // the pause begins well before the refused subscription would be opened again
        const retryMs = 500;
        await stageBlockTime(retryMs);
        node.subscribes[0].reply("refused");
        node.notify("refused", "first");
        await waitFor(() => listener.handed.length === 1);
        listener.answer(0, false);
        await waitFor(() => listener.resubscriptions === 1);

        subscriptions.pause();
        await sleep(2 * retryMs);

        expect(node.subscribes).to.have.length(1);
        expect(unsubscribedIds()).to.deep.equal(["refused"]);
    });

    it("subscribes a contract followed during the pause only once it ends", async function () {
        node.subscribes[0].reply("held");
        node.notify("held", "first");
        await waitFor(() => listener.handed.length === 1);
        subscriptions.pause();

        subscriptions.follow(OTHER_CONTRACT, TOPIC);
        await sleep(PAST_RETRY_MS);
        expect(node.subscribes).to.have.length(1);

        subscriptions.reopenAll();
        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("opened again");
        await waitFor(() => node.subscribes.length === 3);
        expect(
            node.subscribes.slice(1).map(({ address }) => address)
        ).to.deep.equal([CONTRACT, OTHER_CONTRACT]);
    });

    it("ends a subscription whose subscribe is answered during the pause, and hands over nothing of it", async function () {
        node.notify("late", "before the answer");
        subscriptions.pause();
        node.subscribes[0].reply("late");
        node.notify("late", "after the answer");
        await waitFor(() => unsubscribedIds().length === 1);
        await sleep(PAST_RETRY_MS);

        expect(unsubscribedIds()).to.deep.equal(["late"]);
        expect(node.subscribes).to.have.length(1);
        expect(listener.handed).to.deep.equal([]);
    });

    it("opens a subscription again when its subscribe is answered only after the pause has ended", async function () {
        subscriptions.pause();
        subscriptions.reopenAll();
        node.subscribes[0].reply("asked before the pause");

        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("asked after the pause");
        node.notify("asked before the pause", "stale");
        node.notify("asked after the pause", "first");
        await waitFor(() => listener.handed.length === 1);
        await sleep(PAST_RETRY_MS);

        expect(listener.handed).to.deep.equal(["first"]);
        expect(unsubscribedIds()).to.deep.equal(["asked before the pause"]);
        expect(node.subscribes).to.have.length(2);
    });

    it("has the node watch the keys watched before the pause again on the subscription opened after it", async function () {
        listener.isWatchServed = true;
        const key = toBeHex(7, 32);
        const { number, hash, header } = peer3CallProof;
        const block = {
            number,
            hash,
            ethereumBlockHash: hash,
            stateRoot: header.stateRoot
        };
        node.answerRequests(LIGHT_CLIENT_METHODS.watch, {
            result: { at: hash, watched: [key], proof: [] }
        });
        node.subscribes[0].reply("held");
        node.notify("held", "first");
        await waitFor(() => listener.handed.length === 1);
        listener.answer(0, true);
        await waitFor(() => subscriptions.watchesOn(provider));
        await subscriptions.watchKeys(provider, [key], block);

        subscriptions.pause();
        expect(subscriptions.watchesOn(provider)).to.equal(false);
        subscriptions.reopenAll();
        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("opened again");
        node.notify("opened again", "second");
        await waitFor(() => listener.handed.length === 2);
        listener.answer(1, true);
        await waitFor(
            () => node.requestCount(LIGHT_CLIENT_METHODS.watch) === 2
        );

        expect(node.requests.at(-1)).to.deep.equal({
            method: LIGHT_CLIENT_METHODS.watch,
            params: ["opened again", [key], null]
        });
    });

    it("ends the subscription on each of two endpoints, and opens one on each again after it", async function () {
        const other = await ScriptedLightClientNode.start();
        const { logger } = recordingLogger("error");
        const otherProvider = new RpcNodeProvider(other.url, logger);
        const onBoth = new LightClientSubscriptions(
            [provider, otherProvider],
            logger,
            new HeldPushes()
        );
        try {
            await otherProvider.firstAttempt;
            onBoth.followContract(OTHER_CONTRACT);
            onBoth.start();
            // the first endpoint has the subscribe of the hook too
            await waitFor(
                () =>
                    node.subscribes.length === 2 &&
                    other.subscribes.length === 1
            );
            node.subscribes[1].reply("on the first");
            other.subscribes[0].reply("on the second");
            await provider.send("eth_blockNumber", []);
            await otherProvider.send("eth_blockNumber", []);

            onBoth.pause();
            await waitFor(
                () =>
                    unsubscribedIds(node).length > 0 &&
                    unsubscribedIds(other).length > 0
            );
            await sleep(PAST_RETRY_MS);
            expect(unsubscribedIds(node)).to.deep.equal(["on the first"]);
            expect(unsubscribedIds(other)).to.deep.equal(["on the second"]);
            expect(node.subscribes).to.have.length(2);
            expect(other.subscribes).to.have.length(1);

            onBoth.reopenAll();
            await waitFor(
                () => node.subscribes.length > 2 && other.subscribes.length > 1
            );
            await sleep(PAST_RETRY_MS);
            expect(node.subscribes).to.have.length(3);
            expect(other.subscribes).to.have.length(2);
        } finally {
            onBoth.close();
            otherProvider.destroy();
            await other.close();
        }
    });

    it("subscribes on a connection that reopened during the pause only once it ends", async function () {
        node.subscribes[0].reply("held");
        node.notify("held", "first");
        await waitFor(() => listener.handed.length === 1);
        subscriptions.pause();
        await waitFor(() => unsubscribedIds().length === 1);

        // told of the socket open now, then of each one after it
        let sockets = 0;
        const unwatch = provider.watchSockets(() => sockets++);
        node.dropSockets();
        await waitFor(() => sockets === 2);
        unwatch();
        await sleep(PAST_RETRY_MS);
        expect(node.subscribes).to.have.length(1);

        subscriptions.reopenAll();
        await waitFor(() => node.subscribes.length > 1);
        await sleep(PAST_RETRY_MS);
        expect(node.subscribes).to.have.length(2);
    });
});
