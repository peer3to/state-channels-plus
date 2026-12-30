// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import { DetachedPromises } from "@/utils/DetachedPromises";

/**
 * Takes the unhandled rejections of this process in place of the test runner,
 * which a runtime ends at: what `reportFatal` reports, in order.
 */
export class CapturedFatals {
    readonly errors: unknown[] = [];
    private readonly replaced = process.listeners("unhandledRejection");
    private readonly listener = (error: unknown) => {
        this.errors.push(error);
    };

    private constructor() {
        process.removeAllListeners("unhandledRejection");
        process.on("unhandledRejection", this.listener);
    }

    static start(): CapturedFatals {
        return new CapturedFatals();
    }

    /** Gives the rejections back to the runner, and drops the detached work that carried the reported ones. */
    async stop(): Promise<void> {
        await DetachedPromises.awaitAllAndClear();
        process.removeListener("unhandledRejection", this.listener);
        for (const listener of this.replaced)
            process.on("unhandledRejection", listener);
    }
}
