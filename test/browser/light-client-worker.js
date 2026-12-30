// @spec-test-coverage-ignore: browser page fixture driven by the mapped browser light client gate
import { createRpcNodesProvider } from "@/evm/p2pRuntime/RuntimeChainContext";
import { createLogger } from "@platform/createLogger";

/** The identity precompile: it returns its calldata. */
const IDENTITY = "0x0000000000000000000000000000000000000004";
/** Where the page registers its worker precompile; the chain holds no account there. */
const CUSTOM_ADDRESS = "0x00000000000000000000000000000000000000bb";
/** Where the page registers a worker precompile that never returns. */
const HANGING_ADDRESS = "0x00000000000000000000000000000000000000cc";
/** What the page's worker precompiles take. */
const CUSTOM_DATA = "0x1234";
const PRECOMPILE_MODULE = new URL("./worker-precompile.js", import.meta.url)
    .href;
/** How long the page lets the light client's worker take to answer a ping. */
const AGREEMENT_TIME_MS = 3_000;
const LIGHT_CLIENT_ENTRY = "LightClientRootEntry";

/** Records the workers the page starts, and when each is terminated, until `stop`. */
function recordWorkers() {
    const started = [];
    const NativeWorker = globalThis.Worker;
    globalThis.Worker = class extends NativeWorker {
        constructor(url, options) {
            super(url, options);
            this.record = { url: String(url), name: options?.name };
            started.push(this.record);
        }

        // Overrides Worker.terminate: also records when it was called.
        terminate() {
            this.record.terminatedAt ??= Date.now();
            super.terminate();
        }
    };
    return {
        started,
        stop: () => {
            globalThis.Worker = NativeWorker;
        }
    };
}

/** The SDK's chain access over the node at `nodeUrl`, its light client in a worker that runs `customPrecompiles`. */
function createProvider(nodeUrl, customPrecompiles) {
    return createRpcNodesProvider(
        {
            PROVIDER_URL: nodeUrl,
            PROVIDER_URLS: [nodeUrl],
            LIGHT_CLIENT_COMPARE_READS: false,
            LIGHT_CLIENT_DEDICATED_THREAD: true
        },
        createLogger({}, { component: "light-client-gate" }),
        undefined,
        customPrecompiles
    );
}

/**
 * Reads and calls through the SDK's provider, with its light client in a
 * worker of the browser, against the peer3 node at `nodeUrl`. The page
 * registers a worker precompile, which the light client's EVM runs. Reports
 * what the provider answered and how, and which workers the page started.
 */
globalThis.runLightClientWorkerBrowserSmoke = async (nodeUrl, account) => {
    const workers = recordWorkers();
    const provider = await createProvider(nodeUrl, [
        {
            address: CUSTOM_ADDRESS,
            module: PRECOMPILE_MODULE,
            options: { expectedData: CUSTOM_DATA, value: "42" }
        }
    ]);
    try {
        const balance = await provider.send("eth_getBalance", [
            account,
            "latest"
        ]);
        const call = await provider.send("eth_call", [
            { to: IDENTITY, data: "0x2a" },
            "latest"
        ]);
        const precompile = await provider.send("eth_call", [
            { to: CUSTOM_ADDRESS, data: CUSTOM_DATA },
            "latest"
        ]);
        return {
            balance,
            call,
            precompile,
            counters: { ...provider.lightClientCounters },
            workers: workers.started
        };
    } finally {
        provider.destroy();
        workers.stop();
    }
};

/**
 * Hangs the light client's worker for good in a call, through the SDK's
 * provider against the peer3 node at `nodeUrl`, then reads again. Reports how
 * the call and the read ended, and the light client's workers with whether
 * each was terminated.
 */
globalThis.runHungLightClientWorkerBrowserSmoke = async (nodeUrl, account) => {
    const workers = recordWorkers();
    const provider = await createProvider(nodeUrl, [
        {
            address: HANGING_ADDRESS,
            module: PRECOMPILE_MODULE,
            options: { expectedData: CUSTOM_DATA, value: "42", hangs: true }
        }
    ]);
    const lightClientWorkers = () =>
        workers.started.filter(({ url }) => url.includes(LIGHT_CLIENT_ENTRY));
    const balance = () => provider.send("eth_getBalance", [account, "latest"]);
    const failureOf = (read) =>
        read.then(
            () => undefined,
            (error) => error.message
        );
    try {
        const before = await balance();
        provider.setAgreementTime(AGREEMENT_TIME_MS);
        const call = await failureOf(
            provider.send("eth_call", [
                { to: HANGING_ADDRESS, data: CUSTOM_DATA },
                "latest"
            ])
        );
        const after = await failureOf(balance());
        while (
            lightClientWorkers().some(
                ({ terminatedAt }) => terminatedAt === undefined
            )
        )
            await new Promise((resolve) => setTimeout(resolve, 50));
        return {
            before,
            call,
            after,
            workersStarted: lightClientWorkers().length,
            counters: { ...provider.lightClientCounters }
        };
    } finally {
        provider.destroy();
        workers.stop();
    }
};
