// @distributed-requires: lightClient
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { numberStorageInterface } from "@test/fixtures/lightClient/LightClientProxyRecords";
import { expect } from "chai";
import { toBeHex } from "ethers";

/** Gas of a transaction that calls nothing: the base cost. */
const BASE_GAS = 21_000;

describe("Light client gas comparison", function () {
    let fixture: LightClientProviderFixture | undefined;

    afterEach(async function () {
        await fixture?.stop();
        fixture = undefined;
    });

    it("simulates an estimate at the proven block with its intrinsic gas, and returns the node's answer unchanged", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();
        const tx = {
            from: node.senderAddress,
            to: address,
            data: abi.encodeFunctionData("getValue")
        };
        const direct = await node.provider.send("eth_estimateGas", [tx]);

        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(answer).to.equal(direct);
        expect(provider.gasComparisons).to.deep.equal({
            compared: 1,
            notLocal: 0,
            failed: 0
        });
        const [record] = provider.gasEstimates;
        expect(provider.gasEstimates).to.have.length(1);
        expect(record.params).to.deep.equal({
            from: tx.from,
            to: tx.to,
            data: tx.data,
            value: undefined
        });
        expect(record.node).to.deep.equal({ result: direct });
        expect(record.block).to.be.a("number");
        if (record.local.kind !== "estimate")
            throw new Error("Expected a simulated estimate");
        // the selector has four non-zero bytes: 21,000 + 4 x 16
        expect(record.local.intrinsic).to.equal(21_064);
        expect(record.local.execution).to.be.greaterThan(0);
        expect(record.local.gas).to.equal(
            record.local.intrinsic + record.local.execution
        );
        expect(record.local.floor).to.equal(BASE_GAS + 10 * 4 * 4);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("raises a call with much calldata to the EIP-7623 floor", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();
        // 20,068 bytes of calldata: 61 zero and 20,007 non-zero ones
        const data = abi.encodeFunctionData("setState", [
            "0x" + "ff".repeat(20_000)
        ]);

        await provider.send("eth_estimateGas", [
            { from: node.senderAddress, to: address, data }
        ]);

        const [record] = provider.gasEstimates;
        if (record.local.kind !== "estimate")
            throw new Error("Expected a simulated estimate");
        expect(record.local.intrinsic).to.equal(
            BASE_GAS + 61 * 4 + 20_007 * 16
        );
        expect(record.local.floor).to.equal(BASE_GAS + 10 * (61 + 20_007 * 4));
        expect(record.local.intrinsic + record.local.execution).to.be.lessThan(
            record.local.floor
        );
        expect(record.local.gas).to.equal(record.local.floor);
    });

    it("charges the access list in the intrinsic gas", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();

        await provider.send("eth_estimateGas", [
            {
                from: node.senderAddress,
                to: address,
                data: abi.encodeFunctionData("getValue"),
                accessList: [{ address, storageKeys: [toBeHex(0, 32)] }]
            }
        ]);

        const [record] = provider.gasEstimates;
        if (record.local.kind !== "estimate")
            throw new Error("Expected a simulated estimate");
        // 21,064 + 2,400 for the address + 1,900 for the key
        expect(record.local.intrinsic).to.equal(25_364);
    });

    it("records the revert of a call as the simulation's outcome beside the node's error", async function () {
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
                (error: unknown) => error
            );

        expect(failure).to.not.equal(undefined);
        expect(provider.gasComparisons).to.deep.equal({
            compared: 1,
            notLocal: 0,
            failed: 0
        });
        const [record] = provider.gasEstimates;
        expect(record.local.kind).to.equal("revert");
        expect(record.node).to.have.property("error");
    });

    it("records an estimate that carries value as not simulated, and the node still answers it", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider } = fixture;
        const tx = {
            from: node.senderAddress,
            to: node.senderAddress,
            data: "0x",
            value: "0x1"
        };
        const direct = await node.provider.send("eth_estimateGas", [tx]);

        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(answer).to.equal(direct);
        expect(provider.gasComparisons).to.deep.equal({
            compared: 0,
            notLocal: 1,
            failed: 0
        });
        const [record] = provider.gasEstimates;
        expect(record.local.kind).to.equal("notLocal");
        expect(record.block).to.equal(undefined);
        expect(record.node).to.deep.equal({ result: direct });
    });

    it("records a creation estimate as not simulated", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider } = fixture;

        await provider.send("eth_estimateGas", [
            { from: node.senderAddress, data: "0x00" }
        ]);

        expect(provider.gasComparisons).to.deep.equal({
            compared: 0,
            notLocal: 1,
            failed: 0
        });
        expect(provider.gasEstimates[0].local.kind).to.equal("notLocal");
    });

    it("records an estimate as failed when a proof is refused during its simulation, and the node still answers it", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider, proxy } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();
        const tx = {
            from: node.senderAddress,
            to: address,
            data: abi.encodeFunctionData("getValue")
        };
        const direct = await node.provider.send("eth_estimateGas", [tx]);

        // the first proof, of the block's environment, decides nothing
        proxy.answerNextRequest("state_getReadProof", { proof: [] });
        const answer = await provider.send("eth_estimateGas", [tx]);

        expect(answer).to.equal(direct);
        expect(provider.gasComparisons).to.deep.equal({
            compared: 0,
            notLocal: 0,
            failed: 1
        });
        expect(provider.gasEstimates[0].local.kind).to.equal("failed");
        expect(fixture.loggedErrorMessages()).to.deep.equal([
            "Light client failed a gas simulation"
        ]);
    });

    it("runs no simulation and keeps no record with the reads not compared", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();

        await provider.send("eth_estimateGas", [
            {
                from: node.senderAddress,
                to: address,
                data: abi.encodeFunctionData("getValue")
            }
        ]);

        expect(provider.gasComparisons).to.deep.equal({
            compared: 0,
            notLocal: 0,
            failed: 0
        });
        expect(provider.gasEstimates).to.deep.equal([]);
        expect(provider.lightClientCounters).to.deep.equal({
            fromPushedState: 0,
            withFallbackRead: 0,
            leftToNodes: 0,
            failed: 0,
            unsupported: 0
        });
    });
});
