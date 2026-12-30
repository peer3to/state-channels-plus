import { LightClientSubscriptions } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import {
    LIGHT_CLIENT_METHODS,
    MAX_WATCHED_KEYS_PER_CALL
} from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { HeldPushes } from "@test/fixtures/lightClient/HeldPushes";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { toBeHex, ZeroAddress } from "ethers";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const WHOLE_CONTRACT = "0xe7f1725e7734ce288f8367e1bb143e90bb3f0512";
const OTHER_CONTRACT = "0x9fe46736679d2d9a65f0992f2272de9f3c7fa6e0";
const TOPIC = toBeHex(1, 32);

describe("LightClientSubscriptions of a contract followed for itself", function () {
    let node: ScriptedLightClientNode;
    let provider: RpcNodeProvider;
    let subscriptions: LightClientSubscriptions;
    let listener: HeldPushes;
    let logged: ReturnType<typeof recordingLogger>["entries"];

    beforeEach(async function () {
        node = await ScriptedLightClientNode.start();
        const { logger, entries } = recordingLogger("warn");
        logged = entries;
        provider = new RpcNodeProvider(node.url, logger);
        await provider.firstAttempt;
        listener = new HeldPushes();
        listener.isWatchServed = true;
        subscriptions = new LightClientSubscriptions(
            [provider],
            logger,
            listener
        );
        subscriptions.serve(provider);
    });

    afterEach(async function () {
        subscriptions.close();
        provider.destroy();
        await node.close();
    });

    /** What each subscribe the node got asks for, in order. */
    function subscribed() {
        return node.subscribes.map(({ address, topics, wholeContracts }) => ({
            address,
            topics,
            wholeContracts
        }));
    }

    function unsubscribedIds(): unknown[] {
        return node.requests
            .filter(({ method }) => method === LIGHT_CLIENT_METHODS.unsubscribe)
            .map(({ params }) => params[0]);
    }

    it("asks for the whole storage of the contracts named with it, and asks again when they change", async function () {
        subscriptions.followContract(CONTRACT, [], []);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("without");

        subscriptions.followContract(CONTRACT, [WHOLE_CONTRACT], []);
        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("with");
        // the same again changes nothing
        subscriptions.followContract(CONTRACT, [WHOLE_CONTRACT], []);
        await provider.send("eth_blockNumber", []);

        expect(subscribed()).to.deep.equal([
            { address: CONTRACT, topics: [], wholeContracts: [] },
            {
                address: CONTRACT,
                topics: [],
                wholeContracts: [WHOLE_CONTRACT]
            }
        ]);
        expect(unsubscribedIds()).to.deep.equal(["without"]);
    });

    it("ends the subscription of the contract followed before it, and keeps that contract when a topic of it is followed", async function () {
        subscriptions.followContract(ZeroAddress, [], []);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("no contract");

        subscriptions.follow(CONTRACT, TOPIC);
        subscriptions.followContract(CONTRACT, [WHOLE_CONTRACT], []);
        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("followed");
        await waitFor(() => unsubscribedIds().length === 1);
        subscriptions.followContract(ZeroAddress, [], []);
        await waitFor(() => node.subscribes.length === 3);
        node.subscribes[2].reply("topic only");
        await waitFor(() => node.subscribes.length === 4);

        expect(unsubscribedIds()[0]).to.equal("no contract");
        // only the contract followed for itself asks for whole storage
        expect(subscribed().slice(1)).to.have.deep.members([
            {
                address: CONTRACT,
                topics: [TOPIC],
                wholeContracts: [WHOLE_CONTRACT]
            },
            { address: CONTRACT, topics: [TOPIC], wholeContracts: [] },
            { address: ZeroAddress, topics: [], wholeContracts: [] }
        ]);
    });

    it("opens its subscription with the keys the contract is followed with, and watches those past one call's keys after the first message", async function () {
        const keys = Array.from(
            { length: 2 * MAX_WATCHED_KEYS_PER_CALL + 1 },
            (_, key) => toBeHex(key, 32)
        );
        subscriptions.follow(OTHER_CONTRACT, TOPIC);
        subscriptions.followContract(CONTRACT, [], keys);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("other");
        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("followed");
        const watches = () =>
            node.requests.filter(
                ({ method }) => method === LIGHT_CLIENT_METHODS.watch
            );
        node.notify("followed", "first");
        await waitFor(() => listener.handed.length === 1);
        // none is watched before the first message was taken
        expect(watches()).to.deep.equal([]);
        listener.answer(0, true);
        await waitFor(() => watches().length === 2);
        await provider.send("eth_blockNumber", []);

        expect(
            node.subscribes.map(({ address, keys }) => ({ address, keys }))
        ).to.deep.equal([
            { address: OTHER_CONTRACT, keys: [] },
            {
                address: CONTRACT,
                keys: keys.slice(0, MAX_WATCHED_KEYS_PER_CALL)
            }
        ]);
        expect(watches().map(({ params }) => params)).to.deep.equal([
            [
                "followed",
                keys.slice(
                    MAX_WATCHED_KEYS_PER_CALL,
                    2 * MAX_WATCHED_KEYS_PER_CALL
                ),
                null
            ],
            ["followed", keys.slice(2 * MAX_WATCHED_KEYS_PER_CALL), null]
        ]);
    });

    it("warns when the node does not watch the keys past one call's keys, and has the next read of one watch it again", async function () {
        const keys = Array.from(
            { length: MAX_WATCHED_KEYS_PER_CALL + 1 },
            (_, key) => toBeHex(key, 32)
        );
        node.answerRequests(LIGHT_CLIENT_METHODS.watch, {
            error: { code: -32000, message: "no watch" }
        });
        subscriptions.followContract(CONTRACT, [], keys);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("followed");
        node.notify("followed", "first");
        await waitFor(() => listener.handed.length === 1);
        listener.answer(0, true);

        const warnings = () =>
            logged()
                .filter(({ level }) => level === "warn")
                .map(({ message }) => message);
        await waitFor(() => warnings().length > 0);
        expect(warnings()).to.deep.equal([
            "Light client could not watch the held keys on a new subscription; reads watch them again"
        ]);
        // watched at its first read, as a key that is read again
        const { number, hash, header } = peer3CallProof;
        const block = {
            number,
            hash,
            ethereumBlockHash: hash,
            stateRoot: header.stateRoot
        };
        const missing = keys.slice(-1);
        expect(subscriptions.repeatedKeys(missing, block)).to.deep.equal(
            missing
        );
    });

    it("asks again when the contract is followed with other keys", async function () {
        const [first, second] = [toBeHex(1, 32), toBeHex(2, 32)];
        subscriptions.followContract(CONTRACT, [], [first]);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("first");

        subscriptions.followContract(CONTRACT, [], [first, second]);
        await waitFor(() => node.subscribes.length === 2);

        expect(node.subscribes.map(({ keys }) => keys)).to.deep.equal([
            [first],
            [first, second]
        ]);
        expect(unsubscribedIds()).to.deep.equal(["first"]);
    });
});
