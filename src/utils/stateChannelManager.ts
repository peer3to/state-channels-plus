import { mergeAbis } from "@/utils/contractAbi";
import { errorAbis, managerStorage } from "@/utils/GeneratedArtifacts";
import {
    StateChannelManagerInterface,
    StateChannelManagerInterface__factory
} from "@typechain-types";
import {
    AbiCoder,
    ContractRunner,
    ethers,
    Fragment,
    Interface,
    InterfaceAbi,
    keccak256,
    toBeHex
} from "ethers";

/** Public manager ABI: interface calls/events plus every reachable custom error. */
export const stateChannelManagerAbi: Fragment[] = mergeAbis(
    StateChannelManagerInterface__factory.abi as InterfaceAbi,
    errorAbis as InterfaceAbi
);

/** SDK-owned manager fragments first, followed by consumer-only extensions. */
export function mergeStateChannelManagerAbi(
    consumerAbi?: InterfaceAbi
): Fragment[] {
    return consumerAbi
        ? mergeAbis(stateChannelManagerAbi, consumerAbi)
        : stateChannelManagerAbi;
}

export function connectStateChannelManager(
    address: string,
    runner: ContractRunner | null,
    consumerAbi?: InterfaceAbi
): StateChannelManagerInterface {
    return new ethers.Contract(
        address,
        mergeStateChannelManagerAbi(consumerAbi),
        runner
    ) as unknown as StateChannelManagerInterface;
}

/**
 * The 32-byte storage slots of the manager outside its mappings (its settings
 * and its facet addresses), and the route of each function of `manager`.
 */
export function getFixedManagerSlots(manager: Interface): string[] {
    const { fixedSlots, selectorRoutesSlot } = managerStorage;
    const slots = fixedSlots.map((slot) => toBeHex(slot, 32));
    manager.forEachFunction(({ selector }) => {
        // where Solidity keeps `selectorRoutes[selector]`
        slots.push(
            keccak256(
                AbiCoder.defaultAbiCoder().encode(
                    ["bytes4", "uint256"],
                    [selector, selectorRoutesSlot]
                )
            )
        );
    });
    return slots;
}
