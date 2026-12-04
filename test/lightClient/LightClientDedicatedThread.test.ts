// @distributed-requires: lightClient
import { CapturedWorkers } from "@test/fixtures/lightClient/CapturedWorkers";
import { PARTITION_CONTRACT } from "@test/fixtures/lightClient/LightClientNodeFixture";
import { decodeAnswer } from "@test/fixtures/lightClient/LightClientPrecompileManifests";
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { numberStorageInterface } from "@test/fixtures/lightClient/LightClientProxyRecords";
import { startOwnerRoot } from "@test/fixtures/lightClient/LightClientRootFixture";
import { watchedLogger } from "@test/fixtures/lightClient/WatchedLogger";
import { WORKER_ASYNC_CRASH_MESSAGE } from "@test/fixtures/workerAnswerPrecompile";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { Contract, toBeHex } from "ethers";
import path from "node:path";

const CHANNEL_A = toBeHex(0xa1, 32);
const FAILED_READ = "Light client failed a read; asking the nodes";
const SUBSCRIBE = "lightClient_subscribeStorage";
const ROOT_REPORTED_ERROR = "Light client root reported an error";
const ROOT_ENDED =
    "Light client root ended; the nodes answer until a new one starts";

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
            withFallbackRead: 1,
            failed: 0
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
            leftToNodes: 0,
            failed: 0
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
            leftToNodes: 0,
            failed: 0
        });
    });

    it("answers a read in flight from the nodes when the worker of the light client dies, and starts a new one for the next read", async function () {
        captured = CapturedWorkers.start();
        fixture = await LightClientProviderFixture.start({
            dedicatedThread: true
        });
        const { node, provider, proxy } = fixture;
        const abi = await numberStorageInterface();
        const first = await fixture.deployNumberStorage();
        const second = await fixture.deployNumberStorage();
        await node.transact(first, abi.encodeFunctionData("setValue", [42n]));
        await node.transact(second, abi.encodeFunctionData("setValue", [7n]));
        expect(await new Contract(first, abi, provider).getValue()).to.equal(
            42n
        );
        const worker = captured.workers.at(-1)!;
        const proofsBefore = proxy.forwardedCount("state_getReadProof");
        const release = proxy.holdRequests("state_getReadProof");
        const inFlight = new Contract(second, abi, provider).getValue();
        await waitFor(
            () => proxy.forwardedCount("state_getReadProof") > proofsBefore
        );

        await worker.terminate();

        // the nodes answer the read the worker took with it
        expect(await inFlight).to.equal(7n);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 1,
            failed: 1
        });
        expect(fixture.loggedErrorMessages()).to.include.members([
            ROOT_ENDED,
            FAILED_READ
        ]);
        release();
        const workersBefore = captured.workers.length;

        // the next read starts a new root, which answers it
        expect(await new Contract(first, abi, provider).getValue()).to.equal(
            42n
        );

        expect(captured.workers.length).to.equal(workersBefore + 1);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 2,
            failed: 1
        });
    });

    it("starts a new root for the next read when the worker of the light client died before the provider recorded the root", async function () {
        captured = CapturedWorkers.start();
        // the host root is reported ready to its owner after the root handed itself over, and before the provider records it
        const { logger, watch } = watchedLogger();
        let ended = false;
        watch((entry) => {
            const [meta] = entry.meta as [{ root?: string }?];
            if (
                entry.message !== "Child root ready" ||
                meta?.root !== "LightClientHostRoot" ||
                ended
            )
                return;
            ended = true;
            captured!.workers
                .at(-1)!
                .emit("error", new Error("The worker died as it started"));
        });
        const owner = await startOwnerRoot(logger);
        try {
            fixture = await LightClientProviderFixture.start({
                dedicatedThread: true,
                owner
            });
            const { node, provider } = fixture;
            const abi = await numberStorageInterface();
            const storage = await fixture.deployNumberStorage();
            await node.transact(
                storage,
                abi.encodeFunctionData("setValue", [42n])
            );
            const contract = new Contract(storage, abi, provider);

            // the node answers the read the dead root cannot
            expect(await contract.getValue()).to.equal(42n);
            expect(ended).to.equal(true);
            expect(provider.lightClientCounters).to.deep.include({
                failed: 1
            });
            const workersBefore = captured.workers.length;

            // the next read starts a new root, which answers it
            expect(await contract.getValue()).to.equal(42n);

            expect(captured.workers.length).to.equal(workersBefore + 1);
            expect(provider.lightClientCounters).to.deep.include({
                failed: 1,
                withFallbackRead: 1
            });
        } finally {
            await fixture?.stop();
            fixture = undefined;
            await owner.dispose();
        }
    });

    it("has the nodes sync the followed channel into the new root after the worker of the light client died", async function () {
        captured = CapturedWorkers.start();
        fixture = await LightClientProviderFixture.start({
            dedicatedThread: true
        });
        const { node, provider, proxy } = fixture;
        const followed = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(followed, CHANNEL_A);
        const receipt = await node.readWriteLog(followed, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        expect(await provider.getStorage(followed, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(provider.lightClientCounters.fromPushedState).to.equal(1);
        const subscribesBefore = proxy.forwardedCount(SUBSCRIBE);
        const acceptedBefore = provider.pushedStateCounters.acceptedBlocks;

        await captured.workers.at(-1)!.terminate();
        await waitFor(() =>
            fixture!.loggedErrorMessages().includes(ROOT_ENDED)
        );
        // the next read starts the new root, which holds nothing yet
        expect(await provider.getStorage(followed, 10)).to.equal(
            toBeHex(7, 32)
        );

        // the subscription is opened again and its sync fills the new root
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) > subscribesBefore);
        await waitFor(
            () => provider.pushedStateCounters.acceptedBlocks > acceptedBefore
        );
        const before = provider.lightClientCounters.fromPushedState;
        expect(await provider.getStorage(followed, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(provider.lightClientCounters.fromPushedState).to.equal(
            before + 1
        );
    });

    it("logs an error the worker of the light client reports and goes on with the same root", async function () {
        captured = CapturedWorkers.start();
        const precompile = "0x0000000000000000000000000000000000000abc";
        fixture = await LightClientProviderFixture.start({
            dedicatedThread: true,
            customPrecompiles: [
                {
                    address: precompile,
                    module: path.resolve(
                        __dirname,
                        "../fixtures/workerAnswerPrecompile.ts"
                    ),
                    options: {
                        expectedData: "0x1234",
                        value: "42",
                        // a rejection nothing handles, in the worker of the root
                        crashAsync: true
                    }
                }
            ]
        });
        const { provider } = fixture;
        const call = () => provider.call({ to: precompile, data: "0x1234" });

        // the precompile runs in the worker of the root, which reports its rejection
        expect(decodeAnswer(await call())).to.deep.equal({
            value: 42n,
            isMainThread: false
        });
        await waitFor(() =>
            fixture!
                .loggedErrors()
                .some(
                    ({ message, meta }) =>
                        message === ROOT_REPORTED_ERROR &&
                        meta.some(
                            (entry) =>
                                entry?.error?.message ===
                                WORKER_ASYNC_CRASH_MESSAGE
                        )
                )
        );
        const workers = captured.workers.length;

        // the root is kept: the next read has no new worker, and it ran there
        expect(decodeAnswer(await call())).to.deep.equal({
            value: 42n,
            isMainThread: false
        });

        expect(captured.workers.length).to.equal(workers);
        expect(fixture.loggedErrorMessages()).to.not.include(ROOT_ENDED);
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 0,
            failed: 0
        });
    });
});
