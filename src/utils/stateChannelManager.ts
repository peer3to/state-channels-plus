import { fragmentKey, mergeAbis } from "@/utils/contractAbi";
import { errorAbis } from "@/utils/GeneratedArtifacts";
import {
    AConsumerFacet__factory,
    StateChannelManagerInterface,
    StateChannelManagerInterface__factory
} from "@typechain-types";
import { ContractRunner, ethers, Fragment, InterfaceAbi } from "ethers";

/** Public manager ABI: interface calls/events plus every reachable custom error. */
export const stateChannelManagerAbi: Fragment[] = mergeAbis(
    StateChannelManagerInterface__factory.abi as InterfaceAbi,
    errorAbis as InterfaceAbi
);

/** The consumer facet's hook functions: the manager refuses them to outside callers, so no binding carries them. */
const consumerHookKeys = new Set(
    AConsumerFacet__factory.createInterface()
        .fragments.filter(ethers.FunctionFragment.isFragment)
        .map(fragmentKey)
);

/** SDK-owned manager fragments first, followed by consumer-only extensions without the consumer hooks. */
export function mergeStateChannelManagerAbi(
    consumerAbi?: InterfaceAbi
): Fragment[] {
    return consumerAbi
        ? mergeAbis(
              stateChannelManagerAbi,
              mergeAbis(consumerAbi).filter(
                  (fragment) => !consumerHookKeys.has(fragmentKey(fragment))
              )
          )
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
