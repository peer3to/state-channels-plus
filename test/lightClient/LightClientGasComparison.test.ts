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

    it("records a revert as the simulation's outcome beside the node's error, an estimate that carries value and flags the record, a short proven balance as its own outcome and not a failure, and a pending block's estimate simulated at the proven block", async function () {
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

        expect(failure, "the revert's error").to.not.equal(undefined);
        expect(
            provider.gasComparisons,
            "compared after the revert"
        ).to.deep.equal({
            compared: 1,
            notLocal: 0,
            failed: 0
        });
        expect(provider.gasEstimates[0].local.kind, "revert").to.equal(
            "revert"
        );
        expect(provider.gasEstimates[0].node, "revert error").to.have.property(
            "error"
        );

        const valueTx = {
            from: node.senderAddress,
            to: node.senderAddress,
            data: "0x",
            value: toBeHex(10n ** 16n)
        };
        const direct = await node.provider.send("eth_estimateGas", [valueTx]);

        const answer = await provider.send("eth_estimateGas", [valueTx]);

        expect(answer, "the value's answer").to.equal(direct);
        expect(
            provider.gasComparisons,
            "compared after the value"
        ).to.deep.equal({
            compared: 2,
            notLocal: 0,
            failed: 0
        });
        const valueRecord = provider.gasEstimates[1];
        expect(valueRecord.value, "value flag").to.equal(true);
        expect(valueRecord.node, "value node answer").to.deep.equal({
            result: direct
        });
        if (valueRecord.local.kind !== "estimate")
            throw new Error("Expected a simulated estimate");
        // a transfer to an empty account: the base cost alone
        expect(valueRecord.local.gas, "value gas").to.equal(BASE_GAS);

        await provider
            .send("eth_estimateGas", [
                {
                    from: toBeHex(0xbb, 20),
                    to: node.senderAddress,
                    data: "0x",
                    value: toBeHex(10n ** 16n)
                }
            ])
            .then(
                () => undefined,
                () => undefined
            );

        expect(
            provider.gasComparisons,
            "compared after the short balance"
        ).to.deep.equal({
            compared: 3,
            notLocal: 0,
            failed: 0
        });
        expect(provider.gasEstimates[2].local, "short balance").to.deep.equal({
            kind: "balanceShort"
        });
        expect(
            provider.gasEstimates[2].value,
            "short balance value flag"
        ).to.equal(true);

        await provider.send("eth_estimateGas", [
            {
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
            },
            "pending"
        ]);

        // first, so a failed simulation shows its cause
        expect(fixture.loggedErrors(), "logged errors").to.deep.equal([]);
        expect(
            provider.gasComparisons,
            "compared after the pending block"
        ).to.deep.equal({
            compared: 4,
            notLocal: 0,
            failed: 0
        });
        expect(provider.gasEstimates[3].local.kind, "pending").to.equal(
            "estimate"
        );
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
