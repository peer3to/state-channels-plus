// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type { LightClientNodeAccess } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";
import { createRoot, type RootStartContext } from "@/rpc/internal/createRoot";
import type { RemoteRoot } from "@/rpc/internal/RemoteRoot";
import { LightClientHostRoot } from "@/rpc/internal/roots/LightClientHostRoot";
import type { LightClientRoot } from "@/rpc/internal/roots/LightClientRoot";
import type { LightClientInitialization } from "@/rpc/internal/services/lightClient/LightClientService";
import type { Logger } from "@/utils/logging/Logger";
import { peer3CallProofPush } from "@test/fixtures/lightClient/peer3CallProof";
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
/** The subscription that pushes the block the recorded call proof is of. */
const CALL_PROOF_SUBSCRIPTION = "recorded call proof";
/** How long the root may take to answer a ping. */
const ANSWER_MAX_MS = 60_000;

/** A root that only owns the host root of a light client root, as a runtime host root does. */
class OwnerRoot extends AInternalRpcRoot {
    constructor(
        _args: undefined,
        _local: undefined,
        context: RootStartContext
    ) {
        super(
            (error) => {
                throw error;
            },
            null,
            context
        );
    }

    async start(): Promise<void> {}

    override dispose(): Promise<void> {
        return this.disposeRoot(() => undefined);
    }
}

/** The root a runtime host root stands for: it owns what the light client root's host root hangs from, and logs through `logger` when one is given. */
export function startOwnerRoot(logger?: Logger): Promise<AInternalRpcRoot> {
    return createRoot(OwnerRoot, { args: undefined, logger });
}

/**
 * A light client root under a host root, with no provider: the test is the
 * provider, and `requestNode` answers what the root asks of the nodes. The
 * serving node pushed the block the recorded call proof is of. The
 * root runs in this thread or, as `placement` says, in a worker, and the host
 * root hangs from `owner` when one is given. Its EVM runs the application's
 * `customPrecompiles`. Disposing `hostRoot` disposes
 * both roots.
 */
export async function startLightClientRoot(
    requestNode: LightClientNodeAccess["requestNode"] = recordedProofRequests,
    chain: string = PEER3_LIGHT_CLIENT_CHAIN.name,
    placement: "inline" | "worker" = "inline",
    owner?: AInternalRpcRoot,
    customPrecompiles: LightClientInitialization["customPrecompiles"] = [],
    /** How long the root may take to start; by default as long as a provider gives one. */
    startMaxMs = 60_000
) {
    const { logger } = recordingLogger("error");
    let started: RemoteRoot<LightClientRoot> | undefined;
    const failures: Error[] = [];
    const options = {
        args: {
            placement,
            startMaxMs,
            lightClient: {
                chain,
                customPrecompiles
            }
        },
        local: {
            access: {
                requestNode,
                watchKeys: async () => undefined,
                repeatedKeys: async () => [],
                chainId: async () => RECORDED_CHAIN_ID
            },
            answerMaxMs: () => ANSWER_MAX_MS,
            lightClientStarted: (root: RemoteRoot<LightClientRoot>) => {
                started = root;
            },
            lightClientFailed: (error: Error) => {
                failures.push(error);
            }
        },
        logger
    };
    const hostRoot = owner
        ? await createRoot(LightClientHostRoot, {
              ...options,
              parent: owner,
              mode: "inline"
          })
        : await createRoot(LightClientHostRoot, options);
    if (!started) throw new Error("The light client root did not start");
    const { lightClient } = started.rpc;
    // as a provider does once the root started
    lightClient
        .servingChanged({ node: SERVING_NODE, areReadsLeftToNodes: false })
        .send();
    lightClient.subscribed(CALL_PROOF_SUBSCRIPTION, SERVING_NODE).send();
    await lightClient
        .pushed(CALL_PROOF_SUBSCRIPTION, peer3CallProofPush, Date.now())
        .request();
    return { hostRoot, lightClient, failures };
}
