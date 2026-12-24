// @spec-test-coverage-ignore: shared fixture observes a chain read no node answers; executable evidence belongs to its calling test declarations
import { ChainReadFailedError } from "@/evm/p2pRuntime/rpcNodes/ChainReadFailedError";
import { recordUnhandledRejections } from "@test/fixtures/UnhandledRejectionRecorder";
import { TestSession } from "@test/harness/session/TestSession";
import { rejectionOf } from "@test/utils/rejectionOf";
import { expect } from "chai";

/**
 * The failure of a read no node answers. The provider reports it to the
 * fatal handler itself, exactly once, besides throwing it to the caller.
 */
export async function exhaustedReadFailureOf(
    read: () => Promise<unknown>
): Promise<ChainReadFailedError> {
    const recorder = recordUnhandledRejections();
    try {
        const failure = await rejectionOf(read());
        if (!(failure instanceof ChainReadFailedError))
            return expect.fail(
                `expected a ChainReadFailedError, got ${String(failure)}`
            );
        const reports = await recorder.settled();
        expect(reports.filter((report) => report === failure)).to.have.length(
            1
        );
        // a registered test session collected the same report
        await TestSession.expectFirstDetachedError({
            includes: failure.message,
            required: false
        });
        return failure;
    } finally {
        recorder.stop();
    }
}
