// @spec-test-coverage-ignore: test-owned proxy that lists a node's methods without the light client's; executable evidence belongs to its calling test declarations
import { RpcNodeProxy } from "./RpcNodeProxy";
import { JsonRpcSocket } from "@test/fixtures/lightClient/node/JsonRpcSocket";

/** A JSON-RPC method name a node lists in its `rpc_methods` answer. */
type ListedMethod = string;

/** The prefix of every light client method (`lightClient_subscribeStorage`, ...). */
const LIGHT_CLIENT_METHOD_PREFIX = "lightClient_";

/** The methods the node at `nodeUrl` lists; none when it does not serve `rpc_methods`, as Hardhat does not. */
async function listedMethods(nodeUrl: string): Promise<ListedMethod[]> {
    const socket = await JsonRpcSocket.open(nodeUrl);
    try {
        return await socket
            .request<{ methods: ListedMethod[] }>("rpc_methods")
            .then((listed) => listed.methods)
            .catch((): ListedMethod[] => []);
    } finally {
        socket.close();
    }
}

/**
 * Makes `proxy` answer `rpc_methods` with `methods` less those `isHidden`
 * names, as a node without them would; the SDK's provider takes the nodes it
 * reads that list from as without those endpoints.
 */
export function answerMethodsWithout(
    proxy: RpcNodeProxy,
    methods: readonly ListedMethod[],
    isHidden: (method: ListedMethod) => boolean
): void {
    proxy.answerRequests("rpc_methods", {
        methods: methods.filter((method) => !isHidden(method))
    });
}

/**
 * A proxy in front of the node at `nodeUrl` that lists no light client
 * method, so a provider behind it answers no chain read itself and starts no
 * light client root. The node, and every other client of it, is untouched.
 * The caller closes the proxy.
 */
export async function startProxyWithoutLightClient(
    nodeUrl: string
): Promise<RpcNodeProxy> {
    const proxy = await RpcNodeProxy.start(nodeUrl);
    try {
        answerMethodsWithout(
            proxy,
            await listedMethods(nodeUrl),
            isLightClientMethod
        );
        return proxy;
    } catch (error) {
        await proxy.close();
        throw error;
    }
}

/** Whether `method` is one of the light client's. */
export function isLightClientMethod(method: ListedMethod): boolean {
    return method.startsWith(LIGHT_CLIENT_METHOD_PREFIX);
}
