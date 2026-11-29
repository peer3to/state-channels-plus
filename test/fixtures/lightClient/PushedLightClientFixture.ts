// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import { LightClient } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";

const { contract, messages, blocks } = peer3PartitionPushes;
const SUBSCRIPTION = "recorded followed topic";
/** The chain id of the recorded dev node, for the CHAINID opcode. */
const CHAIN_ID = 0x668ean;

/**
 * A light client over the blocks the recorded peer3 node pushed to one
 * subscription, up to the pushed block `blocks[pushedIndex]`. Its node is
 * never asked: a read that the pushes do not decide fails the test.
 */
export async function lightClientAtPushedBlock(pushedIndex: number) {
    const { logger } = recordingLogger("error");
    // only the serving node's identity matters: its subscription's pushes are the state
    const node = new RpcNodeProvider("ws://127.0.0.1:1", logger);
    node.destroy();
    await node.firstAttempt;
    const lightClient = new LightClient({
        reader: PEER3_LIGHT_CLIENT_CHAIN.createReader(async (method) => {
            throw new Error(`The light client asked the node for ${method}`);
        }),
        createPartition: PEER3_LIGHT_CLIENT_CHAIN.createPartition,
        servingNode: () => node,
        chainPrecompiles: PEER3_LIGHT_CLIENT_CHAIN.chainPrecompiles,
        hardfork: PEER3_LIGHT_CLIENT_CHAIN.hardfork,
        ethereumPrecompiles: PEER3_LIGHT_CLIENT_CHAIN.ethereumPrecompiles,
        getChainId: async () => CHAIN_ID,
        blockFloor: () => undefined,
        pushWaitMs: 0,
        counters: {
            fromPushedState: 0,
            withFallbackRead: 0,
            leftToNodes: 0,
            failed: 0,
            unsupported: 0
        },
        pushedState: {
            acceptedBlocks: 0,
            refusedBlocks: 0,
            resubscriptions: 0
        },
        pushedBlockTimings: [],
        logger
    });
    lightClient.subscribed(SUBSCRIPTION, contract, node);
    for (const message of messages.slice(0, pushedIndex + 1))
        if (!lightClient.pushed(SUBSCRIPTION, message, Date.now()))
            throw new Error("The light client refused a recorded push");
    return { lightClient, oracle: blocks[pushedIndex] };
}
