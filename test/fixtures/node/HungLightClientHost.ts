// @spec-test-coverage-ignore: child-process host of the hung-worker exit case of LightClientHungWorkerExit.test.ts
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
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
import { rejectionOf } from "@test/utils/rejectionOf";

/** How often the root is pinged. */
const BLOCK_MS = 200;
/** How long the root may take to answer a ping. */
const AGREEMENT_MS = 1_500;

/**
 * Hangs the light client's worker for good in a call, disposes the runtime's
 * owner and closes everything else, then writes what it saw and leaves the
 * process to end by itself.
 */
async function run(): Promise<void> {
    const node = await ScriptedLightClientNode.start();
    node.serveRecordedBlock();
    const { logger } = recordingLogger("error");
    const owner = await startOwnerRoot(logger);
    const nodeProvider = new RpcNodeProvider(node.url, logger);
    await nodeProvider.firstAttempt;
    await stageBlockTime(BLOCK_MS);
    const provider = new LightClientRpcProvider(
        [nodeProvider],
        logger,
        PEER3_LIGHT_CLIENT_CHAIN,
        {
            owner,
            customPrecompiles: [answerPrecompileManifest({ hangMs: Infinity })]
        }
    );
    provider.setAgreementTime(AGREEMENT_MS);
    const reported: string[] = [];
    process.on("unhandledRejection", (error) =>
        reported.push(error instanceof Error ? error.name : String(error))
    );
    const failure = await rejectionOf(
        provider.send("eth_call", [
            {
                from: peer3CallProof.sender,
                to: PRECOMPILE_ADDRESS,
                data: peer3CallProof.data
            },
            "latest"
        ])
    );
    provider.destroy();
    await owner.dispose();
    await node.close();
    process.stdout.write(
        `${JSON.stringify({ failure: failure instanceof Error && failure.name, reported, workers: getThreadResources().workers })}\n`
    );
}

void run();
