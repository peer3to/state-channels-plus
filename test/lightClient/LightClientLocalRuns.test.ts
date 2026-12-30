// @distributed-requires: lightClient
import { TRANSIENT_STORAGE_CONTRACT } from "@test/fixtures/lightClient/LightClientNodeFixture";
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { proofKeyCounts } from "@test/fixtures/lightClient/LightClientProxyRecords";
import { expect } from "chai";
import { Contract, toBeHex, ZeroAddress } from "ethers";
import { ethers } from "hardhat";

/** Enough for the probe's deployment. */
const LARGE_GAS = 9_000_000n;
const PROOF_REQUESTS = ["state_getReadProof"];

describe("Light client local runs", function () {
    let fixture: LightClientProviderFixture | undefined;

    afterEach(async function () {
        await fixture?.stop();
        fixture = undefined;
    });

    it("keeps nothing a reverted sub-call wrote, as the node runs it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const address = await node.deploy(factory.bytecode, LARGE_GAS);
        await node.transact(
            address,
            factory.interface.encodeFunctionData("setValue", [5n])
        );
        const local = new Contract(address, factory.interface, provider);
        const remote = new Contract(address, factory.interface, node.provider);

        expect(await local.valueAfterRevertedWrite.staticCall(9n)).to.equal(
            await remote.valueAfterRevertedWrite.staticCall(9n)
        );
        expect(await local.value()).to.equal(5n);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 2,
            leftToNodes: 0
        });
    });

    it("runs a call that carries value to an account that holds some, and answers the balances the node answers", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const address = await node.deploy(factory.bytecode, LARGE_GAS);
        // the chain keeps its existential deposit back from an account that held nothing
        const receiver = await node.deployStoreAndLogContract();
        await node.store(
            receiver,
            toBeHex(1, 32),
            toBeHex(1, 32),
            1_000_000_000_000n
        );
        const call = {
            from: node.senderAddress,
            to: address,
            data: factory.interface.encodeFunctionData("forward", [receiver]),
            value: 1_000_000_000_000n
        };

        expect(await provider.call(call)).to.equal(
            await node.provider.call(call)
        );
        const held = await provider.getBalance(receiver);
        expect(held).to.be.greaterThan(0n);
        expect(held).to.equal(await node.provider.getBalance(receiver));
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 0,
            withFallbackRead: 2
        });
        expect(fixture.forwardedCount("eth_call")).to.equal(0);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("clears transient storage between calls", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const probe = await node.deploy(TRANSIENT_STORAGE_CONTRACT);
        const store = { to: probe, data: toBeHex(7, 32) };
        const load = { to: probe, data: "0x" };

        expect(await provider.call(store)).to.equal(toBeHex(7, 32));
        expect(await node.provider.call(store)).to.equal(toBeHex(7, 32));
        expect(await provider.call(load)).to.equal(toBeHex(0, 32));
        expect(await node.provider.call(load)).to.equal(toBeHex(0, 32));
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 2
        });
    });

    it("runs a contract the call created, also after a sub-call reverted", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const address = await node.deploy(factory.bytecode, LARGE_GAS);
        const local = new Contract(address, factory.interface, provider);
        const remote = new Contract(address, factory.interface, node.provider);

        expect(await local.createThenRevertInside.staticCall()).to.equal(42n);
        expect(await remote.createThenRevertInside.staticCall()).to.equal(42n);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 1,
            leftToNodes: 0
        });
    });

    it("leaves no code where a frame that reverted created a contract", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const address = await node.deploy(factory.bytecode, LARGE_GAS);
        const local = new Contract(address, factory.interface, provider);
        const remote = new Contract(address, factory.interface, node.provider);
        const salt = toBeHex(7, 32);

        expect(
            await local.codeSizeAfterRevertedCreate.staticCall(salt)
        ).to.equal(0n);
        expect(
            await remote.codeSizeAfterRevertedCreate.staticCall(salt)
        ).to.equal(0n);
        expect(provider.lightClientCounters.leftToNodes).to.equal(0);
    });

    it("refuses code over the size limit and runs only the precompiles the chain serves, as the node does", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const address = await node.deploy(factory.bytecode, LARGE_GAS);
        const local = new Contract(address, factory.interface, provider);
        const remote = new Contract(address, factory.interface, node.provider);

        expect(await local.createOverSizeLimit.staticCall()).to.equal(
            ZeroAddress
        );
        expect(await remote.createOverSizeLimit.staticCall()).to.equal(
            ZeroAddress
        );
        // ecrecover is served; KZG point evaluation, BLS12-381 G1 addition,
        // P-256 verification and the console are plain accounts on the chain
        for (const target of [
            "0x0000000000000000000000000000000000000001",
            "0x000000000000000000000000000000000000000a",
            "0x000000000000000000000000000000000000000b",
            "0x0000000000000000000000000000000000000100",
            "0x000000000000000000636F6e736F6c652e6c6f67"
        ])
            expect(
                [...(await local.callWithoutInput.staticCall(target))],
                target
            ).to.deep.equal([
                ...(await remote.callWithoutInput.staticCall(target))
            ]);
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 0
        });
    });

    it("asks the node to prove two slots of a call, one in each request, has the node run a call that needs a third, and logs the three", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const address = await node.deploy(factory.bytecode, LARGE_GAS);
        await node.transact(
            address,
            factory.interface.encodeFunctionData("link", [5n])
        );
        const local = new Contract(address, factory.interface, provider);
        const sent = fixture.proxy.forwardedRequests.length;

        expect(await local.sumOf([0n, 1n])).to.equal(3n);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 1,
            leftToNodes: 0
        });
        // the slots end the call: each is asked for in a request of its own
        expect(proofKeyCounts(fixture, sent).slice(-2)).to.deep.equal([1, 1]);
        expect(fixture.loggedWarningMessages()).to.deep.equal([]);

        const sentBefore = fixture.proxy.forwardedRequests.length;
        expect(await local.sumOf([2n, 3n, 4n])).to.equal(12n);
        expect(proofKeyCounts(fixture, sentBefore).slice(-2)).to.deep.equal([
            1, 1
        ]);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 1,
            leftToNodes: 1
        });
        expect(provider.leftToNodesFor).to.deep.equal({ missingSlots: 1 });
        expect(fixture.forwardedCount("eth_call")).to.equal(1);
        const warnings = fixture.loggedWarnings();
        expect(warnings.map(({ message }) => message)).to.deep.equal([
            "Light client lacks storage slots; an RPC node runs the call"
        ]);
        const [{ missing, ...call }] = warnings[0].meta as [
            { missing: string }
        ];
        expect(call).to.deep.include({
            method: "eth_call",
            contractAddress: address.toLowerCase()
        });
        expect(missing).to.match(/ at block \d+: /);
        const named = missing.split(": ")[1].split(", ");
        expect(named).to.have.length(3);
        for (const slot of named)
            expect(slot).to.match(
                new RegExp(`^${address}:0x[0-9a-f]{64}$`, "i")
            );
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("has the node run an estimate that needs a third slot, and logs the three", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const address = await node.deploy(factory.bytecode, LARGE_GAS);
        await node.transact(
            address,
            factory.interface.encodeFunctionData("link", [5n])
        );
        const request = {
            to: address,
            data: factory.interface.encodeFunctionData("sumOf", [[2n, 3n, 4n]])
        };

        expect(await provider.send("eth_estimateGas", [request])).to.equal(
            await node.provider.send("eth_estimateGas", [request])
        );

        expect(provider.leftToNodesFor).to.deep.equal({ missingSlots: 1 });
        expect(fixture.forwardedCount("eth_estimateGas")).to.equal(1);
        const warnings = fixture.loggedWarnings();
        expect(warnings.map(({ message }) => message)).to.deep.equal([
            "Light client lacks storage slots; an RPC node runs the call"
        ]);
        const [{ method, missing }] = warnings[0].meta as [
            { method: string; missing: string }
        ];
        expect(method).to.equal("eth_estimateGas");
        expect(missing.split(": ")[1].split(", ")).to.have.length(3);
    });

    it("runs a call that needs many slots of a contract followed whole from the pushes alone, slots no log named and empty ones included", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const address = await node.deploy(factory.bytecode, LARGE_GAS);
        const link = (length: bigint) =>
            node.transact(
                address,
                factory.interface.encodeFunctionData("link", [length])
            );
        const local = new Contract(address, factory.interface, provider);
        await link(5n);
        await fixture.followContract(ZeroAddress, [address]);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);

        // from the contract itself, so that the run reads no other account
        const caller = { from: address };
        expect(await local.sumOf([0n, 1n, 2n, 3n, 4n], caller)).to.equal(15n);

        // slots written after the subscription's first message, and one never written
        const more = await link(8n);
        await fixture.pushedThrough(more.blockNumber);
        expect(await local.sumOf([5n, 6n, 7n, 100n], caller)).to.equal(21n);

        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 2,
            withFallbackRead: 0,
            leftToNodes: 0
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });
});
