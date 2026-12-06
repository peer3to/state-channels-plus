// @spec-test-coverage-ignore: harness option contract test; the proxy that hides the light client methods is test infrastructure with no specification or implementation IDs
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

/** The peer whose RPC node lists no light client method. */
const WITHOUT = 0;

/**
 * A peer's RPC node can be a proxy that lists no light client method, which
 * runs that peer without a light client whatever the test node serves.
 */
describe("Harness: RPC nodes without the light client", function () {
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
});
