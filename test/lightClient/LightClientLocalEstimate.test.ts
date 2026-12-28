// @distributed-requires: lightClient
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { numberStorageInterface } from "@test/fixtures/lightClient/LightClientProxyRecords";
import { expect } from "chai";
import { toQuantity } from "ethers";

describe("Light client gas estimates answered locally", function () {
    let fixture: LightClientProviderFixture | undefined;

    afterEach(async function () {
        await fixture?.stop();
        fixture = undefined;
    });

    it("answers an estimate with the simulation at the chain's prices, as the gas used the gas test node recorded, and asks the node nothing", async function () {
        fixture = await LightClientProviderFixture.start();
        const { provider } = fixture;
        const { tx, recorded } = await fixture.probe("sstoreNew");

        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(answer).to.equal(toQuantity(recorded.gasUsed));
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(0);
        const { fromPushedState, withFallbackRead, leftToNodes } =
            provider.lightClientCounters;
        expect(fromPushedState + withFallbackRead).to.equal(1);
        expect(leftToNodes).to.equal(0);
    });

    it("leaves an estimate that reverts locally to the node and counts it, answering with the error the node gives, or with the node's estimate when the node does not revert, as when the node's pending block is past the light client's head", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();
        const tx = {
            from: node.senderAddress,
            to: address,
            data: abi.encodeFunctionData("revertWithMessage", ["not today"])
        };
        const errorOf = (failure: unknown) =>
            (failure as { info: { error: unknown } }).info.error;
        const nodeError = await node.provider
            .send("eth_estimateGas", [tx])
            .then(() => undefined, errorOf);

        const answeredError = await provider
            .send("eth_estimateGas", [tx])
            .then(() => undefined, errorOf);

        expect(answeredError, "the node's error").to.deep.equal(nodeError);
        expect(answeredError, "the node's error message").to.have.property(
            "message",
            "VM Exception while processing transaction: revert not today"
        );
        expect(
            fixture.forwardedCount("eth_estimateGas"),
            "forwarded after the error"
        ).to.equal(1);
        expect(fixture.loggedErrors(), "logged errors").to.deep.equal([]);
        expect(
            provider.lightClientCounters,
            "counted after the error"
        ).to.deep.equal({
            fromPushedState: 0,
            withFallbackRead: 0,
            leftToNodes: 1,
            failed: 0,
            unsupported: 0
        });

        proxy.answerNextRequest("eth_estimateGas", toQuantity(54_321));

        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(answer, "the node's estimate").to.equal(toQuantity(54_321));
        expect(
            fixture.forwardedCount("eth_estimateGas"),
            "forwarded after the estimate"
        ).to.equal(2);
        expect(
            provider.lightClientCounters.leftToNodes,
            "left to the node after the estimate"
        ).to.equal(2);
    });

    it("leaves a call that reaches modexp to the node, whose minimum price the local hardfork lacks, and counts it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { provider } = fixture;
        const { tx, recorded } = await fixture.probe("modexp");

        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(answer).to.equal(toQuantity(recorded.estimate));
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters.leftToNodes).to.equal(1);
    });

    it("asks the node too with the reads compared, keeps its answer, and returns the simulation's", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { provider } = fixture;
        const { tx, recorded } = await fixture.probe("sstoreNew");

        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(answer).to.equal(toQuantity(recorded.gasUsed));
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        expect(provider.gasComparisons.compared).to.equal(1);
        expect(provider.gasEstimates[0].node).to.deep.equal({
            result: toQuantity(recorded.estimate)
        });
    });

    it("returns the node's error for an estimate that reverts locally with the reads compared, and compares no read", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();

        const failure = await provider
            .send("eth_estimateGas", [
                {
                    from: node.senderAddress,
                    to: address,
                    data: abi.encodeFunctionData("revertWithMessage", [
                        "not today"
                    ])
                }
            ])
            .then(
                () => undefined,
                (error: unknown) =>
                    (error as { info: { error: unknown } }).info.error
            );

        expect(failure).to.have.property(
            "message",
            "VM Exception while processing transaction: revert not today"
        );
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters.leftToNodes).to.equal(1);
        expect(provider.readComparisons).to.deep.equal({
            matched: 0,
            differed: 0,
            notCompared: 0
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });
});
