import type { EvmCustomPrecompileManifest } from "@/evm/EvmCustomPrecompiles";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { LightClientHostRoot } from "@/rpc/internal/roots/LightClientHostRoot";
import { sleep } from "@/utils";
import type { Logger } from "@/utils/logging/Logger";
import { CapturedWorkers } from "@test/fixtures/lightClient/CapturedWorkers";
import {
    answerPrecompileManifest,
    PRECOMPILE_ADDRESS
} from "@test/fixtures/lightClient/LightClientPrecompileManifests";
import { startOwnerRoot } from "@test/fixtures/lightClient/LightClientRootFixture";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { watchedLogger } from "@test/fixtures/lightClient/WatchedLogger";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { toBeHex } from "ethers";

const CONTRACT = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const STORAGE_READ = [CONTRACT, "0x0", "latest"];
const NODE_ANSWER = "0x1";
const PASS_DELAY_MS = 20;
const FAILED_READ = "Light client failed a read; asking the nodes";
const ROOT_ENDED =
    "Light client root ended; the nodes answer until a new one starts";
const ROOT_HUNG =
    "Light client root did not answer a ping; the nodes answer until a new one starts";
/** The block time of the hung-worker cases: long enough that a loaded host answers a ping within one. */
const PING_BLOCK_MS = 200;
/** How long the worker stays busy in the hung-worker case: well past four block times and a ping. */
const HANG_MS = 3_000;
const CHILD_ROOT_READY = "Child root ready";
/** The block time of the chain in the restart-wait case: the first wait after failed starts in a row. */
const WAIT_BLOCK_MS = 2_000;
const ENDPOINTS_LISTED = {
    result: {
        methods: [
            LIGHT_CLIENT_METHODS.subscribe,
            LIGHT_CLIENT_METHODS.unsubscribe
        ]
    }
};

describe("LightClientRpcProvider when the worker of its light client dies", function () {
    let node: ScriptedLightClientNode;
    let nodeProvider: RpcNodeProvider;
    let provider: LightClientRpcProvider;
    let entries: ReturnType<typeof watchedLogger>["entries"];
    let watch: ReturnType<typeof watchedLogger>["watch"];
    let logger: Logger;
    let captured: CapturedWorkers;

    beforeEach(async function () {
        node = await ScriptedLightClientNode.start();
        node.answerRequests("rpc_methods", ENDPOINTS_LISTED);
        const watched = watchedLogger();
        ({ logger, entries, watch } = watched);
        nodeProvider = new RpcNodeProvider(node.url, logger);
        await nodeProvider.firstAttempt;
        captured = CapturedWorkers.start();
        provider = new LightClientRpcProvider(
            [nodeProvider],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { blockTimeMs: () => PASS_DELAY_MS, dedicatedThread: true }
        );
    });

    afterEach(async function () {
        captured.stop();
        provider.destroy();
        await node.close();
    });

    function loggedErrors(): string[] {
        return entries()
            .filter((entry) => entry.level === "error")
            .map((entry) => entry.message);
    }

    it("answers a read in flight from the node, counts it failed and logs the loss of the root, then starts a new root for the next read", async function () {
        const release = node.holdRequests("chain_getHeader");
        const inFlight = provider.send("eth_getStorageAt", STORAGE_READ);
        await waitFor(() => node.requestCount("chain_getHeader") === 1);
        const worker = captured.workers.at(-1)!;

        await worker.terminate();

        expect(await inFlight).to.equal(NODE_ANSWER);
        expect(provider.lightClientCounters).to.deep.include({ failed: 1 });
        expect(loggedErrors()).to.include.members([ROOT_ENDED, FAILED_READ]);
        release();
        const workersBefore = captured.workers.length;

        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );

        expect(captured.workers.length).to.equal(workersBefore + 1);
        expect(node.requestCount("chain_getHeader")).to.equal(2);
    });

    it("has the nodes sync a followed channel again when a new root starts after the worker of the light client died", async function () {
        provider.followChannel(CONTRACT, toBeHex(0xa1, 32));
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("first subscription");
        await provider.send("eth_getStorageAt", STORAGE_READ);
        const resubscriptionsBefore =
            provider.pushedStateCounters.resubscriptions;

        await captured.workers.at(-1)!.terminate();
        await waitFor(() => loggedErrors().includes(ROOT_ENDED));
        await provider.send("eth_getStorageAt", STORAGE_READ);

        expect(provider.pushedStateCounters.resubscriptions).to.equal(
            resubscriptionsBefore + 1
        );
        await waitFor(() => node.subscribes.length === 2);
    });

    it("starts a new root at the next read when the worker dies before the provider has recorded the root", async function () {
        // the host root of the light client is reported ready to its owner after the root handed itself over, and before the provider records it
        const owner = await startOwnerRoot(logger);
        const ownedNode = new RpcNodeProvider(node.url, logger);
        await ownedNode.firstAttempt;
        provider.destroy();
        provider = new LightClientRpcProvider(
            [ownedNode],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { blockTimeMs: () => PASS_DELAY_MS, dedicatedThread: true, owner }
        );
        let ended = false;
        watch((entry) => {
            if (entry.message !== CHILD_ROOT_READY || ended) return;
            const [{ root }] = entry.meta as [{ root: string }];
            if (root !== LightClientHostRoot.name) return;
            ended = true;
            captured.workers
                .at(-1)!
                .emit("error", new Error("The worker died as it started"));
        });

        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );

        expect(ended).to.equal(true);
        expect(provider.lightClientCounters).to.deep.include({ failed: 1 });
        const workersBefore = captured.workers.length;
        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );
        expect(captured.workers.length).to.equal(workersBefore + 1);
        expect(node.requestCount("chain_getHeader")).to.equal(1);
        provider.destroy();
        await owner.dispose();
    });

    it("starts a root again at the next read after one failed start, and after a second failed start in a row leaves reads to the nodes for one block time before starting the next", async function () {
        const owner = await startOwnerRoot(logger);
        const ownedNode = new RpcNodeProvider(node.url, logger);
        await ownedNode.firstAttempt;
        provider.destroy();
        provider = new LightClientRpcProvider(
            [ownedNode],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { blockTimeMs: () => WAIT_BLOCK_MS, dedicatedThread: true, owner }
        );
        // every start fails: the worker dies as the root hands itself over
        watch((entry) => {
            if (entry.message !== CHILD_ROOT_READY) return;
            const [{ root }] = entry.meta as [{ root: string }];
            if (root !== LightClientHostRoot.name) return;
            captured.workers
                .at(-1)!
                .emit("error", new Error("The worker died as it started"));
        });
        const workersBefore = captured.workers.length;

        for (let read = 0; read < 2; read++)
            expect(
                await provider.send("eth_getStorageAt", STORAGE_READ)
            ).to.equal(NODE_ANSWER);
        expect(captured.workers.length).to.equal(workersBefore + 2);
        const errorsAfterFailedStarts = loggedErrors().length;
        for (let read = 0; read < 10; read++)
            expect(
                await provider.send("eth_getStorageAt", STORAGE_READ)
            ).to.equal(NODE_ANSWER);

        expect(captured.workers.length).to.equal(workersBefore + 2);
        expect(loggedErrors()).to.have.length(errorsAfterFailedStarts);
        expect(provider.lightClientCounters).to.deep.include({
            failed: 2,
            unsupported: 10
        });
        await sleep(WAIT_BLOCK_MS);
        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );
        expect(captured.workers.length).to.equal(workersBefore + 3);
        provider.destroy();
        await owner.dispose();
    });

    /** A provider with a block time of {@link PING_BLOCK_MS}, whose root runs `customPrecompiles`. */
    async function pingingProvider(
        customPrecompiles: EvmCustomPrecompileManifest[] = []
    ): Promise<LightClientRpcProvider> {
        // destroying the provider closes its node provider too
        provider.destroy();
        const ownedNode = new RpcNodeProvider(node.url, logger);
        await ownedNode.firstAttempt;
        return new LightClientRpcProvider(
            [ownedNode],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            {
                blockTimeMs: () => PING_BLOCK_MS,
                dedicatedThread: true,
                customPrecompiles
            }
        );
    }

    it("answers a call from the node when the worker of the light client hangs, ending its root once it misses a ping after four block times, then starts a new root for the next read", async function () {
        // the node proves the one block peer3CallProof recorded, so the call runs in the worker
        node.answerRequests("chain_getHeader", {
            result: peer3CallProof.header
        });
        node.answerRequests("state_getReadProof", {
            result: { at: peer3CallProof.hash, proof: peer3CallProof.proof }
        });
        provider = await pingingProvider([
            answerPrecompileManifest({ hangMs: HANG_MS })
        ]);
        const startedAt = Date.now();

        const answer = await provider.send("eth_call", [
            {
                from: peer3CallProof.sender,
                to: PRECOMPILE_ADDRESS,
                data: peer3CallProof.data
            },
            "latest"
        ]);

        expect(answer).to.equal(NODE_ANSWER);
        // answered before the worker came back: the missed ping ended the root
        expect(Date.now() - startedAt).to.be.below(HANG_MS);
        expect(loggedErrors()).to.include.members([ROOT_HUNG, FAILED_READ]);
        expect(provider.lightClientCounters).to.deep.include({ failed: 1 });
        const workersBefore = captured.workers.length;
        await provider.send("eth_getStorageAt", STORAGE_READ);
        expect(captured.workers.length).to.equal(workersBefore + 1);
    });

    it("keeps a root whose read waits on the node for longer than four block times, as the root answers each ping", async function () {
        provider = await pingingProvider();
        const release = node.holdRequests("chain_getHeader");
        const inFlight = provider.send("eth_getStorageAt", STORAGE_READ);
        await waitFor(() => node.requestCount("chain_getHeader") === 1);
        const workersBefore = captured.workers.length;

        // ten block times: two waits of four block times, each ending in a ping
        await sleep(10 * PING_BLOCK_MS);
        release();

        expect(await inFlight).to.equal(NODE_ANSWER);
        expect(loggedErrors()).to.not.include(ROOT_HUNG);
        await provider.send("eth_getStorageAt", STORAGE_READ);
        expect(captured.workers.length).to.equal(workersBefore);
    });
});
