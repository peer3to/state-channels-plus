// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import { BLOCK_VALUES_CONTRACT } from "@test/fixtures/lightClient/LightClientNodeFixture";
import type { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { AbiCoder } from "ethers";

/** The block values one contract call reads. */
export type BlockValues = {
    number: bigint;
    timestamp: bigint;
    coinbase: string;
    gasLimit: bigint;
    prevRandao: bigint;
    baseFee: bigint;
    chainId: bigint;
};

function decodeBlockValues(result: string): BlockValues {
    const [
        number,
        timestamp,
        coinbase,
        gasLimit,
        prevRandao,
        baseFee,
        chainId
    ] = AbiCoder.defaultAbiCoder().decode(
        [
            "uint256",
            "uint256",
            "address",
            "uint256",
            "uint256",
            "uint256",
            "uint256"
        ],
        result
    );
    return {
        number,
        timestamp,
        coinbase,
        gasLimit,
        prevRandao,
        baseFee,
        chainId
    };
}

/** Reads the block values through the light client, then from the node at the block that answer names. */
export async function readBlockValues({
    node,
    provider
}: LightClientProviderFixture): Promise<{
    viaLightClient: BlockValues;
    viaNode: BlockValues;
}> {
    const probe = await node.deploy(BLOCK_VALUES_CONTRACT);
    const viaLightClient = decodeBlockValues(
        await provider.call({ to: probe })
    );
    const viaNode = decodeBlockValues(
        await node.provider.call({
            to: probe,
            blockTag: Number(viaLightClient.number)
        })
    );
    return { viaLightClient, viaNode };
}
