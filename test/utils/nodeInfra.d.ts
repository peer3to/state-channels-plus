// @spec-test-coverage-ignore: typed interface of the shared node infrastructure; executable evidence belongs to the calling runner and session tests
// Typed interface for ./nodeInfra.js so TypeScript consumers (e.g. the test
// harness) import cleanly without `require`-casting the .js implementation.
import type { ChildProcess } from "node:child_process";

export interface NodeHandle {
    proc: ChildProcess;
    url: string;
    stop: () => void;
    /** Set by the runner's slot pool for teardown logging. */
    label?: string;
    slotId?: number;
    logPath?: string;
    exited?: Promise<{ code: number | null; signal: string | null }>;
    logClosed?: Promise<void>;
}

export interface DiscoveryHandle {
    child: ChildProcess;
    url: string;
    stop: () => void;
    label?: string;
    slotId?: number;
    logPath?: string;
    exited?: Promise<{ code: number | null; signal: string | null }>;
    logClosed?: Promise<void>;
}

export interface StartInfraOptions {
    port?: number;
    logPath?: string;
    label?: string;
    env?: Record<string, string | undefined>;
    /** The peer3 dev node's `--dev-seal` mode (--parachain, or startPeer3Node). */
    seal?: "interval" | "manual";
    /** The peer3 dev node's `--chain` (--parachain, or startPeer3Node). */
    chain?: "test" | "test-other";
}

export interface Slot {
    id: number;
    nodeUrl: string;
    discoveryUrl: string;
    cacheDir: string;
}

export interface Infra {
    nodes: NodeHandle[];
    discoveries: DiscoveryHandle[];
}

export interface GasPeak {
    pct: number;
    used: number;
    limit: number;
    block: number;
}

export function getFreePort(): Promise<number>;

export function waitForBoundPort(
    child: ChildProcess,
    startupMaxMs: number
): Promise<number>;

export interface DhtBootstrapper {
    address(): { host: string; port: number };
    destroy(options: { force: boolean }): Promise<void>;
}

export function startDhtBootstrapper(
    host: string,
    options?: { port?: number; attempts?: number }
): Promise<DhtBootstrapper>;
export function startHardhatNode(opts?: StartInfraOptions): Promise<NodeHandle>;
/**
 * The peer3 dev node `peer3NodeBin` names, on `port` or on the port it binds.
 * `extraArgs` follow the common arguments. Its database directory is made in
 * `nodesDir`, `PEER3_NODES_DIR` by default.
 */
export function startPeer3Node(
    opts?: StartInfraOptions & { nodesDir?: string; extraArgs?: string[] }
): Promise<NodeHandle>;
/** The peer3 node binary: `PEER3_NODE_BIN`, else `zero-fee-node` on PATH. */
export function peer3NodeBin(): string;
/** Where each peer3 node keeps its database directory by default. */
export const PEER3_NODES_DIR: string;
/** The file in a peer3 node's database directory that names its process. */
export const PEER3_NODE_PID_FILE: string;
export function waitForHardhatNode(
    url: string,
    timeoutMs?: number,
    label?: string,
    signal?: AbortSignal
): Promise<void>;
export function startDiscoveryRegistry(
    opts?: StartInfraOptions
): Promise<DiscoveryHandle>;
export function jsonRpc(
    url: string,
    method: string,
    params?: unknown[]
): Promise<unknown>;
export function resetSlotCacheDir(dir: string): void;

export function slotNodeOrOwn(
    options?: StartInfraOptions
): Promise<{ url: string; stop: () => void }>;

// Runner-only slot orchestration.
export function feeQuoteNodeOptions(
    nodeOptions: string | undefined,
    runnerRoot: string | undefined
): string;
export function teardownInfra(infra: Infra): void;
export function provisionSlots(
    slotCount: number,
    logDir: string
): Promise<{ slots: Slot[]; infra: Infra }>;
/** The slot a `--use-slot` JSON file names; its cache dir is kept. */
export function readGivenSlot(file: string): Slot;
export function startGasMonitor(
    slots: Slot[],
    onNewPeak: (slotId: number, peak: GasPeak) => void,
    intervalMs?: number
): { stop: () => void; gasPeak: Map<number, GasPeak> };
