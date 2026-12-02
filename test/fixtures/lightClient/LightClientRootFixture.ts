// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type { LightClientNodeAccess } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { createRoot } from "@/rpc/internal/createRoot";
import type { RemoteRoot } from "@/rpc/internal/RemoteRoot";
import { LightClientHostRoot } from "@/rpc/internal/roots/LightClientHostRoot";
import type { LightClientRoot } from "@/rpc/internal/roots/LightClientRoot";
import {
    RECORDED_CHAIN_ID,
    recordedProofRequests,
    SERVING_NODE
} from "@test/fixtures/lightClient/PushedLightClientFixture";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";

/** The node the light client is told serves it. */
export { SERVING_NODE };
/** Another node, whose pushes are not the serving node's. */
export const OTHER_NODE = "another recorded node";

/**
 * A light client root under a host root, in this thread, with no provider:
 * the test is the provider, and `requestNode` answers what the root asks of
 * the nodes. Disposing `hostRoot` disposes both roots.
 */
export async function startLightClientRoot(
    requestNode: LightClientNodeAccess["requestNode"] = recordedProofRequests,
    chain: string = PEER3_LIGHT_CLIENT_CHAIN.name
) {
    const { logger } = recordingLogger("error");
    let started: RemoteRoot<LightClientRoot> | undefined;
    const hostRoot = await createRoot(LightClientHostRoot, {
        args: { lightClient: { chain, customPrecompiles: [] } },
        local: {
            access: {
                requestNode,
                watchKeys: async () => undefined,
                repeatedKeys: async () => [],
                chainId: async () => RECORDED_CHAIN_ID
            },
            lightClientStarted: (root) => {
                started = root;
            }
        },
        logger
    });
    if (!started) throw new Error("The light client root did not start");
    return { hostRoot, lightClient: started.rpc.lightClient };
}
