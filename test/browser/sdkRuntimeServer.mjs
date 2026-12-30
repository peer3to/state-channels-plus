// @spec-test-coverage-ignore: browser test infrastructure; executable evidence is in the browser worker and WebRTC gates
import { waitForBoundPort } from "../utils/nodeInfra.js";
import { ethers } from "ethers";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../.."
);

/** How long a gate's node gets to start listening. */
const NODE_STARTUP_BUDGET_MS = 30_000;

/**
 * Each browser gate owns its node, including its interval-mining setting.
 * Every interval mines a block one second past the last, so an interval below
 * one second runs the chain clock ahead of the wall clock; a gate that runs
 * into the protocol's time windows mines once a second.
 */
export async function startSdkRuntimeServer({ miningIntervalMs = 100 } = {}) {
    const processHandle = spawn(
        process.execPath,
        [path.join(projectRoot, "scripts/infra/start-hardhat-node.js")],
        {
            cwd: projectRoot,
            env: {
                ...process.env,
                HARDHAT_NODE_HOST: "127.0.0.1",
                HARDHAT_NODE_PORT: "0"
            },
            stdio: ["ignore", "pipe", "ignore"]
        }
    );
    let provider;
    const close = async () => {
        provider?.destroy();
        if (
            processHandle.exitCode !== null ||
            processHandle.signalCode !== null
        )
            return;
        const exited = once(processHandle, "exit");
        processHandle.kill("SIGTERM");
        await exited;
    };
    try {
        const port = await waitForBoundPort(
            processHandle,
            NODE_STARTUP_BUDGET_MS
        );
        const url = `http://127.0.0.1:${port}`;
        provider = new ethers.JsonRpcProvider(url);
        // Switch from automining to interval mining. The browser parallelizes
        // HTTP, so the deployer's concurrently-sent (correctly-numbered)
        // transactions arrive out of order — which automining rejects ("can't
        // be queued when automining"). Interval mining queues future nonces in
        // the mempool and mines them in order.
        await provider.send("evm_setAutomine", [false]);
        await provider.send("evm_setIntervalMining", [miningIntervalMs]);
        return {
            url,
            close,
            proxy: {
                // Same-origin HTTP and WebSocket access for the page and nested workers.
                "/rpc": {
                    target: url,
                    changeOrigin: true,
                    ws: true,
                    rewrite: (requestPath) => requestPath.replace(/^\/rpc/, "")
                }
            }
        };
    } catch (error) {
        await close();
        throw error;
    }
}

export async function installSdkRuntimeConfig(page, serverUrl) {
    await page.addInitScript((providerUrl) => {
        globalThis.__SDK_RUNTIME__ = { providerUrl };
    }, `${serverUrl}/rpc`);
}
