// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type { LocalEstimate } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import {
    lightClientOverAccounts,
    type RecordedAccount
} from "@test/fixtures/lightClient/RecordedAccountsReader";
import { toBeHex } from "ethers";

/** The contract a test records, whose code is the code under test. */
export const GAS_CONTRACT = `0x${"c0de".repeat(10)}`;
/** The sender of an estimate: an account the chain holds nothing of. */
export const GAS_SENDER = `0x${"5e0d".repeat(10)}`;

/** The address of Ethereum's precompile `index`. */
export function precompileAddress(index: number): string {
    return toBeHex(index, 20);
}

/** The simulation of `request` over the recorded `accounts`, which hold `code` at {@link GAS_CONTRACT} unless the test records its own. */
export async function simulatedEstimate(
    request: Partial<LocalEstimate>,
    accounts: Record<string, RecordedAccount>
) {
    const lightClient = lightClientOverAccounts(accounts);
    const { value } = await lightClient.estimateGas({
        from: GAS_SENDER,
        to: GAS_CONTRACT,
        data: "0x",
        ...request
    });
    return value;
}

/** The simulation of a call to the contract whose runtime code is `code`. */
export async function estimateOfCode(
    code: string,
    request: Partial<LocalEstimate> = {}
) {
    return await simulatedEstimate(request, { [GAS_CONTRACT]: { code } });
}

/**
 * The simulation of a transaction to Ethereum's precompile `index`, with
 * `data`, the chain's run of it: the test asks for what it priced.
 */
export async function estimateOfPrecompile(index: number, data = "0x") {
    const value = await simulatedEstimate(
        { to: precompileAddress(index), data },
        {}
    );
    if (value.kind !== "estimate" || !value.chain)
        throw new Error(`Expected a simulated estimate, got ${value.kind}`);
    return value.chain;
}

/** The run at the chain's prices of a call to the contract with `code`. */
export async function chainRunOfCode(
    code: string,
    request: Partial<LocalEstimate> = {}
) {
    const value = await estimateOfCode(code, request);
    if (value.kind !== "estimate" || !value.chain)
        throw new Error(`Expected a simulated estimate, got ${value.kind}`);
    return value.chain;
}
