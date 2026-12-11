import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { callAnswer } from "@/evm/p2pRuntime/rpcNodes/lightClient/LocalReadParser";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import RpcNodeProvider, {
    isExecutionFailure,
    isUnlistedNodeAnswer
} from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { ChainReadFailedError, readChain } from "@/utils/chainRead";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { watchedLogger } from "@test/fixtures/lightClient/WatchedLogger";
import { rejectionOf } from "@test/utils/rejectionOf";
import { expect } from "chai";
import type { JsonRpcError, JsonRpcPayload } from "ethers";

const CALL: JsonRpcPayload = {
    method: "eth_call",
    params: [
        { to: "0x5FbDB2315678afecb367f032d93F642f64180aa3", data: "0x" },
        "latest"
    ],
    id: 1,
    jsonrpc: "2.0"
};

/** The pause between a read's passes; no read is made here. */
const PEER3_BLOCK_TIME_MS = 2_000;
/** The error answer the light client gives a call that ends in `outcome`'s failure. */
function localErrorAnswer(message: string): JsonRpcError {
    const answer = callAnswer({ kind: "failure", message });
    if (!("error" in answer) || !answer.error)
        throw new Error(`The light client answers ${message} with no error`);
    return { id: CALL.id, error: answer.error };
}

describe("LightClientRpcProvider's own error answers", function () {
    let node: ScriptedLightClientNode;
    let nodeProvider: RpcNodeProvider;
    let provider: LightClientRpcProvider;

    beforeEach(async function () {
        node = await ScriptedLightClientNode.start();
        const { logger } = watchedLogger();
        nodeProvider = new RpcNodeProvider(node.url, logger);
        await nodeProvider.firstAttempt;
        provider = new LightClientRpcProvider(
            [nodeProvider],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            // no read is made: only the error answers are marked
            { blockTimeMs: () => PEER3_BLOCK_TIME_MS }
        );
    });

    afterEach(async function () {
        provider.destroy();
        await node.close();
    });

    it("marks a call the light client runs out of gas as the chain's execution failure, which a chain read passes on unchanged", async function () {
        const outOfGas = provider.getRpcError(
            CALL,
            localErrorAnswer("out of gas")
        );

        expect(isExecutionFailure(outOfGas)).to.equal(true);
        expect(isUnlistedNodeAnswer(outOfGas)).to.equal(false);
        const failure = await rejectionOf(
            readChain(() => Promise.reject(outOfGas))
        );
        expect(failure).to.equal(outOfGas);
        expect(failure).not.to.be.instanceOf(ChainReadFailedError);
    });

    it("gives a call that hits an invalid jump in the light client as a revert, which a chain read passes on unchanged", async function () {
        const invalidJump = provider.getRpcError(
            CALL,
            localErrorAnswer("invalid JUMP")
        );

        expect(isExecutionFailure(invalidJump)).to.equal(false);
        expect(invalidJump).to.have.property("code", "CALL_EXCEPTION");
        const failure = await rejectionOf(
            readChain(() => Promise.reject(invalidJump))
        );
        expect(failure).to.equal(invalidJump);
        expect(failure).not.to.be.instanceOf(ChainReadFailedError);
    });
});
