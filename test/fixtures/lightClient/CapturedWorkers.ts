// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type * as WorkerThreads from "node:worker_threads";

// the module object itself, which the SDK reads `Worker` from when it starts a root
const workerThreads: typeof WorkerThreads = require("node:worker_threads");

/**
 * Keeps every real worker thread this process starts while it is on, so that
 * a test can end one the way a crash would. The workers are the SDK's own and
 * run as they always do.
 */
export class CapturedWorkers {
    /** Every worker started since {@link start}, in order. */
    readonly workers: WorkerThreads.Worker[] = [];
    /**
     * Whether a worker started from now on never gets what starts its root: it
     * runs and reports nothing, as one that hangs in its start, until
     * {@link releaseStarts}. A test that does not release it ends it.
     */
    holdsStarts = false;
    private readonly heldMessages: (() => void)[] = [];
    private readonly original: typeof WorkerThreads.Worker;

    private constructor() {
        this.original = workerThreads.Worker;
    }

    static start(): CapturedWorkers {
        const captured = new CapturedWorkers();
        const { workers } = captured;
        const Original = captured.original;
        class Capturing extends Original {
            constructor(...args: ConstructorParameters<typeof Original>) {
                super(...args);
                workers.push(this);
            }

            // Overrides Worker.postMessage: a held start waits for its release.
            override postMessage(
                ...args: Parameters<WorkerThreads.Worker["postMessage"]>
            ): void {
                const send = () => super.postMessage(...args);
                if (captured.holdsStarts) captured.heldMessages.push(send);
                else send();
            }
        }
        (workerThreads as { Worker: typeof Original }).Worker = Capturing;
        return captured;
    }

    /** Lets the workers held in their start go on. */
    releaseStarts(): void {
        this.holdsStarts = false;
        for (const send of this.heldMessages.splice(0)) send();
    }

    stop(): void {
        (workerThreads as { Worker: typeof WorkerThreads.Worker }).Worker =
            this.original;
    }
}
