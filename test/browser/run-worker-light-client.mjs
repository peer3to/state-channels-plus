import {
    loadBrowserTestDependency,
    startBrowserGateServer
} from "./browserGateServer.mjs";
import { launchChromium } from "./chromiumLaunch.js";
import { AbiCoder } from "ethers";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { peer3NodeBin, startPeer3Node } = require("../utils/nodeInfra.js");

// Budget for the in-page scenario: the page loads the SDK's module graph and
// the light client's worker loads its own.
const SMOKE_TIMEOUT_MS = 90_000;
const PAGE_TIMEOUT_MS = 60_000;
// the dev chain's funded account, which the node's own answer is read for
const ACCOUNT = "0xf24FF3a9CF04c71Dbc94D0b566f7A27B94566cac";
const LIGHT_CLIENT_SUBSCRIBE = "lightClient_subscribeStorage";
// polls of 100 ms for the node's first block
const FIRST_BLOCK_ATTEMPTS = 300;

/**
 * Starts a peer3 node with the light client endpoints, or returns the reason
 * there is none: no binary (`PEER3_NODE_BIN`, else `zero-fee-node` on PATH), or
 * a node that does not list the endpoints.
 */
async function startLightClientNode() {
    // a node without the flag rejects it at startup: ask the binary first
    const help = spawnSync(peer3NodeBin(), ["--help"], { encoding: "utf8" });
    if (help.error?.code === "ENOENT")
        return { skip: "no peer3 node binary was found" };
    if (!`${help.stdout}${help.stderr}`.includes("--light-client"))
        return { skip: "the peer3 node binary has no --light-client flag" };
    let node;
    try {
        node = await startPeer3Node({
            label: "light client gate node",
            extraArgs: ["--light-client", "--rpc-methods", "unsafe"]
        });
    } catch (error) {
        if (error?.code === "ENOENT")
            return { skip: "no peer3 node binary was found" };
        throw error;
    }
    const answer = await fetch(node.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "rpc_methods",
            params: []
        })
    });
    const { result } = await answer.json();
    if (!result?.methods?.includes(LIGHT_CLIENT_SUBSCRIBE)) {
        node.stop();
        await node.exited;
        return { skip: "the peer3 node serves no light client endpoints" };
    }
    return { node };
}

/**
 * Waits until the node has sealed its first block. At the genesis block the
 * node's head holds no Frontier log, so the light client cannot prove a read
 * there and the node answers it, which the gate counts as a failed read.
 */
async function waitForFirstBlock(node) {
    for (let attempt = 0; attempt < FIRST_BLOCK_ATTEMPTS; attempt++) {
        const answer = await fetch(node.url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "eth_blockNumber",
                params: []
            })
        });
        const { result } = await answer.json();
        if (BigInt(result) > 0n) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    node.stop();
    await node.exited;
    throw new Error("the peer3 node sealed no block");
}

const { node, skip } = await startLightClientNode();
if (node) await waitForFirstBlock(node);
if (skip)
    console.warn(
        `SKIPPED browser light client gate: ${skip}; it needs a peer3 node with --light-client (PEER3_NODE_BIN)`
    );

const { chromium } = await loadBrowserTestDependency("playwright");

/**
 * Runs the page's `scenario` against the node in a browser of its own. Answers
 * what it reports, with the page's uncaught errors and its console errors.
 */
async function runInPage(scenario) {
    const { origin, server } = await startBrowserGateServer({
        cacheName: "run-worker-light-client",
        page: "test/browser/light-client-worker.html"
    });
    let browser;
    try {
        browser = await launchChromium(chromium);
        const page = await browser.newPage();
        page.setDefaultTimeout(PAGE_TIMEOUT_MS);
        const pageErrors = [];
        const consoleErrors = [];
        page.on("pageerror", (error) => pageErrors.push(error));
        page.on("console", (message) => {
            if (message.type() === "error") consoleErrors.push(message.text());
        });
        await page.goto(`${origin}/test/browser/light-client-worker.html`, {
            waitUntil: "networkidle"
        });
        await page.waitForFunction(
            (name) => Boolean(globalThis[name]),
            scenario
        );
        const result = await page.evaluate(
            async ([name, url, account, timeoutMs]) => {
                let timer;
                try {
                    return await Promise.race([
                        globalThis[name](url, account),
                        new Promise((_, reject) => {
                            timer = setTimeout(
                                () => reject(new Error("smoke timed out")),
                                timeoutMs
                            );
                        })
                    ]);
                } finally {
                    clearTimeout(timer);
                }
            },
            [
                scenario,
                node.url.replace(/^http/, "ws"),
                ACCOUNT,
                SMOKE_TIMEOUT_MS
            ]
        );
        return { result, pageErrors, consoleErrors };
    } finally {
        await browser?.close();
        await server.close();
    }
}

/** The node's own answer to the balance the page reads. */
async function balanceFromTheNode() {
    const answer = await fetch(node.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "eth_getBalance",
            params: [ACCOUNT, "latest"]
        })
    });
    return (await answer.json()).result;
}

await test(
    "browser light client in a worker answers a proven read, a call and a call to a registered worker precompile",
    { skip },
    async () => {
        const { result, pageErrors, consoleErrors } = await runInPage(
            "runLightClientWorkerBrowserSmoke"
        );

        // all answered from proven state, none by the node: the light client
        // ran. Checked first, so a read the node answered fails here and
        // not on the node's answer to it.
        assert.equal(result.counters.failed, 0);
        assert.equal(result.counters.withFallbackRead, 3);
        assert.equal(result.counters.unsupported, 0);
        assert.equal(result.balance, await balanceFromTheNode());
        assert.equal(result.call, "0x2a");
        // the precompile of the page ran in the worker of the light client's EVM
        assert.deepEqual(
            AbiCoder.defaultAbiCoder()
                .decode(["uint256", "bool"], result.precompile)
                .map(String),
            ["42", "true"]
        );
        // one worker for it, the light client root's
        assert.equal(
            result.workers.filter(({ url }) =>
                url.includes("LightClientRootEntry")
            ).length,
            1,
            JSON.stringify(result.workers)
        );
        assert.equal(pageErrors.length, 0, pageErrors[0]?.stack);
        assert.deepEqual(consoleErrors, []);
    }
);

await test(
    "browser light client whose worker hangs in a call has the node answer it, terminates that worker and starts another for the next read",
    { skip },
    async () => {
        const { result, pageErrors } = await runInPage(
            "runHungLightClientWorkerBrowserSmoke"
        );

        const balance = await balanceFromTheNode();
        assert.equal(result.before, balance);
        // the chain holds no code at the precompile's address
        assert.equal(result.call, "0x");
        assert.equal(result.after, balance);
        // whether each worker was terminated as the call was answered, and as the next read was
        assert.deepEqual(result.workersAfterCall, [true]);
        assert.deepEqual(result.workersAfterRead, [true, false]);
        // the two reads are proven, by the first worker and by the second
        assert.equal(result.counters.withFallbackRead, 2);
        assert.equal(result.counters.failed, 1);
        assert.equal(result.counters.unsupported, 0);
        assert.equal(pageErrors.length, 0, pageErrors[0]?.stack);
    }
);

if (node) {
    node.stop();
    await node.exited;
}
