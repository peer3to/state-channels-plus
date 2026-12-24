import Clock from "@/Clock";
import type { EvmCustomPrecompileManifest } from "@/evm/EvmCustomPrecompiles";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import type { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";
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
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import { watchedLogger } from "@test/fixtures/lightClient/WatchedLogger";
import { restoreClock, stageBlockTime } from "@test/fixtures/StagedClock";
import { HANG_AFTER_ANSWER_MS } from "@test/fixtures/workerAnswerPrecompile";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { toBeHex } from "ethers";

const CONTRACT = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const STORAGE_READ = [CONTRACT, "0x0", "latest"];
const NODE_ANSWER = "0x1";
/** Long enough that a worker starts within the four block times a read waits for it, on a loaded host too. */
const START_BLOCK_MS = 5_000;
const FAILED_READ = "Light client failed a read; asking the nodes";
const ROOT_ENDED =
    "Light client root ended; the nodes answer until a new one starts";
const ROOT_HUNG =
    "Light client root did not answer a ping; the nodes answer until a new one starts";
/** The block time of the hung-worker cases once the root runs: long enough that a loaded host answers a ping within one. */
const PING_BLOCK_MS = 200;
/** How long the worker stays busy in the hung-worker case: well past four block times and a ping. */
const HANG_MS = 8_000;
const CHILD_ROOT_READY = "Child root ready";
/** The block time of the chain in the restart-wait case: the first wait after failed starts in a row. */
const WAIT_BLOCK_MS = 2_000;
const START_TAKES_LONG =
    "Light client root takes long to start; the nodes answer until it has started";
/** The block time of the case whose root never starts. */
const HELD_START_BLOCK_MS = 250;
const START_HUNG = "Light client root did not start in its bound; it was ended";
/** The block time as a start that never ends begins: 32 of them are less than {@link START_MIN_BOUND_MS}. */
const HUNG_START_BLOCK_MS = 50;
/** The least time of the case's starts, in place of the 60 s a provider gives one. */
const START_MIN_BOUND_MS = 2_000;
/** A call the hung worker hangs in. */
const HANGING_CALL = [
    {
        from: peer3CallProof.sender,
        to: PRECOMPILE_ADDRESS,
        data: peer3CallProof.data
    },
    "latest"
];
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
        await stageBlockTime(START_BLOCK_MS);
        provider = new LightClientRpcProvider(
            [nodeProvider],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { dedicatedThread: true }
        );
    });

    afterEach(async function () {
        await restoreClock();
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

    it("has the nodes sync a followed channel again when its subscribe was still unanswered as the new root started, and answers from the state pushed to it", async function () {
        const { contract, followedTopic, messages, blocks } =
            peer3PartitionPushes;
        provider.followChannel(contract, followedTopic);
        await waitFor(() => node.subscribes.length === 1);

        await captured.workers.at(-1)!.terminate();
        await waitFor(() => loggedErrors().includes(ROOT_ENDED));
        // starts the new root, which was not told of the subscription
        await provider.send("eth_getStorageAt", STORAGE_READ);
        node.subscribes[0].reply("asked before the new root");

        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("asked of the new root");
        for (const message of messages)
            node.notify("asked of the new root", message);
        await waitFor(
            () =>
                provider.pushedStateCounters.acceptedBlocks === messages.length
        );
        expect(
            await provider.send("eth_getStorageAt", [
                contract,
                "0x14",
                "latest"
            ])
        ).to.equal(blocks[messages.length - 1].storage["20"]);
        expect(provider.lightClientCounters.fromPushedState).to.equal(1);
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
            {
                dedicatedThread: true,
                owner
            }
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
        await stageBlockTime(WAIT_BLOCK_MS);
        const owner = await startOwnerRoot(logger);
        const ownedNode = new RpcNodeProvider(node.url, logger);
        await ownedNode.firstAttempt;
        provider.destroy();
        provider = new LightClientRpcProvider(
            [ownedNode],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            {
                dedicatedThread: true,
                owner
            }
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

    /**
     * A provider whose root has started, runs `customPrecompiles` and has
     * answered a read, with a block time of {@link PING_BLOCK_MS} from then on.
     */
    async function pingingProvider({
        customPrecompiles = [],
        dedicatedThread = true,
        owner
    }: {
        customPrecompiles?: EvmCustomPrecompileManifest[];
        dedicatedThread?: boolean;
        owner?: AInternalRpcRoot;
    } = {}): Promise<LightClientRpcProvider> {
        // destroying the provider closes its node provider too
        provider.destroy();
        const ownedNode = new RpcNodeProvider(node.url, logger);
        await ownedNode.firstAttempt;
        const started = new LightClientRpcProvider(
            [ownedNode],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            {
                dedicatedThread,
                owner,
                customPrecompiles
            }
        );
        await started.send("eth_getStorageAt", STORAGE_READ);
        await stageBlockTime(PING_BLOCK_MS);
        return started;
    }

    /** The node proves the one block peer3CallProof recorded, so {@link HANGING_CALL} runs in the worker. */
    function proveTheRecordedBlock(): void {
        node.answerRequests("chain_getHeader", {
            result: peer3CallProof.header
        });
        node.answerRequests("state_getReadProof", {
            result: { at: peer3CallProof.hash, proof: peer3CallProof.proof }
        });
    }

    it("answers a call from the node when the worker of the light client hangs, ending its root once it misses two pings after four block times, then starts a new root for a read once that worker has ended", async function () {
        proveTheRecordedBlock();
        provider = await pingingProvider({
            customPrecompiles: [answerPrecompileManifest({ hangMs: HANG_MS })]
        });
        const failedBefore = provider.lightClientCounters.failed;
        const startedAt = Date.now();

        const answer = await provider.send("eth_call", HANGING_CALL);

        expect(answer).to.equal(NODE_ANSWER);
        // answered before the worker came back: the missed pings ended the root
        expect(Date.now() - startedAt).to.be.below(HANG_MS);
        expect(loggedErrors()).to.include.members([ROOT_HUNG, FAILED_READ]);
        expect(loggedErrors()).to.not.include(ROOT_ENDED);
        expect(provider.lightClientCounters.failed).to.equal(failedBefore + 1);
        const workersBefore = captured.workers.length;
        await waitFor(() => captured.workers.at(-1)!.threadId === -1);
        await provider.send("eth_getStorageAt", STORAGE_READ);
        expect(captured.workers.length).to.equal(workersBefore + 1);
    });

    it("starts no second worker while a hung one runs: a call that hangs its worker, sent three times, leaves one hung worker, and the nodes answer", async function () {
        proveTheRecordedBlock();
        provider = await pingingProvider({
            customPrecompiles: [answerPrecompileManifest({ hangMs: HANG_MS })]
        });
        const hung = captured.workers.at(-1)!;
        const workersBefore = captured.workers.length;
        const { failed, unsupported } = provider.lightClientCounters;

        for (let call = 0; call < 3; call++)
            expect(await provider.send("eth_call", HANGING_CALL)).to.equal(
                NODE_ANSWER
            );

        expect(hung.threadId).to.not.equal(-1);
        expect(captured.workers.length).to.equal(workersBefore);
        expect(provider.lightClientCounters).to.deep.include({
            failed: failed + 1,
            unsupported: unsupported + 2
        });
        expect(
            loggedErrors().filter((message) => message === ROOT_HUNG)
        ).to.have.length(1);
    });

    it("lets the root's owner be disposed while a call hangs the worker and the root is not yet declared hung, and answers the call from the node", async function () {
        proveTheRecordedBlock();
        const owner = await startOwnerRoot(logger);
        provider = await pingingProvider({
            customPrecompiles: [answerPrecompileManifest({ hangMs: HANG_MS })],
            owner
        });
        const hung = captured.workers.at(-1)!;
        const startedAt = Date.now();
        const inFlight = provider.send("eth_call", HANGING_CALL);
        await sleep(PING_BLOCK_MS);
        expect(loggedErrors()).to.not.include(ROOT_HUNG);

        await owner.dispose();

        expect(await inFlight).to.equal(NODE_ANSWER);
        expect(Date.now() - startedAt).to.be.below(HANG_MS);
        expect(hung.threadId).to.not.equal(-1);
        expect(
            loggedErrors().filter((message) => message === ROOT_HUNG)
        ).to.have.length(1);
        await waitFor(() => hung.threadId === -1);
    });

    it("lets the root's owner be disposed when the worker hangs with no request in flight", async function () {
        proveTheRecordedBlock();
        const owner = await startOwnerRoot(logger);
        provider = await pingingProvider({
            customPrecompiles: [
                answerPrecompileManifest({ hangAfterAnswerMs: HANG_MS })
            ],
            owner
        });
        const hung = captured.workers.at(-1)!;
        const failedBefore = provider.lightClientCounters.failed;
        await provider.send("eth_call", HANGING_CALL);
        expect(provider.lightClientCounters.failed).to.equal(failedBefore);
        // the hang begins once the answer has left the worker
        await sleep(2 * HANG_AFTER_ANSWER_MS);
        const disposedFrom = Date.now();

        await owner.dispose();

        expect(Date.now() - disposedFrom).to.be.below(
            HANG_MS - 2 * HANG_AFTER_ANSWER_MS
        );
        expect(hung.threadId).to.not.equal(-1);
        expect(loggedErrors()).to.include(ROOT_HUNG);
        await waitFor(() => hung.threadId === -1);
    });

    it("ends a start that takes longer than its bound with one error, takes it as a failed start, and starts a new root once starts are no longer held", async function () {
        provider.destroy();
        const ownedNode = new RpcNodeProvider(node.url, logger);
        await ownedNode.firstAttempt;
        provider = new LightClientRpcProvider(
            [ownedNode],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            {
                dedicatedThread: true,
                rootStartMinBoundMs: START_MIN_BOUND_MS
            }
        );
        captured.holdsStarts = true;
        const hungStarts = () =>
            loggedErrors().filter((message) => message === START_HUNG).length;
        const readsFromTheNode = async () =>
            expect(
                await provider.send("eth_getStorageAt", STORAGE_READ)
            ).to.equal(NODE_ANSWER);

        for (const start of [1, 2]) {
            await stageBlockTime(HUNG_START_BLOCK_MS);
            const startedAt = Date.now();
            await readsFromTheNode();
            expect(captured.workers).to.have.length(start);
            // a failed start is measured in the block time of the moment it fails
            await stageBlockTime(WAIT_BLOCK_MS);
            await waitFor(() => hungStarts() === start);
            expect(Date.now() - startedAt).to.be.at.least(
                START_MIN_BOUND_MS - 1
            );
            // its worker still runs: no other start
            await readsFromTheNode();
            expect(captured.workers).to.have.length(start);
            await captured.workers[start - 1].terminate();
        }
        // the second failed start in a row: no third for one block time
        await readsFromTheNode();
        expect(captured.workers).to.have.length(2);

        captured.holdsStarts = false;
        await stageBlockTime(START_BLOCK_MS);
        await sleep(WAIT_BLOCK_MS);
        await readsFromTheNode();

        expect(captured.workers).to.have.length(3);
        expect(hungStarts()).to.equal(2);
        // the new root took the read; the node proves nothing here
        expect(provider.lightClientCounters.failed).to.equal(1);
    });

    it("answers every read in flight on a hung root from the node, and lets the root's owner be disposed before the worker comes back", async function () {
        proveTheRecordedBlock();
        const owner = await startOwnerRoot(logger);
        provider = await pingingProvider({
            customPrecompiles: [answerPrecompileManifest({ hangMs: HANG_MS })],
            owner
        });
        const hung = captured.workers.at(-1)!;
        const startedAt = Date.now();

        const answers = await Promise.all([
            provider.send("eth_call", HANGING_CALL),
            provider.send("eth_call", HANGING_CALL)
        ]);
        provider.destroy();
        await owner.dispose();

        expect(answers).to.deep.equal([NODE_ANSWER, NODE_ANSWER]);
        expect(Date.now() - startedAt).to.be.below(HANG_MS);
        // the worker still hangs; it ends itself once it comes back and finds its connection closed
        expect(hung.threadId).to.not.equal(-1);
        await waitFor(() => hung.threadId === -1);
    });

    it("has the nodes sync a followed channel into the new root after the root hung with a push and a read pending, and answers from the state pushed to it", async function () {
        const { contract, followedTopic, messages, blocks } =
            peer3PartitionPushes;
        proveTheRecordedBlock();
        provider = await pingingProvider({
            customPrecompiles: [answerPrecompileManifest({ hangMs: HANG_MS })]
        });
        provider.followChannel(contract, followedTopic);
        await waitFor(() => node.subscribes.length === 1);
        node.subscribes[0].reply("before the hang");
        const hanging = provider.send("eth_call", HANGING_CALL);
        await sleep(PING_BLOCK_MS);
        node.notify("before the hang", messages[0]);
        expect(await hanging).to.equal(NODE_ANSWER);
        expect(loggedErrors()).to.include(ROOT_HUNG);

        // no root may start while the worker runs: the node pushes to nobody
        await sleep(3 * PING_BLOCK_MS);
        await provider.send("eth_getStorageAt", STORAGE_READ);
        expect(captured.workers.at(-1)!.threadId).to.not.equal(-1);
        expect(node.requestCount(LIGHT_CLIENT_METHODS.unsubscribe)).to.equal(1);
        expect(node.subscribes).to.have.length(1);

        await waitFor(() => captured.workers.at(-1)!.threadId === -1);
        // starts the new root, which opens the subscription again
        await provider.send("eth_getStorageAt", STORAGE_READ);
        await waitFor(() => node.subscribes.length === 2);
        node.subscribes[1].reply("after the hang");
        for (const message of messages) node.notify("after the hang", message);
        await waitFor(
            () =>
                provider.pushedStateCounters.acceptedBlocks === messages.length
        );
        const fromPushedState = provider.lightClientCounters.fromPushedState;

        expect(
            await provider.send("eth_getStorageAt", [
                contract,
                "0x14",
                "latest"
            ])
        ).to.equal(blocks[messages.length - 1].storage["20"]);
        expect(provider.lightClientCounters.fromPushedState).to.equal(
            fromPushedState + 1
        );
    });

    it("answers reads from the node once a root has not started in four block times, says so once, and waits no more for that start", async function () {
        await stageBlockTime(HELD_START_BLOCK_MS);
        provider.destroy();
        const ownedNode = new RpcNodeProvider(node.url, logger);
        await ownedNode.firstAttempt;
        provider = new LightClientRpcProvider(
            [ownedNode],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { dedicatedThread: true }
        );
        captured.holdsStarts = true;
        const startedAt = Date.now();

        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );
        const firstTookMs = Date.now() - startedAt;
        const secondAt = Date.now();
        expect(await provider.send("eth_getStorageAt", STORAGE_READ)).to.equal(
            NODE_ANSWER
        );

        expect(firstTookMs).to.be.at.least(4 * HELD_START_BLOCK_MS - 1);
        expect(Date.now() - secondAt).to.be.below(4 * HELD_START_BLOCK_MS);
        expect(provider.lightClientCounters).to.deep.include({
            failed: 0,
            unsupported: 2
        });
        expect(loggedErrors()).to.deep.equal([]);
        expect(
            entries().filter((entry) => entry.message === START_TAKES_LONG)
        ).to.have.length(1);
        expect(captured.workers).to.have.length(1);
        provider.destroy();
        await captured.workers[0].terminate();
    });

    it("keeps a root whose read waits on the node for longer than four block times, as the root answers each ping", async function () {
        provider = await pingingProvider();
        const headersBefore = node.requestCount("chain_getHeader");
        const release = node.holdRequests("chain_getHeader");
        const inFlight = provider.send("eth_getStorageAt", STORAGE_READ);
        await waitFor(
            () => node.requestCount("chain_getHeader") === headersBefore + 1
        );
        const workersBefore = captured.workers.length;

        // ten block times: two waits of four block times, each ending in a ping
        await sleep(10 * PING_BLOCK_MS);
        release();

        expect(await inFlight).to.equal(NODE_ANSWER);
        expect(loggedErrors()).to.not.include(ROOT_HUNG);
        await provider.send("eth_getStorageAt", STORAGE_READ);
        expect(captured.workers.length).to.equal(workersBefore);
    });

    /**
     * Holds a read past four block times and blocks this thread past a whole
     * block time right after the ping is sent, so that the ping's timer is due
     * before its answer is read. The root must be kept.
     */
    async function assertStalledThreadKeepsRoot(
        dedicatedThread: boolean
    ): Promise<void> {
        let stalls = 0;
        provider = await pingingProvider({ dedicatedThread });
        const headersBefore = node.requestCount("chain_getHeader");
        const release = node.holdRequests("chain_getHeader");
        const inFlight = provider.send("eth_getStorageAt", STORAGE_READ);
        await waitFor(
            () => node.requestCount("chain_getHeader") === headersBefore + 1
        );
        // the read's own wait has its block time: the next one asked for is the ping's
        const getBlockSpanMs = Clock.getBlockSpanMs;
        Clock.getBlockSpanMs = (blocks) => {
            Clock.getBlockSpanMs = getBlockSpanMs;
            stalls++;
            // runs once the ping is sent and its timer is set
            queueMicrotask(() => {
                const until = Date.now() + 2 * PING_BLOCK_MS;
                while (Date.now() < until);
            });
            return getBlockSpanMs(blocks);
        };

        try {
            await waitFor(() => stalls === 1);
        } finally {
            Clock.getBlockSpanMs = getBlockSpanMs;
        }
        await sleep(3 * PING_BLOCK_MS);
        release();

        expect(await inFlight).to.equal(NODE_ANSWER);
        expect(loggedErrors()).to.not.include(ROOT_HUNG);
    }

    it("keeps a root in a worker whose ping goes unread because this thread is busy for longer than a block time", async function () {
        await assertStalledThreadKeepsRoot(true);
    });

    it("keeps a root in this thread whose ping goes unread because the thread is busy for longer than a block time", async function () {
        await assertStalledThreadKeepsRoot(false);
    });
});
