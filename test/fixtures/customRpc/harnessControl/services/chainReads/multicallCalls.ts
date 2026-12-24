// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type { StateChannelManagerInterface } from "@typechain-types";
import { type BaseContract, type BytesLike, ethers } from "ethers";

/** A function of the manager a multicall can carry. */
type ManagerFunction = keyof StateChannelManagerInterface & string;

/** The positions in `calls` (a multicall's encoded calls) of the calls to `name`. */
export function getCarriedCallIndices(
    contract: BaseContract,
    calls: readonly BytesLike[],
    name: ManagerFunction
): number[] {
    const { selector } = contract.interface.getFunction(name)!;
    return calls.flatMap((data, index) =>
        ethers.dataSlice(data, 0, 4) === selector ? [index] : []
    );
}

/** Whether a multicall of the encoded `calls` carries a call to `name`. */
export function doesMulticallCarry(
    contract: BaseContract,
    calls: readonly BytesLike[],
    name: ManagerFunction
): boolean {
    return getCarriedCallIndices(contract, calls, name).length > 0;
}
