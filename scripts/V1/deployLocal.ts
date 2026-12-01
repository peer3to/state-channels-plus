import { ContractFactory, Signer } from "ethers";
import { Artifact } from "hardhat/types";
import type { Address } from "@/types/types";

/*
 * The deployment helpers that run no contract size preflight. This module is
 * not re-exported from the package root: only the named local deployments in
 * deploy.ts (deployFacetsLocal, deployLocalDisputeExecutor) reach it there.
 */

/** Deploys `artifact` on a local network, with no contract size preflight. */
export async function deployArtifactLocal(
    artifact: Artifact,
    signer: Signer,
    options?: {
        libs?: Record<string, string>;
        args?: any[];
    }
): Promise<Address> {
    const linkedArtifact = linkLibraries(artifact, options?.libs || {});
    const factory = new ContractFactory(
        artifact.abi,
        linkedArtifact.bytecode,
        signer
    );
    const response = await signer.sendTransaction(
        await factory.getDeployTransaction(...(options?.args || []))
    );
    const receipt = await response.wait();
    const address = receipt?.contractAddress;
    if (!address) {
        throw new Error(
            `Local deployment failed: missing contractAddress in receipt for ${artifact.contractName}`
        );
    }
    return address as Address;
}

export function linkLibraries(
    artifact: Artifact,
    libs: Record<string, string>
): Artifact {
    let linkedBytecode = artifact.bytecode;

    // Iterate over each source path in linkReferences
    for (const sourcePath in artifact.linkReferences) {
        const libraries = artifact.linkReferences[sourcePath];

        // Iterate over each library name under the source path
        for (const libName in libraries) {
            const deployedAddress = libs[libName];
            if (!deployedAddress) {
                throw new Error(
                    `Missing deployed address for library '${libName}'`
                );
            }

            // Replace each occurrence using the exact byte positions
            for (const { start, length } of libraries[libName]) {
                const addressWithoutPrefix = deployedAddress
                    .toLowerCase()
                    .replace(/^0x/, "");
                linkedBytecode =
                    linkedBytecode.substring(0, 2 + start * 2) +
                    addressWithoutPrefix +
                    linkedBytecode.substring(2 + (start + length) * 2);
            }
        }
    }

    return { ...artifact, bytecode: linkedBytecode };
}
