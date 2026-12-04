// @spec-test-coverage-ignore: harness option contract test; the proxy that hides the light client methods is test infrastructure with no specification or implementation IDs
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import { JsonRpcSocket } from "@test/fixtures/lightClient/node/JsonRpcSocket";
import {
    isLightClientMethod,
    startProxyWithoutLightClient
} from "@test/fixtures/node/RpcNodeWithoutLightClient";
import { MathTestSession as TestSession } from "@test/harness";
import { slotNodeOrOwn } from "@test/utils/nodeInfra";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/** The peer whose RPC node lists no light client method, and the one whose node is listed as it is. */
const WITHOUT = 0;
const WITH = 1;

/** The methods the node at `url` lists; none when it does not serve `rpc_methods`, as Hardhat does not. */
async function methodsListedAt(url: string): Promise<string[]> {
    const socket = await JsonRpcSocket.open(url);
    try {
        return await socket
            .request<{ methods: string[] }>("rpc_methods")
            .then((listed) => listed.methods)
            .catch((): string[] => []);
    } finally {
        socket.close();
    }
}

/**
 * A peer's RPC node can be a proxy that lists no light client method, which
 * runs that peer without a light client whatever the test node serves.
 */
describe("Harness: RPC nodes without the light client", function () {
    it("lists a node's methods through the proxy without the light client's", async function () {
        const node = await slotNodeOrOwn();
        const proxy = await startProxyWithoutLightClient(node.url);
        try {
            const listedByNode = await methodsListedAt(node.url);
            expect(await methodsListedAt(proxy.url)).to.deep.equal(
                listedByNode.filter((method) => !isLightClientMethod(method))
            );
        } finally {
            await proxy.close();
            node.stop();
        }
    });

    it("a peer behind a proxy without the light client methods subscribes to no pushed state and has its node answer every chain read", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0, {
            rpcNodeProxiesByPeer: { [WITHOUT]: 1 },
            rpcNodeProxiesWithoutLightClient: { [WITHOUT]: [0] }
        });
        await h.transition.increment(1);
        const [proxy] = h.getRpcNodeProxies(WITHOUT);
        const counts = await h
            .control(h.getPeer(WITHOUT))
            .lightClient.getCounts()
            .request();

        // premise: the peer asked the node what it lists, and was answered
        expect(proxy.forwardedCount("rpc_methods")).to.be.greaterThan(0);
        expect(proxy.forwardedCount(LIGHT_CLIENT_METHODS.subscribe)).to.equal(
            0
        );
        expect(proxy.forwardedCount("eth_call")).to.be.greaterThan(0);
        expect(counts?.lightClient.fromPushedState).to.equal(0);
        expect(counts?.lightClient.withFallbackRead).to.equal(0);
    });

    it("a peer behind a proxy that lists the node's methods as they are runs the light client exactly when the node lists it", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0, {
            rpcNodeProxiesByPeer: { [WITH]: 1 }
        });
        await h.transition.increment(1);
        const [proxy] = h.getRpcNodeProxies(WITH);
        const nodeListsLightClient = (
            await methodsListedAt(proxy.url)
        ).includes(LIGHT_CLIENT_METHODS.subscribe);

        // premise: the peer asked the node what it lists
        expect(proxy.forwardedCount("rpc_methods")).to.be.greaterThan(0);
        await waitFor(
            () =>
                proxy.forwardedCount(LIGHT_CLIENT_METHODS.subscribe) > 0 ===
                nodeListsLightClient
        );
    });
});
