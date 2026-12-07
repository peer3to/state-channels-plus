// @spec-test-coverage-ignore: precompile module the light client root suites load; the suites own the declarations
import type { EvmCustomPrecompileContext } from "@/evm/EvmCustomPrecompiles";
import createWorkerAnswerPrecompile from "@test/fixtures/workerAnswerPrecompile";

/** The options of the answer precompile it starts, and the name of its starts. */
type FlakyStartOptions = Parameters<typeof createWorkerAnswerPrecompile>[0] & {
    /** Names this precompile's starts in {@link flakyStartAttempts} and {@link failFlakyStarts}. */
    key: string;
};

/** The precompiles whose starts fail now, by `key`. */
const failing = new Set<string>();

/** How many times each precompile's factory ran in the current realm, by `key`. */
const attempts = new Map<string, number>();

/** The factory runs of the precompile `key` in this realm; a test in the same realm reads them. */
export function flakyStartAttempts(key: string): number {
    return attempts.get(key) ?? 0;
}

/** Makes the starts of the precompile `key` in this realm fail, or stop failing. */
export function failFlakyStarts(key: string, fails: boolean): void {
    if (fails) failing.add(key);
    else failing.delete(key);
}

/** The message of a start that fails. */
export const FLAKY_START_MESSAGE = "flaky start precompile failed to start";

/** An answer precompile whose starts fail while {@link failFlakyStarts} says so. */
export default async function createFlakyStartPrecompile(
    { key, ...answer }: FlakyStartOptions,
    context?: EvmCustomPrecompileContext
) {
    const attempt = flakyStartAttempts(key) + 1;
    attempts.set(key, attempt);
    if (failing.has(key)) throw new Error(FLAKY_START_MESSAGE);
    return createWorkerAnswerPrecompile(answer, context);
}
