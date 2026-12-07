// @spec-test-coverage-ignore: browser page fixture driven by the mapped browser light client gate
import { createRpcNodesProvider } from "@/evm/p2pRuntime/RuntimeChainContext";
import { createLogger } from "@platform/createLogger";

/** The identity precompile: it returns its calldata. */
const IDENTITY = "0x0000000000000000000000000000000000000004";
/** Where the page registers its worker precompile; the chain holds no account there. */
const CUSTOM_ADDRESS = "0x00000000000000000000000000000000000000bb";

/**
 * Reads and calls through the SDK's provider, with its light client in a
 * worker of the browser, against the peer3 node at `nodeUrl`. The page
 * registers a worker precompile, which the light client's EVM runs. Reports
 * what the provider answered and how, and which workers the page started.
 */
globalThis.runLightClientWorkerBrowserSmoke = async (nodeUrl, account) => {
    const started = [];
    const NativeWorker = globalThis.Worker;
    globalThis.Worker = class extends NativeWorker {
        constructor(url, options) {
            super(url, options);
            started.push({ url: String(url), name: options?.name });
        }
    };
    const logger = createLogger({}, { component: "light-client-gate" });
    const provider = await createRpcNodesProvider(
        {
            PROVIDER_URL: nodeUrl,
            PROVIDER_URLS: [nodeUrl],
            LIGHT_CLIENT_COMPARE_READS: false,
            LIGHT_CLIENT_DEDICATED_THREAD: true
        },
        logger,
        undefined,
        [
            {
                address: CUSTOM_ADDRESS,
                module: new URL("./worker-precompile.js", import.meta.url).href,
                options: { expectedData: "0x1234", value: "42" }
            }
        ]
    );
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
            { to: CUSTOM_ADDRESS, data: "0x1234" },
            "latest"
        ]);
        return {
            balance,
            call,
            precompile,
            counters: { ...provider.lightClientCounters },
            workers: started
        };
    } finally {
        provider.destroy();
        globalThis.Worker = NativeWorker;
    }
};
