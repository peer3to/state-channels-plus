// @spec-test-coverage-ignore: optional measurement output from the six-peer RPC integration case
import { writeFileSync } from "node:fs";

/** Keep CI unpaced. A benchmark can request one, two or four blocks per second. */
export function rpcRoundSettings() {
    const interval = Number(process.env.BENCH_RPC_INTERVAL_MS ?? 0);
    if (![0, 250, 500, 1000].includes(interval))
        throw new Error("Unsupported RPC benchmark interval");
    const rounds = Number(process.env.BENCH_RPC_ROUNDS ?? 1);
    if (!Number.isSafeInteger(rounds) || rounds < 1)
        throw new Error("Invalid RPC rotation count");
    return { intervalMs: interval, rounds };
}

/** Only the harness host writes results. Keep keys, signatures and addresses out of the trace. */
export function recordRpcRound(sample: object) {
    const output = process.env.BENCH_RPC_FILE;
    if (output)
        writeFileSync(output, JSON.stringify(sample, null, 2), { flag: "wx" });
}
