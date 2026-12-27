// @spec-test-coverage-ignore: shared opening builder; executable evidence belongs to its calling test declarations
import type { LocalGenesisHook } from "@/ADiamondStateMachine";
import {
    openChannelJoins,
    type OpeningTerms
} from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationHelpers";
import type { OpenChannelStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { keccak256 } from "ethers";

/** The opening of `terms` with the hash of the genesis `genesisHook` derives. */
export async function buildOpenChannel(
    genesisHook: LocalGenesisHook,
    terms: OpeningTerms
): Promise<OpenChannelStruct> {
    const encodedGenesisState = await genesisHook.openChannelGenesis(
        openChannelJoins(terms),
        terms.data
    );
    return { ...terms, genesisStateHash: keccak256(encodedGenesisState) };
}
