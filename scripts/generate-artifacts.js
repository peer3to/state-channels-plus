const fs = require("fs");
const path = require("path");
const { writeFileIfChanged } = require("./write-if-changed");

const artifactsPath = path.join(
    __dirname,
    "../artifacts/contracts/V1/StateChannelDiamondProxy/"
);
const stateMachineArtifactsPath = path.join(
    __dirname,
    "../artifacts/contracts/V1/"
);
const outputPath = path.join(__dirname, "../src/utils/GeneratedArtifacts.ts");

const facets = [
    "StateChannelManagerProxy",
    "AConsumerFacet",
    "DisputeManagerFacet",
    "DisputeFraudProofFacet",
    "DisputeVerificationFacet",
    "FraudProofFacet",
    "JoinChannelFacet",
    "StateChannelCommon",
    "StateSnapshotFacet",
    "StateProofFacet",
    "UtilityFacet",
    "LocalDisputeExecutor"
];
const stateMachineContracts = ["AStateMachine"];

const artifacts = facets.map((facet) => {
    const artifactPath = path.join(artifactsPath, `${facet}.sol/${facet}.json`);
    return JSON.parse(fs.readFileSync(artifactPath, "utf8"));
});
const stateMachineArtifacts = stateMachineContracts.map((artifact) => {
    const artifactPath = path.join(
        stateMachineArtifactsPath,
        `${artifact}.sol/${artifact}.json`
    );
    return JSON.parse(fs.readFileSync(artifactPath, "utf8"));
});

const allArtifacts = [...artifacts, ...stateMachineArtifacts];

/**
 * Where the manager keeps its fixed slots, from the compiler's
 * storage layout: every slot outside the mappings, and the slot of the mapping
 * from a function selector to its route.
 */
function managerStorage() {
    const sourceName =
        "contracts/V1/StateChannelDiamondProxy/StateChannelManagerStorage.sol";
    const contractName = "StateChannelManagerStorage";
    const debugFile = path.join(
        artifactsPath,
        `${contractName}.sol/${contractName}.dbg.json`
    );
    const { buildInfo } = JSON.parse(fs.readFileSync(debugFile, "utf8"));
    const { output } = JSON.parse(
        fs.readFileSync(path.join(path.dirname(debugFile), buildInfo), "utf8")
    );
    const { storage, types } =
        output.contracts[sourceName][contractName].storageLayout;
    const slotCount = (type) =>
        Math.ceil(Number(types[type].numberOfBytes) / 32);
    const fixedSlots = new Set();
    for (const { slot, type } of storage)
        if (types[type].encoding !== "mapping")
            for (let at = 0; at < slotCount(type); at++)
                fixedSlots.add(Number(slot) + at);
    const routes = storage.find(({ label }) => label === "selectorRoutes");
    if (slotCount(types[routes.type].value) !== 1)
        throw new Error("A selector's route takes more than one storage slot");
    return {
        fixedSlots: [...fixedSlots],
        selectorRoutesSlot: Number(routes.slot)
    };
}

const errorAbis = allArtifacts.flatMap((artifact) => {
    return artifact.abi.filter((item) => item.type === "error");
});

// Generate TypeScript module
const generatedCode = `// This file is auto-generated. Do not edit manually.
// Generated from build artifacts

import { Artifact } from '../types/artifacts';

export const artifacts: Artifact[] = ${JSON.stringify(allArtifacts, null, 2)};

/** The manager's storage slots outside its mappings, and the slot of \`selectorRoutes\`. */
export const managerStorage = ${JSON.stringify(managerStorage(), null, 2)};

export const errorAbis = ${JSON.stringify(errorAbis, null, 2)} as const;

// Individual artifact exports for convenience
${facets.map((facet) => `export const ${facet}Artifact: Artifact = artifacts.find(a => a.contractName === "${facet}")!;`).join("\n")}

${stateMachineContracts.map((contract) => `export const ${contract}Artifact: Artifact = artifacts.find(a => a.contractName === "${contract}")!;`).join("\n")}
`;

writeFileIfChanged(outputPath, generatedCode);
console.log(`Generated artifacts module at ${outputPath}`);
