import type { EvmCustomPrecompileManifest } from "@/evm/EvmCustomPrecompiles";
import { ChainReadFailedError } from "@/evm/p2pRuntime/rpcNodes/ChainReadFailedError";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import type { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";
import { LightClientHostRoot } from "@/rpc/internal/roots/LightClientHostRoot";
import { sleep } from "@/utils";
import type { Logger } from "@/utils/logging/Logger";
import { CapturedFatals } from "@test/fixtures/CapturedFatals";
import { CapturedWorkers } from "@test/fixtures/lightClient/CapturedWorkers";
import {
    answerPrecompileManifest,
    PRECOMPILE_ADDRESS
} from "@test/fixtures/lightClient/LightClientPrecompileManifests";
import { startOwnerRoot } from "@test/fixtures/lightClient/LightClientRootFixture";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { watchedLogger } from "@test/fixtures/lightClient/WatchedLogger";
import {
    afterPortMessage,
    watchPortMessages
} from "@test/fixtures/runtimeRpc/SentPortMessage";
import { restoreClock, stageBlockTime } from "@test/fixtures/StagedClock";
import { WORKER_ASYNC_CRASH_MESSAGE } from "@test/fixtures/workerAnswerPrecompile";
import { rejectionOf } from "@test/utils/rejectionOf";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { toQuantity } from "ethers";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** A read the node proves on request. */
const PROVEN_READ = [peer3CallProof.sender, "latest"];
const RECORDED_BLOCK = toQuantity(peer3CallProof.number);
const ROOT_HUNG = "Light client root did not answer a ping";
const START_HUNG = "Light client root did not start in its bound; it was ended";
const CHILD_ROOT_READY = "Child root ready";
/** How often the root is pinged. */
const BLOCK_MS = 200;
/** The agreement time of the hung-worker cases: long enough that a loaded host answers a ping within it. */
const AGREEMENT_MS = 1_500;
/** How much earlier than asked a timer may run by the wall clock. */
const TIMER_SLACK_MS = 5;
/** How long the worker stays busy in the hung-worker cases: well past a ping and its bound. */
const HANG_MS = 8_000;
/** The bound of a start that never ends. */
const HELD_START_MAX_MS = 500;
/** A call of the precompile, which hangs the worker or rejects in it as its options say. */
const PRECOMPILE_CALL = [
    {
        from: peer3CallProof.sender,
        to: PRECOMPILE_ADDRESS,
        data: peer3CallProof.data
    },
    "latest"
];

describe("LightClientRpcProvider when the worker of its light client dies, hangs or reports an error", function () {
    let node: ScriptedLightClientNode;
    let provider: LightClientRpcProvider;
    let owner: AInternalRpcRoot | undefined;
    let entries: ReturnType<typeof watchedLogger>["entries"];
    let watch: ReturnType<typeof watchedLogger>["watch"];
    let logger: Logger;
    let captured: CapturedWorkers;
    let fatals: CapturedFatals;
    let markDirectory: string;
    /** Made by the answer precompile as it begins to hang its worker. */
    let hangMarkPath: string;

    beforeEach(async function () {
        markDirectory = mkdtempSync(path.join(tmpdir(), "hung-worker-"));
        hangMarkPath = path.join(markDirectory, "hangs");
        node = await ScriptedLightClientNode.start();
        node.serveRecordedBlock();
        ({ logger, entries, watch } = watchedLogger());
        captured = CapturedWorkers.start();
        fatals = CapturedFatals.start();
        await stageBlockTime(BLOCK_MS);
        owner = undefined;
    });

    afterEach(async function () {
        await restoreClock();
        captured.stop();
        provider.destroy();
        await owner?.dispose();
        await node.close();
        await fatals.stop();
        rmSync(markDirectory, { recursive: true });
        // a worker that hung ends itself once it comes back
        await waitFor(() =>
            captured.workers.every(({ threadId }) => threadId === -1)
        );
    });

    /** Makes the provider of the test, whose root runs `customPrecompiles`. */
    async function createProvider({
        customPrecompiles,
        rootStartMaxMs
    }: {
        customPrecompiles?: EvmCustomPrecompileManifest[];
        rootStartMaxMs?: number;
    } = {}): Promise<void> {
        const nodeProvider = new RpcNodeProvider(node.url, logger);
        await nodeProvider.firstAttempt;
        provider = new LightClientRpcProvider(
            [nodeProvider],
            logger,
            PEER3_LIGHT_CLIENT_CHAIN,
            { owner, customPrecompiles, rootStartMaxMs }
        );
        provider.setAgreementTime(AGREEMENT_MS);
    }

    function loggedErrors(): string[] {
        return entries()
            .filter((entry) => entry.level === "error")
            .map((entry) => entry.message);
    }

    /** Every read fails with one ChainReadFailedError, which was reported fatal once; no worker was started after the first. */
    async function assertEndedOnce(): Promise<void> {
        await waitFor(() => fatals.errors.length > 0);
        const [failure] = fatals.errors;
        expect(failure).to.be.instanceOf(ChainReadFailedError);
        for (let read = 0; read < 2; read++)
            expect(
                await rejectionOf(provider.send("eth_blockNumber", []))
            ).to.equal(failure);
        expect(fatals.errors).to.deep.equal([failure]);
        expect(captured.workers).to.have.length(1);
        expect(node.requestCount("eth_blockNumber")).to.equal(0);
    }

    it("fails a read in flight and ends the runtime once when the worker dies, without asking the node the read or starting a new worker", async function () {
        await createProvider();
        node.holdRequests("state_getReadProof");
        const inFlight = rejectionOf(
            provider.send("eth_getBalance", PROVEN_READ)
        );
        await waitFor(() => node.requestCount("state_getReadProof") === 1);

        await captured.workers[0].terminate();

        expect(await inFlight).to.be.instanceOf(ChainReadFailedError);
        await assertEndedOnce();
        expect(node.requestCount("eth_getBalance")).to.equal(0);
    });

    it("ends the runtime once when the worker dies with no read in flight", async function () {
        await createProvider();
        expect(await provider.send("eth_blockNumber", [])).to.equal(
            RECORDED_BLOCK
        );

        await captured.workers[0].terminate();

        await assertEndedOnce();
    });

    it("ends the runtime once when the worker reports an error nothing in it handled, though the worker lives on", async function () {
        await createProvider({
            // answers the call, and then rejects a promise nothing handles
            customPrecompiles: [answerPrecompileManifest({ crashAsync: true })]
        });
        await provider.send("eth_call", PRECOMPILE_CALL);

        await assertEndedOnce();

        const { cause } = fatals.errors[0] as ChainReadFailedError;
        expect((cause as Error).message).to.equal(WORKER_ASYNC_CRASH_MESSAGE);
        expect(captured.workers[0].threadId).to.not.equal(-1);
    });

    it("ends the runtime once when the worker dies before the provider has recorded the root", async function () {
        // the host root is reported ready to its owner after the root handed itself over, and before the provider records it
        owner = await startOwnerRoot(logger);
        await createProvider();
        let hasEnded = false;
        watch((entry) => {
            if (entry.message !== CHILD_ROOT_READY || hasEnded) return;
            const [{ root }] = entry.meta as [{ root: string }];
            if (root !== LightClientHostRoot.name) return;
            hasEnded = true;
            captured.workers[0].emit(
                "error",
                new Error("The worker died as it started")
            );
        });

        expect(
            await rejectionOf(provider.send("eth_blockNumber", []))
        ).to.be.instanceOf(ChainReadFailedError);

        expect(hasEnded).to.equal(true);
        await assertEndedOnce();
    });

    it("asks the node for its endpoints again when its socket reopened while the worker started, and leaves the read to it once it lists none", async function () {
        captured.holdsStarts = true;
        await createProvider();
        const read = provider.send("eth_getBalance", PROVEN_READ);
        await waitFor(() => captured.workers.length === 1);
        node.answerRequests("rpc_methods", { result: { methods: [] } });
        node.answerRequests("eth_getBalance", { result: "0x2a" });
        const connections = node.requestCount("eth_chainId");

        node.dropSockets();
        await waitFor(() => node.requestCount("eth_chainId") > connections);
        captured.releaseStarts();

        expect(await read).to.equal("0x2a");
        expect(node.requestCount("rpc_methods")).to.equal(2);
        expect(node.requestCount("lightClient_subscribeStorage")).to.equal(0);
        expect(loggedErrors()).to.deep.equal([]);
        expect(fatals.errors).to.deep.equal([]);
    });

    it("ends the runtime once when the worker does not start in its bound", async function () {
        captured.holdsStarts = true;
        await createProvider({ rootStartMaxMs: HELD_START_MAX_MS });

        expect(
            await rejectionOf(provider.send("eth_blockNumber", []))
        ).to.be.instanceOf(ChainReadFailedError);

        await assertEndedOnce();
        expect(
            loggedErrors().filter((message) => message === START_HUNG)
        ).to.have.length(1);
        await captured.workers[0].terminate();
    });

    it("ends the runtime once when the worker does not answer a ping within the agreement time, and fails every read in flight before the worker comes back", async function () {
        await createProvider({
            customPrecompiles: [
                answerPrecompileManifest({ hangMs: HANG_MS, hangMarkPath })
            ]
        });
        const pings = watchPortMessages('"method":"ping"');
        const hanging = rejectionOf(provider.send("eth_call", PRECOMPILE_CALL));
        await waitFor(() => existsSync(hangMarkPath));

        const failures = await Promise.all([
            hanging,
            rejectionOf(provider.send("eth_getBalance", PROVEN_READ))
        ]);
        const failedAt = Date.now();
        pings.stop();

        // the last ping had the whole agreement time
        const last = pings.sentAt.at(-1)!;
        expect(failedAt - last).to.be.at.least(AGREEMENT_MS - TIMER_SLACK_MS);
        // it is the only one not answered: a second ping would follow a whole agreement time after it
        const previous = pings.sentAt.at(-2) ?? last;
        expect(last - previous).to.be.below(AGREEMENT_MS);
        await assertEndedOnce();
        expect(failures).to.deep.equal([fatals.errors[0], fatals.errors[0]]);
        expect(
            loggedErrors().filter((message) => message === ROOT_HUNG)
        ).to.have.length(1);
        expect(node.requestCount("eth_call")).to.equal(0);
        expect(captured.workers[0].threadId).to.not.equal(-1);
    });

    it("lets the root's owner be disposed while a call hangs the worker, fails the call and reports nothing fatal", async function () {
        owner = await startOwnerRoot(logger);
        await createProvider({
            customPrecompiles: [
                answerPrecompileManifest({ hangMs: HANG_MS, hangMarkPath })
            ]
        });
        const startedAt = Date.now();
        const inFlight = rejectionOf(
            provider.send("eth_call", PRECOMPILE_CALL)
        );
        await waitFor(() => existsSync(hangMarkPath));

        await owner.dispose();

        expect(await inFlight).to.be.instanceOf(Error);
        expect(Date.now() - startedAt).to.be.below(HANG_MS);
        expect(captured.workers[0].threadId).to.not.equal(-1);
        expect(fatals.errors).to.deep.equal([]);
    });

    it("lets the root's owner be disposed when the worker hangs with no request in flight, and reports nothing fatal", async function () {
        owner = await startOwnerRoot(logger);
        await createProvider({
            customPrecompiles: [
                answerPrecompileManifest({
                    hangAfterAnswerMs: HANG_MS,
                    hangMarkPath
                })
            ]
        });
        await provider.send("eth_call", PRECOMPILE_CALL);
        // the hang begins once the answer has left the worker
        await waitFor(() => existsSync(hangMarkPath));
        const disposedFrom = Date.now();

        await owner.dispose();

        expect(Date.now() - disposedFrom).to.be.below(HANG_MS);
        expect(captured.workers[0].threadId).to.not.equal(-1);
        expect(fatals.errors).to.deep.equal([]);
    });

    /** Disposes the owner, then has the node answer a read: the Clock may keep the provider after its runtime. */
    async function assertNodeAnswersAfterDisposal(): Promise<void> {
        await owner!.dispose();
        expect(await provider.send("eth_getBalance", PROVEN_READ)).to.equal(
            "0x1"
        );
        expect(node.requestCount("eth_getBalance")).to.equal(1);
        expect(fatals.errors).to.deep.equal([]);
    }

    it("has the node answer the reads made after the runtime disposed the light client, and reports nothing fatal", async function () {
        owner = await startOwnerRoot(logger);
        await createProvider();
        await provider.send("eth_blockNumber", []);

        await assertNodeAnswersAfterDisposal();
    });

    it("has the node answer the first read when the runtime was disposed before it, and starts no worker", async function () {
        owner = await startOwnerRoot(logger);
        await createProvider();

        await assertNodeAnswersAfterDisposal();

        expect(captured.workers).to.have.length(0);
    });

    it("keeps a root whose read waits on the node for longer than the agreement time, as the root answers each ping", async function () {
        await createProvider();
        await provider.send("eth_blockNumber", []);
        const release = node.holdRequests("state_getReadProof");
        const inFlight = provider.send("eth_getTransactionCount", PROVEN_READ);
        await waitFor(() => node.requestCount("state_getReadProof") === 1);

        await sleep(2 * AGREEMENT_MS);
        release();

        expect(await inFlight).to.match(/^0x/);
        expect(loggedErrors()).to.deep.equal([]);
        expect(fatals.errors).to.deep.equal([]);
    });

    it("keeps a root whose answer to a ping goes unread because this thread is busy for longer than the agreement time", async function () {
        await createProvider();
        await provider.send("eth_blockNumber", []);

        await afterPortMessage('"ping"', () => {
            const until = Date.now() + 2 * AGREEMENT_MS;
            while (Date.now() < until);
        });
        await sleep(2 * BLOCK_MS);

        expect(await provider.send("eth_blockNumber", [])).to.equal(
            RECORDED_BLOCK
        );
        expect(loggedErrors()).to.deep.equal([]);
        expect(fatals.errors).to.deep.equal([]);
    });
});
