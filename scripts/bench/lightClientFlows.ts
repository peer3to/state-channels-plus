/**
 * Light client benchmark of channel flows (S5.0, docs/light-client-report.md):
 * existing tests of whole channel flows, each run alone on a parachain dev
 * node three times: the node without the light client (today's path), with it,
 * and with it and every read it answers compared with the node's at the same
 * block. The harness gives every peer a proxy of its own to the node and
 * writes, per peer, the requests by method, how its light client answered and
 * the trace of its proofs and pushes (test/fixtures/lightClient/node/flowBench.ts).
 * Results go to logs/bench/light-client-flows-<time>/: one file per flow, mode
 * and repeat, and results.json with the summary.
 *
 *   PEER3_NODE_BIN=<zero-fee-node with --light-client> yarn bench:light-client:flows
 *
 * BENCH_FLOWS (all): flow names to run, comma separated.
 * BENCH_FLOWS_MODES (off,on,compared): the modes to run, comma separated;
 * `warm` and `warmCompared` are asked for by name only: `on` and `compared`
 * with the flow run on a node and manager deployment that first served a
 * warm-up test (WARM_UP).
 * BENCH_LC_THREAD (the test config's, 1): 1 runs the light client on a thread
 * of its own, 0 on the runtime host's thread; the result records which.
 * BENCH_FLOWS_REPEATS (1): runs of each flow in each mode; the files of
 * repeat r > 1 are named <flow>-<mode>-<r>.json.
 *
 * Every run's summary lists per peer the event loop of the thread its runtime
 * host lives on (`hostLoops`: delay p50, p99, max and mean in ms, utilization
 * 0 to 1, whether that is the main thread) over the flow, and the run's wall time.
 *
 * Every run also samples the CPU time of the node processes (every process
 * whose command starts with PEER3_NODE_BIN) every 100 ms; the run's node CPU
 * is the last sample of each, summed. On Linux it is read from
 * /proc/<pid>/stat in clock ticks, as ps there shows whole seconds. A warm
 * run counts only the CPU its node used after the warm-up.
 *
 * A warm run starts the node and discovery itself and hands them to two runs
 * of the parallel runner through `--use-slot`: the warm-up test, then the
 * flow. The warm-up's file is the flow's with `.warm-up.json` for `.json`.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FlowBenchPeer } from "../../test/fixtures/lightClient/node/flowBench";
import {
    startDiscoveryRegistry,
    startHardhatNode,
    teardownInfra,
    type Infra
} from "../../test/utils/nodeInfra";
import { median, processCpuSeconds } from "./benchUtils";

type Mode = "off" | "on" | "compared" | "warm" | "warmCompared";
type Flow = { name: string; file: string; test: string };
/** A test the runner runs: its file under test/ and its title. */
type RunnerTest = Pick<Flow, "file" | "test">;

/** The flows the engineer chose (2026-11-23), each an existing test. */
const FLOWS: readonly Flow[] = [
    {
        name: "transitions",
        file: "e2e/E2E-StateTransition.test.ts",
        test: "should handle multiple rotation rounds"
    },
    {
        // transitions four times as long: the difference is the steady state (2026-11-23)
        name: "steadyState",
        file: "e2e/E2E-StateTransition.test.ts",
        test: "keeps peers in sync over 12 rotation rounds"
    },
    {
        // steadyState with 30 more rounds: the difference leaves out what both pay once (2026-11-30)
        name: "longSteadyState",
        file: "e2e/E2E-StateTransition.test.ts",
        test: "keeps peers in sync over 42 rotation rounds"
    },
    {
        name: "snapshot",
        file: "e2e/E2E-StateSnapshots.test.ts",
        test: "should post updated state snapshot on-chain after 3 transitions"
    },
    {
        name: "deposit",
        file: "e2e/E2E-JoinSnapshotGuard.test.ts",
        test: "concurrent topUpBalance calls with one prepared request"
    },
    {
        name: "leaveAndWithdraw",
        file: "e2e/E2E-ParticipantLifecycle.test.ts",
        test: "public terminal leave settles before disposal and excludes the former signer"
    },
    {
        name: "dispute",
        file: "e2e/E2E-DisputeManager.test.ts",
        test: "should reduce invalid state transition disputes and create new fork"
    },
    {
        name: "rejoin",
        file: "e2e/E2E-ParticipantLifecycle.test.ts",
        test: "remaining peers do not blacklist the leaver after its exit and it can be force-joined back"
    }
];
const MODES: readonly Mode[] = [
    "off",
    "on",
    "compared",
    "warm",
    "warmCompared"
];
/** The modes run when BENCH_FLOWS_MODES names none. */
const DEFAULT_MODES = "off,on,compared";
/** The test a warm run's node serves before the flow: a channel of four peers, one rotation round (2026-11-25). */
const WARM_UP: RunnerTest = {
    file: "e2e/E2E-StateTransition.test.ts",
    test: "should handle full round rotation"
};
/** Requests a light client sends only to prove what it reads. */
const PROOF_METHODS = ["state_getReadProof", "chain_getHeader"];
/** Requests that run a call on the node: remote simulations. */
const SIMULATION_METHODS = ["eth_call", "eth_estimateGas"];
/** How often the node processes' CPU time is sampled. */
const CPU_SAMPLE_MS = 100;

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Adds the CPU seconds of every running node process to `cpuSeconds`, by process id. */
function sampleNodeProcesses(
    nodeBin: string,
    cpuSeconds: Map<number, number>
): void {
    let listing: string;
    try {
        listing = execFileSync("ps", ["-A", "-o", "pid=,time=,command="], {
            encoding: "utf8"
        });
    } catch {
        return;
    }
    for (const line of listing.split("\n")) {
        const match = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
        if (!match || !match[3].startsWith(nodeBin)) continue;
        // a process that ended since the listing is skipped
        try {
            cpuSeconds.set(
                Number(match[1]),
                processCpuSeconds(Number(match[1]), match[2])
            );
        } catch {
            continue;
        }
    }
}

/**
 * Samples the CPU time of every node process until the returned function is
 * called; `since` (process id -> CPU seconds) is taken off what a process had
 * used before the run.
 */
function sampleNodeCpu(
    nodeBin: string,
    since: ReadonlyMap<number, number> = new Map()
): () => {
    nodeCpuSeconds: number;
    nodeProcesses: number;
} {
    // process id -> its CPU seconds at the last sample
    const lastCpuSeconds = new Map<number, number>();
    const timer = setInterval(
        () => sampleNodeProcesses(nodeBin, lastCpuSeconds),
        CPU_SAMPLE_MS
    );
    return () => {
        clearInterval(timer);
        return {
            nodeCpuSeconds: [...lastCpuSeconds].reduce(
                (total, [pid, seconds]) =>
                    total + seconds - (since.get(pid) ?? 0),
                0
            ),
            nodeProcesses: lastCpuSeconds.size
        };
    };
}

async function runFlow(
    flow: RunnerTest,
    mode: Mode,
    file: string,
    nodeBin: string,
    options: { slotFile?: string; cpuSince?: ReadonlyMap<number, number> } = {}
): Promise<{
    passed: boolean;
    wallSeconds: number;
    nodeCpuSeconds: number;
    nodeProcesses: number;
}> {
    const startedAt = Date.now();
    const stopSampling = sampleNodeCpu(nodeBin, options.cpuSince);
    const child = spawn(
        "yarn",
        [
            "-s",
            "test:parallel",
            "--parachain",
            "--no-forge",
            ...(options.slotFile ? ["--use-slot", options.slotFile] : []),
            "--mocha-test-pattern",
            flow.file,
            "--grep",
            escapeRegExp(flow.test)
        ],
        {
            stdio: ["ignore", "ignore", "inherit"],
            env: {
                ...process.env,
                PEER3_NODE_LIGHT_CLIENT: mode === "off" ? "0" : "1",
                BENCH_FLOWS_FILE: file,
                BENCH_FLOWS_COMPARE:
                    mode === "compared" || mode === "warmCompared" ? "1" : "0"
            }
        }
    );
    const status = await new Promise<number | null>((resolve) =>
        child.on("close", resolve)
    );
    return {
        passed: status === 0,
        wallSeconds: (Date.now() - startedAt) / 1000,
        ...stopSampling()
    };
}

/**
 * Runs WARM_UP and then `flow` on one node and manager deployment the run
 * starts itself; the flow's node CPU is what the node used after the warm-up.
 */
async function runWarmFlow(
    flow: Flow,
    mode: "warm" | "warmCompared",
    file: string,
    warmUpFile: string,
    nodeBin: string
): Promise<{
    passed: boolean;
    warmUpPassed: boolean;
    wallSeconds: number;
    nodeCpuSeconds: number;
    nodeProcesses: number;
}> {
    // the node the runner would start for --parachain, with the light client
    process.env.PARACHAIN = "1";
    process.env.PEER3_NODE_LIGHT_CLIENT = "1";
    const slotDir = file.replace(/\.json$/, ".slot");
    mkdirSync(path.join(slotDir, "cache"), { recursive: true });
    const infra: Infra = { nodes: [], discoveries: [] };
    try {
        infra.nodes.push(
            await startHardhatNode({
                logPath: path.join(slotDir, "node.log"),
                label: "warm run node",
                env: { E2E_INTERVAL_MINING: "1" }
            })
        );
        infra.discoveries.push(
            await startDiscoveryRegistry({
                logPath: path.join(slotDir, "discovery.log"),
                label: "warm run discovery"
            })
        );
        const slotFile = path.join(slotDir, "slot.json");
        writeFileSync(
            slotFile,
            JSON.stringify({
                nodeUrl: infra.nodes[0].url,
                discoveryUrl: infra.discoveries[0].url,
                cacheDir: path.join(slotDir, "cache")
            })
        );
        const warmUp = await runFlow(WARM_UP, "warm", warmUpFile, nodeBin, {
            slotFile
        });
        const cpuSince = new Map<number, number>();
        sampleNodeProcesses(nodeBin, cpuSince);
        const run = await runFlow(flow, mode, file, nodeBin, {
            slotFile,
            cpuSince
        });
        return { ...run, warmUpPassed: warmUp.passed };
    } finally {
        teardownInfra(infra);
    }
}

function total(counts: Record<string, number>, methods?: string[]): number {
    return Object.entries(counts)
        .filter(([method]) => !methods || methods.includes(method))
        .reduce((n, [, count]) => n + count, 0);
}

function sumPeers(peers: FlowBenchPeer[]) {
    const requests: Record<string, number> = {};
    for (const peer of peers)
        for (const [method, count] of Object.entries(peer.requests))
            requests[method] = (requests[method] ?? 0) + count;
    const sum = (
        pick: (peer: FlowBenchPeer) => Record<string, number> | undefined
    ) => {
        const out: Record<string, number> = {};
        for (const peer of peers)
            for (const [key, value] of Object.entries(pick(peer) ?? {}))
                out[key] = (out[key] ?? 0) + value;
        return out;
    };
    return {
        peers: peers.length,
        hostLoops: peers.map(({ peer, hostLoop }) => ({ peer, ...hostLoop })),
        requests,
        totalRequests: total(requests),
        proofRequests: total(requests, PROOF_METHODS),
        remoteSimulations: total(requests, SIMULATION_METHODS),
        bytes: peers.reduce((n, p) => n + p.requestBytes + p.replyBytes, 0),
        lightClient: sum((peer) => peer.counts?.lightClient),
        pushedState: sum((peer) => peer.counts?.pushedState),
        readComparisons: sum((peer) => peer.counts?.readComparisons),
        gasComparisons: sum((peer) => peer.counts?.gasComparisons)
    };
}

function listFromEnv<T extends string>(
    name: string,
    all: readonly T[],
    unset: readonly T[] = all
): readonly T[] {
    const names = process.env[name]?.split(",").map((n) => n.trim());
    if (!names) return unset;
    const unknown = names.filter((n) => !all.includes(n as T));
    if (unknown.length > 0)
        throw new Error(`${name}: unknown ${unknown.join(", ")}`);
    return all.filter((item) => names.includes(item));
}

async function main(): Promise<void> {
    const nodeBin = process.env.PEER3_NODE_BIN;
    if (!nodeBin) throw new Error("PEER3_NODE_BIN names no peer3 node binary");
    const flowNames = listFromEnv(
        "BENCH_FLOWS",
        FLOWS.map((flow) => flow.name)
    );
    const flows = FLOWS.filter((flow) => flowNames.includes(flow.name));
    const modes = listFromEnv(
        "BENCH_FLOWS_MODES",
        MODES,
        DEFAULT_MODES.split(",") as Mode[]
    );
    const placement = process.env.BENCH_LC_THREAD;
    if (placement !== undefined && placement !== "0" && placement !== "1")
        throw new Error("BENCH_LC_THREAD is not 0 or 1");
    const repeats = Number(process.env.BENCH_FLOWS_REPEATS ?? "1");
    if (!Number.isInteger(repeats) || repeats < 1)
        throw new Error("BENCH_FLOWS_REPEATS is not a positive integer");
    const dir = path.join(
        "logs",
        "bench",
        `light-client-flows-${new Date().toISOString().replace(/[:.]/g, "-")}`
    );
    mkdirSync(dir, { recursive: true });
    const summary: Record<string, unknown> = {};
    for (const flow of flows) {
        const byMode: Record<string, unknown[]> = {};
        const medianRequests: Record<string, number | null> = {};
        // mode -> runs that failed, or whose warm-up failed
        const failedRuns: Record<string, number> = {};
        for (const mode of modes) {
            const runs = [];
            for (let repeat = 1; repeat <= repeats; repeat++) {
                const name =
                    repeat === 1
                        ? `${flow.name}-${mode}.json`
                        : `${flow.name}-${mode}-${repeat}.json`;
                const file = path.resolve(dir, name);
                const run =
                    mode === "warm" || mode === "warmCompared"
                        ? await runWarmFlow(
                              flow,
                              mode,
                              file,
                              file.replace(/\.json$/, ".warm-up.json"),
                              nodeBin
                          )
                        : await runFlow(flow, mode, file, nodeBin);
                let result: ReturnType<typeof sumPeers> | null = null;
                let lightClientDedicatedThread: boolean | null = null;
                try {
                    const written = JSON.parse(readFileSync(file, "utf8")) as {
                        lightClientDedicatedThread: boolean | null;
                        peers: FlowBenchPeer[];
                    };
                    result = sumPeers(written.peers);
                    lightClientDedicatedThread =
                        written.lightClientDedicatedThread;
                } catch {
                    result = null;
                }
                runs.push({
                    file: name,
                    ...run,
                    lightClientDedicatedThread,
                    ...result
                });
                console.log(
                    `${flow.name} ${mode} #${repeat}: ${run.passed ? "passed" : "FAILED"}${"warmUpPassed" in run ? `, warm-up ${run.warmUpPassed ? "passed" : "FAILED"}` : ""}, ${result?.totalRequests ?? "?"} requests, node CPU ${run.nodeCpuSeconds.toFixed(2)} s (${run.nodeProcesses} processes)`
                );
            }
            byMode[mode] = runs;
            // only runs that passed, warm-up included, count toward the median
            medianRequests[mode] = median(
                runs.flatMap((run) =>
                    run.passed &&
                    (!("warmUpPassed" in run) || run.warmUpPassed) &&
                    "totalRequests" in run &&
                    typeof run.totalRequests === "number"
                        ? [run.totalRequests]
                        : []
                )
            );
            failedRuns[mode] = runs.filter(
                (run) =>
                    !run.passed || ("warmUpPassed" in run && !run.warmUpPassed)
            ).length;
        }
        const off = medianRequests.off;
        const on = medianRequests.on;
        summary[flow.name] = {
            test: `${flow.file}: ${flow.test}`,
            ...byMode,
            medianRequests,
            failedRuns,
            requestsOnPerOff:
                off && on !== null && on !== undefined ? on / off : null
        };
    }
    writeFileSync(
        path.join(dir, "results.json"),
        JSON.stringify(
            {
                run: {
                    date: new Date().toISOString(),
                    nodeBinary: nodeBin,
                    repeats,
                    modes,
                    lightClientThread: placement ?? null
                },
                flows: summary
            },
            null,
            2
        )
    );
    console.log(`results: ${path.join(dir, "results.json")}`);
}

void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});
