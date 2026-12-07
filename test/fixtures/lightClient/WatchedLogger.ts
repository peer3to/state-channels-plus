// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type { LogEntry, Logger } from "@/utils/logging/Logger";
import { LogStore } from "@/utils/logging/logStore";
import { NodeLogger } from "@/utils/logging/node/NodeLogger";

/** A log store that tells the test about each entry as it is written, and keeps them all. */
class WatchedLogStore extends LogStore {
    private readonly watchers: ((entry: LogEntry) => void)[] = [];

    watch(watcher: (entry: LogEntry) => void): void {
        this.watchers.push(watcher);
    }

    override store(entry: LogEntry): void {
        super.store(entry);
        for (const watcher of this.watchers) watcher(entry);
    }
}

/**
 * A recording logger that calls `watch`'s watchers in the thread that logs,
 * before the log call returns: a test can act at a precise point of the code
 * that logs.
 */
export function watchedLogger(): {
    logger: Logger;
    entries: () => LogEntry[];
    watch: (watcher: (entry: LogEntry) => void) => void;
} {
    const store = new WatchedLogStore(1024 * 1024, true);
    const logger = new NodeLogger(
        {},
        {},
        "debug",
        store,
        { attachErrorListener: false },
        new Set(),
        true
    );
    return {
        logger,
        entries: () => store.getAllLogs(),
        watch: (watcher) => store.watch(watcher)
    };
}
