/**
 * Gas analysis of the light client benchmark of channel flows: for each
 * transaction a flow sent, the node's `eth_estimateGas`, the receipt's
 * `gasUsed`, and the light client's two simulations (Ethereum's prices, and
 * the chain's, REQ-LC-18-STFFP5 and REQ-LC-19-40H4CC). Reads the flow files a
 * `yarn bench:light-client:flows` run in compared mode wrote.
 *
 *   yarn ts-node scripts/bench/lightClientGas.ts <flows dir> [<out dir>]
 *
 * The out dir defaults to GAS_OUT. It gets gas.json and gas.md.
 */
import type { GasEstimateRecord } from "../../src/evm/p2pRuntime/rpcNodes/lightClient/LightClientCounters";
import type { FlowBenchPeer } from "../../test/fixtures/lightClient/node/flowBench";
import {
    mkdirSync,
    readdirSync,
    readFileSync,
    statSync,
    writeFileSync
} from "node:fs";
import path from "node:path";
import { FunctionFragment, Interface, Transaction } from "ethers";

/** The headroom the user may choose for a local estimate (D4). */
const HEADROOM = 1.3;

type Estimate = {
    /** The forwarded request, in the peer's order. */
    sequence: number;
    from?: string;
    to?: string;
    data: string;
    value: string;
    /** The node's answer. */
    nodeEstimate?: number;
    nodeError: boolean;
};

type Sent = {
    sequence: number;
    hash: string;
    from: string;
    to: string | null;
    data: string;
    value: string;
};

type Row = {
    flow: string;
    peer: number;
    /** The first four bytes of the calldata, or 0x for none. */
    selector: string;
    hash: string;
    isDeploy: boolean;
    nodeEstimate: number;
    gasUsed: number;
    status: number;
    /** Local simulation with Ethereum's prices; absent when none ran. */
    localEthereum?: number;
    /** Local simulation with the chain's prices; absent when none ran. */
    localChain?: number;
    /** The execution gas and the proof size of the run with the chain's prices, and which of its terms the gas is. */
    chainExecution?: number;
    chainProofSize?: number;
    chainDominant?: "execution" | "proofSize" | "growth";
    /** Why there is no local simulation. */
    localKind?: string;
    simulatedBlock?: number;
    receiptBlock: number;
    /** The receipt is more than one block past the simulated block. */
    isStale: boolean;
    nodeOverGasUsed: number;
    ethereumOverGasUsed?: number;
    chainOverGasUsed?: number;
    chainCoversGasUsed?: boolean;
    nodeCoversGasUsed: boolean;
    carriesValue: boolean;
};

type FlowFile = {
    peers: FlowBenchPeer[];
};

function lower(value: unknown): string {
    return typeof value === "string" ? value.toLowerCase() : "";
}

/** The same transaction fields as the compared record keeps them, for matching. */
function fieldsKey(from: unknown, to: unknown, data: unknown, value: unknown) {
    const quantity = (word: unknown) =>
        typeof word === "string" && word !== "0x" ? BigInt(word) : 0n;
    return [lower(from), lower(to), lower(data) || "0x", quantity(value)].join(
        "|"
    );
}

function share(rows: Row[], pick: (row: Row) => boolean | undefined): string {
    const counted = rows.filter((row) => pick(row) !== undefined);
    if (counted.length === 0) return "n/a";
    const covered = counted.filter((row) => pick(row)).length;
    return `${covered}/${counted.length} (${((100 * covered) / counted.length).toFixed(1)}%)`;
}

function analysePeer(flow: string, peer: FlowBenchPeer) {
    const others = peer.trace.others;
    const estimates: Estimate[] = others
        .filter(({ method }) => method === "eth_estimateGas")
        .map(({ sequence, params, replyValue, reply }) => {
            const tx = (params as [Record<string, string>])[0] ?? {};
            return {
                sequence,
                from: tx.from,
                to: tx.to,
                data: tx.data ?? tx.input ?? "0x",
                value: tx.value ?? "0x0",
                nodeEstimate:
                    typeof replyValue === "string"
                        ? Number(replyValue)
                        : undefined,
                nodeError: typeof reply === "object"
            };
        });
    const sent: Sent[] = others
        .filter(({ method }) => method === "eth_sendRawTransaction")
        .map(({ sequence, params }) => {
            const transaction = Transaction.from((params as [string])[0]);
            return {
                sequence,
                hash: transaction.hash!.toLowerCase(),
                from: lower(transaction.from),
                to: transaction.to ? lower(transaction.to) : null,
                data: lower(transaction.data),
                value: transaction.value.toString()
            };
        });
    const receipts = new Map<
        string,
        { gasUsed: number; status: number; blockNumber: number }
    >();
    for (const { method, replyValue } of others) {
        if (method !== "eth_getTransactionReceipt" || !replyValue) continue;
        const receipt = replyValue as Record<string, string>;
        receipts.set(lower(receipt.transactionHash), {
            gasUsed: Number(receipt.gasUsed),
            status: Number(receipt.status),
            blockNumber: Number(receipt.blockNumber)
        });
    }
    return matchPeer(
        flow,
        peer.peer,
        estimates,
        peer.counts?.gasEstimates ?? [],
        sent,
        receipts
    );
}

/** The estimates one runtime asked, its light client's records of them, the transactions it sent and their receipts. */
function matchPeer(
    flow: string,
    peer: number,
    estimates: Estimate[],
    allRecords: GasEstimateRecord[],
    sent: Sent[],
    receipts: Map<
        string,
        { gasUsed: number; status: number; blockNumber: number }
    >
) {
    // the light client's records, in the order the node's answers came, matched to the forwarded estimates
    const records = [...allRecords];
    const recordOf = (estimate: Estimate) => {
        const key = fieldsKey(
            estimate.from,
            estimate.to,
            estimate.data,
            estimate.value
        );
        const index = records.findIndex(
            (record) =>
                fieldsKey(
                    record.params.from,
                    record.params.to,
                    record.params.data,
                    record.params.value
                ) === key &&
                ("result" in record.node
                    ? Number(record.node.result) === estimate.nodeEstimate
                    : estimate.nodeError)
        );
        return index < 0 ? undefined : records.splice(index, 1)[0];
    };
    const recordByEstimate = new Map(
        estimates.map((estimate) => [estimate, recordOf(estimate)])
    );
    // each sent transaction takes the latest estimate before it with its fields
    const taken = new Set<Estimate>();
    const rows: Row[] = [];
    const unmatchedTransactions: Sent[] = [];
    for (const tx of sent) {
        const key = fieldsKey(tx.from, tx.to, tx.data, tx.value);
        const estimate = estimates
            .filter(
                (candidate) =>
                    candidate.sequence < tx.sequence &&
                    !taken.has(candidate) &&
                    !candidate.nodeError &&
                    fieldsKey(
                        candidate.from,
                        candidate.to,
                        candidate.data,
                        candidate.value
                    ) === key
            )
            .at(-1);
        const receipt = receipts.get(tx.hash);
        if (!estimate || !receipt) {
            unmatchedTransactions.push(tx);
            continue;
        }
        taken.add(estimate);
        const record = recordByEstimate.get(estimate);
        const local = record?.local;
        const ethereum = local?.kind === "estimate" ? local.gas : undefined;
        const chain = local?.kind === "estimate" ? local.chain?.gas : undefined;
        const nodeEstimate = estimate.nodeEstimate ?? 0;
        rows.push({
            flow,
            peer,
            selector: tx.data.slice(0, 10),
            hash: tx.hash,
            isDeploy: tx.to === null,
            nodeEstimate,
            gasUsed: receipt.gasUsed,
            status: receipt.status,
            localEthereum: ethereum,
            localChain: chain,
            chainExecution:
                local?.kind === "estimate" ? local.chain?.execution : undefined,
            chainProofSize:
                local?.kind === "estimate" ? local.chain?.proofSize : undefined,
            chainDominant:
                local?.kind === "estimate" && local.chain
                    ? local.chain.gas === local.chain.execution
                        ? "execution"
                        : local.chain.gas === local.chain.proofSize * 14
                          ? "proofSize"
                          : "growth"
                    : undefined,
            localKind:
                local?.kind === "estimate"
                    ? undefined
                    : (local?.kind ?? "no record"),
            simulatedBlock: record?.block,
            receiptBlock: receipt.blockNumber,
            isStale:
                record?.block !== undefined &&
                receipt.blockNumber > record.block + 1,
            nodeOverGasUsed: nodeEstimate / receipt.gasUsed,
            ethereumOverGasUsed:
                ethereum === undefined ? undefined : ethereum / receipt.gasUsed,
            chainOverGasUsed:
                chain === undefined ? undefined : chain / receipt.gasUsed,
            chainCoversGasUsed:
                chain === undefined
                    ? undefined
                    : chain * HEADROOM >= receipt.gasUsed,
            nodeCoversGasUsed: nodeEstimate * HEADROOM >= receipt.gasUsed,
            carriesValue: BigInt(tx.value) !== 0n
        });
    }
    return {
        rows,
        estimates: estimates.length,
        unmatchedEstimates: estimates.filter(
            (estimate) => !taken.has(estimate)
        ),
        unmatchedTransactions
    };
}

/** What a poker fleet run (`bench/pokerFleet.ts`) wrote: its bots' counts, and every block and receipt of the chain. */
type PokerFleetFile = {
    bots: {
        address: string;
        reads: { counts: { gasEstimates?: GasEstimateRecord[] } | string }[];
    }[];
    chain: {
        blocks: {
            number: number;
            transactions: {
                hash: string;
                from: string;
                to: string | null;
                input: string;
                value: string;
            }[];
        }[];
        receipts: Record<
            string,
            { gasUsed: string; status: string; blockNumber: string } | null
        >;
    };
};

/**
 * One bot of a poker fleet is one peer: its runtimes' records are its
 * estimates, and the transactions it sent are the chain's from its address.
 * The fleet has no proxy, so the estimates carry no order of their own.
 */
function analysePokerBot(
    flow: string,
    index: number,
    bot: PokerFleetFile["bots"][number],
    chain: PokerFleetFile["chain"]
) {
    const records = bot.reads.flatMap(({ counts }) =>
        typeof counts === "object" ? (counts.gasEstimates ?? []) : []
    );
    const estimates: Estimate[] = records.map((record, sequence) => ({
        sequence: -1 - sequence,
        from: record.params.from,
        to: record.params.to,
        data: record.params.data ?? "0x",
        value: record.params.value ?? "0x0",
        nodeEstimate:
            "result" in record.node ? Number(record.node.result) : undefined,
        nodeError: "error" in record.node
    }));
    const sent: Sent[] = [];
    const receipts = new Map<
        string,
        { gasUsed: number; status: number; blockNumber: number }
    >();
    let sequence = 0;
    for (const block of chain.blocks)
        for (const tx of block.transactions) {
            if (lower(tx.from) !== lower(bot.address)) continue;
            sent.push({
                sequence: sequence++,
                hash: lower(tx.hash),
                from: lower(tx.from),
                to: tx.to ? lower(tx.to) : null,
                data: lower(tx.input),
                value: BigInt(tx.value).toString()
            });
            const receipt = chain.receipts[tx.hash];
            if (receipt)
                receipts.set(lower(tx.hash), {
                    gasUsed: Number(receipt.gasUsed),
                    status: Number(receipt.status),
                    blockNumber: Number(receipt.blockNumber)
                });
        }
    return matchPeer(flow, index, estimates, records, sent, receipts);
}

/** The function names of the contracts' ABIs under `dirs`, by selector. */
function selectorNames(dirs: string[]): Map<string, string> {
    const names = new Map<string, string>();
    const walk = (dir: string) => {
        for (const entry of readdirSync(dir)) {
            const file = path.join(dir, entry);
            if (statSync(file).isDirectory()) walk(file);
            else if (entry.endsWith(".json") && !entry.endsWith(".dbg.json")) {
                try {
                    const { abi, contractName } = JSON.parse(
                        readFileSync(file, "utf8")
                    ) as { abi?: unknown[]; contractName?: string };
                    if (!Array.isArray(abi)) continue;
                    for (const fragment of new Interface(abi as never)
                        .fragments)
                        if (
                            fragment instanceof FunctionFragment &&
                            !names.has(fragment.selector)
                        )
                            names.set(
                                fragment.selector,
                                `${contractName ?? ""}.${fragment.name}`
                            );
                } catch {
                    // not an ABI file
                }
            }
        }
    };
    for (const dir of dirs) walk(dir);
    return names;
}

function main(): void {
    const [dir, out = process.env.GAS_OUT] = process.argv.slice(2);
    if (!dir || !out)
        throw new Error("usage: lightClientGas.ts <flows dir> <out dir>");
    const isFile = statSync(dir).isFile();
    const files = isFile
        ? []
        : readdirSync(dir)
              .filter(
                  (name) => name.endsWith(".json") && name !== "results.json"
              )
              .filter((name) => !name.includes(".warm-up."));
    const rows: Row[] = [];
    const unmatched: Record<string, unknown> = {};
    let estimates = 0;
    const record = (
        flow: string,
        peer: number,
        analysed: ReturnType<typeof matchPeer>
    ) => {
        rows.push(...analysed.rows);
        estimates += analysed.estimates;
        unmatched[`${flow}#${peer}`] = {
            estimates: analysed.unmatchedEstimates.map(
                ({ sequence, to, data, nodeEstimate, nodeError }) => ({
                    sequence,
                    to,
                    selector: data.slice(0, 10),
                    nodeEstimate,
                    nodeError
                })
            ),
            transactions: analysed.unmatchedTransactions.map(
                ({ hash, to, data }) => ({
                    hash,
                    to,
                    selector: data.slice(0, 10)
                })
            )
        };
    };
    if (isFile) {
        const fleet = JSON.parse(readFileSync(dir, "utf8")) as PokerFleetFile;
        fleet.bots.forEach((bot, index) =>
            record(
                "poker",
                index,
                analysePokerBot("poker", index, bot, fleet.chain)
            )
        );
    }
    for (const file of files) {
        const flow = file.replace(/(-compared|-on|-off)?(-\d+)?\.json$/, "");
        const { peers } = JSON.parse(
            readFileSync(path.join(dir, file), "utf8")
        ) as FlowFile;
        for (const peer of peers)
            record(flow, peer.peer, analysePeer(flow, peer));
    }
    const flows = [...new Set(rows.map((row) => row.flow))];
    const worst = (flow: string) => {
        const own = rows.filter((row) => row.flow === flow);
        const min = (pick: (row: Row) => number | undefined) =>
            Math.min(...own.map(pick).filter((value) => value !== undefined));
        return {
            transactions: own.length,
            minNodeOverGasUsed: min((row) => row.nodeOverGasUsed),
            minEthereumOverGasUsed: min((row) => row.ethereumOverGasUsed),
            minChainOverGasUsed: min((row) => row.chainOverGasUsed),
            maxChainOverGasUsed: Math.max(
                ...own
                    .map((row) => row.chainOverGasUsed)
                    .filter((value) => value !== undefined)
            )
        };
    };
    const summary = {
        estimatesSeen: estimates,
        transactionsMatched: rows.length,
        unmatchedEstimates: Object.values(unmatched).reduce(
            (n: number, item) =>
                n + (item as { estimates: unknown[] }).estimates.length,
            0
        ),
        unmatchedTransactions: Object.values(unmatched).reduce(
            (n: number, item) =>
                n + (item as { transactions: unknown[] }).transactions.length,
            0
        ),
        reverted: rows.filter((row) => row.status !== 1).length,
        // D3: the estimate with the headroom covers the gas used, and before it is not below 0.95 of it
        d3Failures: rows.filter(
            (row) =>
                row.chainOverGasUsed !== undefined &&
                (row.chainOverGasUsed * HEADROOM < 1 ||
                    row.chainOverGasUsed < 0.95)
        ).length,
        chainCovers: share(rows, (row) => row.chainCoversGasUsed),
        nodeCovers: share(rows, (row) => row.nodeCoversGasUsed),
        deploys: rows.filter((row) => row.isDeploy).length,
        deploysWithoutLocal: rows.filter(
            (row) => row.isDeploy && row.localChain === undefined
        ).length,
        chainBelowGasUsed: rows.filter(
            (row) =>
                row.chainOverGasUsed !== undefined && row.chainOverGasUsed < 1
        ).length,
        chainBelowGasUsedDeploys: rows.filter(
            (row) =>
                row.isDeploy &&
                row.chainOverGasUsed !== undefined &&
                row.chainOverGasUsed < 1
        ).length,
        nodeBelowGasUsed: rows.filter((row) => row.nodeOverGasUsed < 1).length,
        staleReceipts: rows.filter((row) => row.isStale).length,
        withoutLocal: rows.filter((row) => row.localChain === undefined).length,
        withValue: rows.filter((row) => row.carriesValue).length
    };
    // the transaction kinds, named by the selectors of the contracts' ABIs
    const names = selectorNames(
        (process.env.ABI_DIRS ?? "").split(",").filter((dir) => dir !== "")
    );
    const perSelector = Object.fromEntries(
        [...new Set(rows.map((row) => row.selector))].map((selector) => {
            const own = rows.filter((row) => row.selector === selector);
            const ratios = (pick: (row: Row) => number | undefined) =>
                own.map(pick).filter((value) => value !== undefined);
            return [
                selector,
                {
                    name: names.get(selector) ?? "unknown",
                    transactions: own.length,
                    withLocal: ratios((row) => row.chainOverGasUsed).length,
                    minNodeOverGasUsed: Math.min(
                        ...ratios((row) => row.nodeOverGasUsed)
                    ),
                    minChainOverGasUsed: Math.min(
                        ...ratios((row) => row.chainOverGasUsed)
                    ),
                    maxChainOverGasUsed: Math.max(
                        ...ratios((row) => row.chainOverGasUsed)
                    ),
                    minEthereumOverGasUsed: Math.min(
                        ...ratios((row) => row.ethereumOverGasUsed)
                    ),
                    maxGasUsed: Math.max(...own.map((row) => row.gasUsed))
                }
            ];
        })
    );
    const result = {
        headroom: HEADROOM,
        perSelector,
        summary,
        perFlow: Object.fromEntries(flows.map((flow) => [flow, worst(flow)])),
        d3Failures: rows.filter(
            (row) =>
                row.chainOverGasUsed !== undefined &&
                (row.chainOverGasUsed * HEADROOM < 1 ||
                    row.chainOverGasUsed < 0.95)
        ),
        nodeBelowGasUsed: rows.filter((row) => row.nodeOverGasUsed < 1),
        chainBelowGasUsed: rows.filter(
            (row) =>
                row.chainOverGasUsed !== undefined && row.chainOverGasUsed < 1
        ),
        staleReceipts: rows.filter((row) => row.isStale),
        deploys: rows.filter((row) => row.isDeploy),
        unmatched,
        rows
    };
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, "gas.json"), JSON.stringify(result, null, 2));
    const fmt = (value: number | undefined) =>
        value === undefined || !Number.isFinite(value) ? "-" : value.toFixed(2);
    const lines = [
        "# Gas of the channel flows",
        "",
        `Headroom ${HEADROOM}. Ratios are over the receipt's gasUsed.`,
        "",
        "| Flow | Txs | node est min | local (a) min | local (b) min | local (b) max |",
        "| --- | --- | --- | --- | --- | --- |",
        ...flows.map((flow) => {
            const w = worst(flow);
            return `| ${flow} | ${w.transactions} | ${fmt(w.minNodeOverGasUsed)} | ${fmt(w.minEthereumOverGasUsed)} | ${fmt(w.minChainOverGasUsed)} | ${fmt(w.maxChainOverGasUsed)} |`;
        }),
        "",
        "| Selector | Name | Txs | With local | node est min | local (a) min | local (b) min | local (b) max | max gasUsed |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ...Object.entries(perSelector).map(
            ([selector, w]) =>
                `| ${selector} | ${w.name} | ${w.transactions} | ${w.withLocal} | ${fmt(w.minNodeOverGasUsed)} | ${fmt(w.minEthereumOverGasUsed)} | ${fmt(w.minChainOverGasUsed)} | ${fmt(w.maxChainOverGasUsed)} | ${w.maxGasUsed} |`
        ),
        "",
        "```json",
        JSON.stringify(summary, null, 2),
        "```"
    ];
    writeFileSync(path.join(out, "gas.md"), lines.join("\n") + "\n");
    console.log(lines.join("\n"));
}

main();
