/**
 * Records a peer3 node's `eth_estimateGas` and receipt `gasUsed` for each
 * probe of the chain's gas prices (`test/fixtures/lightClient/ChainGasProbes.ts`),
 * for the light client's gas tests.
 *
 *   PEER3_NODE_BIN=<zero-fee-node> PEER3_NODE_COMMIT=<its commit> yarn hardhat run scripts/bench/chainGasAnswers.ts
 */
import {
    CHAIN_GAS_PROBES,
    creationCodeOf,
    type ChainGasAnswers,
    type ChainGasProbeName
} from "../../test/fixtures/lightClient/ChainGasProbes";
import { LightClientNodeFixture } from "../../test/fixtures/lightClient/LightClientNodeFixture";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

async function main(): Promise<void> {
    const nodeCommit = process.env.PEER3_NODE_COMMIT;
    if (!nodeCommit) throw new Error("PEER3_NODE_COMMIT names no node commit");
    const node = await LightClientNodeFixture.start();
    try {
        await node.firstBlockSealed();
        const answers: Partial<ChainGasAnswers["answers"]> = {};
        for (const [name, probe] of Object.entries(CHAIN_GAS_PROBES) as [
            ChainGasProbeName,
            (typeof CHAIN_GAS_PROBES)[ChainGasProbeName]
        ][]) {
            const to =
                "to" in probe
                    ? probe.to
                    : await node.deploy(
                          creationCodeOf(probe.runtime),
                          10_000_000n
                      );
            const tx = { from: node.senderAddress, to, data: probe.data };
            const estimate = Number(
                await node.provider.send("eth_estimateGas", [tx])
            );
            const receipt = await node.transact(to, probe.data, 10_000_000n);
            if (receipt.status !== 1)
                throw new Error(`The probe ${name} failed on the node`);
            answers[name] = { estimate, gasUsed: Number(receipt.gasUsed) };
        }
        const file: ChainGasAnswers = {
            nodeCommit,
            answers: answers as ChainGasAnswers["answers"]
        };
        const path = join(
            __dirname,
            "../../test/fixtures/lightClient/chainGasAnswers.ts"
        );
        writeFileSync(
            path,
            `// @spec-test-coverage-ignore: answers a gas test node recorded for the probes of ChainGasProbes.ts, written by scripts/bench/chainGasAnswers.ts; executable evidence belongs to the tests that read them
import type { ChainGasAnswers } from "./ChainGasProbes";

export const CHAIN_GAS_ANSWERS: ChainGasAnswers = ${JSON.stringify(file, undefined, 4)};
`
        );
        console.log(JSON.stringify(file, undefined, 2));
    } finally {
        await node.stop();
    }
}

main().then(
    () => process.exit(0),
    (error: unknown) => {
        console.error(error);
        process.exit(1);
    }
);
