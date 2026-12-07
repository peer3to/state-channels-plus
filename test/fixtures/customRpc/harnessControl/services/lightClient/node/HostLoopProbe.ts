// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import {
    monitorEventLoopDelay,
    performance,
    type EventLoopUtilization
} from "node:perf_hooks";
import { isMainThread, threadId } from "node:worker_threads";

/** Sampling resolution of the delay histogram. */
const RESOLUTION_MS = 10;
const NS_PER_MS = 1e6;

/** The event loop of the thread a runtime host lives on, since its probe started. */
export type HostLoopStats = {
    /** True when the host runs on the process's main thread (inline host), false in a worker thread. */
    mainThread: boolean;
    threadId: number;
    /** Event loop delay in ms as `monitorEventLoopDelay` reports it: it includes the 10 ms sampling period, so an idle loop reads about 10 to 12. */
    delayMs: { p50: number; p99: number; max: number; mean: number };
    /** Share of the time the loop was busy, 0 to 1. */
    utilization: number;
    /** Time covered, in ms. */
    durationMs: number;
};

/**
 * Watches the event loop of the thread it is created on. Created by the host's
 * control service, it measures the thread the runtime host lives on.
 */
export class HostLoopProbe {
    private readonly histogram = monitorEventLoopDelay({
        resolution: RESOLUTION_MS
    });
    private readonly startedUtilization: EventLoopUtilization =
        performance.eventLoopUtilization();
    private readonly startedAt = performance.now();

    constructor() {
        this.histogram.enable();
    }

    stats(): HostLoopStats {
        const ms = (ns: number) => ns / NS_PER_MS;
        return {
            mainThread: isMainThread,
            threadId,
            delayMs: {
                p50: ms(this.histogram.percentile(50)),
                p99: ms(this.histogram.percentile(99)),
                max: ms(this.histogram.max),
                mean: ms(this.histogram.mean)
            },
            utilization: performance.eventLoopUtilization(
                this.startedUtilization
            ).utilization,
            durationMs: performance.now() - this.startedAt
        };
    }
}
