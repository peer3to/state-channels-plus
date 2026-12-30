// @spec-test-coverage-ignore: private nodes behind cuttable proxies for the RPC node provider cases; declarations live in RpcNodes.test.ts
import { exhaustedReadFailureOf } from "./ExhaustedReadFixture";
import {
    mineBlocks,
    NEW_ACCOUNT_VALUE,
    testAccount,
    withIsolatedHardhatNode
} from "./IsolatedHardhatNode";
import { RpcNodeProxy } from "./RpcNodeProxy";
import { ChainReadFailedError } from "@/evm/p2pRuntime/rpcNodes/ChainReadFailedError";
import MultiRpcProvider, {
    CLOSE_ANSWER_TIMEOUT_MS
} from "@/evm/p2pRuntime/rpcNodes/MultiRpcProvider";
import RpcNodeProvider, {
    isCannotAnswerNow
} from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { createRuntimeChainContext } from "@/evm/p2pRuntime/RuntimeChainContext";
import HostNonceManager from "@/evm/signer/HostNonceManager";
import { createRpcNodesProvider } from "@/index";
import { readLogPages } from "@/stateManager/eventSync/EventSyncService";
import { sleep } from "@/utils";
import { config } from "@/utils/config";
import { createLogger } from "@/utils/logging";
import type { LogEntry, Logger } from "@/utils/logging/Logger";
import { LogStore } from "@/utils/logging/logStore";
import { NodeLogger } from "@/utils/logging/node/NodeLogger";
import { restoreClock, stageBlockTime } from "@test/fixtures/StagedClock";
import { rejectionOf } from "@test/utils/rejectionOf";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import {
    ethers,
    type HDNodeWallet,
    isError,
    type JsonRpcProvider,
    Log,
    NonceManager,
    Transaction,
    toQuantity,
    type TransactionReceipt,
    Wallet,
    type WebSocketProvider,
    ZeroAddress
} from "ethers";

/**
 * An absence window: long enough for a request, a reconnect or a block
 * event that must not happen to have happened (the first reconnect waits
 * 250 ms). Time is the test input here.
 */
const ABSENCE_WINDOW_MS = 1_000;

/** Long enough for a close to start waiting for the requests in flight. */
const CLOSE_STARTED_MS = 100;

/** The block time the Clock measures: a read pauses that long between its passes over the nodes; short, as the cases wait for every pass. */
const TEST_BLOCK_TIME_MS = 50;

/** A node's internal error without data, as Besu sends it. */
const INTERNAL_ERROR = { code: -32603, message: "Internal error" };

/** What the peer3 node answers a call that runs out of gas with, recorded from `zero-fee-node-lc-gas` on 3 Dec 2026. */
const OUT_OF_GAS_ERROR = { code: -32603, message: "out of gas" };

/** What the peer3 node answers a read at a block whose state it discarded with. */
const PRUNED_STATE_ERROR = {
    code: -32603,
    message:
        'Fetch account balances failed: UnknownBlock("State already discarded for 0x3362")'
};

export type ProxiedNodes = {
    /** Direct HTTP access to the private node, bypassing every proxy. */
    node: JsonRpcProvider;
    proxies: RpcNodeProxy[];
    nodes: RpcNodeProvider[];
    logger: Logger;
};

function quietLogger() {
    return createLogger({}, {}, { level: "error", attachErrorListener: false });
}

/**
 * `count` proxies in front of one private node, and one RPC node provider
 * over each, in order. A proxy stands in for a separate node of one chain.
 */
export async function withProxiedNodes(
    count: number,
    use: (context: ProxiedNodes) => Promise<void>,
    options: {
        cutBeforeConnecting?: boolean;
        seal?: "perTransaction" | "manual";
        /** What the nodes treat as the chain's answer: failed executions arriving as an internal error without data. */
        executionFailureMessages?: readonly string[];
    } = {}
): Promise<void> {
    await withIsolatedHardhatNode(
        async (node) => {
            const logger = quietLogger();
            const nodeUrl = node._getConnection().url;
            const proxies = await Promise.all(
                Array.from({ length: count }, () => RpcNodeProxy.start(nodeUrl))
            );
            if (options.cutBeforeConnecting)
                for (const proxy of proxies) proxy.cut();
            const nodes = proxies.map(
                (proxy) =>
                    new RpcNodeProvider(
                        proxy.url,
                        logger,
                        undefined,
                        options.executionFailureMessages
                    )
            );
            try {
                await Promise.all(nodes.map((rpcNode) => rpcNode.firstAttempt));
                await stageBlockTime(TEST_BLOCK_TIME_MS);
                await use({ node, proxies, nodes, logger });
            } finally {
                for (const rpcNode of nodes) rpcNode.destroy();
                await Promise.all(proxies.map((proxy) => proxy.close()));
                logger.dispose();
                await restoreClock();
            }
        },
        { seal: options.seal }
    );
}

async function fundedWallet(node: JsonRpcProvider): Promise<HDNodeWallet> {
    const funder = await testAccount(node, 0);
    const wallet = Wallet.createRandom();
    await (
        await funder.sendTransaction({
            to: wallet.address,
            value: ethers.parseEther("1")
        })
    ).wait();
    return wallet;
}

/**
 * The receipt of `hash`, read from the node directly. These cases test where
 * a transaction is sent, not ethers' receipt wait, which an automine node
 * with no later block may never wake.
 */
async function minedReceiptOf(
    node: JsonRpcProvider,
    hash: string
): Promise<TransactionReceipt> {
    let receipt: TransactionReceipt | null = null;
    await waitFor(async () => {
        receipt = await node.getTransactionReceipt(hash);
        return receipt !== null;
    });
    if (!receipt) throw new Error(`No receipt mined for ${hash}`);
    return receipt;
}

async function cutAndWaitForDrop(
    proxy: RpcNodeProxy,
    rpcNode: RpcNodeProvider
): Promise<void> {
    proxy.cut();
    await waitFor(() => !rpcNode.isConnected);
}

export async function assertHeldRequestAnsweredAfterRestore(): Promise<void> {
    await withProxiedNodes(1, async ({ node, proxies: [proxy], nodes }) => {
        const [rpcNode] = nodes;
        const funded = (await testAccount(node, 0)).address;
        await cutAndWaitForDrop(proxy, rpcNode);
        let settled = false;
        const balance = rpcNode.getBalance(funded).finally(() => {
            settled = true;
        });

        await sleep(ABSENCE_WINDOW_MS);
        expect(settled, "a dropped node holds the request").to.equal(false);
        expect(proxy.forwardedMethods).not.to.include("eth_getBalance");
        proxy.restore();

        expect(await balance).to.equal(await node.getBalance(funded));
        expect(proxy.forwardedMethods).to.include("eth_getBalance");
    });
}

export async function assertReopenedSocketHandedToWatchers(): Promise<void> {
    await withProxiedNodes(1, async ({ proxies: [proxy], nodes }) => {
        const [rpcNode] = nodes;
        const calls: { socket: WebSocketProvider; reopened: boolean }[] = [];
        const unwatch = rpcNode.watchSockets((socket, reopened) =>
            calls.push({ socket, reopened })
        );
        expect(calls.map((call) => call.reopened)).to.deep.equal([false]);

        await cutAndWaitForDrop(proxy, rpcNode);
        proxy.restore();
        await waitFor(() => calls.length === 2);
        unwatch();

        expect(calls[1].reopened).to.equal(true);
        expect(calls[1].socket === calls[0].socket).to.equal(false);
        expect(calls[0].socket.destroyed).to.equal(true);
    });
}

export async function assertNeverConnectedNodeFailsAtOnce(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, nodes: [rpcNode] }) => {
            const funded = (await testAccount(node, 0)).address;
            expect(await rpcNode.firstAttempt).to.be.instanceOf(Error);

            const error = await rpcNode.getBalance(funded).then(
                () => undefined,
                (failure: unknown) => failure
            );

            expect(isError(error, "NETWORK_ERROR")).to.equal(true);
        },
        { cutBeforeConnecting: true }
    );
}

export async function assertRefusedNodeKeepsReconnecting(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies: [proxy], nodes: [rpcNode] }) => {
            const funded = (await testAccount(node, 0)).address;
            expect(rpcNode.isConnected).to.equal(false);

            proxy.restore();
            await waitFor(() => rpcNode.isConnected);

            expect(await rpcNode.getBalance(funded)).to.equal(
                await node.getBalance(funded)
            );
        },
        { cutBeforeConnecting: true }
    );
}

export async function assertStopReconnectingLeavesNodeDown(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ proxies: [proxy], nodes: [rpcNode] }) => {
            rpcNode.stopReconnecting();
            await cutAndWaitForDrop(proxy, rpcNode);
            proxy.restore();
            const forwardedAtRestore = proxy.forwardedMethods.length;

            await sleep(ABSENCE_WINDOW_MS);

            expect(rpcNode.isConnected).to.equal(false);
            expect(proxy.forwardedMethods.length).to.equal(forwardedAtRestore);
        }
    );
}

export async function assertDestroyFailsHeldRequest(): Promise<void> {
    await withProxiedNodes(1, async ({ node, proxies: [proxy], nodes }) => {
        const [rpcNode] = nodes;
        const funded = (await testAccount(node, 0)).address;
        await cutAndWaitForDrop(proxy, rpcNode);
        const held = rpcNode.getBalance(funded).then(
            () => undefined,
            (failure: unknown) => failure
        );

        rpcNode.destroy();

        expect(isError(await held, "UNSUPPORTED_OPERATION")).to.equal(true);
    });
}

export async function assertTransactionSentToFirstNodeOnly(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const wallet = (await fundedWallet(node)).connect(provider);

        const sent = await wallet.sendTransaction({
            to: Wallet.createRandom().address,
            value: NEW_ACCOUNT_VALUE
        });
        const receipt = await minedReceiptOf(node, sent.hash);

        expect(receipt.status).to.equal(1);
        expect(proxies[0].forwardedMethods).to.include(
            "eth_sendRawTransaction"
        );
        expect(proxies[1].forwardedMethods).not.to.include(
            "eth_sendRawTransaction"
        );
    });
}

export async function assertTransactionFailsOverToNextNode(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const wallet = (await fundedWallet(node)).connect(provider);
        await cutAndWaitForDrop(proxies[0], nodes[0]);

        const sent = await wallet.sendTransaction({
            to: Wallet.createRandom().address,
            value: NEW_ACCOUNT_VALUE
        });
        const receipt = await minedReceiptOf(node, sent.hash);

        expect(receipt.status).to.equal(1);
        expect(proxies[1].forwardedMethods).to.include(
            "eth_sendRawTransaction"
        );
        expect(proxies[0].forwardedMethods).not.to.include(
            "eth_sendRawTransaction"
        );
    });
}

export async function assertTransactionHeldUntilANodeReconnects(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const wallet = await fundedWallet(node);
        const encodedTransaction = await wallet.signTransaction({
            to: Wallet.createRandom().address,
            value: NEW_ACCOUNT_VALUE,
            nonce: 0,
            gasLimit: 21_000n,
            maxFeePerGas: ethers.parseUnits("10", "gwei"),
            // the peer3 lane prices a paid transaction at its tip
            maxPriorityFeePerGas: ethers.parseUnits("2", "gwei"),
            chainId: (await node.getNetwork()).chainId,
            type: 2
        });
        await cutAndWaitForDrop(proxies[0], nodes[0]);
        await cutAndWaitForDrop(proxies[1], nodes[1]);
        let settled = false;
        const broadcast = provider
            .broadcastTransaction(encodedTransaction)
            .finally(() => {
                settled = true;
            });

        await sleep(ABSENCE_WINDOW_MS);
        expect(settled, "no node is connected to send it").to.equal(false);
        proxies[1].restore();
        const response = await broadcast;

        expect(response.hash).to.equal(
            Transaction.from(encodedTransaction).hash
        );
        expect(proxies[1].forwardedMethods).to.include(
            "eth_sendRawTransaction"
        );
        expect(proxies[0].forwardedMethods).not.to.include(
            "eth_sendRawTransaction"
        );
    });
}

export async function assertReadsFailOverToNextNode(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await cutAndWaitForDrop(proxies[0], nodes[0]);

        const balance = await provider.getBalance(funded);

        expect(balance).to.equal(await node.getBalance(funded));
        expect(proxies[1].forwardedMethods).to.include("eth_getBalance");
        expect(proxies[0].forwardedMethods).not.to.include("eth_getBalance");
    });
}

// init codes that store the creation block's timestamp in slot 0 and deploy a
// runtime that runs only after that second, only within it, or never
const RUNS_AFTER_CREATION_INIT_CODE =
    "0x426000556d6000544211600c57600080fd5b00600052600e6012f3";
const RUNS_AT_CREATION_INIT_CODE =
    "0x426000556e600054421115600d57600080fd5b00600052600f6011f3";
// reverts always, with the word 1 after the creation second and 0 within it
const REVERTS_WITH_LATENESS_INIT_CODE =
    "0x426000556c6000544211600052602060" + "00fd600052600d6013f3";

/**
 * `initCode` deployed and sealed on a manual-seal node, then the wall clock
 * past the sealed block's second: the pending block is later than the latest.
 */
async function deploySealed(
    node: JsonRpcProvider,
    initCode: string
): Promise<{ from: string; to: string }> {
    const deployer = await testAccount(node, 0);
    const to = ethers.getCreateAddress({
        from: deployer.address,
        nonce: await node.getTransactionCount(deployer.address)
    });
    // a fixed limit: the peer3 node underestimates the constructor's storage write
    const { hash } = await deployer.sendTransaction({
        data: initCode,
        gasLimit: 200_000
    });
    // one seal: every seal moves the dev node's clock on, so extra seals
    // would leave the creation second behind
    await mineBlocks(node, 1);
    await waitFor(
        async () => (await node.getTransactionReceipt(hash)) !== null
    );
    const sealed = Number(
        (await node.send("eth_getBlockByNumber", ["latest", false])).timestamp
    );
    await waitFor(() => Math.floor(Date.now() / 1000) > sealed + 1);
    return { from: deployer.address, to };
}

/** The block each eth_estimateGas the proxy forwarded named. */
function estimateBlocks(proxy: RpcNodeProxy): unknown[] {
    return proxy.forwardedRequests
        .filter((request) => request.method === "eth_estimateGas")
        .map((request) => (request.params as unknown[])[1]);
}

/** The node's latest block number, read past ethers' request cache. */
async function latestBlockNumber(node: JsonRpcProvider): Promise<number> {
    return Number(await node.send("eth_blockNumber", []));
}

export async function assertGasEstimateSeesPendingBlock(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies, nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const call = await deploySealed(
                node,
                RUNS_AFTER_CREATION_INIT_CODE
            );
            // premise - at the latest block's timestamp the call reverts
            expect(
                await rejectionOf(
                    node.send("eth_estimateGas", [call, "latest"])
                )
            ).to.not.equal(undefined);

            const estimate = await provider.estimateGas(call);

            expect(estimate > 21_000n).to.equal(true);
            expect(estimateBlocks(proxies[0])).to.deep.equal(["pending"]);
        },
        { seal: "manual" }
    );
}

export async function assertPendingOnlyRevertFallsBackToLatest(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies, nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const call = await deploySealed(node, RUNS_AT_CREATION_INIT_CODE);
            // premise - the call reverts at the pending block only
            expect(
                await rejectionOf(
                    node.send("eth_estimateGas", [call, "pending"])
                )
            ).to.not.equal(undefined);

            const estimate = await provider.estimateGas(call);

            expect(estimate).to.equal(
                BigInt(await node.send("eth_estimateGas", [call, "latest"]))
            );
            expect(estimateBlocks(proxies[0])).to.deep.equal([
                "pending",
                "latest"
            ]);
        },
        { seal: "manual" }
    );
}

export async function assertManagedNonceEstimateFallsBackToLatest(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies, nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const call = await deploySealed(node, RUNS_AT_CREATION_INIT_CODE);
            // the sender's own transfer stays unsealed, so its managed nonce
            // runs one past the latest block's
            const sender = await testAccount(node, 0);
            // a raw read: ethers would answer getTransactionCount from the
            // pre-seal read the deploy made within its 250 ms cache
            const senderNonce = Number(
                await node.send("eth_getTransactionCount", [
                    sender.address,
                    "pending"
                ])
            );
            await sender.sendTransaction({
                to: Wallet.createRandom().address,
                value: NEW_ACCOUNT_VALUE,
                gasLimit: 21_000,
                nonce: senderNonce
            });
            const nonce = await provider.getTransactionCount(
                call.from,
                "pending"
            );
            expect(nonce).to.equal(
                (await provider.getTransactionCount(call.from, "latest")) + 1
            );

            const estimate = await provider.estimateGas({ ...call, nonce });

            expect(estimate > 21_000n).to.equal(true);
            expect(estimateBlocks(proxies[0])).to.deep.equal([
                "pending",
                "latest"
            ]);
        },
        { seal: "manual" }
    );
}

export async function assertRevertAtBothBlocksRejects(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies, nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const call = await deploySealed(
                node,
                REVERTS_WITH_LATENESS_INIT_CODE
            );

            const rejection = await rejectionOf(provider.estimateGas(call));

            expect(isError(rejection, "CALL_EXCEPTION")).to.equal(true);
            // the pending block's revert, not the latest block's
            expect(
                isError(rejection, "CALL_EXCEPTION") && BigInt(rejection.data!)
            ).to.equal(1n);
            expect(estimateBlocks(proxies[0])).to.deep.equal([
                "pending",
                "latest"
            ]);
        },
        { seal: "manual" }
    );
}

export async function assertPendingNodeFaultReportsLatestRevert(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies, nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const call = await deploySealed(
                node,
                REVERTS_WITH_LATENESS_INIT_CODE
            );
            // the node cannot build its pending block for any estimate
            proxies[0].rejectRequestsAtBlockTag(
                "eth_estimateGas",
                "pending",
                INTERNAL_ERROR
            );

            const rejection = await rejectionOf(provider.estimateGas(call));

            expect(isError(rejection, "CALL_EXCEPTION")).to.equal(true);
            // the latest block's revert (0: not later than its own block),
            // with its data: the pending fault named none
            expect(
                isError(rejection, "CALL_EXCEPTION") && BigInt(rejection.data!)
            ).to.equal(0n);
            // one pass at the pending block, then the latest block
            expect(proxies[0].failedCount("eth_estimateGas")).to.equal(1);
            expect(estimateBlocks(proxies[0])).to.deep.equal([
                "pending",
                "latest"
            ]);
        },
        { seal: "manual" }
    );
}

export async function assertReadFailsOverWhenNodeDropsMidRequest(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        // the first node takes the read and never answers it
        proxies[0].swallowRequests("eth_getBalance");
        const balance = provider.getBalance(funded);
        await waitFor(() =>
            proxies[0].forwardedMethods.includes("eth_getBalance")
        );

        proxies[0].cut();

        expect(await balance).to.equal(await node.getBalance(funded));
        expect(proxies[1].forwardedMethods).to.include("eth_getBalance");
    });
}

export async function assertBlockEventsComeFromNodeSockets(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funder = await testAccount(node, 0);
        const received: number[] = [];
        // block number → timestamp in seconds
        const timestamps = new Map<number, number>();
        await provider.on("block", (blockNumber: number, timestamp: number) => {
            received.push(blockNumber);
            timestamps.set(blockNumber, timestamp);
        });
        await waitFor(() =>
            proxies.every((proxy) =>
                proxy.forwardedMethods.includes("eth_subscribe")
            )
        );
        const mineOneBlock = async () => {
            const receipt = await (
                await funder.sendTransaction({
                    to: Wallet.createRandom().address,
                    value: NEW_ACCOUNT_VALUE
                })
            ).wait();
            if (!receipt) throw new Error("Expected a mined block");
            return receipt.blockNumber;
        };
        // a subscription is live once a block reached this provider
        const warmUp = await mineOneBlock();
        await waitFor(() => received.includes(warmUp));

        const first = await mineOneBlock();
        const second = await mineOneBlock();
        // each socket delivers in order: by the second block both sockets
        // have delivered the first
        await waitFor(() => received.includes(second));

        expect(received.filter((block) => block === first)).to.deep.equal([
            first
        ]);
        // the event carries the block's timestamp
        expect(timestamps.get(first)).to.equal(
            (await node.getBlock(first))!.timestamp
        );
        await provider.removeAllListeners("block");
    });
}

/** Mines one block on `node` with a plain transfer; its number. */
async function mineTransferBlock(node: JsonRpcProvider): Promise<number> {
    const funder = await testAccount(node, 0);
    const receipt = await (
        await funder.sendTransaction({
            to: Wallet.createRandom().address,
            value: NEW_ACCOUNT_VALUE
        })
    ).wait();
    if (!receipt) throw new Error("Expected a mined block");
    return receipt.blockNumber;
}

/** Until every node socket of `proxies` carries its head subscription. */
async function untilHeadSubscribed(proxies: RpcNodeProxy[]): Promise<void> {
    await waitFor(() =>
        proxies.every((proxy) =>
            proxy.forwardedMethods.includes("eth_subscribe")
        )
    );
}

// The head cases hold a proxy's notifications before the provider subscribes:
// a node that seals blocks on an interval (the peer3 dev node) pushes heads
// by itself, so "pushed nothing yet" must be made, not waited for.

export async function assertServingNodeHeadIsItsOwnPushedHead(): Promise<void> {
    await withProxiedNodes(1, async ({ node, proxies, nodes, logger }) => {
        const held = proxies[0].holdNotifications("eth_subscription");
        const provider = new MultiRpcProvider(nodes, logger);
        await untilHeadSubscribed(proxies);
        const block = await mineTransferBlock(node);
        // blocks exist, but its socket pushed none
        expect(provider.servingNodeHead()).to.equal(undefined);
        held.release();
        // the head moves on with interval blocks: its socket's, never below the mined block
        await waitFor(() => (provider.servingNodeHead() ?? -1) >= block);
    });
}

export async function assertServingNodeHeadClearedWhenItsSocketEnds(): Promise<void> {
    await withProxiedNodes(1, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        await untilHeadSubscribed(proxies);
        const first = await mineTransferBlock(node);
        await waitFor(() => (provider.servingNodeHead() ?? -1) >= first);
        await cutAndWaitForDrop(proxies[0], nodes[0]);
        expect(provider.servingNodeHead()).to.equal(undefined);
        // the reopened socket's pushes stay at the proxy
        const held = proxies[0].holdNotifications("eth_subscription");
        proxies[0].restore();
        await waitFor(() => nodes[0].isConnected);
        await waitFor(() => proxies[0].forwardedCount("eth_subscribe") >= 2);
        const second = await mineTransferBlock(node);
        // a reopened socket has pushed nothing yet
        expect(provider.servingNodeHead()).to.equal(undefined);
        held.release();
        await waitFor(() => (provider.servingNodeHead() ?? -1) >= second);
    });
}

export async function assertServingNodeHeadIgnoresOtherNodesPushes(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        // the serving node's pushes stay at its proxy; the other node's pass
        proxies[0].holdNotifications("eth_subscription");
        const provider = new MultiRpcProvider(nodes, logger);
        const received: number[] = [];
        await provider.on("block", (blockNumber: number) =>
            received.push(blockNumber)
        );
        await untilHeadSubscribed(proxies);
        const block = await mineTransferBlock(node);
        await waitFor(() => received.includes(block));
        expect(provider.servingNodeHead()).to.equal(undefined);
        await provider.removeAllListeners("block");
    });
}

export async function assertServingNodeHeadNotKeptAcrossAServingNodeSwitch(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        // the next node's pushes stay at its proxy
        proxies[1].holdNotifications("eth_subscription");
        const provider = new MultiRpcProvider(nodes, logger);
        await untilHeadSubscribed(proxies);
        const block = await mineTransferBlock(node);
        await waitFor(() => (provider.servingNodeHead() ?? -1) >= block);
        await cutAndWaitForDrop(proxies[0], nodes[0]);
        expect(provider.servingNodeHead()).to.equal(undefined);
    });
}

/**
 * Creation code of a contract that emits one topicless log on every call:
 * it returns the runtime `PUSH1 0 PUSH1 0 LOG0 STOP`.
 */
const LOG_EMITTER_CREATION_CODE = "0x6560006000a0006000526006601af3";

type LogEmitter = {
    /** Logs of this emitter only. */
    filter: { address: string };
    /** Mines one call; resolves with the transaction hash of its log. */
    emitLog: () => Promise<string>;
};

/** Deploys a {@link LOG_EMITTER_CREATION_CODE} contract on `node`. */
async function deployLogEmitter(node: JsonRpcProvider): Promise<LogEmitter> {
    // back-to-back sends: a cached pending nonce would repeat
    const funder = new NonceManager(await testAccount(node, 0));
    const deployment = await funder.sendTransaction({
        data: LOG_EMITTER_CREATION_CODE
    });
    const { contractAddress: address } = await minedReceiptOf(
        node,
        deployment.hash
    );
    if (!address) throw new Error("Expected the log emitter's address");
    return {
        filter: { address },
        emitLog: async () => {
            const sent = await funder.sendTransaction({ to: address });
            await minedReceiptOf(node, sent.hash);
            return sent.hash;
        }
    };
}

/** Every log `provider` delivers for `filter`, in order. */
async function recordLogs(
    provider: MultiRpcProvider,
    filter: LogEmitter["filter"]
): Promise<{
    logs: Log[];
    /** The transaction hash of each delivered log. */
    received: () => string[];
    listener: (log: Log) => void;
}> {
    const logs: Log[] = [];
    const listener = (log: Log) => logs.push(log);
    await provider.on(filter, listener);
    return {
        logs,
        received: () => logs.map((log) => log.transactionHash),
        listener
    };
}

/**
 * The transaction hash of each log every node socket delivers for `filter`,
 * per node. The listener joins the socket's subscription for `filter`, so it
 * runs in the same emit as the provider's own socket listener.
 */
function recordSocketLogs(
    nodes: readonly RpcNodeProvider[],
    filter: LogEmitter["filter"]
): string[][] {
    return nodes.map((rpcNode) => {
        const hashes: string[] = [];
        rpcNode.watchSockets((socket) => {
            void socket.on(filter, (log: Log) =>
                hashes.push(log.transactionHash)
            );
        });
        return hashes;
    });
}

export async function assertLogsComeOnceFromNodeSockets(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        try {
            const emitter = await deployLogEmitter(node);
            const { logs, received } = await recordLogs(
                provider,
                emitter.filter
            );
            const socketLogs = recordSocketLogs(nodes, emitter.filter);
            await waitFor(() =>
                proxies.every((proxy) =>
                    proxy.forwardedMethods.includes("eth_subscribe")
                )
            );
            // a subscription is live once a log reached every socket
            const warmUp = await emitter.emitLog();
            await waitFor(() =>
                socketLogs.every((hashes) => hashes.includes(warmUp))
            );

            const first = await emitter.emitLog();
            const second = await emitter.emitLog();
            // each socket delivers in order: once every socket delivered the
            // second log, every socket delivered its copy of the first
            await waitFor(
                () =>
                    socketLogs.every((hashes) => hashes.includes(second)) &&
                    received().includes(second)
            );

            // every log once, whichever socket delivered it first
            expect([...received()].sort()).to.deep.equal(
                [warmUp, first, second].sort()
            );
            for (const log of logs) {
                expect(log).to.be.instanceOf(Log);
                expect(log.provider).to.equal(provider);
            }
            expect(
                proxies.map((proxy) => proxy.forwardedCount("eth_newFilter"))
            ).to.deep.equal([0, 0]);
        } finally {
            provider.destroy();
        }
    });
}

export async function assertLogsFailOverToNextNodeSocket(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        try {
            // the second node never made a filter of the first one
            proxies[1].failRequests("eth_getFilterChanges");
            const emitter = await deployLogEmitter(node);
            const { received } = await recordLogs(provider, emitter.filter);
            await waitFor(() =>
                proxies.every((proxy) =>
                    proxy.forwardedMethods.includes("eth_subscribe")
                )
            );
            const warmUp = await emitter.emitLog();
            await waitFor(() => received().includes(warmUp));

            await cutAndWaitForDrop(proxies[0], nodes[0]);
            const afterDrop = await emitter.emitLog();

            await waitFor(() => received().includes(afterDrop));
            expect(
                received().filter((hash) => hash === afterDrop)
            ).to.deep.equal([afterDrop]);
        } finally {
            provider.destroy();
        }
    });
}

export async function assertDestroyAfterLogSubscriptionStaysQuiet(): Promise<void> {
    await withProxiedNodes(2, async ({ node, nodes, logger }) => {
        const emitter = await deployLogEmitter(node);
        const provider = new MultiRpcProvider(nodes, logger);
        const rejections = await recordUnhandledRejections(async () => {
            await provider.on(emitter.filter, () => undefined);
            provider.destroy();
        });

        expect(rejections).to.deep.equal([]);
    });
}

export async function assertLogUnsubscribeLeavesNoRequest(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        try {
            const emitter = await deployLogEmitter(node);
            const { received, listener } = await recordLogs(
                provider,
                emitter.filter
            );
            await waitFor(() =>
                proxies.every((proxy) =>
                    proxy.forwardedMethods.includes("eth_subscribe")
                )
            );
            const warmUp = await emitter.emitLog();
            await waitFor(() => received().includes(warmUp));
            const rejections = await recordUnhandledRejections(async () => {
                await provider.off(emitter.filter, listener);
                await waitFor(() =>
                    proxies.every(
                        (proxy) => proxy.forwardedCount("eth_unsubscribe") === 1
                    )
                );
            });

            expect(rejections).to.deep.equal([]);
            expect(await provider.listenerCount()).to.equal(0);
        } finally {
            provider.destroy();
        }
    });
}

export async function assertLogsResubscribedOnReconnectedNodeSocket(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        try {
            const emitter = await deployLogEmitter(node);
            const { received } = await recordLogs(provider, emitter.filter);
            await waitFor(() =>
                proxies.every(
                    (proxy) => proxy.forwardedCount("eth_subscribe") === 1
                )
            );
            const warmUp = await emitter.emitLog();
            await waitFor(() => received().includes(warmUp));

            await cutAndWaitForDrop(proxies[0], nodes[0]);
            proxies[0].restore();
            await waitFor(
                () => proxies[0].forwardedCount("eth_subscribe") === 2
            );
            // the node answers one socket in order: once this read is back,
            // the reopened socket's subscription is live
            await nodes[0].send("eth_blockNumber", []);
            // only the reconnected node is left to deliver the next log
            await cutAndWaitForDrop(proxies[1], nodes[1]);
            const afterReconnect = await emitter.emitLog();

            await waitFor(() => received().includes(afterReconnect));
            expect(
                received().filter((hash) => hash === afterReconnect)
            ).to.deep.equal([afterReconnect]);
        } finally {
            provider.destroy();
        }
    });
}

/** Block heights below the highest delivered log whose logs still deliver. */
const REMEMBERED_LOG_BLOCKS = 128;

/** Blocks between the two withheld logs: more than the sealer of a loaded host adds. */
const SPARE_BLOCKS = 8;

export async function assertLogsBelowRememberedBlocksNotDelivered(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies: [proxy], nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            try {
                const emitter = await deployLogEmitter(node);
                const { received } = await recordLogs(provider, emitter.filter);
                await waitFor(
                    () => proxy.forwardedCount("eth_subscribe") === 1
                );
                await nodes[0].send("eth_blockNumber", []);
                const withheld = proxy.withholdNotifications();
                const oldest = await emitter.emitLog();
                await mineBlocks(node, SPARE_BLOCKS);
                const older = await emitter.emitLog();
                // a node that seals after the send notifies later: keep
                // withholding until both logs are held
                await waitFor(
                    () => withheld.holds(oldest) && withheld.holds(older)
                );
                withheld.stop();
                const oldestBlock = (await minedReceiptOf(node, oldest))
                    .blockNumber;
                // automine: the older log's block is the head, and the next
                // log lands exactly REMEMBERED_LOG_BLOCKS above the oldest
                const head = (await minedReceiptOf(node, older)).blockNumber;
                const blocksToMine =
                    oldestBlock + REMEMBERED_LOG_BLOCKS - 1 - head;
                await mineBlocks(node, blocksToMine);
                const highest = await emitter.emitLog();
                // a block the sealer added moves the limit up, still below the
                // older log's block
                const limit =
                    (await minedReceiptOf(node, highest)).blockNumber -
                    REMEMBERED_LOG_BLOCKS;
                expect(limit).to.be.at.least(oldestBlock);
                expect(limit).to.be.lessThan(head);
                await waitFor(() => received().includes(highest));

                // one socket delivers in order: once the older log is in, the
                // oldest one was already handled
                withheld.release(oldest);
                withheld.release(older);
                await waitFor(() => received().includes(older));

                expect(received()).to.deep.equal([highest, older]);
            } finally {
                provider.destroy();
            }
        },
        { seal: "perTransaction" }
    );
}

export async function assertStartupWithOneUnreachableNode(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        const logger = quietLogger();
        const nodeUrl = node._getConnection().url;
        const [unreachable, reachable] = await Promise.all([
            RpcNodeProxy.start(nodeUrl),
            RpcNodeProxy.start(nodeUrl)
        ]);
        unreachable.cut();
        try {
            const context = await createRuntimeChainContext(
                {
                    ...config,
                    PROVIDER_URLS: [unreachable.url, reachable.url]
                },
                Wallet.createRandom().privateKey,
                logger
            );
            try {
                expect(
                    context.provider.nodes.map((rpcNode) => rpcNode.isConnected)
                ).to.deep.equal([false, true]);
                // the node seals on an interval: a block can land between reads
                const before = await latestBlockNumber(node);
                const answered = await context.provider.getBlockNumber();
                expect(answered).to.be.within(
                    before,
                    await latestBlockNumber(node)
                );
            } finally {
                await context.provider.destroy();
            }
        } finally {
            await Promise.all([unreachable.close(), reachable.close()]);
            logger.dispose();
        }
    });
}

export async function assertStartupFailsWithoutReachableNode(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        const logger = quietLogger();
        const nodeUrl = node._getConnection().url;
        const proxies = await Promise.all([
            RpcNodeProxy.start(nodeUrl),
            RpcNodeProxy.start(nodeUrl)
        ]);
        for (const proxy of proxies) proxy.cut();
        try {
            const failure = await createRuntimeChainContext(
                {
                    ...config,
                    // a hosted endpoint's path and query carry its API key
                    PROVIDER_URLS: proxies.map(
                        (proxy) => `${proxy.url}/v2/secret-path?key=secret-key`
                    )
                },
                Wallet.createRandom().privateKey,
                logger
            ).then(
                () => undefined,
                (error: unknown) => error
            );

            if (!(failure instanceof Error))
                throw new Error("Expected startup to fail");
            const message = failure.message;
            expect(message).to.include(
                "requires a reachable WebSocket provider"
            );
            expect(message).to.include(`${proxies[0].url}: `);
            expect(message).to.include(`${proxies[1].url}: `);
            expect(message).not.to.include("secret");
        } finally {
            await Promise.all(proxies.map((proxy) => proxy.close()));
            logger.dispose();
        }
    });
}

export async function assertRpcNodesProviderFailsWithoutReachableNode(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        const logger = quietLogger();
        const nodeUrl = node._getConnection().url;
        const proxies = await Promise.all([
            RpcNodeProxy.start(nodeUrl),
            RpcNodeProxy.start(nodeUrl)
        ]);
        for (const proxy of proxies) proxy.cut();
        try {
            const urls = proxies.map(
                // a hosted endpoint's path and query carry its API key
                (proxy) => `${proxy.url}/v2/secret-path?key=secret-key`
            );
            const failure = await createRpcNodesProvider(
                {
                    PROVIDER_URL: urls[0],
                    PROVIDER_URLS: urls,
                    LIGHT_CLIENT_COMPARE_READS: false
                },
                logger
            ).then(
                () => undefined,
                (error: unknown) => error
            );

            if (!(failure instanceof Error))
                throw new Error("Expected chain access startup to fail");
            expect(failure.message).to.match(
                /^Chain access requires a reachable WebSocket provider at /
            );
            expect(failure.message).to.include(`${proxies[0].url}: `);
            expect(failure.message).to.include(`${proxies[1].url}: `);
            expect(failure.message).not.to.include("secret");
            // a destroyed node never reconnects once its endpoint is back
            for (const proxy of proxies) proxy.restore();
            await sleep(ABSENCE_WINDOW_MS);
            expect(
                proxies.map((proxy) => proxy.forwardedMethods)
            ).to.deep.equal([[], []]);
        } finally {
            await Promise.all(proxies.map((proxy) => proxy.close()));
            logger.dispose();
        }
    });
}

export async function assertStartupDoesNotWaitForASilentNode(): Promise<void> {
    await withIsolatedHardhatNode(
        async (node) => {
            // the light client reads no state at the genesis block, and the
            // test sends no transaction that would seal another one
            await mineBlocks(node, 1);
            const logger = quietLogger();
            const nodeUrl = node._getConnection().url;
            const [silent, reachable] = await Promise.all([
                RpcNodeProxy.start(nodeUrl),
                RpcNodeProxy.start(nodeUrl)
            ]);
            // the socket opens, but its network request is never answered
            silent.blackhole();
            try {
                const context = await createRuntimeChainContext(
                    { ...config, PROVIDER_URLS: [silent.url, reachable.url] },
                    Wallet.createRandom().privateKey,
                    logger
                );
                try {
                    const [silentNode] = context.provider.nodes;
                    const silentAttempt = await Promise.race([
                        silentNode.firstAttempt.then(() => "settled"),
                        // after every step an attempt already settled still takes
                        sleep(0).then(() => "pending")
                    ]);

                    expect(silentAttempt).to.equal("pending");
                    expect(await context.provider.getBlockNumber()).to.equal(
                        await latestBlockNumber(node)
                    );
                } finally {
                    context.provider.destroy();
                }
            } finally {
                await Promise.all([silent.close(), reachable.close()]);
                logger.dispose();
            }
        },
        { seal: "perTransaction" }
    );
}

export async function assertSilentNodeMarkedDeadAndReadFailsOver(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        // the path dies without a close: no socket event reports it
        proxies[0].blackhole();

        const balance = await provider.getBalance(funded);

        expect(balance).to.equal(await node.getBalance(funded));
        expect(nodes[0].isConnected).to.equal(false);
        expect(proxies[1].forwardedMethods).to.include("eth_getBalance");
        proxies[0].restore();
        await waitFor(() => nodes[0].isConnected);
    });
}

export async function assertNodeOnAnotherChainRefused(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        // a second private chain, for a node configured against the wrong chain
        const otherChainId = Number((await node.getNetwork()).chainId + 1n);
        await withIsolatedHardhatNode(
            async (otherChainNode) => {
                const logger = quietLogger();
                const [sameChain, otherChain] = await Promise.all([
                    RpcNodeProxy.start(node._getConnection().url),
                    RpcNodeProxy.start(otherChainNode._getConnection().url)
                ]);
                otherChain.cut();
                const expectedChain = {};
                const nodes = [
                    new RpcNodeProvider(sameChain.url, logger, expectedChain),
                    new RpcNodeProvider(otherChain.url, logger, expectedChain)
                ];
                try {
                    expect(await nodes[0].firstAttempt).to.equal(undefined);
                    otherChain.restore();
                    // a reconnect attempt reached the other chain's node
                    await waitFor(() =>
                        otherChain.forwardedMethods.includes("eth_chainId")
                    );

                    await sleep(ABSENCE_WINDOW_MS);

                    expect(nodes[1].isConnected).to.equal(false);
                    expect(nodes[0].isConnected).to.equal(true);
                } finally {
                    for (const rpcNode of nodes) rpcNode.destroy();
                    await Promise.all([sameChain.close(), otherChain.close()]);
                    logger.dispose();
                }
            },
            { chainId: otherChainId }
        );
    });
}

export async function assertDestroyRejectsInFlightRead(): Promise<void> {
    await withProxiedNodes(1, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        proxies[0].swallowRequests("eth_getBalance");
        const read = provider.getBalance(funded).then(
            () => undefined,
            (failure: unknown) => failure
        );
        await waitFor(() =>
            proxies[0].forwardedMethods.includes("eth_getBalance")
        );

        provider.destroy();

        expect(isError(await read, "UNSUPPORTED_OPERATION")).to.equal(true);
    });
}

export async function assertDestroyRejectsWaitingRead(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await cutAndWaitForDrop(proxies[0], nodes[0]);
        await cutAndWaitForDrop(proxies[1], nodes[1]);
        const read = provider.getBalance(funded).then(
            () => undefined,
            (failure: unknown) => failure
        );

        provider.destroy();

        expect(isError(await read, "UNSUPPORTED_OPERATION")).to.equal(true);
    });
}

export async function assertStopReconnectingRejectsWaitingRead(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await cutAndWaitForDrop(proxies[0], nodes[0]);
        await cutAndWaitForDrop(proxies[1], nodes[1]);
        const read = exhaustedReadFailureOf(() => provider.getBalance(funded));

        provider.stopReconnecting();

        expect(String((await read).cause)).to.include(
            "no RPC node is connected and none reconnects"
        );
    });
}

export async function assertCloseAnswersTransactionWaitHeadRead(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies: [proxy], nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const sender = await testAccount(node, 0);
            // unsealed: the wait below ends on the block that mines it
            const { hash } = await sender.sendTransaction({
                to: Wallet.createRandom().address,
                value: NEW_ACCOUNT_VALUE
            });
            const pending = await provider.getTransaction(hash);
            if (!pending) throw new Error(`No pending transaction ${hash}`);
            const waited = pending.wait();
            await waitFor(() =>
                proxy.forwardedMethods.includes("eth_subscribe")
            );
            // the head read the wait sends once the block arrives stays unanswered
            const headReads = proxy.holdReplies("eth_blockNumber");
            await mineBlocks(node, 1);
            await waitFor(() => headReads.heldReplies() > 0);

            const rejections = await recordUnhandledRejections(async () => {
                const closed = provider.close();
                await sleep(CLOSE_STARTED_MS);
                headReads.release();
                await closed;
            });

            expect(rejections).to.deep.equal([]);
            expect((await waited)?.hash).to.equal(hash);
            expect(provider.destroyed).to.equal(true);
        },
        { seal: "manual" }
    );
}

export async function assertCloseAnswersReadQueuedInSameTurn(): Promise<void> {
    await withProxiedNodes(1, async ({ nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        let read: Promise<number> | undefined;

        const rejections = await recordUnhandledRejections(async () => {
            // queued by ethers, not yet sent to a node, when close starts
            read = provider.getBlockNumber();
            await provider.close();
        });

        expect(rejections).to.deep.equal([]);
        expect(await read).to.be.a("number");
        expect(provider.destroyed).to.equal(true);
    });
}

export async function assertCloseDestroysAtOnceWithNothingInFlight(): Promise<void> {
    await withProxiedNodes(1, async ({ nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        // its network check is answered, so nothing is in flight
        await provider.getNetwork();
        const sent = provider.requestCount;
        const startedAt = Date.now();

        await provider.close();

        expect(provider.requestCount).to.equal(sent);

        expect(Date.now() - startedAt).to.be.lessThan(
            CLOSE_ANSWER_TIMEOUT_MS / 5
        );
        expect(provider.destroyed).to.equal(true);
        expect(nodes.map((rpcNode) => rpcNode.isConnected)).to.deep.equal([
            false
        ]);
    });
}

export async function assertCloseRejectsReadWaitingForNodeAtOnce(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await cutAndWaitForDrop(proxies[0], nodes[0]);
        await cutAndWaitForDrop(proxies[1], nodes[1]);
        const sent = provider.requestCount;
        const read = provider.getBalance(funded).then(
            () => undefined,
            (failure: unknown) => failure
        );
        // sent, so it waits for a node when close starts
        await waitFor(() => provider.requestCount > sent);
        let closedAfterMs = Infinity;

        const rejections = await recordUnhandledRejections(async () => {
            const startedAt = Date.now();
            await provider.close();
            closedAfterMs = Date.now() - startedAt;
        });

        // a shutdown is no failed read: nothing is reported as fatal
        expect(rejections).to.deep.equal([]);
        expect(closedAfterMs).to.be.lessThan(CLOSE_ANSWER_TIMEOUT_MS / 5);
        expect(isError(await read, "UNSUPPORTED_OPERATION")).to.equal(true);
        expect(provider.destroyed).to.equal(true);
    });
}

export async function assertCloseDestroysAfterBoundOnUnansweredRead(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies: [proxy], nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const funded = (await testAccount(node, 0)).address;
            proxy.swallowRequests("eth_getBalance");
            const read = provider.getBalance(funded).then(
                () => undefined,
                (failure: unknown) => failure
            );
            await waitFor(() =>
                proxy.forwardedMethods.includes("eth_getBalance")
            );
            const startedAt = Date.now();

            await provider.close();

            const closedAfterMs = Date.now() - startedAt;
            expect(closedAfterMs).to.be.at.least(CLOSE_ANSWER_TIMEOUT_MS);
            expect(closedAfterMs).to.be.lessThan(CLOSE_ANSWER_TIMEOUT_MS * 2);
            expect(provider.destroyed).to.equal(true);
            expect(isError(await read, "UNSUPPORTED_OPERATION")).to.equal(true);
        }
    );
}

export async function assertCloseAnswersReadSentAfterAnAnswer(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies: [proxy], nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const sender = await testAccount(node, 0);
            const { hash } = await sender.sendTransaction({
                to: Wallet.createRandom().address,
                value: NEW_ACCOUNT_VALUE
            });
            await mineBlocks(node, 1);
            const response = await provider.getTransaction(hash);
            if (!response) throw new Error(`No transaction ${hash}`);
            // the wait reads the head only once its receipt read is answered
            const receiptReads = proxy.holdReplies("eth_getTransactionReceipt");
            let waited: Promise<TransactionReceipt | null> | undefined;

            const rejections = await recordUnhandledRejections(async () => {
                waited = response.wait(1);
                await waitFor(() => receiptReads.heldReplies() > 0);
                const closed = provider.close();
                // time is the input: close is waiting for the held read by
                // then, so the head read comes only after its first look
                await sleep(CLOSE_STARTED_MS);
                const headReads = proxy.forwardedCount("eth_blockNumber");
                receiptReads.release();
                await closed;
                // the wait counts its confirmations from a head read sent
                // after the receipt answer; close stopped the heartbeat
                expect(
                    proxy.forwardedCount("eth_blockNumber")
                ).to.be.greaterThan(headReads);
            });

            expect(rejections).to.deep.equal([]);
            expect((await waited)?.hash).to.equal(hash);
            expect(provider.destroyed).to.equal(true);
        },
        { seal: "manual" }
    );
}

export async function assertTransactionFailsOverAfterFirstNodeForwardedIt(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const wallet = (await fundedWallet(node)).connect(provider);
        const manager = new HostNonceManager(wallet);
        // the first node takes the transaction but its answer never returns
        proxies[0].swallowReplies("eth_sendRawTransaction");
        const sending = manager.sendTransaction({
            to: Wallet.createRandom().address,
            value: NEW_ACCOUNT_VALUE
        });
        await waitFor(() =>
            proxies[0].forwardedMethods.includes("eth_sendRawTransaction")
        );

        proxies[0].cut();
        const sent = await sending;

        expect((await minedReceiptOf(node, sent.hash)).status).to.equal(1);
        expect(proxies[1].forwardedMethods).to.include(
            "eth_sendRawTransaction"
        );
        const next = await manager.sendTransaction({
            to: Wallet.createRandom().address,
            value: NEW_ACCOUNT_VALUE
        });
        expect(next.nonce).to.equal(sent.nonce + 1);
        expect((await minedReceiptOf(node, next.hash)).status).to.equal(1);
    });
}

export async function assertTransactionWaitResolvesAfterReconnect(): Promise<void> {
    await withProxiedNodes(
        2,
        async ({ node, proxies, nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const funder = await testAccount(node, 0);
            const wallet = (await fundedWallet(node)).connect(provider);
            const sent = await wallet.sendTransaction({
                to: Wallet.createRandom().address,
                value: NEW_ACCOUNT_VALUE
            });
            const mined = await minedReceiptOf(node, sent.hash);
            // block events start on the sockets the cut below replaces
            const received: number[] = [];
            await provider.on("block", (blockNumber: number) =>
                received.push(blockNumber)
            );
            await cutAndWaitForDrop(proxies[0], nodes[0]);
            await cutAndWaitForDrop(proxies[1], nodes[1]);
            proxies[0].restore();
            proxies[1].restore();
            await waitFor(() => nodes.every((rpcNode) => rpcNode.isConnected));
            // one confirmation more than the chain has now (the seal can add an
            // empty block): only a later block's event can end this wait
            const head = await node.getBlockNumber();
            const waited = sent.wait(head - mined.blockNumber + 2);
            await waitFor(
                async () => (await provider.listenerCount("block")) > 1
            );

            // a normal transaction on the private node mines that later block
            const later = await minedReceiptOf(
                node,
                (
                    await funder.sendTransaction({
                        to: Wallet.createRandom().address,
                        value: NEW_ACCOUNT_VALUE
                    })
                ).hash
            );

            await waitFor(() => received.includes(later.blockNumber));
            const receipt = await waited;
            expect(receipt?.hash).to.equal(sent.hash);
        },
        { seal: "perTransaction" }
    );
}

/** A logger whose entries the test reads back. */
export function recordingLogger(level: "debug" | "warn" | "error"): {
    logger: Logger;
    entries: () => LogEntry[];
} {
    const store = new LogStore(1024 * 1024, true);
    const logger = new NodeLogger(
        {},
        {},
        level,
        store,
        { attachErrorListener: false },
        new Set(),
        true
    );
    return { logger, entries: () => store.getAllLogs() };
}

/** Collects the unhandled rejections raised while `use` runs. */
async function recordUnhandledRejections(
    use: () => Promise<void>
): Promise<unknown[]> {
    const rejections: unknown[] = [];
    const record = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", record);
    try {
        await use();
        // rejections surface on a later turn of the event loop
        await sleep(ABSENCE_WINDOW_MS);
    } finally {
        process.off("unhandledRejection", record);
    }
    return rejections;
}

export async function assertDestroyDuringPendingAttemptStaysQuiet(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        const proxy = await RpcNodeProxy.start(node._getConnection().url);
        // the socket opens, but the attempt's network request never answers
        proxy.blackhole();
        const { logger, entries } = recordingLogger("debug");
        const rpcNode = new RpcNodeProvider(proxy.url, logger);
        try {
            const rejections = await recordUnhandledRejections(async () => {
                await waitFor(() => proxy.forwardedCount("eth_chainId") > 0);
                rpcNode.destroy();
                const loggedAtDestroy = entries().length;
                logger.dispose({ cascadeChildren: true });
                // the pending attempt now fails at once
                proxy.cut();

                expect(await rpcNode.firstAttempt).to.be.instanceOf(Error);
                expect(entries().length).to.equal(loggedAtDestroy);
            });

            expect(rejections).to.deep.equal([]);
        } finally {
            rpcNode.destroy();
            await proxy.close();
        }
    });
}

export async function assertUnsubscribeAnsweredAfterDestroyStaysQuiet(): Promise<void> {
    await withProxiedNodes(1, async ({ proxies: [proxy], nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const listener = () => undefined;
        // a log subscription: the provider's own head subscription on the
        // socket stays open for its lifetime, so only this one is unsubscribed
        const filter = { address: Wallet.createRandom().address };
        await provider.on(filter, listener);
        await waitFor(() => proxy.forwardedCount("eth_subscribe") >= 2);
        const unsubscribe = proxy.holdReplies("eth_unsubscribe");
        const rejections = await recordUnhandledRejections(async () => {
            // the last log listener goes: ethers unsubscribes the node
            // socket without awaiting the answer
            await provider.off(filter, listener);
            await waitFor(() => unsubscribe.heldReplies() === 1);
            // the answer reaches the socket after the provider is destroyed
            unsubscribe.release();
            provider.destroy();
        });

        expect(rejections).to.deep.equal([]);
    });
}

export async function assertUnsubscribeErrorAnswerStaysQuiet(): Promise<void> {
    await withProxiedNodes(1, async ({ proxies: [proxy], nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        try {
            const listener = () => undefined;
            // a log subscription: the provider's own head subscription on the
            // socket stays open for its lifetime, so only this one is unsubscribed
            const filter = { address: Wallet.createRandom().address };
            await provider.on(filter, listener);
            await waitFor(() => proxy.forwardedCount("eth_subscribe") >= 2);
            proxy.failNextRequest("eth_unsubscribe");
            const rejections = await recordUnhandledRejections(async () => {
                // the live node answers the unawaited unsubscribe with an error
                await provider.off(filter, listener);
                await waitFor(() => proxy.failedCount("eth_unsubscribe") === 1);
            });

            expect(rejections).to.deep.equal([]);
            expect(await provider.getBlockNumber()).to.be.a("number");
        } finally {
            provider.destroy();
        }
    });
}

export async function assertHeartbeatErrorAnswerKeepsNode(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ proxies: [proxy], nodes: [rpcNode] }) => {
            // its network detection has read the chain id already
            await rpcNode.getNetwork();
            const chainIdReads = proxy.forwardedCount("eth_chainId");
            const heartbeats = proxy.forwardedCount("eth_blockNumber");
            proxy.failNextRequest("eth_blockNumber");

            // time is the input: one heartbeat period, then its answer
            await waitFor(
                () => proxy.forwardedCount("eth_blockNumber") > heartbeats
            );
            await sleep(ABSENCE_WINDOW_MS);

            expect(rpcNode.isConnected).to.equal(true);
            expect(proxy.forwardedCount("eth_chainId")).to.equal(chainIdReads);
        }
    );
}

export async function assertChainIdAskedOncePerConnection(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies: [proxy], nodes: [rpcNode] }) => {
            const { chainId } = await node.getNetwork();
            expect((await rpcNode.getNetwork()).chainId).to.equal(chainId);
            expect(await rpcNode.getBlockNumber()).to.be.a("number");
            expect(proxy.forwardedCount("eth_chainId")).to.equal(1);

            await cutAndWaitForDrop(proxy, rpcNode);
            // the network stays known while the node is down
            const whileCut = await Promise.race([
                rpcNode.getNetwork(),
                sleep(ABSENCE_WINDOW_MS).then(() => undefined)
            ]);
            expect(whileCut?.chainId).to.equal(chainId);
            proxy.restore();
            await waitFor(() => rpcNode.isConnected);
            expect(await rpcNode.getBlockNumber()).to.be.a("number");

            expect(proxy.forwardedCount("eth_chainId")).to.equal(2);
        }
    );
}

export async function assertChainIdAskedOnlyByNodeSockets(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        try {
            const { chainId } = await node.getNetwork();
            expect((await provider.getNetwork()).chainId).to.equal(chainId);
            expect(await provider.getBlockNumber()).to.be.a("number");

            expect(
                proxies.map((proxy) => proxy.forwardedCount("eth_chainId"))
            ).to.deep.equal([1, 1]);
        } finally {
            provider.destroy();
        }
    });
}

export async function assertFirstNodeUnlistedErrorFailsReadOver(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        proxies[0].failNextRequest("eth_getBalance");

        const balance = await provider.getBalance(funded);

        // -32000 "request failed" is named by no rule: no answer from that node
        expect(balance).to.equal(await node.getBalance(funded));
        expect(proxies[0].failedCount("eth_getBalance")).to.equal(1);
        expect(proxies[1].forwardedCount("eth_getBalance")).to.equal(1);
    });
}

export async function assertNodeInternalErrorFailsCallOver(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        proxies[0].failNextRequestInternally("eth_call");

        const result = await provider.call({ to: funded, data: "0x" });

        expect(result).to.equal("0x");
        expect(proxies[0].failedCount("eth_call")).to.equal(1);
        expect(proxies[1].forwardedCount("eth_call")).to.equal(1);
    });
}

export async function assertNodeInternalErrorOfEveryNodeEndsAfterThreePasses(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        for (const proxy of proxies)
            proxy.rejectRequests("eth_call", INTERNAL_ERROR);

        const error = await exhaustedReadFailureOf(() =>
            provider.call({ to: funded, data: "0x" })
        );

        expect(isError(error.cause, "CALL_EXCEPTION")).to.equal(true);
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_call"))
        ).to.deep.equal([3, 3]);
    });
}

export async function assertNodeInternalErrorAnsweredOnSecondPass(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        for (const proxy of proxies)
            proxy.failNextRequestInternally("eth_call");

        const result = await provider.call({ to: funded, data: "0x" });

        expect(result).to.equal("0x");
        // pass one fails on both nodes, pass two is answered by the first
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_call"))
        ).to.deep.equal([2, 1]);
    });
}

export async function assertPrunedStateOfEveryNodeEndsAfterThreePasses(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        for (const proxy of proxies)
            proxy.rejectRequests("eth_getBalance", PRUNED_STATE_ERROR);

        const error = await exhaustedReadFailureOf(() =>
            provider.getBalance(funded, 1)
        );

        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBalance"))
        ).to.deep.equal([3, 3]);
    });
}

export async function assertOutOfGasIsFinal(): Promise<void> {
    await withProxiedNodes(
        2,
        async ({ node, proxies, nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const funded = (await testAccount(node, 0)).address;
            proxies[0].rejectRequests("eth_call", OUT_OF_GAS_ERROR);

            const error = await provider.call({ to: funded, data: "0x" }).then(
                () => undefined,
                (failure: unknown) => failure
            );

            // the chain's answer: no second pass, no other node, no typed error
            expect(isError(error, "CALL_EXCEPTION")).to.equal(true);
            expect(error).not.to.be.instanceOf(ChainReadFailedError);
            expect(proxies[0].forwardedCount("eth_call")).to.equal(1);
            expect(proxies[1].forwardedMethods).not.to.include("eth_call");
        },
        { executionFailureMessages: ["out of gas"] }
    );
}

export async function assertOutOfGasUnlistedIsNoAnswer(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        proxies[0].rejectRequests("eth_call", OUT_OF_GAS_ERROR);

        // no node lists the message: the first node cannot answer, the second does
        const result = await provider.call({ to: funded, data: "0x" });

        expect(result).to.equal("0x");
        expect(proxies[1].forwardedCount("eth_call")).to.equal(1);
    });
}

export async function assertHeaderNotFoundFailsReadOver(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        proxies[0].rejectRequests("eth_getBalance", {
            code: -32000,
            message: "header not found"
        });

        const balance = await provider.getBalance(funded);

        expect(balance > 0n).to.equal(true);
        expect(proxies[0].forwardedCount("eth_getBalance")).to.equal(1);
        expect(proxies[1].forwardedCount("eth_getBalance")).to.equal(1);
    });
}

/** The first node answers a read with the EIP-1474 code `code`, which asks to try later; the second node answers it. */
export async function assertTryLaterFailsReadOver(
    code: number,
    message: string
): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        proxies[0].rejectRequests("eth_getBalance", { code, message });

        const balance = await provider.getBalance(funded);

        expect(balance > 0n).to.equal(true);
        expect(proxies[0].forwardedCount("eth_getBalance")).to.equal(1);
        expect(proxies[1].forwardedCount("eth_getBalance")).to.equal(1);
    });
}

export async function assertOtherServerErrorOfEveryNodeEndsAfterThreePasses(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        for (const proxy of proxies)
            proxy.rejectRequests("eth_getBalance", {
                code: -32000,
                message: "busy"
            });

        const error = await provider.getBalance(funded).then(
            () => undefined,
            (failure: unknown) => failure
        );

        // every node is asked on each pass; the last answer reaches the caller as the node gave it
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBalance"))
        ).to.deep.equal([3, 3]);
        expect(error).not.to.be.instanceOf(ChainReadFailedError);
        if (!isError(error, "UNKNOWN_ERROR"))
            throw new Error("Expected the node's -32000 answer");
        expect(error.error).to.deep.equal({ code: -32000, message: "busy" });
    });
}

export async function assertTransactionServerErrorIsFinal(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const encodedTransaction = await Wallet.createRandom().signTransaction({
            to: Wallet.createRandom().address,
            value: NEW_ACCOUNT_VALUE,
            nonce: 0,
            gasLimit: 21_000n,
            maxFeePerGas: ethers.parseUnits("10", "gwei"),
            // the peer3 lane prices a paid transaction at its tip
            maxPriorityFeePerGas: ethers.parseUnits("2", "gwei"),
            chainId: (await node.getNetwork()).chainId,
            type: 2
        });
        proxies[0].rejectRequests("eth_sendRawTransaction", {
            code: -32000,
            message: "busy"
        });

        const error = await provider
            .broadcastTransaction(encodedTransaction)
            .then(
                () => undefined,
                (failure: unknown) => failure
            );

        // a send is never asked again: the node may have pooled it
        expect(error).to.be.instanceOf(Error);
        expect(error).not.to.be.instanceOf(ChainReadFailedError);
        expect(proxies[0].forwardedCount("eth_sendRawTransaction")).to.equal(1);
        expect(proxies[1].forwardedMethods).not.to.include(
            "eth_sendRawTransaction"
        );
    });
}

export async function assertUnknownBlockFailsReadOver(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        proxies[0].rejectRequests("eth_getBalance", {
            code: 4003,
            message: "UnknownBlock"
        });

        const balance = await provider.getBalance(funded);

        expect(balance > 0n).to.equal(true);
        expect(proxies[1].forwardedCount("eth_getBalance")).to.equal(1);
    });
}

export async function assertNumberedBlockMissingBelowHeadFailsOver(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        await untilHeadSubscribed(proxies);
        const block = await mineTransferBlock(node);
        await waitFor(() => (provider.servingNodeHead() ?? -1) >= block);
        proxies[0].answerRequests("eth_getBlockByNumber", null);

        const read = await provider.getBlock(block);

        // the first node pushed a head at or above the block, so its null is a fault
        expect(read?.number).to.equal(block);
        expect(proxies[1].forwardedCount("eth_getBlockByNumber")).to.equal(1);
    });
}

export async function assertTransactionInternalErrorIsFinal(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const encodedTransaction = await Wallet.createRandom().signTransaction({
            to: Wallet.createRandom().address,
            value: NEW_ACCOUNT_VALUE,
            nonce: 0,
            gasLimit: 21_000n,
            maxFeePerGas: ethers.parseUnits("10", "gwei"),
            // the peer3 lane prices a paid transaction at its tip
            maxPriorityFeePerGas: ethers.parseUnits("2", "gwei"),
            chainId: (await node.getNetwork()).chainId,
            type: 2
        });
        proxies[0].failNextRequestInternally("eth_sendRawTransaction");

        const error = await provider
            .broadcastTransaction(encodedTransaction)
            .then(
                () => undefined,
                (failure: unknown) => failure
            );

        if (!isError(error, "UNKNOWN_ERROR"))
            throw new Error("Expected the node's internal error");
        // the node's own answer, as ethers keeps it
        expect(error.error).to.deep.equal({
            code: -32603,
            message: "Internal error"
        });
        expect(proxies[0].failedCount("eth_sendRawTransaction")).to.equal(1);
        expect(proxies[1].forwardedMethods).not.to.include(
            "eth_sendRawTransaction"
        );
    });
}

export async function assertInternalErrorWithRevertDataIsFinal(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        proxies[0].revertNextRequestInternally("eth_call");

        const error = await provider.call({ to: funded, data: "0x" }).then(
            () => undefined,
            (failure: unknown) => failure
        );

        expect(isError(error, "CALL_EXCEPTION")).to.equal(true);
        expect(proxies[0].failedCount("eth_call")).to.equal(1);
        expect(proxies[1].forwardedMethods).not.to.include("eth_call");
    });
}

export async function assertNodeInternalErrorWithoutConnectedNextNodeEndsAfterThreePasses(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await cutAndWaitForDrop(proxies[1], nodes[1]);
        proxies[0].rejectRequests("eth_call", INTERNAL_ERROR);
        const startedAt = Date.now();

        const error = await exhaustedReadFailureOf(() =>
            provider.call({ to: funded, data: "0x" })
        );

        // time is the oracle: no wait for the cut node to reconnect
        expect(Date.now() - startedAt).to.be.below(ABSENCE_WINDOW_MS);
        expect(proxies[0].forwardedCount("eth_call")).to.equal(3);
        expect(proxies[1].forwardedMethods).not.to.include("eth_call");
    });
}

export async function assertMissingLatestBlockFailsOver(): Promise<void> {
    await withProxiedNodes(2, async ({ proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        proxies[0].answerRequests("eth_getBlockByNumber", null);

        const block = await provider.getBlock("latest");

        expect(block).to.not.equal(null);
        expect(proxies[0].forwardedCount("eth_getBlockByNumber")).to.equal(1);
        expect(proxies[1].forwardedCount("eth_getBlockByNumber")).to.equal(1);
    });
}

export async function assertMissingLatestBlockOfEveryNodeEndsAfterThreePasses(): Promise<void> {
    await withProxiedNodes(2, async ({ proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        for (const proxy of proxies)
            proxy.answerRequests("eth_getBlockByNumber", null);

        const error = await exhaustedReadFailureOf(() =>
            provider.getBlock("latest")
        );

        expect(isError(error.cause, "UNKNOWN_ERROR")).to.equal(true);
        // three passes, then the failure is final
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBlockByNumber"))
        ).to.deep.equal([3, 3]);
    });
}

export async function assertMissingLatestBlockOfEveryNodeAnsweredOnSecondPass(): Promise<void> {
    await withProxiedNodes(2, async ({ proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        for (const proxy of proxies)
            proxy.answerNextRequest("eth_getBlockByNumber", null);

        const block = await provider.getBlock("latest");

        expect(block).to.not.equal(null);
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBlockByNumber"))
        ).to.deep.equal([2, 1]);
    });
}

export async function assertInternalErrorIsTheCauseOverMissingLatestBlock(): Promise<void> {
    await withProxiedNodes(2, async ({ proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        proxies[0].answerRequests("eth_getBlockByNumber", null);
        proxies[1].rejectRequests("eth_getBlockByNumber", INTERNAL_ERROR);

        const error = await exhaustedReadFailureOf(() =>
            provider.getBlock("latest")
        );

        // both faults end the read after three passes; the internal error is its cause
        expect(String(error.cause)).to.include("Internal error");
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBlockByNumber"))
        ).to.deep.equal([3, 3]);
    });
}

export async function assertMissingNumberedBlockIsAnswer(): Promise<void> {
    await withProxiedNodes(2, async ({ proxies, nodes, logger }) => {
        // no node's socket pushed a head: a node with no head known is asked
        proxies[0].holdNotifications("eth_subscription");
        proxies[1].holdNotifications("eth_subscription");
        const provider = new MultiRpcProvider(nodes, logger);

        const block = await provider.getBlock(1_000_000);

        expect(block).to.equal(null);
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBlockByNumber"))
        ).to.deep.equal([1, 0]);
    });
}

/**
 * A provider over two proxied nodes whose first pushes no head and whose
 * second pushed a freshly mined block's head, then `stage` with that block.
 */
async function withHeadOnlyOnSecondNode(
    stage: (context: {
        provider: MultiRpcProvider;
        proxies: RpcNodeProxy[];
        block: number;
    }) => Promise<void>
): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        proxies[0].holdNotifications("eth_subscription");
        const provider = new MultiRpcProvider(nodes, logger);
        let pushedHead = -1;
        await provider.on("block", (blockNumber: number) => {
            pushedHead = Math.max(pushedHead, blockNumber);
        });
        await untilHeadSubscribed(proxies);
        const block = await mineTransferBlock(node);
        // only the second node pushes, so its head reached the block
        await waitFor(() => pushedHead >= block);
        proxies[0].answerRequests("eth_getBlockByNumber", null);
        try {
            await stage({ provider, proxies, block });
        } finally {
            await provider.removeAllListeners("block");
        }
    });
}

export async function assertBlockMissingOnNodeWithNoHeadFailsOverBelowAnotherNodesHead(): Promise<void> {
    await withHeadOnlyOnSecondNode(async ({ provider, proxies, block }) => {
        const read = await provider.getBlock(block);

        // the first node lags the node that pushed the block: its null is a fault
        expect(read?.number).to.equal(block);
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBlockByNumber"))
        ).to.deep.equal([1, 1]);
    });
}

export async function assertBlockMissingOnNodeWithNoHeadAboveEveryHeadIsAnswer(): Promise<void> {
    await withHeadOnlyOnSecondNode(async ({ provider, proxies, block }) => {
        // far above any head: a node that seals on an interval mines the next ones
        const read = await provider.getBlock(block + 1_000_000);

        // above every pushed head the block is not mined yet: no failover
        expect(read).to.equal(null);
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBlockByNumber"))
        ).to.deep.equal([1, 0]);
    });
}

/** Mines a block and waits until every node of `proxies` has pushed its head to `provider`; the block's number. */
async function mineBlockEveryNodePushed(
    node: JsonRpcProvider,
    proxies: RpcNodeProxy[],
    provider: MultiRpcProvider
): Promise<number> {
    await untilHeadSubscribed(proxies);
    const pushedBefore = proxies.map((proxy) => proxy.sentNotifications.length);
    const block = await mineTransferBlock(node);
    await waitFor(() => (provider.servingNodeHead() ?? -1) >= block);
    await waitFor(() =>
        proxies.every(
            (proxy, index) =>
                proxy.sentNotifications.length > pushedBefore[index]
        )
    );
    return block;
}

/** Mines a block that the heads of `heldProxies` do not show: their notifications are held until `release`. */
async function mineBlockBehindHeldHeads(
    node: JsonRpcProvider,
    heldProxies: RpcNodeProxy[]
): Promise<{ block: number; release: () => void }> {
    const holds = heldProxies.map((proxy) =>
        proxy.holdNotifications("eth_subscription")
    );
    return {
        block: await mineTransferBlock(node),
        release: () => holds.forEach((hold) => hold.release())
    };
}

/**
 * Mines a block that no node of `proxies` shows it reached: their heads are
 * held, and each answers a block number one below the block.
 */
async function mineBlockNoNodeReaches(
    node: JsonRpcProvider,
    proxies: RpcNodeProxy[]
): Promise<{ block: number; release: () => void }> {
    const mined = await mineBlockBehindHeldHeads(node, proxies);
    for (const proxy of proxies)
        proxy.answerRequests("eth_blockNumber", toQuantity(mined.block - 1));
    return mined;
}

export async function assertReadSkipsNodeBehindItsBlock(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        // the first node's head stays behind the next block
        const { block, release } = await mineBlockBehindHeldHeads(node, [
            proxies[0]
        ]);

        const balance = await provider.getBalance(funded, block);

        expect(balance > 0n).to.equal(true);
        expect(proxies[0].forwardedMethods).not.to.include("eth_getBalance");
        expect(proxies[1].forwardedCount("eth_getBalance")).to.equal(1);
        release();
    });
}

export async function assertReadWaitsForANodeToReachItsBlock(): Promise<void> {
    const { logger, entries } = recordingLogger("warn");
    await withProxiedNodes(2, async ({ node, proxies, nodes }) => {
        // a wait of four block times: long enough to release the heads in it
        await stageBlockTime(1_000);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { block, release } = await mineBlockBehindHeldHeads(
            node,
            proxies
        );
        let isAnswered = false;
        const read = provider.getBalance(funded, block).then((balance) => {
            isAnswered = true;
            return balance;
        });

        await waitFor(() =>
            entries().some(({ message }) =>
                message.includes("waits for a node to reach its block")
            )
        );
        // no node's head reached the block: nothing was sent
        expect(isAnswered).to.equal(false);
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBalance"))
        ).to.deep.equal([0, 0]);
        release();

        expect((await read) > 0n).to.equal(true);
        expect(
            entries().filter(({ message }) =>
                message.includes("waits for a node to reach its block")
            )
        ).to.have.length(1);
    });
    logger.dispose();
}

export async function assertWaitingReadWokenByLowerHeadWaitsAgainWithOneWarning(): Promise<void> {
    const { logger, entries } = recordingLogger("warn");
    await withProxiedNodes(2, async ({ node, proxies, nodes }) => {
        await stageBlockTime(1_000);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        const heads = await showHeadsUpTo(node, proxies, provider);
        // two blocks no head shows; the read is pinned to the second
        await mineTransferBlock(node);
        const pinned = await mineTransferBlock(node);
        const read = provider.getBalance(funded, pinned);
        await waitFor(() => waitWarnings(entries()) === 1);

        // a head below the block wakes the read, which waits again
        await heads.show(pinned - 1);
        await sleep(ABSENCE_WINDOW_MS / 4);
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBalance"))
        ).to.deep.equal([0, 0]);
        await heads.show(pinned);

        expect((await read) > 0n).to.equal(true);
        expect(waitWarnings(entries())).to.equal(1);
    });
    logger.dispose();
}

/**
 * Takes over the heads the provider's nodes see: the node's own pushes are
 * dropped at the proxies (it may seal blocks on its own), and `show` pushes
 * a head of the given number instead. Waits until the nodes show the head of
 * the chain now, and returns once `show` has reached every node.
 */
async function showHeadsUpTo(
    node: JsonRpcProvider,
    proxies: RpcNodeProxy[],
    provider: MultiRpcProvider
): Promise<{ show: (block: number) => Promise<void> }> {
    await untilHeadSubscribed(proxies);
    // a head the node pushed, to copy the subscription and block fields from
    const pushed: { result: Record<string, unknown> }[] = [];
    for (const [index, proxy] of proxies.entries())
        proxy.changeNotifications("eth_subscription", (params) => {
            pushed[index] = params as { result: Record<string, unknown> };
            return undefined;
        });
    const base = await node.getBlockNumber();
    await mineTransferBlock(node);
    await waitFor(() => proxies.every((_, index) => pushed[index]));
    const show = async (block: number): Promise<void> => {
        proxies.forEach((proxy, index) =>
            proxy.pushNotification("eth_subscription", {
                ...pushed[index],
                result: {
                    ...pushed[index].result,
                    number: `0x${block.toString(16)}`
                }
            })
        );
        await waitFor(() => (provider.servingNodeHead() ?? -1) >= block);
    };
    await show(base);
    return { show };
}

/** The warnings of reads waiting for a node to reach their block. */
function waitWarnings(logEntries: LogEntry[]): number {
    return logEntries.filter(({ message }) =>
        message.includes("waits for a node to reach its block")
    ).length;
}

export async function assertWaitCapCountsFromTheFirstWait(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        // a cap of 2 s: a head below the block pushed half way must not restart it
        await stageBlockTime(500);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        const heads = await showHeadsUpTo(node, proxies, provider);
        // two blocks no head shows; the read is pinned to the second
        await mineTransferBlock(node);
        const pinned = await mineTransferBlock(node);
        // nor does a node's answered block number reach it
        for (const proxy of proxies)
            proxy.answerRequests("eth_blockNumber", toQuantity(pinned - 1));
        const startedAt = Date.now();
        const read = exhaustedReadFailureOf(() =>
            provider.getBalance(funded, pinned)
        );
        await sleep(1_000);
        await heads.show(pinned - 1);

        const error = await read;

        // counted from the first wait: 2 s, not 3 s from the push
        expect(Date.now() - startedAt).to.be.below(2_600);
    });
}

export async function assertReadEndsAfterFourBlockTimesWithoutANodeAtItsBlock(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { block, release } = await mineBlockNoNodeReaches(node, proxies);

        const error = await exhaustedReadFailureOf(() =>
            provider.getBalance(funded, block)
        );

        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBalance"))
        ).to.deep.equal([0, 0]);
        release();
    });
}

export async function assertPassesWaitTheBlockTimeOfEachWait(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        // made at a block time the passes must not wait: it is read when they wait
        await stageBlockTime(10_000);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        for (const proxy of proxies)
            proxy.rejectRequests("eth_getBalance", {
                code: -32000,
                message: "busy"
            });
        await stageBlockTime(700);
        const from = Date.now();

        await provider.getBalance(funded).catch(() => undefined);

        // three passes, two waits between them
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getBalance"))
        ).to.deep.equal([3, 3]);
        expect(Date.now() - from)
            .to.be.at.least(2 * 700)
            .and.below(10_000);
    });
}

export async function assertHeadWaitIsFourBlockTimesWhenItStarts(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        // made at a block time a test would time out waiting four of
        await stageBlockTime(60_000);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { block, release } = await mineBlockNoNodeReaches(node, proxies);
        await stageBlockTime(250);
        const from = Date.now();

        await exhaustedReadFailureOf(() => provider.getBalance(funded, block));

        expect(Date.now() - from).to.be.at.least(4 * 250);
        release();
    });
}

export async function assertStalledHeadStreamReadIsAnsweredFromBlockNumbers(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        // both head streams stall while the nodes keep mining
        const { block, release } = await mineBlockBehindHeldHeads(
            node,
            proxies
        );
        const askedBefore = proxies.map((proxy) =>
            proxy.forwardedCount("eth_blockNumber")
        );
        const from = Date.now();

        const balance = await provider.getBalance(funded, block);

        // the read waited out its four block times, then asked each node once
        expect(Date.now() - from).to.be.at.least(4 * TEST_BLOCK_TIME_MS);
        expect(
            proxies.map(
                (proxy, index) =>
                    proxy.forwardedCount("eth_blockNumber") - askedBefore[index]
            )
        ).to.deep.equal([1, 1]);
        expect(balance).to.equal(await node.getBalance(funded, block));
        release();
    });
}

/** The block time of the stalled-head cases that measure waits: far above what an answer takes on a loaded host. */
const STALLED_HEAD_BLOCK_MS = 1_000;

export async function assertLaterReadIsAnsweredWithTheFirstOverStalledHeads(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        await stageBlockTime(STALLED_HEAD_BLOCK_MS);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { block, release } = await mineBlockBehindHeldHeads(
            node,
            proxies
        );
        const first = provider.getBalance(funded, block);
        await sleep(2 * STALLED_HEAD_BLOCK_MS);
        const laterFrom = Date.now();

        const later = await provider.getBalance(funded, block);

        // woken by the head the first read raised, not at the end of its own wait
        expect(Date.now() - laterFrom).to.be.below(4 * STALLED_HEAD_BLOCK_MS);
        expect(later).to.equal(await node.getBalance(funded, block));
        expect(await first).to.equal(later);
        release();
    });
}

/** Both heads stall and `stage` keeps the first node from answering its block number: the second node answers the read. */
async function assertStalledReadAnsweredBySecondNode(
    stage: (first: RpcNodeProxy) => () => void
): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        await stageBlockTime(STALLED_HEAD_BLOCK_MS);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { block, release } = await mineBlockBehindHeldHeads(
            node,
            proxies
        );
        const unstage = stage(proxies[0]);
        const from = Date.now();

        const balance = await provider.getBalance(funded, block);

        // four block times of waiting, and less than the one a silent node is given
        expect(Date.now() - from).to.be.below(5 * STALLED_HEAD_BLOCK_MS);
        expect(balance).to.equal(await node.getBalance(funded, block));
        expect(proxies[0].forwardedCount("eth_getBalance")).to.equal(0);
        expect(proxies[1].forwardedCount("eth_getBalance")).to.equal(1);
        unstage();
        release();
    });
}

export async function assertStalledReadPassesANodeThatRefusesItsBlockNumber(): Promise<void> {
    await assertStalledReadAnsweredBySecondNode((first) => {
        first.rejectRequests("eth_blockNumber", INTERNAL_ERROR);
        return () => undefined;
    });
}

export async function assertStalledReadPassesANodeSilentOnItsBlockNumber(): Promise<void> {
    await assertStalledReadAnsweredBySecondNode((first) =>
        first.holdRequests("eth_blockNumber")
    );
}

export async function assertSimultaneousStalledReadsPassASilentNode(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        await stageBlockTime(STALLED_HEAD_BLOCK_MS);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { block, release } = await mineBlockBehindHeldHeads(
            node,
            proxies
        );
        const answerFirst = proxies[0].holdRequests("eth_blockNumber");
        const from = Date.now();

        const [balance, nonce] = await Promise.all([
            provider.getBalance(funded, block),
            provider.getTransactionCount(funded, block)
        ]);

        // neither waits out the block time the silent node is given
        expect(Date.now() - from).to.be.below(5 * STALLED_HEAD_BLOCK_MS);
        expect(balance).to.equal(await node.getBalance(funded, block));
        expect(nonce).to.equal(await node.getTransactionCount(funded, block));
        answerFirst();
        release();
    });
}

export async function assertDestroyRejectsReadWaitingForABlock(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        await stageBlockTime(10_000);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { block } = await mineBlockBehindHeldHeads(node, proxies);
        const read = provider.getBalance(funded, block).then(
            () => undefined,
            (failure: unknown) => failure
        );
        await sleep(ABSENCE_WINDOW_MS / 4);

        provider.destroy();

        expect(isError(await read, "UNSUPPORTED_OPERATION")).to.equal(true);
    });
}

export async function assertLogsPastEveryNodesHeadAreNotNoLogs(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { block, release } = await mineBlockNoNodeReaches(node, proxies);

        const error = await exhaustedReadFailureOf(() =>
            provider.getLogs({ fromBlock: block, toBlock: block })
        );

        // not an empty answer: no node was asked, and the read ended
        expect(
            proxies.map((proxy) => proxy.forwardedCount("eth_getLogs"))
        ).to.deep.equal([0, 0]);
        release();
    });
}

export async function assertReadPinnedByBlockNumberObjectSkipsNodeBehind(): Promise<void> {
    await withProxiedNodes(2, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { block, release } = await mineBlockBehindHeldHeads(node, [
            proxies[0]
        ]);

        const balance = await provider.send("eth_getBalance", [
            funded,
            { blockNumber: toQuantity(block) }
        ]);

        expect(BigInt(balance) > 0n).to.equal(true);
        expect(proxies[0].forwardedMethods).not.to.include("eth_getBalance");
        release();
    });
}

export async function assertConnectingNodeWakesAWaitingRead(): Promise<void> {
    const { logger, entries } = recordingLogger("warn");
    await withProxiedNodes(2, async ({ node, proxies, nodes }) => {
        // a cap of 40 s: only a wake can answer the read within the case
        await stageBlockTime(10_000);
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        // the second node is down, the first node's head stays behind the next block
        await cutAndWaitForDrop(proxies[1], nodes[1]);
        const { block, release } = await mineBlockBehindHeldHeads(node, [
            proxies[0]
        ]);
        try {
            let isAnswered = false;
            const read = provider.getBalance(funded, block).then((balance) => {
                isAnswered = true;
                return balance;
            });
            await waitFor(() => waitWarnings(entries()) === 1);
            expect(isAnswered).to.equal(false);
            expect(
                proxies.map((proxy) => proxy.forwardedCount("eth_getBalance"))
            ).to.deep.equal([0, 0]);

            // the second node connects, with no head known yet: it is asked
            proxies[1].restore();

            // bounded wait: the cap is 40 s, a wake answers within a reconnect
            await Promise.race([read, sleep(5_000)]);
            expect(isAnswered).to.equal(true);
            expect(await read).to.be.greaterThan(0n);
            expect(
                proxies.map((proxy) => proxy.forwardedCount("eth_getBalance"))
            ).to.deep.equal([0, 1]);
        } finally {
            release();
        }
    });
    logger.dispose();
}

export async function assertReadAtLatestIsNotWaitedFor(): Promise<void> {
    await withProxiedNodes(1, async ({ node, proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        const funded = (await testAccount(node, 0)).address;
        await mineBlockEveryNodePushed(node, proxies, provider);
        const { release } = await mineBlockBehindHeldHeads(node, proxies);

        const balance = await provider.getBalance(funded);

        expect(balance > 0n).to.equal(true);
        expect(proxies[0].forwardedCount("eth_getBalance")).to.equal(1);
        release();
    });
}

export async function assertOneWarningPerOutageOfEveryNode(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        const nodeUrl = node._getConnection().url;
        const proxies = await Promise.all([
            RpcNodeProxy.start(nodeUrl),
            RpcNodeProxy.start(nodeUrl)
        ]);
        const { logger, entries } = recordingLogger("warn");
        const nodes = proxies.map(
            (proxy) => new RpcNodeProvider(proxy.url, logger)
        );
        const provider = new MultiRpcProvider(nodes, logger);
        const outageWarnings = () =>
            entries().filter((entry) =>
                entry.message.startsWith("Every RPC node is disconnected")
            ).length;
        try {
            await Promise.all(nodes.map((rpcNode) => rpcNode.firstAttempt));
            await cutAndWaitForDrop(proxies[0], nodes[0]);
            expect(outageWarnings()).to.equal(0);

            await cutAndWaitForDrop(proxies[1], nodes[1]);
            expect(outageWarnings()).to.equal(1);
            // still down: reconnect attempts fail without another warning
            await sleep(ABSENCE_WINDOW_MS);
            expect(outageWarnings()).to.equal(1);

            proxies[0].restore();
            await waitFor(() => nodes[0].isConnected);
            await cutAndWaitForDrop(proxies[0], nodes[0]);
            expect(outageWarnings()).to.equal(2);
        } finally {
            provider.destroy();
            await Promise.all(proxies.map((proxy) => proxy.close()));
            logger.dispose();
        }
    });
}

export async function assertMalformedEndpointRejectsStartupQuietly(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        const logger = quietLogger();
        const reachable = await RpcNodeProxy.start(node._getConnection().url);
        try {
            const failure = await createRuntimeChainContext(
                {
                    ...config,
                    PROVIDER_URLS: [
                        "ws://127.0.0.1:99999/v2?key=secret-key",
                        reachable.url
                    ]
                },
                Wallet.createRandom().privateKey,
                logger
            ).then(
                () => undefined,
                (error: unknown) => error
            );

            if (!(failure instanceof Error))
                throw new Error("Expected startup to fail");
            expect(failure.message).not.to.include("secret");
            // the list is rejected before any node opens
            expect(reachable.forwardedMethods).to.deep.equal([]);
        } finally {
            await reachable.close();
            logger.dispose();
        }
    });
}

export async function assertInvalidSecretOpensNoNode(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        const logger = quietLogger();
        const reachable = await RpcNodeProxy.start(node._getConnection().url);
        try {
            const failure = await createRuntimeChainContext(
                { ...config, PROVIDER_URLS: [reachable.url] },
                "not a valid mnemonic phrase",
                logger
            ).then(
                () => undefined,
                (error: unknown) => error
            );
            // time is the input: long enough for a node to connect
            await sleep(ABSENCE_WINDOW_MS);

            expect(failure).to.be.instanceOf(Error);
            expect(reachable.forwardedMethods).to.deep.equal([]);
        } finally {
            await reachable.close();
            logger.dispose();
        }
    });
}

/** Blocks the paged log reads below span; a small span keeps the chain short. */
const TEST_LOG_SPAN = 10;

/**
 * A private node with more blocks than three log windows, behind a proxy
 * that rejects any eth_getLogs wider than one window.
 */
async function withSpanLimitedNode(
    use: (context: {
        proxy: RpcNodeProxy;
        rpcNode: RpcNodeProvider;
        head: number;
    }) => Promise<void>
): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        // node-wide mining is safe here: the test owns this node
        await mineBlocks(node, 0x23);
        const proxy = await RpcNodeProxy.start(node._getConnection().url);
        proxy.rejectLogSpansAbove(TEST_LOG_SPAN);
        const logger = quietLogger();
        const rpcNode = new RpcNodeProvider(proxy.url, logger);
        try {
            await rpcNode.firstAttempt;
            // read uncached: the startup poll cached the height before mining
            const head = Number(await node.send("eth_blockNumber", []));
            await use({ proxy, rpcNode, head });
        } finally {
            rpcNode.destroy();
            await proxy.close();
            logger.dispose();
        }
    });
}

export async function assertLogPagesReadInAscendingWindows(): Promise<void> {
    await withSpanLimitedNode(async ({ proxy, rpcNode, head }) => {
        // premise - one read over the whole range is rejected
        const unpaged = await readLogPages(
            rpcNode,
            {},
            0,
            head,
            () => undefined,
            head + 1
        );
        expect(unpaged?.failedFrom).to.equal(0);
        const readsBefore = proxy.forwardedCount("eth_getLogs");
        const readsAtEachPage: number[] = [];

        const failure = await readLogPages(
            rpcNode,
            {},
            0,
            head,
            () => {
                readsAtEachPage.push(
                    proxy.forwardedCount("eth_getLogs") - readsBefore
                );
            },
            TEST_LOG_SPAN
        );

        expect(failure).to.equal(undefined);
        const expected: [number, number][] = [];
        for (let from = 0; from <= head; from += TEST_LOG_SPAN)
            expected.push([from, Math.min(from + TEST_LOG_SPAN - 1, head)]);
        expect(proxy.forwardedLogWindows().slice(1)).to.deep.equal(expected);
        // each window is handed over before the next one is read
        expect(readsAtEachPage).to.deep.equal(
            expected.map((_, index) => index + 1)
        );
    });
}

export async function assertFailedLogPageAnsweredForRetry(): Promise<void> {
    await withSpanLimitedNode(async ({ proxy, rpcNode, head }) => {
        let pages = 0;
        const failure = await readLogPages(
            rpcNode,
            {},
            0,
            head,
            () => {
                pages += 1;
                // the window after this one fails
                if (pages === 1) proxy.failNextRequest("eth_getLogs");
            },
            TEST_LOG_SPAN
        );

        expect(failure?.failedFrom).to.equal(TEST_LOG_SPAN);
        expect(pages).to.equal(1);
        const readsBeforeRetry = proxy.forwardedLogWindows().length;

        // at once: no request cache answers the retry with the failed read
        const retried = await readLogPages(
            rpcNode,
            {},
            failure!.failedFrom,
            head,
            () => undefined,
            TEST_LOG_SPAN
        );

        expect(retried).to.equal(undefined);
        // the retry starts at the failed window, never before it
        expect(
            Math.min(
                ...proxy
                    .forwardedLogWindows()
                    .slice(readsBeforeRetry)
                    .map(([from]) => from)
            )
        ).to.equal(TEST_LOG_SPAN);
    });
}

export async function assertLogPageOverPrunedStateIsNotNoLogs(): Promise<void> {
    await withSpanLimitedNode(async ({ proxy, rpcNode, head }) => {
        proxy.rejectRequests("eth_getBalance", PRUNED_STATE_ERROR);
        let pages = 0;

        const failure = await readLogPages(
            rpcNode,
            {},
            0,
            head,
            () => {
                pages += 1;
            },
            TEST_LOG_SPAN
        );

        // the node would answer the log read with no logs: it is not asked
        expect(failure?.failedFrom).to.equal(0);
        expect(pages).to.equal(0);
        expect(proxy.forwardedCount("eth_getLogs")).to.equal(0);
        expect(isCannotAnswerNow(failure?.error)).to.equal(true);
        expect(String(failure?.error)).to.include("holds no state for block 0");
        expect(String(failure?.error)).to.include("keep archive state");
    });
}

export async function assertEveryLogWindowChecksItsFirstBlockState(): Promise<void> {
    await withSpanLimitedNode(async ({ proxy, rpcNode, head }) => {
        // the state of the second window's first block is gone
        proxy.rejectRequestsAtBlockTag(
            "eth_getBalance",
            toQuantity(TEST_LOG_SPAN),
            PRUNED_STATE_ERROR
        );
        let pages = 0;

        const failure = await readLogPages(
            rpcNode,
            {},
            0,
            head,
            () => {
                pages += 1;
            },
            TEST_LOG_SPAN
        );

        expect(failure?.failedFrom).to.equal(TEST_LOG_SPAN);
        expect(pages).to.equal(1);
        expect(proxy.forwardedLogWindows()).to.deep.equal([
            [0, TEST_LOG_SPAN - 1]
        ]);
        // the check names the window's first block, at the zero address
        const [first, second] = proxy.forwardedRequests.filter(
            ({ method }) => method === "eth_getBalance"
        );
        expect(first.params).to.deep.equal([ZeroAddress, "0x0"]);
        expect(second.params).to.deep.equal([
            ZeroAddress,
            toQuantity(TEST_LOG_SPAN)
        ]);
    });
}

export async function assertLogReadFailsOverToNodeHoldingTheState(): Promise<void> {
    await withProxiedNodes(2, async ({ proxies, nodes, logger }) => {
        const provider = new MultiRpcProvider(nodes, logger);
        proxies[0].rejectRequests("eth_getBalance", PRUNED_STATE_ERROR);

        const logs = await provider.getLogs({ fromBlock: 0, toBlock: 0 });

        expect(logs).to.be.an("array");
        expect(proxies[0].forwardedCount("eth_getLogs")).to.equal(0);
        expect(proxies[1].forwardedCount("eth_getLogs")).to.equal(1);
    });
}

export async function assertLogReadOverStateNoNodeHoldsNamesArchiveState(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        const nodeUrl = node._getConnection().url;
        const proxies = await Promise.all([
            RpcNodeProxy.start(nodeUrl),
            RpcNodeProxy.start(nodeUrl)
        ]);
        const { logger, entries } = recordingLogger("warn");
        const nodes = proxies.map(
            (proxy) => new RpcNodeProvider(proxy.url, logger)
        );
        await stageBlockTime(TEST_BLOCK_TIME_MS);
        const provider = new MultiRpcProvider(nodes, logger);
        try {
            await Promise.all(nodes.map((rpcNode) => rpcNode.firstAttempt));
            for (const proxy of proxies)
                proxy.rejectRequests("eth_getBalance", PRUNED_STATE_ERROR);

            const error = await exhaustedReadFailureOf(() =>
                provider.getLogs({ fromBlock: 0, toBlock: 0 })
            );

            expect(String(error)).to.include("holds no state for block 0");
            expect(String(error)).to.include("keep archive state");
            expect(
                proxies.map((proxy) => proxy.forwardedCount("eth_getLogs"))
            ).to.deep.equal([0, 0]);
            expect(
                proxies.map((proxy) => proxy.forwardedCount("eth_getBalance"))
            ).to.deep.equal([3, 3]);
            // the provider warns once per node and pass; the state check is the only failure here
            const stateWarnings = entries().filter(
                ({ message }) => message === "RPC node failed a request"
            );
            expect(stateWarnings).to.have.length(6);
        } finally {
            provider.destroy();
            await Promise.all(proxies.map((proxy) => proxy.close()));
            logger.dispose();
            await restoreClock();
        }
    });
}

export async function assertInvalidLogWindowRejectsStartup(): Promise<void> {
    await withIsolatedHardhatNode(async (node) => {
        const logger = quietLogger();
        const reachable = await RpcNodeProxy.start(node._getConnection().url);
        try {
            const failures = await Promise.all(
                [0, 2.5].map((maxBlocks) =>
                    createRuntimeChainContext(
                        {
                            ...config,
                            PROVIDER_URLS: [reachable.url],
                            LOG_QUERY_MAX_BLOCKS: maxBlocks
                        },
                        Wallet.createRandom().privateKey,
                        logger
                    ).then(
                        () => undefined,
                        (error: unknown) => error
                    )
                )
            );
            // time is the input: long enough for a node to connect
            await sleep(ABSENCE_WINDOW_MS);

            for (const failure of failures) {
                if (!(failure instanceof Error))
                    throw new Error("Expected startup to fail");
                expect(failure.message).to.include(
                    "LOG_QUERY_MAX_BLOCKS must be a positive integer"
                );
            }
            expect(reachable.forwardedMethods).to.deep.equal([]);
        } finally {
            await reachable.close();
            logger.dispose();
        }
    });
}

export async function assertLogPageOverPrunedStateIsNotHandedOverWithItsLogs(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies: [proxy], nodes: [rpcNode] }) => {
            const emitter = await deployLogEmitter(node);
            const { blockNumber } = await minedReceiptOf(
                node,
                await emitter.emitLog()
            );
            const readPages = async () => {
                const handedOver: Log[] = [];
                const failure = await readLogPages(
                    rpcNode,
                    emitter.filter,
                    blockNumber,
                    blockNumber,
                    (logs) => {
                        handedOver.push(...logs);
                    },
                    TEST_LOG_SPAN
                );
                return { handedOver, failure };
            };
            // premise - the page holds the emitter's log
            const before = await readPages();
            expect(before.failure).to.equal(undefined);
            expect(before.handedOver).to.have.length(1);
            const readsBefore = proxy.forwardedCount("eth_getLogs");
            proxy.rejectRequests("eth_getBalance", PRUNED_STATE_ERROR);

            const { handedOver, failure } = await readPages();

            // the node would answer with the log: it is not asked, and nothing is handed over
            expect(handedOver).to.have.length(0);
            expect(failure?.failedFrom).to.equal(blockNumber);
            expect(isCannotAnswerNow(failure?.error)).to.equal(true);
            expect(proxy.forwardedCount("eth_getLogs")).to.equal(readsBefore);
        }
    );
}

export async function assertLogQueryByBlockHashOrTagIsSentWithoutAStateRead(): Promise<void> {
    await withProxiedNodes(
        1,
        async ({ node, proxies: [proxy], nodes, logger }) => {
            const provider = new MultiRpcProvider(nodes, logger);
            const emitter = await deployLogEmitter(node);
            const { blockHash } = await minedReceiptOf(
                node,
                await emitter.emitLog()
            );
            // a node that cannot serve a state read: a checked query would not be sent
            proxy.rejectRequests("eth_getBalance", PRUNED_STATE_ERROR);

            const byHash = await provider.getLogs({
                ...emitter.filter,
                blockHash
            });
            const byTag = await provider.getLogs({
                ...emitter.filter,
                fromBlock: "latest",
                toBlock: "latest"
            });

            expect(byHash).to.have.length(1);
            expect(byTag).to.have.length(1);
            expect(proxy.forwardedCount("eth_getLogs")).to.equal(2);
            expect(proxy.forwardedCount("eth_getBalance")).to.equal(0);
        }
    );
}
