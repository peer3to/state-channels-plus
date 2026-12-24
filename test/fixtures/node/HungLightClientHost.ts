// @spec-test-coverage-ignore: child-process host of the hung-worker exit case of LightClientHungWorkerExit.test.ts
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { getThreadResources } from "@/utils/threadResources";
import {
    answerPrecompileManifest,
    PRECOMPILE_ADDRESS
} from "@test/fixtures/lightClient/LightClientPrecompileManifests";
import { startOwnerRoot } from "@test/fixtures/lightClient/LightClientRootFixture";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { stageBlockTime } from "@test/fixtures/StagedClock";

/** A root starts within four of them on a loaded host. */
const START_BLOCK_MS = 5_000;
/** The block time once the root runs: the hang is declared in six of them. */
const PING_BLOCK_MS = 200;

/**
 * Hangs the light client's worker for good in a call, disposes the runtime's
 * owner and closes everything else, then writes what it saw and leaves the
 * process to end by itself.
 */
async function run(): Promise<void> {
    const node = await ScriptedLightClientNode.start();
    node.answerRequests("rpc_methods", {
        result: {
            methods: [
                LIGHT_CLIENT_METHODS.subscribe,
                LIGHT_CLIENT_METHODS.unsubscribe
            ]
        }
    });
    node.answerRequests("chain_getHeader", { result: peer3CallProof.header });
    node.answerRequests("state_getReadProof", {
        result: { at: peer3CallProof.hash, proof: peer3CallProof.proof }
    });
    const { logger } = recordingLogger("error");
    const owner = await startOwnerRoot(logger);
    const nodeProvider = new RpcNodeProvider(node.url, logger);
    await nodeProvider.firstAttempt;
    await stageBlockTime(START_BLOCK_MS);
    const provider = new LightClientRpcProvider(
        [nodeProvider],
        logger,
        PEER3_LIGHT_CLIENT_CHAIN,
        {
            owner,
            customPrecompiles: [answerPrecompileManifest({ hangMs: Infinity })]
        }
    );
    await provider.send("eth_getStorageAt", [
        PRECOMPILE_ADDRESS,
        "0x0",
        "latest"
    ]);
    await stageBlockTime(PING_BLOCK_MS);
    const answer = await provider.send("eth_call", [
        {
            from: peer3CallProof.sender,
            to: PRECOMPILE_ADDRESS,
            data: peer3CallProof.data
        },
        "latest"
    ]);
    provider.destroy();
    await owner.dispose();
    await node.close();
    process.stdout.write(
        `${JSON.stringify({ answer, workers: getThreadResources().workers })}\n`
    );
}

void run();
