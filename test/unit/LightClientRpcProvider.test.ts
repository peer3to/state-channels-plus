import { ChainReadFailedError } from "@/evm/p2pRuntime/rpcNodes/ChainReadFailedError";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { CapturedFatals } from "@test/fixtures/CapturedFatals";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { restoreClock, stageBlockTime } from "@test/fixtures/StagedClock";
import { rejectionOf } from "@test/utils/rejectionOf";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { isError, MaxUint256, toBeHex, toQuantity } from "ethers";
import { setImmediate } from "node:timers/promises";

const CONTRACT = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const STORAGE_READ = [CONTRACT, "0x0", "latest"];
const NODE_ANSWER = "0x1";
/** The block time of a read that waits for a block no node reaches. */
const HEAD_WAIT_BLOCK_MS = 1_000;
/** The block time between two passes over the nodes of a read none answers. */
const PASS_BLOCK_MS = 200;
/** The block time between two tries that leaves a dropped socket time to reopen. */
const REOPEN_BLOCK_MS = 2_000;
const RECORDED_BLOCK = toQuantity(peer3CallProof.number);
const ENDPOINTS_LISTED = {
    result: {
        methods: [
            LIGHT_CLIENT_METHODS.subscribe,
            LIGHT_CLIENT_METHODS.unsubscribe
        ]
    }
};
const NO_LC_ENDPOINTS_MESSAGE =
    "RPC node doesn't support LC endpoints; it answers the chain reads itself";

describe("LightClientRpcProvider over a scripted node", function () {
    let node: ScriptedLightClientNode;
    let nodeProvider: RpcNodeProvider;
    let provider: LightClientRpcProvider;
    let logged: ReturnType<typeof recordingLogger>["entries"];
    let fatals: CapturedFatals;

    beforeEach(async function () {
        fatals = CapturedFatals.start();
        node = await ScriptedLightClientNode.start();
        const { logger, entries } = recordingLogger("debug");
        logged = entries;
        nodeProvider = new RpcNodeProvider(node.url, logger);
        await nodeProvider.firstAttempt;
        provider = new LightClientRpcProvider(
            [nodeProvider],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { dedicatedThread: false }
        );
    });

    afterEach(async function () {
        provider.destroy();
        await node.close();
        await fatals.stop();
    });

    function loggedMessages(level: string): string[] {
        return logged()
            .filter((entry) => entry.level === level)
            .map((entry) => entry.message);
    }

    it("answers a read with the node's answer, counts it unsupported and says once that the node lists no light client endpoints", async function () {
        node.answerRequests("rpc_methods", {
            result: { methods: ["eth_call"] }
        });

        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );
        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );

        expect(provider.lightClientCounters).to.deep.equal({
            fromPushedState: 0,
            withFallbackRead: 0,
            leftToNodes: 0,
            unsupported: 2
        });
        expect(node.requestCount("eth_getStorageAt")).to.equal(2);
        expect(node.requestCount("rpc_methods")).to.equal(1);
        expect(loggedMessages("error")).to.deep.equal([]);
        expect(
            loggedMessages("info").filter((message) =>
                message.includes("LC endpoints")
            )
        ).to.deep.equal([NO_LC_ENDPOINTS_MESSAGE]);
    });

    it("knows the network of a connected node as soon as it is built, without a retry", async function () {
        const { logger } = recordingLogger("error");
        const built = new LightClientRpcProvider(
            [nodeProvider],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { dedicatedThread: false }
        );
        try {
            // the node knows its chain already: no timer is needed, a retry waits a second
            await setImmediate();

            // throws while no network is known
            expect(built._network.chainId).to.equal(1n);
        } finally {
            built.destroy();
        }
    });

    it("answers two reads from the light client when the socket reopens while the node fails the question of its methods, and ends nothing", async function () {
        await stageBlockTime(REOPEN_BLOCK_MS);
        node.answerRequests("rpc_methods", {
            error: { code: -32000, message: "busy" }
        });
        const reads = [0, 1].map(() => provider.send("eth_blockNumber", []));
        await waitFor(() => node.requestCount("rpc_methods") === 2);

        // the last try of the old question fails, the new one is answered
        node.dropSockets();
        await waitFor(() => !nodeProvider.isConnected);
        await waitFor(() => nodeProvider.isConnected);
        // premise: the old question's last try is still to come
        expect(node.requestCount("rpc_methods")).to.equal(2);
        node.serveRecordedBlock();
        node.answerNextRequest("rpc_methods", {
            error: { code: -32000, message: "busy" }
        });

        expect(await Promise.all(reads)).to.deep.equal([
            RECORDED_BLOCK,
            RECORDED_BLOCK
        ]);
        expect(node.requestCount("rpc_methods")).to.equal(4);
        expect(fatals.errors).to.deep.equal([]);
    });

    it("treats a node that lists only one of the light client endpoints as without them", async function () {
        node.answerRequests("rpc_methods", {
            result: { methods: [LIGHT_CLIENT_METHODS.subscribe] }
        });

        await provider.send("eth_getStorageAt", STORAGE_READ);

        expect(provider.lightClientCounters.unsupported).to.equal(1);
        expect(node.requestCount("eth_getStorageAt")).to.equal(1);
    });

    it("asks the node for every read when the node answers that it does not know rpc_methods", async function () {
        node.answerRequests("rpc_methods", {
            error: { code: -32601, message: "Method not found" }
        });

        await provider.send("eth_getStorageAt", STORAGE_READ);
        await provider.send("eth_getStorageAt", STORAGE_READ);

        expect(provider.lightClientCounters.unsupported).to.equal(2);
        expect(node.requestCount("rpc_methods")).to.equal(1);
        expect(loggedMessages("error")).to.deep.equal([]);
    });

    it("asks the node for every read when the node answers, as Hardhat does, that it does not support rpc_methods", async function () {
        node.answerRequests("rpc_methods", {
            error: {
                code: -32004,
                message: "Method rpc_methods is not supported"
            }
        });

        await provider.send("eth_getStorageAt", STORAGE_READ);
        await provider.send("eth_getStorageAt", STORAGE_READ);

        expect(provider.lightClientCounters.unsupported).to.equal(2);
        expect(node.requestCount("rpc_methods")).to.equal(1);
        expect(loggedMessages("error")).to.deep.equal([]);
    });

    it("fails the read and ends the runtime once when the node keeps answering the question of its methods with an error, and asks the node no read", async function () {
        node.answerRequests("rpc_methods", {
            error: { code: -32000, message: "busy" }
        });

        const failure = await rejectionOf(
            provider.send("eth_getStorageAt", STORAGE_READ)
        );
        const later = await rejectionOf(
            provider.send("eth_getStorageAt", STORAGE_READ)
        );

        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(later).to.equal(failure);
        await waitFor(() => fatals.errors.length > 0);
        expect(fatals.errors).to.deep.equal([failure]);
        expect(node.requestCount("eth_getStorageAt")).to.equal(0);
        expect(node.requestCount("rpc_methods")).to.equal(3);
    });

    it("asks the node for its methods again after an error, and answers the read from the light client once it lists the endpoints", async function () {
        node.serveRecordedBlock();
        node.answerNextRequest("rpc_methods", {
            error: { code: -32000, message: "busy" }
        });

        expect(await provider.send("eth_blockNumber", [])).to.equal(
            RECORDED_BLOCK
        );

        expect(node.requestCount("rpc_methods")).to.equal(2);
        expect(fatals.errors).to.deep.equal([]);
    });

    it("sends the node a read at the pending block, a call with a gas price and a request that is no read, without asking which methods it serves or counting them", async function () {
        await provider.send("eth_getBalance", [CONTRACT, "pending"]);
        await provider.send("eth_getTransactionCount", [CONTRACT, "pending"]);

        expect(
            node.requestCount("eth_getBalance"),
            "balance reads after the pending reads"
        ).to.equal(1);
        expect(
            node.requestCount("eth_getTransactionCount"),
            "nonce reads after the pending reads"
        ).to.equal(1);
        expect(
            node.requestCount("rpc_methods"),
            "methods asked after the pending reads"
        ).to.equal(0);
        expect(
            provider.lightClientCounters,
            "counts after the pending reads"
        ).to.deep.equal({
            fromPushedState: 0,
            withFallbackRead: 0,
            leftToNodes: 0,
            unsupported: 0
        });

        await provider.send("eth_call", [
            { to: CONTRACT, data: "0x", gasPrice: "0x1" },
            "latest"
        ]);

        expect(
            node.requestCount("eth_call"),
            "calls after the call with a gas price"
        ).to.equal(1);
        expect(
            node.requestCount("rpc_methods"),
            "methods asked after the call with a gas price"
        ).to.equal(0);
        expect(
            provider.lightClientCounters.leftToNodes,
            "left to the nodes after the call with a gas price"
        ).to.equal(0);

        await provider.send("eth_gasPrice", []);

        expect(
            node.requestCount("eth_gasPrice"),
            "gas price requests after the request that is no read"
        ).to.equal(1);
        expect(
            node.requestCount("rpc_methods"),
            "methods asked after the request that is no read"
        ).to.equal(0);
    });

    it("opens no subscription when a channel is followed on a node that lists no light client endpoints", async function () {
        provider.followChannel(CONTRACT, toBeHex(0xa1, 32));
        provider.followContract(CONTRACT);
        await waitFor(() => node.requestCount("rpc_methods") === 1);
        await provider.send("eth_blockNumber", []);

        expect(node.subscribes).to.deep.equal([]);
        expect(loggedMessages("error")).to.deep.equal([]);
    });

    it("subscribes the node to the lowercase contract and the channel's indexed topic when a channel is followed", async function () {
        node.answerRequests("rpc_methods", ENDPOINTS_LISTED);
        const channelId = toBeHex(0xa1, 32);

        provider.followChannel(CONTRACT, channelId);
        await waitFor(() => node.subscribes.length === 1);

        expect(node.subscribes[0].address).to.equal(CONTRACT.toLowerCase());
        expect(node.subscribes[0].topics).to.deep.equal([channelId]);
    });

    it("logs the counts once when it is destroyed, also when it is destroyed again", async function () {
        node.answerRequests("rpc_methods", { result: { methods: [] } });
        await provider.send("eth_getStorageAt", STORAGE_READ);

        provider.destroy();
        provider.destroy();

        const counts = logged().filter(
            (entry) => entry.message === "Light client counts"
        );
        expect(counts).to.have.length(1);
        expect(counts[0].meta[0]).to.deep.include({
            unsupported: 1,
            acceptedBlocks: 0
        });
    });

    it("logs the counts once when its runtime ends and leaves it to the Clock, also when it is destroyed later", async function () {
        node.answerRequests("rpc_methods", { result: { methods: [] } });
        await provider.send("eth_getStorageAt", STORAGE_READ);

        provider.stopReconnecting();
        const countsAtRuntimeEnd = logged().filter(
            (entry) => entry.message === "Light client counts"
        );
        provider.destroy();

        expect(countsAtRuntimeEnd).to.have.length(1);
        expect(countsAtRuntimeEnd[0].meta[0]).to.deep.include({
            unsupported: 1
        });
        expect(
            logged().filter((entry) => entry.message === "Light client counts")
        ).to.have.length(1);
    });

    it("logs the counts once with a read it answered while it closed", async function () {
        node.answerRequests("rpc_methods", { result: { methods: [] } });
        const answerHeld = node.holdRequests("rpc_methods");
        const read = provider.send("eth_getStorageAt", STORAGE_READ);
        await waitFor(() => node.requestCount("rpc_methods") === 1);

        const closed = provider.close();
        answerHeld();
        await read;
        await closed;

        const counts = logged().filter(
            (entry) => entry.message === "Light client counts"
        );
        expect(counts).to.have.length(1);
        expect(counts[0].meta[0]).to.deep.include({ unsupported: 1 });
    });

    it("answers the newest block's number and a proven read from the light client, following no contract when it was told none, and asks the node neither", async function () {
        node.serveRecordedBlock();

        expect(await provider.send("eth_blockNumber", [])).to.equal(
            RECORDED_BLOCK
        );
        await provider.send("eth_getBalance", [
            peer3CallProof.sender,
            "latest"
        ]);

        expect(node.requestCount("eth_blockNumber")).to.equal(0);
        expect(node.requestCount("eth_getBalance")).to.equal(0);
        expect(provider.lightClientCounters).to.deep.equal({
            fromPushedState: 1,
            withFallbackRead: 1,
            leftToNodes: 0,
            unsupported: 0
        });
    });

    it("fails the read and ends the runtime once when the node's proof does not decide it, and asks the node no read", async function () {
        node.serveRecordedBlock();
        node.answerRequests("state_getReadProof", {
            result: { at: peer3CallProof.hash, proof: [] }
        });

        const failure = await rejectionOf(
            provider.send("eth_getBalance", [peer3CallProof.sender, "latest"])
        );

        expect(failure).to.be.instanceOf(ChainReadFailedError);
        await waitFor(() => fatals.errors.length > 0);
        expect(fatals.errors).to.deep.equal([failure]);
        expect(node.requestCount("eth_getBalance")).to.equal(0);
    });

    it("fails the read and ends the runtime once when no node gives the proof it needs, logs the failure once and asks the node no read", async function () {
        await stageBlockTime(PASS_BLOCK_MS);
        node.serveRecordedBlock();
        node.answerRequests("state_getReadProof", {
            error: { code: -32603, message: "no proof" }
        });

        const failure = await rejectionOf(
            provider.send("eth_getBalance", [peer3CallProof.sender, "latest"])
        );

        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(fatals.errors).to.deep.equal([failure]);
        expect(loggedMessages("error")).to.deep.equal(["Light client failed"]);
        expect(node.requestCount("state_getReadProof")).to.be.above(1);
        expect(node.requestCount("eth_getBalance")).to.equal(0);
    });

    it("has the node answer a call that sends more than a 256-bit value, and ends nothing", async function () {
        node.serveRecordedBlock();

        expect(
            await provider.send("eth_call", [
                { to: CONTRACT, value: toQuantity(MaxUint256 + 1n) },
                "latest"
            ])
        ).to.equal(NODE_ANSWER);

        expect(node.requestCount("eth_call")).to.equal(1);
        expect(await provider.send("eth_blockNumber", [])).to.equal(
            RECORDED_BLOCK
        );
        expect(fatals.errors).to.deep.equal([]);
    });

    it("ends the runtime once when a push proves nothing it carries, and fails the read that waits for it", async function () {
        node.answerRequests("rpc_methods", ENDPOINTS_LISTED);
        provider.followContract(CONTRACT);
        await waitFor(() => node.subscribes.length === 1);
        const waiting = rejectionOf(provider.send("eth_blockNumber", []));
        node.subscribes[0].reply("followed");

        node.notify("followed", { not: "a pushed block" });

        await waitFor(() => fatals.errors.length > 0);
        const [failure] = fatals.errors;
        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(fatals.errors).to.have.length(1);
        expect(node.requestCount("eth_blockNumber")).to.equal(0);
        expect(
            await rejectionOf(provider.send("eth_blockNumber", []))
        ).to.equal(failure);
        expect(await waiting).to.equal(failure);
    });

    it("subscribes again after a push out of order, answers from the push that follows, and ends nothing", async function () {
        const { contract, messages, blocks } = peer3PartitionPushes;
        node.answerRequests("rpc_methods", ENDPOINTS_LISTED);
        provider.followContract(contract);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("without a sync");

        node.notify("without a sync", messages[1]);
        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("synced");
        node.notify("synced", messages[0]);

        expect(await provider.send("eth_blockNumber", [])).to.equal(
            toQuantity(blocks[0].number)
        );
        expect(provider.pushedStateCounters).to.deep.equal({
            acceptedBlocks: 1,
            refusedBlocks: 1,
            resubscriptions: 1
        });
        expect(fatals.errors).to.deep.equal([]);
    });

    it("holds a read below a block any answer of the node showed, and an event of a block, until that block is pushed and verified", async function () {
        const { contract, messages, blocks } = peer3PartitionPushes;
        node.answerRequests("rpc_methods", ENDPOINTS_LISTED);
        provider.followContract(contract);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("followed");
        node.notify("followed", messages[0]);
        await provider.send("eth_blockNumber", []);
        const shown = toQuantity(blocks[1].number);
        node.answerRequests("eth_getTransactionReceipt", {
            result: { blockNumber: shown }
        });
        await provider.send("eth_getTransactionReceipt", [toBeHex(1, 32)]);

        const settled: string[] = [];
        const read = provider.send("eth_blockNumber", []).then((number) => {
            settled.push("read");
            return number;
        });
        // a node's answer shows the read was taken, at the block shown so far
        await provider.send("eth_gasPrice", []);
        const events = provider
            .untilSyncedTo(blocks[2].number)
            .then(() => settled.push("event"));
        await provider.send("eth_gasPrice", []);
        expect(settled).to.deep.equal([]);

        node.notify("followed", messages[1]);
        expect(await read).to.equal(shown);
        // the event would have been handed on within this round trip
        await provider.send("eth_gasPrice", []);
        expect(settled).to.deep.equal(["read"]);

        node.notify("followed", messages[2]);
        await events;
    });

    it("hands on no event that waits for its block when the light client fails, also once that block is pushed", async function () {
        const { contract, messages, blocks } = peer3PartitionPushes;
        node.answerRequests("rpc_methods", ENDPOINTS_LISTED);
        node.answerRequests("state_getReadProof", {
            result: { at: blocks[0].hash, proof: [] }
        });
        const prove = node.holdRequests("state_getReadProof");
        provider.followContract(contract);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("followed");
        node.notify("followed", messages[0]);
        const failing = rejectionOf(
            provider.send("eth_getBalance", [CONTRACT, "latest"])
        );
        await waitFor(() => node.requestCount("state_getReadProof") === 1);
        let isHandedOn = false;
        void provider
            .untilSyncedTo(blocks[1].number)
            .then(() => (isHandedOn = true));

        prove();
        expect(await failing).to.be.instanceOf(ChainReadFailedError);
        node.notify("followed", messages[1]);
        await waitFor(() => provider.pushedStateCounters.acceptedBlocks === 2);
        await provider.send("eth_gasPrice", []);

        expect(isHandedOn).to.equal(false);
        expect(fatals.errors).to.have.length(1);
    });

    it("fails a read that waits for its comparison when another read ends the light client meanwhile", async function () {
        node.serveRecordedBlock();
        provider.destroy();
        const { logger } = recordingLogger("error");
        const compared = new RpcNodeProvider(node.url, logger);
        await compared.firstAttempt;
        provider = new LightClientRpcProvider(
            [compared],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { dedicatedThread: false, comparesReads: true }
        );
        const compare = node.holdRequests("eth_getBalance");
        const waiting = rejectionOf(
            provider.send("eth_getBalance", [peer3CallProof.sender, "latest"])
        );
        await waitFor(() => node.requestCount("eth_getBalance") === 1);

        node.answerRequests("state_getReadProof", {
            result: { at: peer3CallProof.hash, proof: [] }
        });
        const failure = await rejectionOf(
            provider.send("eth_getBalance", [CONTRACT, "latest"])
        );
        compare();

        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(await waiting).to.equal(failure);
        expect(fatals.errors).to.deep.equal([failure]);
    });

    it("fails an estimate a node still works on when a read ends the light client meanwhile", async function () {
        node.serveRecordedBlock();
        const estimate = node.holdRequests("eth_estimateGas");
        const waiting = rejectionOf(
            provider.send("eth_estimateGas", [{ to: CONTRACT, gas: "0x1" }])
        );
        await waitFor(() => node.requestCount("eth_estimateGas") === 1);

        node.answerRequests("state_getReadProof", {
            result: { at: peer3CallProof.hash, proof: [] }
        });
        const failure = await rejectionOf(
            provider.send("eth_getBalance", [CONTRACT, "latest"])
        );
        estimate();

        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(await waiting).to.equal(failure);
        expect(fatals.errors).to.deep.equal([failure]);
    });
    it("fails an estimate with the failure of the light client when a node reverts it after a read ended the light client", async function () {
        node.serveRecordedBlock();
        node.answerRequests("eth_estimateGas", {
            error: { code: 3, message: "execution reverted" }
        });
        const estimate = node.holdRequests("eth_estimateGas");
        const waiting = rejectionOf(
            provider.send("eth_estimateGas", [{ to: CONTRACT, gas: "0x1" }])
        );
        await waitFor(() => node.requestCount("eth_estimateGas") === 1);

        node.answerRequests("state_getReadProof", {
            result: { at: peer3CallProof.hash, proof: [] }
        });
        const failure = await rejectionOf(
            provider.send("eth_getBalance", [CONTRACT, "latest"])
        );
        estimate();

        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(await waiting).to.equal(failure);
        expect(fatals.errors).to.deep.equal([failure]);
    });

    it("hands an event that waits for its block to no listener added after the last one was removed", async function () {
        const { contract, messages, blocks } = peer3PartitionPushes;
        node.answerRequests("rpc_methods", ENDPOINTS_LISTED);
        provider.followContract(contract);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("followed");
        node.notify("followed", messages[0]);
        const heads: number[] = [];
        const listen = (head: number) => heads.push(head);
        const seen: number[] = [];
        await provider.on("block", listen);
        nodeProvider.watchSockets(
            (socket) =>
                void socket.on("block", (head: number) => seen.push(head))
        );
        node.notifyHead(blocks[1].number);
        await waitFor(() => seen.length === 1);

        await provider.off("block", listen);
        await provider.on("block", listen);
        node.notify("followed", messages[1]);
        await waitFor(() => provider.pushedStateCounters.acceptedBlocks === 2);
        await provider.send("eth_gasPrice", []);

        expect(heads).to.deep.equal([]);
    });

    it("asks for the endpoints again once the socket reopened, and subscribes no node that then lists none", async function () {
        node.answerRequests("rpc_methods", ENDPOINTS_LISTED);
        provider.followContract(CONTRACT);
        await waitFor(() => node.subscribes.length === 1);
        node.answerRequests("rpc_methods", { result: { methods: [] } });

        node.dropSockets();
        await waitFor(() => node.requestCount("rpc_methods") === 2);

        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );
        expect(node.subscribes).to.have.length(1);
        expect(loggedMessages("error")).to.deep.equal([]);
    });

    describe("over two nodes, the second one block ahead", function () {
        /** Fields the light client does not simulate: the nodes answer. */
        const LEFT_ESTIMATE = [{ to: CONTRACT, gas: "0x1" }];
        let ahead: ScriptedLightClientNode;
        let overBoth: LightClientRpcProvider;

        /** Makes the provider over both nodes, which pushed their heads: 10, and 11 one block ahead, unless told others. */
        async function provideOverBoth({
            comparesReads = false,
            heads: [head, headAhead] = [10, 11]
        }: {
            comparesReads?: boolean;
            heads?: [number, number];
        } = {}): Promise<void> {
            overBoth?.destroy();
            const subscribed = [node, ahead].map((each) =>
                each.requestCount("eth_subscribe")
            );
            const { logger } = recordingLogger("error");
            const nodes = [node, ahead].map(
                ({ url }) => new RpcNodeProvider(url, logger)
            );
            await Promise.all(nodes.map(({ firstAttempt }) => firstAttempt));
            overBoth = new LightClientRpcProvider(
                nodes,
                logger,
                PEER3_LIGHT_CLIENT_CHAIN,
                { dedicatedThread: false, comparesReads }
            );
            const heads: number[] = [];
            // told after the provider, which watches the sockets already
            for (const rpcNode of nodes)
                rpcNode.watchSockets(
                    (socket) =>
                        void socket.on("block", (head: number) =>
                            heads.push(head)
                        )
                );
            await waitFor(
                () =>
                    node.requestCount("eth_subscribe") > subscribed[0] &&
                    ahead.requestCount("eth_subscribe") > subscribed[1]
            );
            node.notifyHead(head);
            ahead.notifyHead(headAhead);
            await waitFor(() => heads.length === 2);
        }

        beforeEach(async function () {
            ahead = await ScriptedLightClientNode.start();
            await provideOverBoth();
        });

        afterEach(async function () {
            overBoth.destroy();
            await restoreClock();
            await ahead.close();
        });

        it("has the node that reached the highest block shown answer a request the light client leaves to the nodes", async function () {
            for (const each of [node, ahead])
                each.answerRequests("rpc_methods", ENDPOINTS_LISTED);

            await overBoth.send("eth_estimateGas", LEFT_ESTIMATE);

            expect(node.requestCount("eth_estimateGas")).to.equal(0);
            expect(ahead.requestCount("eth_estimateGas")).to.equal(1);
        });

        it("asks a node that connected again for the latest state only once it pushed a head at the highest block shown", async function () {
            for (const each of [node, ahead])
                each.answerRequests("rpc_methods", ENDPOINTS_LISTED);
            const subscribed = ahead.requestCount("eth_subscribe");
            ahead.dropSockets();
            await waitFor(
                () => ahead.requestCount("eth_subscribe") > subscribed
            );

            const latest = overBoth.send("eth_estimateGas", LEFT_ESTIMATE);
            // takes the same way after it, to the node that may have its block
            await overBoth.send("eth_estimateGas", [...LEFT_ESTIMATE, "0xb"]);
            const askedBeforeHead = ahead.requestCount("eth_estimateGas");
            ahead.notifyHead(11);
            await latest;

            expect(askedBeforeHead).to.equal(1);
            expect(ahead.requestCount("eth_estimateGas")).to.equal(2);
            expect(node.requestCount("eth_estimateGas")).to.equal(0);
        });

        it("has the next node serve the light client when the first keeps failing the question of its methods, and ends nothing", async function () {
            await provideOverBoth({
                heads: [peer3CallProof.number, peer3CallProof.number]
            });
            await stageBlockTime(PASS_BLOCK_MS);
            node.answerRequests("rpc_methods", {
                error: { code: -32000, message: "busy" }
            });
            ahead.serveRecordedBlock();

            expect(await overBoth.send("eth_blockNumber", [])).to.equal(
                RECORDED_BLOCK
            );

            expect(node.requestCount("rpc_methods")).to.equal(3);
            expect(node.requestCount(LIGHT_CLIENT_METHODS.subscribe)).to.equal(
                0
            );
            expect(ahead.requestCount(LIGHT_CLIENT_METHODS.subscribe)).to.equal(
                1
            );
            expect(fatals.errors).to.deep.equal([]);
        });

        it("fails the read and ends the runtime once when both nodes keep failing the question of their methods, and asks neither the read", async function () {
            await stageBlockTime(PASS_BLOCK_MS);
            for (const each of [node, ahead])
                each.answerRequests("rpc_methods", {
                    error: { code: -32000, message: "busy" }
                });

            const failure = await rejectionOf(
                overBoth.send("eth_getStorageAt", STORAGE_READ)
            );

            expect(failure).to.be.instanceOf(ChainReadFailedError);
            await waitFor(() => fatals.errors.length > 0);
            expect(fatals.errors).to.deep.equal([failure]);
            for (const each of [node, ahead]) {
                expect(each.requestCount("rpc_methods")).to.equal(3);
                expect(each.requestCount("eth_getStorageAt")).to.equal(0);
            }
        });

        it("asks a node it passed over for its methods again once its socket reopened, and subscribes it", async function () {
            await provideOverBoth({
                heads: [peer3CallProof.number, peer3CallProof.number]
            });
            await stageBlockTime(PASS_BLOCK_MS);
            node.answerRequests("rpc_methods", {
                error: { code: -32000, message: "busy" }
            });
            ahead.serveRecordedBlock();
            await overBoth.send("eth_blockNumber", []);
            node.serveRecordedBlock();

            node.dropSockets();
            await waitFor(
                () => node.requestCount(LIGHT_CLIENT_METHODS.subscribe) === 1
            );

            expect(node.requestCount("rpc_methods")).to.equal(4);
            expect(fatals.errors).to.deep.equal([]);
        });

        it("asks every node it passed over again once the serving node is gone, and ends nothing while one of them lists its endpoints", async function () {
            const last = await ScriptedLightClientNode.start();
            const { logger } = recordingLogger("error");
            const nodes = [node, ahead, last].map(
                ({ url }) => new RpcNodeProvider(url, logger)
            );
            await Promise.all(nodes.map(({ firstAttempt }) => firstAttempt));
            const overThree = new LightClientRpcProvider(
                nodes,
                logger,
                PEER3_LIGHT_CLIENT_CHAIN,
                { dedicatedThread: false }
            );
            try {
                await stageBlockTime(PASS_BLOCK_MS);
                for (const each of [node, ahead])
                    each.answerRequests("rpc_methods", {
                        error: { code: -32000, message: "busy" }
                    });
                last.serveRecordedBlock();
                await overThree.send("eth_blockNumber", []);
                ahead.serveRecordedBlock();

                await last.close();
                await waitFor(
                    () =>
                        ahead.requestCount(LIGHT_CLIENT_METHODS.subscribe) === 1
                );

                expect(await overThree.send("eth_blockNumber", [])).to.equal(
                    RECORDED_BLOCK
                );
                expect(node.requestCount("rpc_methods")).to.equal(6);
                expect(fatals.errors).to.deep.equal([]);
            } finally {
                overThree.destroy();
                await last.close();
            }
        });

        it("asks a node it passed over for its methods again once the other node is gone, and answers from the light client on it", async function () {
            await provideOverBoth({
                heads: [peer3CallProof.number, peer3CallProof.number]
            });
            await stageBlockTime(PASS_BLOCK_MS);
            node.answerRequests("rpc_methods", {
                error: { code: -32000, message: "busy" }
            });
            ahead.serveRecordedBlock();
            await overBoth.send("eth_blockNumber", []);
            node.serveRecordedBlock();

            await ahead.close();
            await waitFor(
                () => node.requestCount(LIGHT_CLIENT_METHODS.subscribe) === 1
            );

            expect(await overBoth.send("eth_blockNumber", [])).to.equal(
                RECORDED_BLOCK
            );
            expect(node.requestCount("rpc_methods")).to.equal(4);
            expect(fatals.errors).to.deep.equal([]);
        });

        it("answers a read from the proof of the second node when the first refuses to prove, and ends nothing", async function () {
            await provideOverBoth({
                heads: [peer3CallProof.number, peer3CallProof.number]
            });
            for (const each of [node, ahead]) each.serveRecordedBlock();
            node.answerRequests("state_getReadProof", {
                error: { code: -32603, message: "no proof" }
            });

            const balance = await overBoth.send("eth_getBalance", [
                peer3CallProof.sender,
                "latest"
            ]);

            expect(balance).to.match(/^0x[1-9a-f][0-9a-f]*$/);
            expect(node.requestCount("state_getReadProof")).to.equal(1);
            expect(ahead.requestCount("state_getReadProof")).to.equal(1);
            for (const each of [node, ahead])
                expect(each.requestCount("eth_getBalance")).to.equal(0);
            expect(overBoth.lightClientCounters.withFallbackRead).to.equal(1);
            expect(fatals.errors).to.deep.equal([]);
        });

        it("has the serving node answer at its own head when it lists no light client endpoints", async function () {
            node.answerRequests("rpc_methods", { result: { methods: [] } });

            await overBoth.send("eth_estimateGas", LEFT_ESTIMATE);
            await overBoth.send("eth_getStorageAt", STORAGE_READ);

            expect(node.requestCount("eth_estimateGas")).to.equal(1);
            expect(node.requestCount("eth_getStorageAt")).to.equal(1);
        });

        it("has the node that has the block an estimate names answer it, below the highest block shown", async function () {
            for (const each of [node, ahead])
                each.answerRequests("rpc_methods", ENDPOINTS_LISTED);

            await overBoth.send("eth_estimateGas", [{ to: CONTRACT }, "0x8"]);

            expect(node.requestCount("eth_estimateGas")).to.equal(1);
        });

        it("has the node that reached the highest block shown answer an estimate the light client declines with the reads compared", async function () {
            for (const each of [node, ahead])
                each.answerRequests("rpc_methods", ENDPOINTS_LISTED);
            await provideOverBoth({ comparesReads: true });

            await overBoth.send("eth_estimateGas", LEFT_ESTIMATE);

            expect(node.requestCount("eth_estimateGas")).to.equal(0);
            expect(ahead.requestCount("eth_estimateGas")).to.equal(1);
        });

        it("cancels a read of a block no node reached, and ends nothing, when it is destroyed while it asks the nodes for their block numbers", async function () {
            await stageBlockTime(HEAD_WAIT_BLOCK_MS);
            node.answerRequests("rpc_methods", { result: { methods: [] } });
            node.holdRequests("eth_blockNumber");
            ahead.holdRequests("eth_blockNumber");

            const read = rejectionOf(
                overBoth.send("eth_getBalance", [CONTRACT, "0x14"])
            );
            await waitFor(() => ahead.requestCount("eth_blockNumber") === 1);
            overBoth.destroy();

            expect(isError(await read, "UNSUPPORTED_OPERATION")).to.equal(true);
            expect(fatals.errors).to.deep.equal([]);
        });
    });
});
