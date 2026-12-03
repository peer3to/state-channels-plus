// @spec-test-coverage-ignore: precompile manifests and decoders the light client root suites share; the suites own the declarations
import type { LightClientInitialization } from "@/rpc/internal/services/lightClient/LightClientService";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { AbiCoder } from "ethers";
import path from "node:path";

/** The value both fixture precompiles answer. */
export const PRECOMPILE_VALUE = 42n;
/** What the child root's precompile has its child echo. */
export const CHILD_ECHO_BYTES = new Uint8Array([7, 8, 9]);

/**
 * Where the fixture precompiles are registered: a contract the recorded
 * proof holds, whose code the precompile takes the place of.
 */
export const PRECOMPILE_ADDRESS = peer3CallProof.callerContract;

/**
 * A precompile that answers {@link PRECOMPILE_VALUE} and whether it ran in the
 * main thread, for a call that carries `peer3CallProof.data`.
 */
export function answerPrecompileManifest(
    /** More options for the module: how it starts, which a test shapes. */
    more: Record<string, unknown> = {},
    /** The module in place of the answer precompile, one that starts it. */
    module = path.resolve(__dirname, "../workerAnswerPrecompile.ts")
): LightClientInitialization["customPrecompiles"][number] {
    return {
        address: PRECOMPILE_ADDRESS,
        module,
        options: {
            expectedData: peer3CallProof.data,
            value: PRECOMPILE_VALUE.toString(),
            ...more
        }
    };
}

/**
 * A precompile that starts a child root under the owner it is given, in a
 * worker of its own, and answers {@link PRECOMPILE_VALUE} and what the child
 * echoed.
 */
export function childRootPrecompileManifest(): LightClientInitialization["customPrecompiles"][number] {
    return {
        address: PRECOMPILE_ADDRESS,
        module: path.resolve(__dirname, "../node/RuntimeValuePrecompile.ts"),
        options: {
            value: PRECOMPILE_VALUE,
            bytes: CHILD_ECHO_BYTES,
            acceptAnyOwner: true
        }
    };
}

/** The value and the main-thread flag the answer precompile returned. */
export function decodeAnswer(data: string) {
    const [value, isMainThread] = AbiCoder.defaultAbiCoder().decode(
        ["uint256", "bool"],
        data
    );
    return { value, isMainThread };
}

/** The value, the main-thread flag and the bytes the child root's precompile returned. */
export function decodeChildAnswer(data: string) {
    const [value, flag, bytes] = AbiCoder.defaultAbiCoder().decode(
        ["uint256", "bool", "bytes"],
        data
    );
    return { value, flag, bytes };
}
