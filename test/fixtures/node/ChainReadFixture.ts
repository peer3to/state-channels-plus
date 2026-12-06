// @spec-test-coverage-ignore: node-backed fixture that triggers readChain; declarations live in chainRead.test.ts
import { testAccount } from "./IsolatedHardhatNode";
import {
    newProvider,
    type ProxiedNodes,
    withProxiedNodes
} from "./RpcNodesFixture";
import MultiRpcProvider from "@/evm/p2pRuntime/rpcNodes/MultiRpcProvider";
import { readChain } from "@/utils/chainRead";

/** What `readChain` throws for one `eth_call` the proxied node answers (or fails) in a staged way. */
async function failureOfCall(
    stage: (context: ProxiedNodes, provider: MultiRpcProvider) => void,
    executionFailureMessages?: readonly string[]
): Promise<unknown> {
    let failure: unknown;
    await withProxiedNodes(
        1,
        async (context) => {
            const provider = newProvider(context.nodes, context.logger);
            const funded = (await testAccount(context.node, 0)).address;
            stage(context, provider);
            failure = await readChain(() =>
                provider.call({ to: funded, data: "0x" })
            ).then(
                () => undefined,
                (error: unknown) => error
            );
        },
        { executionFailureMessages }
    );
    return failure;
}

/** The node answers the call with a revert that carries data (Hardhat's answer). */
export function failureOfRevertWithData(): Promise<unknown> {
    return failureOfCall(({ proxies }) =>
        proxies[0].revertNextRequestInternally("eth_call")
    );
}

/** The node answers the call with -32000 "header not found". */
export function failureOfHeaderNotFound(): Promise<unknown> {
    return failureOfCall(({ proxies }) =>
        proxies[0].rejectRequests("eth_call", {
            code: -32000,
            message: "header not found"
        })
    );
}

/** The node answers the call with a -32000 error it gives every time: insufficient funds. */
export function failureOfFixedNodeAnswer(): Promise<unknown> {
    return failureOfCall(({ proxies }) =>
        proxies[0].rejectRequests("eth_call", {
            code: -32000,
            message: "insufficient funds for gas * price + value"
        })
    );
}

/** The node answers the call with -32005 limit exceeded, as a rate-limiting endpoint does. */
export function failureOfLimitExceeded(): Promise<unknown> {
    return failureOfCall(({ proxies }) =>
        proxies[0].rejectRequests("eth_call", {
            code: -32005,
            message: "limit exceeded"
        })
    );
}

/** The node answers the call with -32603 and no revert data. */
export function failureOfInternalErrorWithoutData(): Promise<unknown> {
    return failureOfCall(({ proxies }) =>
        proxies[0].rejectRequests("eth_call", {
            code: -32603,
            message: "Internal error"
        })
    );
}

/** The node answers the call with out of gas, a failed execution the provider lists. */
export function failureOfListedOutOfGas(): Promise<unknown> {
    return failureOfCall(
        ({ proxies }) =>
            proxies[0].rejectRequests("eth_call", {
                code: -32603,
                message: "out of gas"
            }),
        ["out of gas"]
    );
}

/** The node answers the call with -32002 resource unavailable. */
export function failureOfResourceUnavailable(): Promise<unknown> {
    return failureOfCall(({ proxies }) =>
        proxies[0].rejectRequests("eth_call", {
            code: -32002,
            message: "resource unavailable"
        })
    );
}

/** The node answers the call with 4003, a Substrate node's unknown block. */
export function failureOfUnknownBlock(): Promise<unknown> {
    return failureOfCall(({ proxies }) =>
        proxies[0].rejectRequests("eth_call", {
            code: 4003,
            message: "Unknown block"
        })
    );
}

/** The provider was destroyed before the call. */
export function failureOfDestroyedProvider(): Promise<unknown> {
    return failureOfCall((_context, provider) => provider.destroy());
}

/** No node is reachable and the provider stopped reconnecting. */
export function failureOfStoppedProvider(): Promise<unknown> {
    return failureOfCall(({ proxies }, provider) => {
        proxies[0].cut();
        provider.stopReconnecting();
    });
}
