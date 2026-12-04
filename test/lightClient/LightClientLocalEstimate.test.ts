// @distributed-requires: lightClient
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { numberStorageInterface } from "@test/fixtures/lightClient/LightClientProxyRecords";
import { expect } from "chai";
import { toBeHex, toQuantity } from "ethers";

/** The headroom the signers add to an estimate (`GAS_ESTIMATE_HEADROOM_PERCENT`). */
const HEADROOM = 1.3;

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

    it("answers a call to a contract with much code with an estimate that, with the headroom, covers the gas used the gas test node recorded, and is not below 0.95 of it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { tx, recorded } = await fixture.probe("proofSize");

        const answer = Number(
            await fixture.provider.send("eth_estimateGas", [tx])
        );

        expect(answer * HEADROOM).to.be.at.least(recorded.gasUsed);
        expect(answer).to.be.at.least(0.95 * recorded.gasUsed);
    });

    it("answers a CALL with an estimate that, with the headroom, covers the gas used the gas test node recorded, and is not below 0.95 of it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { tx, recorded } = await fixture.probe("call");

        const answer = Number(
            await fixture.provider.send("eth_estimateGas", [tx])
        );

        expect(answer * HEADROOM).to.be.at.least(recorded.gasUsed);
        expect(answer).to.be.at.least(0.95 * recorded.gasUsed);
    });

    it("answers a call with much calldata with the EIP-7623 floor", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();
        // 20,068 bytes of calldata: 61 zero and 20,007 non-zero ones
        const data = abi.encodeFunctionData("setState", [
            "0x" + "ff".repeat(20_000)
        ]);

        const answer = await provider.send("eth_estimateGas", [
            { from: node.senderAddress, to: address, data }
        ]);

        // 21,000 + 10 x (61 + 4 x 20,007)
        expect(answer).to.equal(toQuantity(821_890));
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(0);
    });

    it("leaves an estimate that reverts locally to the node, answers with the error the node gives, and counts it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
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

        expect(answeredError).to.deep.equal(nodeError);
        expect(answeredError).to.have.property(
            "message",
            "VM Exception while processing transaction: revert not today"
        );
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        const { fromPushedState, withFallbackRead, leftToNodes } =
            provider.lightClientCounters;
        expect(fromPushedState + withFallbackRead).to.equal(0);
        expect(leftToNodes).to.equal(1);
    });

    it("answers an estimate that reverts locally with the node's estimate when the node does not revert, as when the node's pending block is past the light client's head", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();
        proxy.answerNextRequest("eth_estimateGas", toQuantity(54_321));

        const answer = await provider.send("eth_estimateGas", [
            {
                from: node.senderAddress,
                to: address,
                data: abi.encodeFunctionData("revertWithMessage", ["not today"])
            }
        ]);

        expect(answer).to.equal(toQuantity(54_321));
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters.leftToNodes).to.equal(1);
    });

    it("leaves a creation to the node and counts it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const tx = { from: node.senderAddress, data: "0x00" };
        const direct = await node.provider.send("eth_estimateGas", [tx]);

        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(answer).to.equal(direct);
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters.leftToNodes).to.equal(1);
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

    it("leaves a value transfer from an account without that balance to the node, which answers it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const tx = {
            from: toBeHex(0xbb, 20),
            to: toBeHex(0xaa, 20),
            data: "0x",
            value: toBeHex(10n ** 16n)
        };
        const direct = await node.provider.send("eth_estimateGas", [tx]);

        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(answer).to.equal(direct);
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters.leftToNodes).to.equal(1);
    });

    it("leaves an estimate to the node and counts it when the node serves no light client endpoints", async function () {
        fixture = await LightClientProviderFixture.start({
            withoutEndpoints: true
        });
        const { provider } = fixture;
        const { tx, recorded } = await fixture.probe("sstoreNew");

        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(Number(answer)).to.be.at.least(recorded.gasUsed);
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters.unsupported).to.equal(1);
    });

    it("leaves an estimate to the node, logs an error and counts the failure when a proof is refused", async function () {
        fixture = await LightClientProviderFixture.start();
        const { provider, proxy } = fixture;
        const { tx } = await fixture.probe("sstoreNew");

        // the first proof, of the block's environment, decides nothing
        proxy.answerNextRequest("state_getReadProof", { proof: [] });
        await provider.send("eth_estimateGas", [tx]);

        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        expect(provider.lightClientCounters.failed).to.equal(1);
        expect(fixture.loggedErrorMessages()).to.deep.equal([
            "Light client failed a gas simulation"
        ]);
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
