import peer3Config from "../../peer3.config";

export type Config = {
    PROVIDER_URL: string;
    // RPC nodes in priority order. The first one sends transactions while it
    // is connected. Unset or empty means the single node PROVIDER_URL.
    PROVIDER_URLS?: string[];
    // Most blocks one eth_getLogs read may span. Event catch-up and recovery
    // read longer ranges in windows of this size; set it at or below the
    // endpoints' own range limit. A positive integer.
    LOG_QUERY_MAX_BLOCKS: number;
    // For tests: every read the light client answers is asked of the node
    // too, at the block that proved it, and a different answer is logged as
    // an error and counted. It doubles the chain reads.
    LIGHT_CLIENT_COMPARE_READS: boolean;
    DEBUG_STATE_MANAGER: boolean;
    DEBUG_DISPUTE_HANDLER: boolean;
    DEBUG_P2P_MANAGER: boolean;
    DEBUG_RPC: boolean;
    DEBUG_CHANNEL_CONTRACT: boolean;
    DEBUG_LOCAL_TRANSPORT: boolean;
    LOG_LEVEL: string;
    LOG_SKIP_WRITING: boolean;
    LOG_EXCLUDE_TAGS: string;
    EXCLUDE_LOG_TAGS: string;
    HOLEPUNCH_RELAYER_URLS: string[];
    LOCAL_DISCOVERY_REGISTRY_URL: string;
    VM_DEDICATED_THREAD: boolean;
    /**
     * true (the default) runs each runtime's light client in a worker thread
     * of its own; false runs it in the runtime host's thread. Either way it
     * sits in a root of its own, and a runtime that never reads through the
     * light client starts none. On the farm (3 Dec 2026) the worker cut the
     * host thread's worst stall from 176 to 53 ms in the flows and from 491
     * to 61 ms in poker, at 3 to 5 s more wall time per flow.
     */
    LIGHT_CLIENT_DEDICATED_THREAD: boolean;
    /**
     * true (the default) runs the SDK in a worker thread, the supported mode.
     * Inline mode (false) is deprecated; its removal is decided with the
     * mobile design.
     */
    RUN_SDK_IN_THREAD: boolean;
    // >0 enables the logger event-loop monitor, which throws in its own thread
    // past this many seconds. In the sdk and contract-executor workers that
    // throw is reported to the host as a detached error and the worker keeps
    // serving; inline it surfaces like any uncaught error. As a side effect it
    // enables the ##E2E_TIMING## diagnostics the parallel runner parses
    // (per-thread delay peaks, worker boot times). Tests set 1.
    EVENT_LOOP_DELAY_ERROR_THRESHOLD_SECONDS: number;
    // With the monitor enabled: true starts a worker root's monitor before its
    // own start, so the start's load shows too. False (the default, and what
    // tests use) starts it once the root is ready, so a loaded test machine's
    // slow startups do not trip the threshold.
    EVENT_LOOP_MONITOR_STARTUP: boolean;
    // Max entries in the per-thread signer-recovery cache (message+signature ->
    // address). Bounds memory; evicts oldest past this.
    SIGNER_RECOVERY_CACHE_MAX: number;
    // Local liveness deadline before terminal leave starts self-removal.
    LEAVE_CHANNEL_WATCHDOG_MS: number;
    // Encoded bytes of the whole state proof (every milestone and the tail)
    // at which the node posts its final snapshot, or disputes when no final
    // point is above the anchor. Provisional: kept well under the 50,016-byte
    // dispute cap; sizing is followed up on Trello card 469.
    SNAPSHOT_POST_PROOF_BYTES: number;
    // Percent above SNAPSHOT_POST_PROOF_BYTES a synced proof may reach: the
    // sender's snapshot post or dispute may be on its way.
    SYNC_PROOF_BYTES_TOLERANCE_PERCENT: number;
    // Most encoded bytes of one block, and of the start snapshot of a sync
    // answer. A peer that sends more is blacklisted, and this node signs no
    // block above it. 0 (the default) follows the chain's cap on an encoded
    // dispute. Every peer of a channel needs the same value: a peer with a
    // lower one blacklists the others for blocks they are allowed to write.
    MAX_BLOCK_BYTES: number;
    // Most dispute windows of one sync answer. A peer that sends more is
    // blacklisted; a responder with more posts the snapshot of the latest
    // fork, which moves the chain past them, and answers still syncing.
    // Every peer of a channel needs the same value.
    MAX_SYNC_DISPUTE_WINDOWS: number;
    // Most encoded bytes of one whole sync answer. A peer that sends more is
    // blacklisted before the answer is decoded: decoding blocks the thread,
    // longer than in proportion to the size. A responder whose own answer is
    // above it answers still syncing. Every peer of a channel needs the same
    // value; a channel with many participants or large states may need more.
    MAX_SYNC_ANSWER_BYTES: number;
    // Chain seconds a join authorization stays valid after it is prepared;
    // no block after its deadline admits the join.
    JOIN_CHANNEL_DEADLINE_SECONDS: number;
    // How many blocks, at the Clock's measured block time, a gas-usage read
    // (the public table read and the disposal report) waits for outstanding
    // receipts before it answers with the rows already recorded. A receipt
    // still pending then shows up on a later read. No read may hang on the
    // chain.
    GAS_USAGE_SETTLE_BLOCKS: number;
    // Most gas the chain admits in one transaction. A fraud-proof replay is
    // sent at no more than this, and a runtime whose replay requirement is
    // above it does not start.
    MAX_TRANSACTION_GAS: number;
    // Crash log collection
    CRASH_LOG_UPLOAD_ENDPOINT: string;
    CRASH_LOG_API_TOKEN: string;
    // size of the local log store; older entries are pruned past it
    CRASH_LOG_MAX_SIZE_MB: number;
    // largest upload chunk, as the crash-log server's own CRASH_LOG_MAX_CHUNK_MB;
    // a store past it is uploaded in several chunks
    CRASH_LOG_MAX_CHUNK_MB: number;
    // Minimum spacing between coordinated upload attempts.
    CRASH_LOG_UPLOAD_COALESCE_MS: number;
    // upper bound of the random per-upload jitter that spreads realms apart
    CRASH_LOG_UPLOAD_JITTER_MAX_MS: number;
    // longest wait of a log flush (an aborting runtime's, before it disposes) for its realms' uploads.
    CRASH_LOG_FLUSH_MS: number;
    // longest wait of a plain dispose's log flush; a hanging endpoint must not stall disposal
    DISPOSE_LOG_FLUSH_MS: number;
};

/** Default lifetime of a prepared join authorization, in chain seconds. */
export const DEFAULT_JOIN_CHANNEL_DEADLINE_SECONDS = 120;

const DEFAULT_CONFIG: Config = {
    PROVIDER_URL: "http://localhost:8545",
    PROVIDER_URLS: [],
    LOG_QUERY_MAX_BLOCKS: 1000,
    LIGHT_CLIENT_COMPARE_READS: false,
    DEBUG_STATE_MANAGER: false,
    DEBUG_DISPUTE_HANDLER: false,
    DEBUG_P2P_MANAGER: false,
    DEBUG_RPC: false,
    DEBUG_CHANNEL_CONTRACT: false,
    DEBUG_LOCAL_TRANSPORT: false,
    LOG_LEVEL: "info",
    LOG_SKIP_WRITING: false,
    LOG_EXCLUDE_TAGS: "",
    EXCLUDE_LOG_TAGS: "",
    HOLEPUNCH_RELAYER_URLS: [],
    LOCAL_DISCOVERY_REGISTRY_URL: "",
    VM_DEDICATED_THREAD: false,
    LIGHT_CLIENT_DEDICATED_THREAD: true,
    RUN_SDK_IN_THREAD: true,
    EVENT_LOOP_DELAY_ERROR_THRESHOLD_SECONDS: 0,
    EVENT_LOOP_MONITOR_STARTUP: false,
    SIGNER_RECOVERY_CACHE_MAX: 100_000,
    LEAVE_CHANNEL_WATCHDOG_MS: 15_000,
    SNAPSHOT_POST_PROOF_BYTES: 16_000,
    SYNC_PROOF_BYTES_TOLERANCE_PERCENT: 50,
    MAX_BLOCK_BYTES: 0,
    MAX_SYNC_DISPUTE_WINDOWS: 6,
    MAX_SYNC_ANSWER_BYTES: 512 * 1024,
    JOIN_CHANNEL_DEADLINE_SECONDS: DEFAULT_JOIN_CHANNEL_DEADLINE_SECONDS,
    GAS_USAGE_SETTLE_BLOCKS: 3,
    // the peer3 parachain runtime's MAX_TX_GAS (TransactionGasLimit). startup
    // refuses a replay requirement above it; the work around a replay must fit too
    MAX_TRANSACTION_GAS: 17_916_000,
    // Crash log collection is enabled when upload endpoint is configured.
    CRASH_LOG_UPLOAD_ENDPOINT: "",
    CRASH_LOG_API_TOKEN: "",
    CRASH_LOG_MAX_SIZE_MB: 10,
    CRASH_LOG_MAX_CHUNK_MB: 10,
    CRASH_LOG_UPLOAD_COALESCE_MS: 3000,
    CRASH_LOG_UPLOAD_JITTER_MAX_MS: 3000,
    CRASH_LOG_FLUSH_MS: 15_000,
    DISPOSE_LOG_FLUSH_MS: 2_000
};

/**
 * Rejects a log window size that is not a positive integer: windows of
 * zero, fractional or negative blocks never cover a range.
 */
export function assertLogQueryMaxBlocks(maxBlocks: number): void {
    if (!Number.isSafeInteger(maxBlocks) || maxBlocks < 1)
        throw new Error(
            `LOG_QUERY_MAX_BLOCKS must be a positive integer, got ${maxBlocks}`
        );
}

/**
 * The most encoded bytes of one block: the configured `MAX_BLOCK_BYTES`, or
 * the chain's cap on an encoded dispute when that is 0. Rejects a configured
 * value that is no whole number of bytes.
 */
export function resolveMaxBlockBytes(
    configuredBytes: number,
    maxEncodedDisputeBytes: number
): number {
    if (!Number.isSafeInteger(configuredBytes) || configuredBytes < 0)
        throw new Error(
            `MAX_BLOCK_BYTES must be 0 or a positive integer, got ${configuredBytes}`
        );
    return configuredBytes === 0 ? maxEncodedDisputeBytes : configuredBytes;
}

export function isNodeRuntime() {
    return (
        typeof process !== "undefined" &&
        process.versions &&
        process.versions.node
    );
}

type PartialConfig = Partial<Config>;

function parseBooleanEnv(value: unknown): boolean | undefined {
    if (typeof value !== "string") return undefined;
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "y", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "n", "off"].includes(normalized)) return false;
    return undefined;
}

function coerceEnvValue(
    defaultValue: Config[keyof Config],
    raw: unknown
): Config[keyof Config] | undefined {
    if (raw == null) return undefined;
    if (typeof raw !== "string") return undefined;

    if (Array.isArray(defaultValue)) {
        const trimmed = raw.trim();
        if (!trimmed) return undefined;

        // Allow JSON array syntax: HOLEPUNCH_RELAYER_URLS='["wss://...","wss://..."]'
        if (trimmed.startsWith("[")) {
            try {
                const parsed = JSON.parse(trimmed);
                if (
                    Array.isArray(parsed) &&
                    parsed.every((v) => typeof v === "string")
                ) {
                    return parsed as any;
                }
            } catch {
                return undefined;
            }
        }

        // Fallback: comma/space separated.
        const items = trimmed
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean);

        return items.length ? (items as any) : undefined;
    }

    if (typeof defaultValue === "boolean") {
        return parseBooleanEnv(raw);
    }
    if (typeof defaultValue === "number") {
        const n = Number(raw);
        return Number.isFinite(n) ? (n as any) : undefined;
    }
    if (typeof defaultValue === "string") {
        return raw;
    }
    // Unsupported types (objects, arrays) are ignored.
    return undefined;
}

function envOverrides(): PartialConfig {
    if (!isNodeRuntime()) return {};

    const env: Record<string, unknown> = process.env || {};
    const overrides: PartialConfig = {};

    const keys = Object.keys(DEFAULT_CONFIG) as Array<keyof Config>;
    for (const key of keys) {
        const parsed = coerceEnvValue(DEFAULT_CONFIG[key], env[key as string]);
        if (parsed !== undefined) {
            (overrides as Record<keyof Config, Config[keyof Config]>)[key] =
                parsed;
        }
    }
    return overrides;
}

const baseConfig: PartialConfig =
    peer3Config && typeof peer3Config === "object"
        ? (peer3Config as PartialConfig)
        : {};

// Process-lifespan singleton config object.
// Only this module can mutate it (via createConfig); other modules should only read.
export let config: Config = { ...DEFAULT_CONFIG };

/**
 * Computes and applies config for the current process.
 * Intended to be called once during p2pSetup.
 *
 * Precedence: overrides > process.env > config file > defaults.
 *
 * The config file is `peer3.config.ts` by default, but `configFileOverride`
 * replaces it at the same (file-level) precedence — so a caller can supply its
 * own base config (e.g. the test harness's `peer3.test.config.ts`) while still
 * letting `process.env` and explicit `overrides` win over it.
 */
export function createConfig(
    overrides: PartialConfig = {},
    configFileOverride?: PartialConfig
): Config {
    config = {
        ...DEFAULT_CONFIG,
        ...(configFileOverride ?? baseConfig),
        ...envOverrides(),
        ...overrides
    };
    return config;
}
