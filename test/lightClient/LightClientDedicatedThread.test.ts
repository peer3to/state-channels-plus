// @distributed-requires: lightClient
import { CapturedWorkers } from "@test/fixtures/lightClient/CapturedWorkers";
import { PARTITION_CONTRACT } from "@test/fixtures/lightClient/LightClientNodeFixture";
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { numberStorageInterface } from "@test/fixtures/lightClient/LightClientProxyRecords";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { Contract, toBeHex } from "ethers";

const CHANNEL_A = toBeHex(0xa1, 32);

describe("Light client root placement", function () {
    let fixture: LightClientProviderFixture | undefined;
    let captured: CapturedWorkers | undefined;

    afterEach(async function () {
        captured?.stop();
        captured = undefined;
        await fixture?.stop();
        fixture = undefined;
    });

    it("answers a read from pushed state while a call waits for a node's proof", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const abi = await numberStorageInterface();
        const storage = await fixture.deployNumberStorage();
        await node.transact(storage, abi.encodeFunctionData("setValue", [42n]));
        const followed = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(followed, CHANNEL_A);
        const receipt = await node.readWriteLog(followed, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        const proofsBefore = proxy.forwardedCount("state_getReadProof");
        const release = proxy.holdRequests("state_getReadProof", 1);

        // the storage contract is not the followed one: its code needs the node's proof
        const waiting = new Contract(storage, abi, provider).getValue();
        await waitFor(
            () =>
                proxy.forwardedCount("state_getReadProof") === proofsBefore + 1
        );
        expect(await provider.getStorage(followed, 10)).to.equal(
            toBeHex(7, 32)
        );
        release();

        expect(await waiting).to.equal(42n);
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1,
            withFallbackRead: 1
        });
    });

    it("starts the light client root in a worker when the configuration names no placement", async function () {
        captured = CapturedWorkers.start();
        fixture = await LightClientProviderFixture.start({
            withoutPlacement: true
        });
        const { node, provider } = fixture;
        const abi = await numberStorageInterface();
        const storage = await fixture.deployNumberStorage();
        await node.transact(storage, abi.encodeFunctionData("setValue", [42n]));
        const workersBefore = captured.workers.length;

        expect(await new Contract(storage, abi, provider).getValue()).to.equal(
            42n
        );

        expect(captured.workers.length).to.equal(workersBefore + 1);
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 0
        });
    });

    it("keeps the light client root in the thread of the chain access when the placement is off", async function () {
        captured = CapturedWorkers.start();
        fixture = await LightClientProviderFixture.start({
            dedicatedThread: false
        });
        const { node, provider } = fixture;
        const abi = await numberStorageInterface();
        const storage = await fixture.deployNumberStorage();
        await node.transact(storage, abi.encodeFunctionData("setValue", [42n]));
        const workersBefore = captured.workers.length;

        expect(await new Contract(storage, abi, provider).getValue()).to.equal(
            42n
        );

        expect(captured.workers.length).to.equal(workersBefore);
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 0
        });
    });
});
