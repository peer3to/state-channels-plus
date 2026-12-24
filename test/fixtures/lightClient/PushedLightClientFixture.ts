// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type { EvmNativeCustomPrecompile } from "@/evm/EvmCustomPrecompiles";
import { LightClient } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import type AProvenStateReader from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import type { NodeRequest } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import type { Logger } from "@/utils/logging/Logger";
import { HeldProofReader } from "@test/fixtures/lightClient/HeldProofReader";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";

const { contract, messages, blocks } = peer3PartitionPushes;
const SUBSCRIPTION = "recorded followed topic";
/** The chain id of the recorded dev node, for the CHAINID opcode. */
const CHAIN_ID = 0x668ean;

/** A chain id of the recorded dev node and its pushes: see {@link peer3PartitionPushes}. */
export { CHAIN_ID as RECORDED_CHAIN_ID };

/** The block time these light clients are told: a call that waits for proofs is given four of them. */
export const BLOCK_TIME_MS = 2_000;

/** The name of the node that serves a light client: only its identity matters, since its subscriptions' pushes are the state. */
export const SERVING_NODE = "recorded node";

/** A light client whose reader asks the node through `requestNode`. */
function lightClientOver(logger: Logger, requestNode: NodeRequest) {
    return lightClientOverReader(
        logger,
        PEER3_LIGHT_CLIENT_CHAIN.createReader(requestNode)
    );
}

/** A light client that proves state through `reader`, and runs the application's `customPrecompiles`. */
export function lightClientOverReader(
    logger: Logger,
    reader: AProvenStateReader,
    customPrecompiles: EvmNativeCustomPrecompile[] = [],
    blockHashWindow = PEER3_LIGHT_CLIENT_CHAIN.blockHashWindow
) {
    const lightClient = new LightClient({
        reader,
        createPartition: PEER3_LIGHT_CLIENT_CHAIN.createPartition,
        precompileStub: PEER3_LIGHT_CLIENT_CHAIN.precompileStub,
        customPrecompiles,
        gasPricing: PEER3_LIGHT_CLIENT_CHAIN.gasPricing,
        blockHashWindow,
        hardfork: PEER3_LIGHT_CLIENT_CHAIN.hardfork,
        ethereumPrecompiles: PEER3_LIGHT_CLIENT_CHAIN.ethereumPrecompiles,
        getChainId: async () => CHAIN_ID,
        logger
    });
    lightClient.servingChanged({
        node: SERVING_NODE,
        blockTimeMs: BLOCK_TIME_MS
    });
    return lightClient;
}

/** A light client whose node proofs of the accounts `held` the test settles. */
export function lightClientOverHeldProofs(
    held: string[],
    customPrecompiles: EvmNativeCustomPrecompile[] = []
) {
    const reader = new HeldProofReader(...held);
    const { logger } = recordingLogger("error");
    return {
        reader,
        lightClient: lightClientOverReader(logger, reader, customPrecompiles)
    };
}

/**
 * A light client over the blocks the recorded peer3 node pushed to one
 * subscription, up to the pushed block `blocks[pushedIndex]`. Its node is
 * never asked: a read that the pushes do not decide fails the test.
 */
export async function lightClientAtPushedBlock(pushedIndex: number) {
    const { logger } = recordingLogger("error");
    const lightClient = lightClientOver(logger, async (method) => {
        throw new Error(`The light client asked the node for ${method}`);
    });
    lightClient.subscribed(SUBSCRIPTION, contract, SERVING_NODE);
    for (const message of messages.slice(0, pushedIndex + 1))
        if (!lightClient.pushed(SUBSCRIPTION, message, Date.now()).accepted)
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
    return lightClientOver(logger, recordedProofRequests);
}

/** The node's answers: only what {@link peer3CallProof} recorded. A request the recording lacks fails. */
export async function recordedProofRequests(
    method: string,
    params: unknown[]
): Promise<unknown> {
    if (method === "chain_getHeader" && params.length === 0)
        return peer3CallProof.header;
    if (method === "state_getReadProof" && params[1] === peer3CallProof.hash)
        return { at: peer3CallProof.hash, proof: peer3CallProof.proof };
    throw new Error(`The light client asked the node for ${method}`);
}
