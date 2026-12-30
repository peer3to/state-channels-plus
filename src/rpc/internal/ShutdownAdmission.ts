import { RootDisposedError } from "./RemoteRoot";

/**
 * Admits operations until shutdown begins, then rejects every one still
 * running with a `RootDisposedError`, as a closed connection of the root does.
 */
export class ShutdownAdmission {
    // Set once shutdown begins; later operations settle without entering the EVM.
    private admissionClosed = false;
    // Caller rejections of admitted operations still running, including those
    // waiting on the executor mutex.
    private readonly admitted = new Set<(error: Error) => void>();

    constructor(
        /** The rejection of an operation that arrives after shutdown began. */
        private readonly closedMessage: string,
        /** The rejection of an operation that shutdown cuts off. */
        private readonly abandonedMessage: string
    ) {}

    /**
     * Runs one operation unless shutdown has begun. Its caller gets
     * the operation's result or error, or the shutdown rejection if shutdown
     * comes first.
     */
    public admit<T>(operation: () => Promise<T>): Promise<T> {
        if (this.admissionClosed)
            return Promise.reject(new RootDisposedError(this.closedMessage));
        const running = operation();
        return new Promise<T>((resolve, reject) => {
            this.admitted.add(reject);
            void running
                .then(resolve, reject)
                .finally(() => this.admitted.delete(reject));
        });
    }

    /**
     * Stops admission and rejects every admitted caller at once; each
     * operation's later outcome is dropped. Repeated calls do nothing.
     */
    public close(): void {
        if (this.admissionClosed) return;
        this.admissionClosed = true;
        const abandoned = new RootDisposedError(this.abandonedMessage);
        for (const rejectCaller of this.admitted) rejectCaller(abandoned);
        this.admitted.clear();
    }
}
