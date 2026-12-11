import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { toBeHex } from "ethers";

const CONTRACT = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const STORAGE_READ = [CONTRACT, "0x0", "latest"];
const NODE_ANSWER = "0x1";
const PASS_DELAY_MS = 20;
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

describe("LightClientRpcProvider without a node", function () {
    let node: ScriptedLightClientNode;
    let nodeProvider: RpcNodeProvider;
    let provider: LightClientRpcProvider;
    let logged: ReturnType<typeof recordingLogger>["entries"];

    beforeEach(async function () {
        node = await ScriptedLightClientNode.start();
        const { logger, entries } = recordingLogger("debug");
        logged = entries;
        nodeProvider = new RpcNodeProvider(node.url, logger);
        await nodeProvider.firstAttempt;
        provider = new LightClientRpcProvider(
            [nodeProvider],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { blockTimeMs: () => PASS_DELAY_MS, dedicatedThread: false }
        );
    });

    afterEach(async function () {
        provider.destroy();
        await node.close();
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
            failed: 0,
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

    it("treats a node that lists only one of the light client endpoints as without them", async function () {
        node.answerRequests("rpc_methods", {
            result: { methods: [LIGHT_CLIENT_METHODS.subscribe] }
        });

        await provider.send("eth_getStorageAt", STORAGE_READ);

        expect(provider.lightClientCounters.unsupported).to.equal(1);
        expect(provider.lightClientCounters.failed).to.equal(0);
        expect(node.requestCount("eth_getStorageAt")).to.equal(1);
    });

    it("asks the node for every read when the node answers that it does not know rpc_methods", async function () {
        node.answerRequests("rpc_methods", {
            error: { code: -32601, message: "Method not found" }
        });

        await provider.send("eth_getStorageAt", STORAGE_READ);
        await provider.send("eth_getStorageAt", STORAGE_READ);

        expect(provider.lightClientCounters).to.deep.include({
            unsupported: 2,
            failed: 0
        });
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

        expect(provider.lightClientCounters).to.deep.include({
            unsupported: 2,
            failed: 0
        });
        expect(node.requestCount("rpc_methods")).to.equal(1);
        expect(loggedMessages("error")).to.deep.equal([]);
    });

    it("counts the failure, logs an error and asks the node when the question of its methods failed, and asks again at the next read", async function () {
        node.answerNextRequest("rpc_methods", {
            error: { code: -32000, message: "busy" }
        });

        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );
        expect(provider.lightClientCounters).to.deep.include({
            failed: 1,
            unsupported: 0
        });
        const errors = logged().filter((entry) => entry.level === "error");
        expect(errors.map((entry) => entry.message)).to.deep.equal([
            "Light client failed a read; asking the nodes"
        ]);
        expect(errors[0].meta[0]).to.deep.include({
            method: "eth_getStorageAt",
            reason: "read failed"
        });

        // the failure is not kept: the next read asks again and gets the default answer
        await provider.send("eth_getStorageAt", STORAGE_READ);
        expect(node.requestCount("rpc_methods")).to.equal(2);
        expect(provider.lightClientCounters).to.deep.include({
            failed: 1,
            unsupported: 1
        });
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
            failed: 0,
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

        await provider.send("eth_blockNumber", []);

        expect(
            node.requestCount("eth_blockNumber"),
            "block number requests after the request that is no read"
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

    it("logs an error and throws nothing when the channel to follow or unfollow is not a hex value", async function () {
        expect(() =>
            provider.followChannel(CONTRACT, "not hex")
        ).to.not.throw();
        expect(() =>
            provider.unfollowChannel(CONTRACT, "not hex")
        ).to.not.throw();

        expect(loggedMessages("error")).to.deep.equal([
            "Light client could not follow the channel",
            "Light client could not unfollow the channel"
        ]);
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
            failed: 0,
            acceptedBlocks: 0
        });
    });
});
