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

    it("keeps the node's answer next to the simulation at the proven block, with its intrinsic gas, and answers with the simulation", async function () {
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

        expect(answer).to.equal(
            toBeHex(
                (provider.gasEstimates[0].local as { chain: { gas: number } })
                    .chain.gas
            )
        );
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

    it("simulates an estimate that carries value with it, and flags the record", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider } = fixture;
        const tx = {
            from: node.senderAddress,
            to: toBeHex(0xaa, 20),
            data: "0x",
            value: toBeHex(10n ** 16n)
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
        expect(record.value).to.equal(true);
        expect(record.node).to.deep.equal({ result: direct });
        if (record.local.kind !== "estimate")
            throw new Error("Expected a simulated estimate");
        // a transfer to an empty account: the base cost alone
        expect(record.local.gas).to.equal(BASE_GAS);
    });

    it("records an estimate whose sender's proven balance is short of the value as its own outcome, not as a failure", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { provider } = fixture;
        const tx = {
            from: toBeHex(0xbb, 20),
            to: toBeHex(0xaa, 20),
            data: "0x",
            value: toBeHex(10n ** 16n)
        };

        // the node refuses the transfer too
        await provider.send("eth_estimateGas", [tx]).then(
            () => undefined,
            () => undefined
        );

        expect(provider.gasComparisons).to.deep.equal({
            compared: 1,
            notLocal: 0,
            failed: 0
        });
        const [record] = provider.gasEstimates;
        expect(record.local).to.deep.equal({ kind: "balanceShort" });
        expect(record.value).to.equal(true);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("simulates an estimate asked at the pending block at the proven block", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider } = fixture;
        const abi = await numberStorageInterface();
        const address = await fixture.deployNumberStorage();
        const tx = {
            from: node.senderAddress,
            to: address,
            data: abi.encodeFunctionData("getValue"),
            // ethers names the nonce, which changes no gas
            nonce: toBeHex(
                await node.provider.getTransactionCount(
                    node.senderAddress,
                    "pending"
                )
            )
        };

        await provider.send("eth_estimateGas", [tx, "pending"]);

        expect(provider.gasComparisons).to.deep.equal({
            compared: 1,
            notLocal: 0,
            failed: 0
        });
        expect(provider.gasEstimates[0].local.kind).to.equal("estimate");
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

    it("keeps no record and asks the node nothing with the reads not compared", async function () {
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
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(0);
    });
});
