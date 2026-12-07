// @distributed-requires: lightClient
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { expect } from "chai";
import { toBeHex } from "ethers";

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

    it("answers a call that carries value to an account the chain holds from proven state, as the node does, and with the node's out of fund error from an account without the value, and leaves to the node a call that carries value to an account that may not exist, and counts it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const heldCall = {
            from: node.senderAddress,
            to: node.senderAddress,
            data: "0x",
            value: toBeHex(10n ** 12n)
        };

        const heldAnswer = await provider.send("eth_call", [
            heldCall,
            "latest"
        ]);

        expect(heldAnswer, "held account's answer").to.equal(
            await node.provider.send("eth_call", [heldCall, "latest"])
        );
        expect(
            fixture.forwardedCount("eth_call"),
            "forwarded after the held account"
        ).to.equal(0);

        const poorCall = {
            from: toBeHex(0xbb, 20),
            to: node.senderAddress,
            data: "0x",
            value: toBeHex(10n ** 12n)
        };
        const nodeError = await node.provider
            .send("eth_call", [poorCall, "latest"])
            .then(() => undefined, errorOf);

        const localError = await provider
            .send("eth_call", [poorCall, "latest"])
            .then(() => undefined, errorOf);

        expect(nodeError, "the node's out of fund error").to.have.property(
            "message",
            "evm error: OutOfFund"
        );
        expect(localError, "the local out of fund error").to.deep.equal(
            nodeError
        );
        expect(
            fixture.forwardedCount("eth_call"),
            "forwarded after the account without the value"
        ).to.equal(0);

        const newAccountCall = {
            from: node.senderAddress,
            to: toBeHex(0xaa, 20),
            data: "0x",
            value: toBeHex(10n ** 12n)
        };

        const newAccountAnswer = await provider.send("eth_call", [
            newAccountCall,
            "latest"
        ]);

        expect(newAccountAnswer, "the new account's answer").to.equal(
            await node.provider.send("eth_call", [newAccountCall, "latest"])
        );
        expect(
            fixture.forwardedCount("eth_call"),
            "forwarded after the account that may not exist"
        ).to.equal(1);
        expect(
            provider.lightClientCounters.leftToNodes,
            "left to the node"
        ).to.equal(1);
    });
});
