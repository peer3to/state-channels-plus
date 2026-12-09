// @spec-test-coverage-ignore: precompile module the light client suites load; the suites own the declarations
import { RECORDED_VERIFIER_CALLS } from "./recordedVerifierCalls";
import {
    EvmError,
    EVMErrorMessage,
    type PrecompileInput
} from "@ethereumjs/evm";
import { getBytes, hexlify } from "ethers";

/**
 * A precompile that answers the verifier calls recorded from Hardhat with
 * the answers recorded: the stand-in for the application's verifier in the
 * SDK's tests, which test the routing and the comparison, not the verifier.
 * A recorded failure reverts with no data; any other call fails the test.
 */
export default function createRecordedVerifierPrecompile() {
    return function recordedVerifierPrecompile(input: PrecompileInput) {
        const calldata = hexlify(input.data).slice(2);
        const recorded = RECORDED_VERIFIER_CALLS.find(
            ({ input: known }) => known === calldata
        );
        if (!recorded) throw new Error("Unrecorded verifier call");
        if (recorded.output === "")
            return {
                executionGasUsed: 0n,
                returnValue: new Uint8Array(),
                exceptionError: new EvmError(EVMErrorMessage.REVERT)
            };
        return {
            executionGasUsed: 0n,
            returnValue: getBytes(`0x${recorded.output}`)
        };
    };
}
