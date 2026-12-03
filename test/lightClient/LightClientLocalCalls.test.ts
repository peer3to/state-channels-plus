// @distributed-requires: lightClient
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { expect } from "chai";
import { toBeHex, toQuantity } from "ethers";

/** The error a rejected JSON-RPC request carries, as the node gave it. */
function errorOf(failure: unknown): unknown {
    return (failure as { info?: { error?: unknown } }).info?.error;
}

describe("Light client calls with a gas limit, with value and that fail", function () {
    let fixture: LightClientProviderFixture | undefined;

    afterEach(async function () {
        await fixture?.stop();
        fixture = undefined;
    });

    it("answers a call with a gas limit well above what it needs from proven state, as the node does", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const { tx } = await fixture.probe("proofSize");
        const call = {
            from: tx.from,
            to: tx.to,
            data: tx.data,
            gas: toQuantity(400_000)
        };

        const answer = await provider.send("eth_call", [call, "latest"]);

        expect(answer).to.equal(
            await node.provider.send("eth_call", [call, "latest"])
        );
        expect(fixture.forwardedCount("eth_call")).to.equal(0);
        const { fromPushedState, withFallbackRead } =
            provider.lightClientCounters;
        expect(fromPushedState + withFallbackRead).to.equal(1);
    });

    it("answers a call whose proof size's gas is above its gas limit with the node's out of gas error", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const { tx } = await fixture.probe("proofSize");
        const call = {
            from: tx.from,
            to: tx.to,
            data: tx.data,
            gas: toQuantity(300_000)
        };
        const nodeError = await node.provider
            .send("eth_call", [call, "latest"])
            .then(() => undefined, errorOf);

        const localError = await provider
            .send("eth_call", [call, "latest"])
            .then(() => undefined, errorOf);

        expect(nodeError).to.have.property("message", "out of gas");
        expect(localError).to.deep.equal(nodeError);
        expect(fixture.forwardedCount("eth_call")).to.equal(0);
    });

    it("leaves to the node a call that needs gas within 5% of its gas limit, and counts it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const { tx } = await fixture.probe("proofSize");
        // the call needs about 340,000
        const call = {
            from: tx.from,
            to: tx.to,
            data: tx.data,
            gas: toQuantity(350_000)
        };

        const answer = await provider.send("eth_call", [call, "latest"]);

        expect(answer).to.equal(
            await node.provider.send("eth_call", [call, "latest"])
        );
        expect(fixture.forwardedCount("eth_call")).to.equal(1);
        expect(provider.lightClientCounters.leftToNodes).to.equal(1);
    });

    it("leaves to the node a call with a gas limit that reaches modexp, and counts it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { provider } = fixture;
        const { tx } = await fixture.probe("modexp");

        await provider.send("eth_call", [
            {
                from: tx.from,
                to: tx.to,
                data: tx.data,
                gas: toQuantity(200_000)
            },
            "latest"
        ]);

        expect(fixture.forwardedCount("eth_call")).to.equal(1);
        expect(provider.lightClientCounters.leftToNodes).to.equal(1);
    });

    it("answers a call with fee fields at zero locally, and sends the node one with a fee above zero", async function () {
        fixture = await LightClientProviderFixture.start();
        const { provider } = fixture;
        const { tx } = await fixture.probe("proofSize");
        const call = {
            from: tx.from,
            to: tx.to,
            data: tx.data,
            gas: toQuantity(400_000)
        };

        await provider.send("eth_call", [
            { ...call, gasPrice: "0x0" },
            "latest"
        ]);
        expect(fixture.forwardedCount("eth_call")).to.equal(0);
        await provider.send("eth_call", [
            { ...call, gasPrice: "0x1" },
            "latest"
        ]);

        expect(fixture.forwardedCount("eth_call")).to.equal(1);
    });

    it("answers a call that carries value to an account the chain holds from proven state, as the node does", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const call = {
            from: node.senderAddress,
            to: node.senderAddress,
            data: "0x",
            value: toBeHex(10n ** 12n)
        };

        const answer = await provider.send("eth_call", [call, "latest"]);

        expect(answer).to.equal(
            await node.provider.send("eth_call", [call, "latest"])
        );
        expect(fixture.forwardedCount("eth_call")).to.equal(0);
    });

    it("leaves to the node a call that carries value to an account that may not exist, and counts it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const call = {
            from: node.senderAddress,
            to: toBeHex(0xaa, 20),
            data: "0x",
            value: toBeHex(10n ** 12n)
        };

        const answer = await provider.send("eth_call", [call, "latest"]);

        expect(answer).to.equal(
            await node.provider.send("eth_call", [call, "latest"])
        );
        expect(fixture.forwardedCount("eth_call")).to.equal(1);
        expect(provider.lightClientCounters.leftToNodes).to.equal(1);
    });

    it("answers a call from an account without the value with the node's out of fund error", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const call = {
            from: toBeHex(0xbb, 20),
            to: node.senderAddress,
            data: "0x",
            value: toBeHex(10n ** 12n)
        };
        const nodeError = await node.provider
            .send("eth_call", [call, "latest"])
            .then(() => undefined, errorOf);

        const localError = await provider
            .send("eth_call", [call, "latest"])
            .then(() => undefined, errorOf);

        expect(nodeError).to.have.property("message", "evm error: OutOfFund");
        expect(localError).to.deep.equal(nodeError);
        expect(fixture.forwardedCount("eth_call")).to.equal(0);
    });
});
