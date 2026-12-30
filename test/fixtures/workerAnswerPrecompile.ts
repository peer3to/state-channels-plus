// @spec-test-coverage-ignore: precompile module and manifests the worker suites load; the suites own the declarations
import type { EvmCustomPrecompileContext } from "@/evm/EvmCustomPrecompiles";
import type { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";
import {
    EvmError,
    EVMErrorMessage,
    type PrecompileInput
} from "@ethereumjs/evm";
import { ethers } from "ethers";
import { writeFileSync } from "node:fs";
import { isMainThread } from "node:worker_threads";

/** How a precompile call lets a value that is not an Error escape its thread. */
export type NonErrorFailure =
    | "event-rejection"
    | "null-prototype-rejection"
    | "string-throw";

/** The string the `string-throw` failure throws. */
export const WORKER_THROWN_STRING = "worker answer precompile thrown string";

type WorkerAnswerPrecompileOptions = {
    delayMs?: number;
    expectedData: string;
    value: string;
    // unhandled rejection on a timer -> a genuine unhandledRejection in this thread
    crashAsync?: boolean;
    // the same with a value that is not an Error: a rejection with an
    // `Event` or with a null-prototype object, or a thrown string
    nonErrorFailure?: NonErrorFailure;
    // answers only after this long -> a call still in flight when the thread ends
    callDelayMs?: number;
    // after the call delay, fail instead of answering
    failAfterDelay?: boolean;
    // ends the worker thread with this code instead of answering
    exitCode?: number;
    // holds the thread busy this long before answering: a hung worker
    hangMs?: number;
    // answers first and holds the thread busy this long after: a worker that hangs with no call in flight
    hangAfterAnswerMs?: number;
    // the file made as the thread begins to hang, for a test in another thread
    hangMarkPath?: string;
    // runs out of gas from this call on, counted from 1
    outOfGasFromCall?: number;
};

export const WORKER_DELAYED_FAILURE_MESSAGE =
    "worker answer precompile failed after its delay";

export const WORKER_ASYNC_CRASH_MESSAGE =
    "worker answer precompile async crash";

/**
 * Owners the SDK handed this factory in the current realm, in creation order.
 * They never cross a port; a test in the same realm reads them.
 */
export const workerAnswerPrecompileOwners: AInternalRpcRoot[] = [];

/** How long after its answer a call with `hangAfterAnswerMs` begins to hang its thread. */
export const HANG_AFTER_ANSWER_MS = 300;

/** Busy: the thread answers nothing for `ms`, from when the file `markPath` is made. */
function keepBusy(ms: number, markPath?: string): void {
    if (markPath) writeFileSync(markPath, "");
    const until = Date.now() + ms;
    while (Date.now() < until);
}

export default async function createWorkerAnswerPrecompile(
    options: WorkerAnswerPrecompileOptions,
    context?: EvmCustomPrecompileContext
) {
    if (context?.owner) workerAnswerPrecompileOwners.push(context.owner);
    if (options.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }

    let calls = 0;
    return async function workerAnswerPrecompile(input: PrecompileInput) {
        calls++;
        if (options.outOfGasFromCall && calls >= options.outOfGasFromCall)
            return {
                executionGasUsed: input.gasLimit,
                returnValue: new Uint8Array(),
                exceptionError: new EvmError(EVMErrorMessage.OUT_OF_GAS)
            };
        if (ethers.hexlify(input.data) !== options.expectedData) {
            throw new Error("Unexpected precompile calldata");
        }

        if (options.exitCode !== undefined) process.exit(options.exitCode);
        const { hangMs, hangAfterAnswerMs, hangMarkPath } = options;
        if (hangMs) keepBusy(hangMs, hangMarkPath);
        // late enough for the answer to leave the thread
        if (hangAfterAnswerMs)
            setTimeout(
                () => keepBusy(hangAfterAnswerMs, hangMarkPath),
                HANG_AFTER_ANSWER_MS
            );
        if (options.crashAsync) {
            setTimeout(() => {
                void Promise.reject(new Error(WORKER_ASYNC_CRASH_MESSAGE));
            }, 0);
        }
        if (options.nonErrorFailure === "event-rejection")
            setTimeout(() => void Promise.reject(new Event("error")), 0);
        if (options.nonErrorFailure === "null-prototype-rejection")
            setTimeout(() => void Promise.reject(Object.create(null)), 0);
        if (options.nonErrorFailure === "string-throw")
            setTimeout(() => {
                throw WORKER_THROWN_STRING;
            }, 0);
        if (options.callDelayMs) {
            await new Promise((resolve) =>
                setTimeout(resolve, options.callDelayMs)
            );
        }
        if (options.failAfterDelay)
            throw new Error(WORKER_DELAYED_FAILURE_MESSAGE);

        return {
            executionGasUsed: 0n,
            returnValue: ethers.getBytes(
                ethers.AbiCoder.defaultAbiCoder().encode(
                    ["uint256", "bool"],
                    [BigInt(options.value), isMainThread]
                )
            )
        };
    };
}
