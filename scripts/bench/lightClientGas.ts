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
import type { FlowBenchPeer } from "../../test/fixtures/lightClient/node/flowBench";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Transaction } from "ethers";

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
    // the light client's records, in the order the node's answers came, matched to the forwarded estimates
    const records = [...(peer.counts?.gasEstimates ?? [])];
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
            peer: peer.peer,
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

function main(): void {
    const [dir, out = process.env.GAS_OUT] = process.argv.slice(2);
    if (!dir || !out)
        throw new Error("usage: lightClientGas.ts <flows dir> <out dir>");
    const files = readdirSync(dir)
        .filter((name) => name.endsWith(".json") && name !== "results.json")
        .filter((name) => !name.includes(".warm-up."));
    const rows: Row[] = [];
    const unmatched: Record<string, unknown> = {};
    let estimates = 0;
    for (const file of files) {
        const flow = file.replace(/(-compared|-on|-off)?(-\d+)?\.json$/, "");
        const { peers } = JSON.parse(
            readFileSync(path.join(dir, file), "utf8")
        ) as FlowFile;
        for (const peer of peers) {
            const analysed = analysePeer(flow, peer);
            rows.push(...analysed.rows);
            estimates += analysed.estimates;
            unmatched[`${flow}#${peer.peer}`] = {
                estimates: analysed.unmatchedEstimates.map(
                    ({ sequence, to, nodeEstimate, nodeError }) => ({
                        sequence,
                        to,
                        nodeEstimate,
                        nodeError
                    })
                ),
                transactions: analysed.unmatchedTransactions.map(
                    ({ hash, to }) => ({ hash, to })
                )
            };
        }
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
    const result = {
        headroom: HEADROOM,
        summary,
        perFlow: Object.fromEntries(flows.map((flow) => [flow, worst(flow)])),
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
        "```json",
        JSON.stringify(summary, null, 2),
        "```"
    ];
    writeFileSync(path.join(out, "gas.md"), lines.join("\n") + "\n");
    console.log(lines.join("\n"));
}

main();
