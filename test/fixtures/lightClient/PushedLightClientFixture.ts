// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import { LightClient } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import type AProvenStateReader from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import type { NodeRequest } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import type { Logger } from "@/utils/logging/Logger";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";

const { contract, messages, blocks } = peer3PartitionPushes;
const SUBSCRIPTION = "recorded followed topic";
/** The chain id of the recorded dev node, for the CHAINID opcode. */
const CHAIN_ID = 0x668ean;

/** A node to serve a light client: only its identity matters, since its subscriptions' pushes are the state. */
export async function servingNode(logger: Logger): Promise<RpcNodeProvider> {
    const node = new RpcNodeProvider("ws://127.0.0.1:1", logger);
    node.destroy();
    await node.firstAttempt;
    return node;
}

/** A light client whose reader asks the node through `requestNode`. */
function lightClientOver(
    node: RpcNodeProvider,
    logger: Logger,
    requestNode: NodeRequest
) {
    return lightClientOverReader(
        node,
        logger,
        PEER3_LIGHT_CLIENT_CHAIN.createReader(requestNode)
    );
}

/** A light client that proves state through `reader`. */
export function lightClientOverReader(
    node: RpcNodeProvider,
    logger: Logger,
    reader: AProvenStateReader
) {
    return new LightClient({
        reader,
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
}

/**
 * A light client over the blocks the recorded peer3 node pushed to one
 * subscription, up to the pushed block `blocks[pushedIndex]`. Its node is
 * never asked: a read that the pushes do not decide fails the test.
 */
export async function lightClientAtPushedBlock(pushedIndex: number) {
    const { logger } = recordingLogger("error");
    const node = await servingNode(logger);
    const lightClient = lightClientOver(node, logger, async (method) => {
        throw new Error(`The light client asked the node for ${method}`);
    });
    lightClient.subscribed(SUBSCRIPTION, contract, node);
    for (const message of messages.slice(0, pushedIndex + 1))
        if (!lightClient.pushed(SUBSCRIPTION, message, Date.now()))
            throw new Error("The light client refused a recorded push");
    return { lightClient, oracle: blocks[pushedIndex] };
}

/**
 * A light client with no pushes, whose node answers only what
 * {@link peer3CallProof} recorded: the block's header and its read proof. A
 * request the recording lacks fails the test.
 */
export async function lightClientOverRecordedProof() {
    const { logger } = recordingLogger("error");
    const node = await servingNode(logger);
    return lightClientOver(node, logger, async (method, params) => {
        if (method === "chain_getHeader" && params.length === 0)
            return peer3CallProof.header;
        if (
            method === "state_getReadProof" &&
            params[1] === peer3CallProof.hash
        )
            return { at: peer3CallProof.hash, proof: peer3CallProof.proof };
        throw new Error(`The light client asked the node for ${method}`);
    });
}
