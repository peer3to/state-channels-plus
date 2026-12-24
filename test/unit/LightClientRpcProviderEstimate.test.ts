import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import {
    answerPrecompileManifest,
    PRECOMPILE_ADDRESS
} from "@test/fixtures/lightClient/LightClientPrecompileManifests";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { restoreClock, stageBlockTime } from "@test/fixtures/StagedClock";
import { expect } from "chai";
import { toQuantity } from "ethers";

const { sender, identity, header, hash, proof } = peer3CallProof;
const ZERO_ADDRESS = `0x${"00".repeat(20)}`;
const NODE_ANSWER = "0x1";
const ENDPOINTS_LISTED = {
    result: {
        methods: [
            LIGHT_CLIENT_METHODS.subscribe,
            LIGHT_CLIENT_METHODS.unsubscribe
        ]
    }
};

/** Four of them are how long a read waits for the root to start: more than a start on a loaded machine takes. */
const BLOCK_MS = 5_000;

describe("LightClientRpcProvider routing of a gas estimate over a node that serves a recorded proof", function () {
    let node: ScriptedLightClientNode;
    let nodeProvider: RpcNodeProvider;
    let provider: LightClientRpcProvider;
    let logged: ReturnType<typeof recordingLogger>["entries"];

    beforeEach(async function () {
        node = await ScriptedLightClientNode.start();
        node.answerRequests("rpc_methods", ENDPOINTS_LISTED);
        // the node proves the one block peer3CallProof recorded
        node.answerRequests("chain_getHeader", { result: header });
        node.answerRequests("state_getReadProof", {
            result: { at: hash, proof }
        });
        const { logger, entries } = recordingLogger("debug");
        logged = entries;
        nodeProvider = new RpcNodeProvider(node.url, logger);
        await nodeProvider.firstAttempt;
        await stageBlockTime(BLOCK_MS);
        provider = new LightClientRpcProvider(
            [nodeProvider],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { dedicatedThread: false }
        );
    });

    afterEach(async function () {
        await restoreClock();
        provider.destroy();
        await node.close();
    });

    it("answers an estimate with the chain's gas of the simulation, asks the node no estimate, and counts it as answered from a proof", async function () {
        // identity of 1 byte: 21,000 + 16 for the byte, and (15 + 3) x 2 = 36
        const answer = await provider.send("eth_estimateGas", [
            { from: sender, to: identity, data: "0x2a" }
        ]);

        expect(answer).to.equal(toQuantity(21_052));
        expect(node.requestCount("eth_estimateGas")).to.equal(0);
        expect(provider.lightClientCounters).to.deep.equal({
            fromPushedState: 0,
            withFallbackRead: 1,
            leftToNodes: 0,
            failed: 0,
            unsupported: 0
        });
    });

    it("sends the node an estimate from an account without the value, answers with its answer, and counts it as left to the node", async function () {
        const answer = await provider.send("eth_estimateGas", [
            { from: ZERO_ADDRESS, to: identity, data: "0x", value: "0x1" }
        ]);

        expect(answer).to.equal(NODE_ANSWER);
        expect(node.requestCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters).to.deep.equal({
            fromPushedState: 0,
            withFallbackRead: 0,
            leftToNodes: 1,
            failed: 0,
            unsupported: 0
        });
    });

    it("sends the node an estimate that names a gas cap, below the gas the call needs and above it, answers with its answer, and counts each as left to the node", async function () {
        // the call needs 21,052 (see the first case)
        const belowNeed = await provider.send("eth_estimateGas", [
            {
                from: sender,
                to: identity,
                data: "0x2a",
                gas: toQuantity(21_001)
            }
        ]);
        const aboveNeed = await provider.send("eth_estimateGas", [
            {
                from: sender,
                to: identity,
                data: "0x2a",
                gas: toQuantity(1_000_000)
            }
        ]);

        expect(belowNeed, "cap below the need").to.equal(NODE_ANSWER);
        expect(aboveNeed, "cap above the need").to.equal(NODE_ANSWER);
        expect(node.requestCount("eth_estimateGas")).to.equal(2);
        expect(provider.lightClientCounters).to.deep.equal({
            fromPushedState: 0,
            withFallbackRead: 0,
            leftToNodes: 2,
            failed: 0,
            unsupported: 0
        });
    });

    it("sends the node a creation, answers with its answer, and counts it as left to the node", async function () {
        const answer = await provider.send("eth_estimateGas", [
            { from: sender, data: "0x00" }
        ]);

        expect(answer).to.equal(NODE_ANSWER);
        expect(node.requestCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 1,
            failed: 0,
            unsupported: 0
        });
    });

    it("sends the node an estimate, counts the failure and logs an error when the node's proof decides nothing", async function () {
        node.answerRequests("state_getReadProof", {
            result: { at: hash, proof: [] }
        });

        const answer = await provider.send("eth_estimateGas", [
            { from: sender, to: identity, data: "0x2a" }
        ]);

        expect(answer).to.equal(NODE_ANSWER);
        expect(node.requestCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 0,
            failed: 1,
            unsupported: 0
        });
        expect(
            logged()
                .filter((entry) => entry.level === "error")
                .map((entry) => entry.message)
        ).to.deep.equal(["Light client failed a gas simulation"]);
    });

    it("sends the node an estimate and counts it unsupported when the node lists no light client endpoints", async function () {
        node.answerRequests("rpc_methods", {
            result: { methods: ["eth_estimateGas"] }
        });

        const answer = await provider.send("eth_estimateGas", [
            { from: sender, to: identity, data: "0x2a" }
        ]);

        expect(answer).to.equal(NODE_ANSWER);
        expect(node.requestCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 0,
            failed: 0,
            unsupported: 1
        });
        expect(node.requestCount("state_getReadProof")).to.equal(0);
    });

    it("counts an estimate that runs out of gas only at the chain's prices as one that did not run to its end", async function () {
        provider.destroy();
        const { logger } = recordingLogger("error");
        const ownedNode = new RpcNodeProvider(node.url, logger);
        await ownedNode.firstAttempt;
        provider = new LightClientRpcProvider(
            [ownedNode],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            {
                dedicatedThread: false,
                // a pass that finds state missing calls it first, the pass at
                // Ethereum's prices second and the one at the chain's third
                customPrecompiles: [
                    answerPrecompileManifest({ outOfGasFromCall: 3 })
                ]
            }
        );

        const answer = await provider.send("eth_estimateGas", [
            { from: sender, to: PRECOMPILE_ADDRESS, data: peer3CallProof.data }
        ]);

        expect(answer).to.equal(NODE_ANSWER);
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 1,
            failed: 0
        });
        expect(provider.leftToNodesFor).to.deep.equal({
            estimateNotRunToItsEnd: 1
        });
    });

    it("logs with the counts how many estimates and calls it left to the node for each reason", async function () {
        const gasCap = {
            from: sender,
            to: identity,
            data: "0x2a",
            gas: toQuantity(1_000_000)
        };
        await provider.send("eth_estimateGas", [gasCap]);
        await provider.send("eth_estimateGas", [gasCap]);
        await provider.send("eth_estimateGas", [
            { from: ZERO_ADDRESS, to: identity, data: "0x", value: "0x1" }
        ]);
        await provider.send("eth_call", [
            { from: sender, to: identity, data: "0x2a", gas: toQuantity(1) },
            "latest"
        ]);

        provider.destroy();

        const [counts] = logged().filter(
            (entry) => entry.message === "Light client counts"
        );
        expect(counts.meta[0]).to.deep.include({
            leftToNodes: 4,
            leftToNodesFor: {
                unknownField: 2,
                unprovenCredit: 1,
                gasLimitOutOfRange: 1
            }
        });
    });
});
