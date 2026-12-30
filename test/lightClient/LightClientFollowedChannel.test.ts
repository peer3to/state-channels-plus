// @distributed-requires: lightClient
import Clock from "@/Clock";
import {
    accountCodeKey,
    contractStorageKey,
    systemAccountKey
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys";
import { sleep } from "@/utils";
import { tryHandleEvmError } from "@/utils/evmErrorHandler";
import { CapturedWorkers } from "@test/fixtures/lightClient/CapturedWorkers";
import { creationCodeOf } from "@test/fixtures/lightClient/ChainGasProbes";
import {
    LightClientNodeFixture,
    PARTITION_CONTRACT
} from "@test/fixtures/lightClient/LightClientNodeFixture";
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { withoutNewHeads } from "@test/fixtures/lightClient/LightClientProxyRecords";
import { exhaustedReadFailureOf } from "@test/fixtures/node/ExhaustedReadFixture";
import type { RpcNodeProxy } from "@test/fixtures/node/RpcNodeProxy";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import {
    concat,
    isError,
    solidityPackedKeccak256,
    toBeHex,
    toQuantity
} from "ethers";
import { ethers } from "hardhat";

/** Channel ids, which the partition contract logs as its second topic. */
const CHANNEL_A = toBeHex(0xa1, 32);
const CHANNEL_B = toBeHex(0xa2, 32);
const SUBSCRIBE = "lightClient_subscribeStorage";
const UNSUBSCRIBE = "lightClient_unsubscribeStorage";
const PUSHED_BLOCK = "lightClient_storage";
const OUT_OF_ORDER = "RPC node pushed a block out of order; subscribing again";
const UNSUBSCRIBE_FAILED =
    "Light client unsubscribe failed; the node may push to it until the socket closes";
/** Enough for the light client probe's deployment. */
const PROBE_DEPLOY_GAS = 9_000_000n;
/** The followed probe's slot that names the token holder. */
const HOLDER_SLOT = 7n;
/** `LightClientToken`'s storage: its supply, then its balances by holder. */
const TOKEN_SUPPLY_SLOT = 0n;
const TOKEN_BALANCES_SLOT = 1n;
/**
 * Called with `[topic, count]`, reads the slots 0 to `count` - 1 and logs
 * `topic` as its second topic, as {@link PARTITION_CONTRACT} does.
 */
const READS_SLOTS_AND_LOGS =
    "0x60005b8054506001016020358110600257600035600160006000a200";
/** More slots than one call waits for proofs of. */
const MANY_SLOTS = 300;
/** The requests a proven read makes of the node when the pushed state does not answer it. */
const PROOF_REQUESTS = ["state_getReadProof"];
/** How far ahead of the serving endpoint the test shows another one. */
const HEADS_AHEAD = 2;
/** Long enough for a request a read sends on to reach the endpoint's proxy. */
const UNSENT_REQUEST_WAIT_MS = 200;
/** How long a failed subscription change waits before it is tried again: a block time. */
const subscriptionRetryDelayMs = () => Clock.getBlockSpanMs(1);

/** A pushed block as the proxy hands it to a test to change. */
type PushedParams = {
    subscription: string;
    result: { values: { key: string; value: string | null }[] };
};
/** A pushed block changed to a change of an earlier block than any the light client holds. */
function outOfOrder(params: unknown): unknown {
    const pushed = params as {
        result: { sync: boolean; header: { number: string } };
    };
    pushed.result.sync = false;
    pushed.result.header.number = "0x0";
    return pushed;
}

/** Has `proxy` answer as a node without the light client endpoints. */
async function serveNoLightClient(
    node: LightClientNodeFixture,
    proxy: RpcNodeProxy
): Promise<void> {
    const { methods } = (await node.provider.send("rpc_methods", [])) as {
        methods: string[];
    };
    proxy.answerRequests("rpc_methods", {
        methods: methods.filter((method) => !method.startsWith("lightClient_"))
    });
}

describe("Light client followed channel", function () {
    let fixture: LightClientProviderFixture | undefined;

    afterEach(async function () {
        await fixture?.stop();
        fixture = undefined;
    });

    it("takes a sync pushed before the subscription's id reached it and answers reads from it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        const subscribeAnswers = proxy.holdReplies(SUBSCRIBE);

        provider.followChannel(contract, CHANNEL_A);
        // the node's first push for the new id goes out before the id does
        await waitFor(
            () =>
                subscribeAnswers.heldReplies() === 1 &&
                proxy.sentNotifications.some(
                    ({ method }) => method === PUSHED_BLOCK
                )
        );
        subscribeAnswers.release();
        await fixture.pushedThrough(receipt.blockNumber + 1);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(provider.pushedStateCounters).to.deep.include({
            refusedBlocks: 0,
            resubscriptions: 0
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("answers reads of a followed channel's partition from the pushed state without a request to the node", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(await provider.getStorage(contract, 5)).to.equal(toBeHex(0, 32));
        expect(await provider.getCode(contract)).to.equal(
            await node.provider.getCode(contract)
        );
        expect(await provider.getTransactionCount(node.senderAddress)).to.equal(
            await node.provider.getTransactionCount(node.senderAddress)
        );

        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(fixture.forwardedReadCount()).to.equal(0);
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 4
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("runs a call from the channel's sender over the pushed partition without a request to the node", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);
        const call = {
            from: node.senderAddress,
            to: contract,
            data: toBeHex(10, 32)
        };

        expect(await provider.call(call)).to.equal(toBeHex(7, 32));
        expect(await node.provider.call(call)).to.equal(toBeHex(7, 32));
        expect(fixture.loggedErrors()).to.deep.equal([]);
        expect(provider.lightClientCounters).to.deep.equal({
            fromPushedState: 1,
            withFallbackRead: 0,
            leftToNodes: 0,
            unsupported: 0
        });

        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(fixture.forwardedReadCount()).to.equal(0);
        expect(provider.lightClientCounters.fromPushedState).to.equal(1);
    });

    it("runs a call that reads 300 slots the pushed partition holds without a request to the node", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const contract = await node.deploy(
            creationCodeOf(READS_SLOTS_AND_LOGS)
        );
        await fixture.follow(contract, CHANNEL_A);
        const data = concat([CHANNEL_A, toBeHex(MANY_SLOTS, 32)]);
        const receipt = await node.transact(contract, data, PROBE_DEPLOY_GAS);
        await fixture.pushedThrough(receipt.blockNumber);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);

        expect(
            await provider.call({
                from: node.senderAddress,
                to: contract,
                data
            })
        ).to.equal("0x");
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1,
            leftToNodes: 0
        });
        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("proves a read outside the partition at the pushed block", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        // slot 11 is only channel B's
        await node.readWriteLog(contract, CHANNEL_B, 11, 11, 3);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        const proofsBefore = proxy.forwardedCount("state_getReadProof");

        expect(await provider.getStorage(contract, 11)).to.equal(
            toBeHex(3, 32)
        );

        expect(proxy.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore + 1
        );
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 0,
            withFallbackRead: 1
        });
    });

    it("answers with the value another channel's transaction wrote to a held key", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        // channel B's transaction writes slot 5, which channel A's read
        const receipt = await node.readWriteLog(contract, CHANNEL_B, 11, 5, 9);
        await fixture.pushedThrough(receipt.blockNumber);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);

        expect(await provider.getStorage(contract, 5)).to.equal(toBeHex(9, 32));
        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(provider.lightClientCounters.fromPushedState).to.equal(1);
    });

    it("ends the runtime once when the proof of a push decides one of its values otherwise, and fails the reads", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await waitFor(() => provider.pushedStateCounters.acceptedBlocks > 1);
        let changed = false;
        proxy.changeNotifications(PUSHED_BLOCK, (params) => {
            const pushed = params as PushedParams;
            if (changed || pushed.result.values.length === 0) return params;
            changed = true;
            // no key of this partition ever holds this value
            pushed.result.values[0].value = toBeHex(0xdead, 32);
            return pushed;
        });

        const failure = await exhaustedReadFailureOf(async () => {
            await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
            await waitFor(() => changed);
            // the receipt of the changed push's block may come before the push
            for (;;) await provider.getStorage(contract, 10);
        });

        expect(failure.message).to.include("decides key");
        expect(proxy.forwardedCount(SUBSCRIBE)).to.equal(1);
        expect(fixture.forwardedReadCount()).to.equal(0);
    });

    it("subscribes again on a socket that reopened and answers from its new sync", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);

        proxy.cut();
        // a block the provider is not pushed
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        proxy.restore();
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 2);
        await fixture.pushedThrough(receipt.blockNumber);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );
        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(provider.lightClientCounters.fromPushedState).to.equal(1);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("has the node prove a read again once the channel is unfollowed", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);

        provider.unfollowChannel(contract, CHANNEL_A);
        await waitFor(() => proxy.forwardedCount(UNSUBSCRIBE) === 1);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 0,
            withFallbackRead: 1
        });
    });

    it("follows nothing on a node without the light client endpoints", async function () {
        fixture = await LightClientProviderFixture.start({
            withoutEndpoints: true
        });
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);

        provider.followChannel(contract, CHANNEL_A);
        // time is the oracle: three blocks give a subscription time to be made
        const followedAt = await node.provider.getBlockNumber();
        await waitFor(
            async () => (await node.provider.getBlockNumber()) >= followedAt + 3
        );
        expect(proxy.forwardedCount(SUBSCRIBE)).to.equal(0);
        expect(provider.pushedStateCounters.acceptedBlocks).to.equal(0);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(proxy.forwardedCount("rpc_methods")).to.equal(1);
        expect(proxy.forwardedCount(SUBSCRIBE)).to.equal(0);
        expect(provider.lightClientCounters).to.deep.include({
            unsupported: 1
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
        expect(fixture.loggedInfoMessages()).to.include(
            "RPC node doesn't support LC endpoints; it answers the chain reads itself"
        );
    });

    it("follows on the serving endpoint alone, and on the next one once that goes, whose pushes then answer the reads", async function () {
        fixture = await LightClientProviderFixture.start({ endpoints: 2 });
        const { node, provider, proxies } = fixture;
        const [first, second] = proxies;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const before = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(before.blockNumber);
        expect(
            proxies.map((proxy) => proxy.forwardedCount(SUBSCRIBE))
        ).to.deep.equal([1, 0]);

        first.cut();
        await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );
        expect(second.forwardedCount(SUBSCRIBE)).to.equal(1);
        expect(second.forwardedCount(PROOF_REQUESTS[0])).to.equal(0);

        first.restore();
        await waitFor(() => first.forwardedCount(SUBSCRIBE) === 2);
        await waitFor(() => second.forwardedCount(UNSUBSCRIBE) === 1);
        await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(9, 32)
        );
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 2,
            withFallbackRead: 0
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("keeps the other channel's subscription when one of two channels is unfollowed", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        provider.followChannel(contract, CHANNEL_B);
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 2);

        provider.unfollowChannel(contract, CHANNEL_A);
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 3);

        const subscriptions = proxy.forwardedRequests
            .filter(({ method }) => method === SUBSCRIBE)
            .map(({ params }) => (params as [{ topics: string[] }])[0].topics);
        expect(subscriptions).to.deep.equal([
            [CHANNEL_A],
            [CHANNEL_A, CHANNEL_B],
            [CHANNEL_B]
        ]);
        expect(proxy.forwardedCount(UNSUBSCRIBE)).to.equal(2);
        const receipt = await node.readWriteLog(contract, CHANNEL_B, 5, 12, 4);
        await fixture.pushedThrough(receipt.blockNumber);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);
        expect(await provider.getStorage(contract, 12)).to.equal(
            toBeHex(4, 32)
        );
        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
    });

    it("tries a subscription that failed on an open connection again", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        proxy.failNextRequest(SUBSCRIBE);

        provider.followChannel(contract, CHANNEL_A);
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 2);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(fixture.loggedErrorMessages()).to.deep.equal([
            "Light client subscription failed"
        ]);
    });

    it("keeps the stages of each accepted pushed block, in block order", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber + 1);

        const timings = provider.pushedBlockTimings;
        expect(timings.length).to.equal(
            provider.pushedStateCounters.acceptedBlocks
        );
        expect(timings.map(({ number }) => number)).to.deep.equal(
            timings.map((_, index) => timings[0].number + index)
        );
        // the sync, at the deployment's block or later: the node executed it
        const [sync] = timings;
        expect(sync.executedAt).to.be.a("number");
        expect(sync.executedAt!).to.be.at.most(sync.builtAt);
        const written = timings.find(
            ({ number }) => number === receipt.blockNumber
        )!;
        expect(written.executedAt).to.be.a("number");
        expect(written.executedAt!).to.be.at.most(written.builtAt);
        expect(written.builtAt).to.be.at.most(written.sentAt);
        expect(written.sentAt).to.be.at.most(written.receivedAt);
        expect(written.receivedAt).to.be.at.most(written.verifiedAt);
        expect(written.newNodes).to.be.above(0);
        expect(written.heldNodes).to.be.at.least(written.newNodes);
    });

    it("uses nothing a connection pushed once it ended: a read waits for the sync of the new one", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const written = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(written.blockNumber);

        proxy.cut();
        const sync = proxy.holdNotifications(PUSHED_BLOCK);
        await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        proxy.restore();
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 2);
        let isAnswered = false;
        const read = provider.getStorage(contract, 10).then((value) => {
            isAnswered = true;
            return value;
        });
        await sleep(UNSENT_REQUEST_WAIT_MS);
        expect(isAnswered).to.equal(false);
        sync.release();

        expect(await read).to.equal(toBeHex(8, 32));
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1,
            withFallbackRead: 0
        });
        expect(fixture.forwardedReadCount()).to.equal(0);
    });

    it("opens a subscription the endpoint ended again, counts it and answers from its new sync", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        let ended = false;
        proxy.changeNotifications(PUSHED_BLOCK, (params) => {
            if (ended) return params;
            ended = true;
            // how the node ends a subscription that fell behind
            return {
                subscription: (params as PushedParams).subscription,
                error: { code: -32000, message: "subscription fell behind" }
            };
        });

        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 2);
        proxy.stopChangingNotifications(PUSHED_BLOCK);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await fixture.pushedThrough(receipt.blockNumber);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );
        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(proxy.forwardedCount(UNSUBSCRIBE)).to.equal(1);
        expect(provider.pushedStateCounters).to.deep.include({
            refusedBlocks: 0,
            resubscriptions: 1
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
        expect(fixture.loggedWarningMessages()).to.include(
            "RPC node ended a light client subscription; subscribing again"
        );
    });

    it("reads a write right after its receipt from the push of the receipt's block", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        const write = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        const requestsBefore = fixture.forwardedCount(...PROOF_REQUESTS);

        await provider.getTransactionReceipt(write.hash);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );
        expect(fixture.forwardedCount(...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1,
            withFallbackRead: 0
        });
    });

    it("reads no earlier than the highest block the new heads of any endpoint name, also one that does not serve the requests", async function () {
        fixture = await LightClientProviderFixture.start({ endpoints: 2 });
        const { node, provider, proxies } = fixture;
        const [, second] = proxies;
        let highestHead = -1;
        second.changeNotifications("eth_subscription", (params) => {
            const notified = params as {
                result: { number?: string; parentHash?: string };
            };
            if (notified.result.parentHash === undefined) return params;
            // the second endpoint is ahead of the serving one
            highestHead = Number(notified.result.number) + HEADS_AHEAD;
            notified.result.number = toQuantity(highestHead);
            return notified;
        });
        const contract = await node.deploy(PARTITION_CONTRACT);
        const followedAt = await fixture.follow(contract, CHANNEL_A);
        await waitFor(() => highestHead > followedAt);
        const shown = highestHead;

        expect(
            Number(await provider.send("eth_blockNumber", []))
        ).to.be.at.least(shown);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("opens a subscription whose pushes keep coming out of order again at most once per block time", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        // every push from now on is a change of an early block, also the one that syncs a new subscription
        proxy.changeNotifications(PUSHED_BLOCK, outOfOrder);
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 2);
        const reopenedAt = Date.now();

        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 4);

        expect(Date.now() - reopenedAt).to.be.at.least(
            2 * subscriptionRetryDelayMs()
        );
        expect(provider.pushedStateCounters.resubscriptions).to.be.at.least(3);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("leaves the reads, one that waits for a push included, to an endpoint without the light client endpoints once it serves the requests, and does not subscribe it", async function () {
        fixture = await LightClientProviderFixture.start({ endpoints: 2 });
        const { node, provider, proxies } = fixture;
        const [first, second] = proxies;
        await serveNoLightClient(node, second);
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        first.holdNotifications(PUSHED_BLOCK);
        const written = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await provider.getTransactionReceipt(written.hash);
        const waiting = provider.getStorage(contract, 10);
        await sleep(UNSENT_REQUEST_WAIT_MS);

        first.cut();

        expect(await waiting).to.equal(toBeHex(7, 32));
        expect(provider.leftToNodesFor).to.deep.equal({ nodeWithoutPushes: 1 });
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(second.forwardedCount("rpc_methods")).to.equal(1);
        expect(second.forwardedCount(SUBSCRIBE)).to.equal(0);
        expect(provider.lightClientCounters).to.deep.include({
            unsupported: 1
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
        expect(fixture.loggedInfoMessages()).to.include(
            "RPC node doesn't support LC endpoints; it answers the chain reads itself"
        );
    });

    it("leaves a read to an endpoint without the light client endpoints that serves the requests since the light client began to start", async function () {
        fixture = await LightClientProviderFixture.start({ endpoints: 2 });
        const { node, provider, proxies } = fixture;
        const [first, second] = proxies;
        await serveNoLightClient(node, second);
        const contract = await node.deploy(PARTITION_CONTRACT);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        const captured = CapturedWorkers.start();
        try {
            captured.holdsStarts = true;
            const read = provider.getStorage(contract, 10);
            await waitFor(() => captured.workers.length === 1);
            first.cut();
            await waitFor(() => !provider.nodes[0].isConnected);
            captured.releaseStarts();

            expect(await read).to.equal(toBeHex(7, 32));
        } finally {
            captured.stop();
        }
        expect(second.forwardedCount(SUBSCRIBE)).to.equal(0);
        expect(provider.lightClientCounters).to.deep.include({
            unsupported: 1
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("answers a partition read while another read waits for its proof, and the waiting read keeps its block", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        // slot 11 is only channel B's
        await node.readWriteLog(contract, CHANNEL_B, 11, 11, 3);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        const proofsBefore = proxy.forwardedCount("state_getReadProof");
        const release = proxy.holdRequests("state_getReadProof", 1);

        const waiting = provider.getStorage(contract, 11);
        await waitFor(
            () =>
                proxy.forwardedCount("state_getReadProof") === proofsBefore + 1
        );
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        // a later block changes the waiting read's slot, and a read moves to it
        const later = await node.readWriteLog(contract, CHANNEL_B, 11, 11, 1);
        await fixture.pushedThrough(later.blockNumber);
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        release();

        expect(await waiting).to.equal(toBeHex(3, 32));
        expect(proxy.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore + 1
        );
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 2,
            withFallbackRead: 1
        });
    });

    it("replays a transaction mined with no revert data at its receipt's block from the state proven there, and sends nothing again", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        const probe = await ethers.getContractFactory("LightClientProbe");
        const address = await node.deploy(probe.bytecode, PROBE_DEPLOY_GAS);
        await fixture.follow(contract, CHANNEL_A);
        await node.transact(
            address,
            probe.interface.encodeFunctionData("setValue", [1n])
        );
        const { sent, signer } = await node.sendThrough(provider, {
            to: address,
            data: probe.interface.encodeFunctionData("requireUnset"),
            gasLimit: 100_000n
        });
        const failure: unknown = await sent.wait().then(
            () => undefined,
            (error: unknown) => error
        );
        if (!isError(failure, "CALL_EXCEPTION") || !failure.receipt)
            throw new Error("Expected the transaction to be mined and fail");
        // the receipt's block stays the newest one: no later push and no new head arrives
        const later = proxy.holdNotifications(PUSHED_BLOCK);
        proxy.changeNotifications("eth_subscription", withoutNewHeads);
        const requestsBefore = proxy.forwardedRequests.length;
        // ethers' wait() reads the nonce on each new block to look for a
        // replacement, and a read it started still runs after wait() settles,
        // so other reads may be compared alongside the replay: none may differ
        // or go uncompared
        const comparedBefore = { ...provider.readComparisons };

        expect(await tryHandleEvmError(failure, { tx: sent, signer })).to.equal(
            false
        );

        const requests = proxy.forwardedRequests.slice(requestsBefore);
        // the receipt's block is the one the light client proves at, so it
        // answers the replay; the only call to the endpoint compares it there
        expect(
            requests
                .filter(({ method }) => method === "eth_call")
                .map(({ params }) => (params as unknown[])[1])
        ).to.deep.equal([{ blockHash: failure.receipt.blockHash }]);
        expect(provider.readComparisons.differed).to.equal(
            comparedBefore.differed
        );
        expect(provider.readComparisons.notCompared).to.equal(
            comparedBefore.notCompared
        );
        expect(provider.readComparisons.matched).to.be.greaterThan(
            comparedBefore.matched
        );
        const methods = requests.map(({ method }) => method);
        expect(methods).to.not.include("eth_estimateGas");
        expect(methods).to.not.include("eth_sendRawTransaction");
        later.release();
    });

    it("counts a read of state the endpoint proved for an earlier read at the same block as a fallback read, and asks for no proof again", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        // the read block stays the newest pushed one: no new head raises the floor
        proxy.changeNotifications("eth_subscription", withoutNewHeads);
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        // slot 11 is only channel B's
        await node.readWriteLog(contract, CHANNEL_B, 11, 11, 3);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        const held = proxy.holdNotifications(PUSHED_BLOCK);

        expect(await provider.getStorage(contract, 11)).to.equal(
            toBeHex(3, 32)
        );
        const proofsBefore = proxy.forwardedCount("state_getReadProof");
        expect(await provider.getStorage(contract, 11)).to.equal(
            toBeHex(3, 32)
        );

        expect(proxy.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore
        );
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 0,
            withFallbackRead: 2
        });
        held.release();
    });

    it("proves a value two reads miss at once at the same block in one request", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        // the read block stays the newest pushed one: no new head raises the floor
        proxy.changeNotifications("eth_subscription", withoutNewHeads);
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        // slot 11 is only channel B's
        await node.readWriteLog(contract, CHANNEL_B, 11, 11, 3);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        const held = proxy.holdNotifications(PUSHED_BLOCK);
        const proofsBefore = proxy.forwardedCount("state_getReadProof");
        const release = proxy.holdRequests("state_getReadProof", 1);

        const first = provider.getStorage(contract, 11);
        await waitFor(
            () =>
                proxy.forwardedCount("state_getReadProof") === proofsBefore + 1
        );
        const second = provider.getStorage(contract, 11);
        // a read made after the second one is answered: the second has found the slot missing
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        await sleep(UNSENT_REQUEST_WAIT_MS);
        expect(proxy.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore + 1
        );
        release();

        expect(await first).to.equal(toBeHex(3, 32));
        expect(await second).to.equal(toBeHex(3, 32));
        expect(proxy.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore + 1
        );
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1,
            withFallbackRead: 2
        });
        held.release();
    });

    it("proves a value no read at the block has asked for in a request of its own, while another read's proof is awaited", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        // the read block stays the newest pushed one: no new head raises the floor
        proxy.changeNotifications("eth_subscription", withoutNewHeads);
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        // slot 11 is only channel B's, slot 12 nobody's
        await node.readWriteLog(contract, CHANNEL_B, 11, 11, 3);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(receipt.blockNumber);
        const held = proxy.holdNotifications(PUSHED_BLOCK);
        const proofsBefore = proxy.forwardedCount("state_getReadProof");
        const release = proxy.holdRequests("state_getReadProof", 1);

        const waiting = provider.getStorage(contract, 11);
        await waitFor(
            () =>
                proxy.forwardedCount("state_getReadProof") === proofsBefore + 1
        );
        expect(await provider.getStorage(contract, 12)).to.equal(
            toBeHex(0, 32)
        );
        expect(proxy.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore + 2
        );
        release();

        expect(await waiting).to.equal(toBeHex(3, 32));
        expect(proxy.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore + 2
        );
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 0,
            withFallbackRead: 2
        });
        held.release();
    });

    it("hands on a log the serving endpoint delivered, and answers a read made meanwhile, only once the log's block was pushed", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        // only the delivered log raises the block floor
        proxy.changeNotifications("eth_subscription", withoutNewHeads);
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const logBlocks: number[] = [];
        await provider.on(
            { address: contract, topics: [null, CHANNEL_A] },
            (log: { blockNumber: number }) => logBlocks.push(log.blockNumber)
        );
        // the log subscription is live once it delivered a log
        let first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        while (logBlocks.length === 0)
            first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        const late = proxy.holdNotifications(PUSHED_BLOCK);
        const write = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await waitFor(() =>
            proxy.sentNotifications.some(
                ({ method, params }) =>
                    method === "eth_subscription" &&
                    Number(
                        (params as { result: { blockNumber?: string } }).result
                            .blockNumber
                    ) === write.blockNumber
            )
        );

        const read = provider.getStorage(contract, 10);
        await sleep(UNSENT_REQUEST_WAIT_MS);
        expect(logBlocks).to.not.include(write.blockNumber);
        late.release();

        await waitFor(() => logBlocks.includes(write.blockNumber));
        expect(await read).to.equal(toBeHex(8, 32));
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("reads at the block of a log the serving endpoint answered a log search with, waiting for its push", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        // only the answered log search raises the block floor
        proxy.changeNotifications("eth_subscription", withoutNewHeads);
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        const late = proxy.holdNotifications(PUSHED_BLOCK);
        const write = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        const logs = await provider.getLogs({
            address: contract,
            fromBlock: write.blockNumber,
            toBlock: write.blockNumber
        });
        expect(logs.map((log) => log.blockNumber)).to.include(
            write.blockNumber
        );

        const read = provider.getStorage(contract, 10);
        await sleep(UNSENT_REQUEST_WAIT_MS);
        late.release();

        expect(await read).to.equal(toBeHex(8, 32));
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("reads at a block the serving endpoint answered by number, waiting for its push", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        // only the answered block raises the block floor
        proxy.changeNotifications("eth_subscription", withoutNewHeads);
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        const late = proxy.holdNotifications(PUSHED_BLOCK);
        const write = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        expect((await provider.getBlock(write.blockNumber))?.number).to.equal(
            write.blockNumber
        );

        const read = provider.getStorage(contract, 10);
        await sleep(UNSENT_REQUEST_WAIT_MS);
        late.release();

        expect(await read).to.equal(toBeHex(8, 32));
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("reads at the block number the serving endpoint answered once its stalled head stream held up a read, waiting for its push", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        await waitFor(
            () => (provider.servingNodeHead() ?? -1) >= first.blockNumber
        );
        const heads = proxy.holdNotifications("eth_subscription");
        const late = proxy.holdNotifications(PUSHED_BLOCK);
        const write = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        // waits for a head at its block in vain, then asks the endpoint for its block number
        await provider.getBalance(contract, write.blockNumber);

        const read = provider.getStorage(contract, 10);
        await sleep(UNSENT_REQUEST_WAIT_MS);
        late.release();

        expect(await read).to.equal(toBeHex(8, 32));
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
        heads.release();
    });

    it("raises no block floor from the pending block the serving endpoint answered, and reads from the pushed state at once", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        // only the answered pending block could raise the block floor
        proxy.changeNotifications("eth_subscription", withoutNewHeads);
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        const write = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(write.blockNumber);
        // no later push arrives, so a floor above the pushed blocks is never met from pushed state
        const later = proxy.holdNotifications(PUSHED_BLOCK);
        // the peer3 node numbers its pending block at its best block; the
        // endpoint answers it one above, as geth and Hardhat number it
        const pending = await node.provider.send("eth_getBlockByNumber", [
            "pending",
            false
        ]);
        const above = toQuantity(Number(pending.number) + 1);
        proxy.answerRequests("eth_getBlockByNumber", {
            ...pending,
            number: above
        });
        expect(
            (await provider.send("eth_getBlockByNumber", ["pending", false]))
                .number
        ).to.equal(above);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );

        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1,
            withFallbackRead: 0
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
        later.release();
    });

    it("asks an endpoint whose connection reopened again whether it serves the light client, and answers from proven state once it does", async function () {
        fixture = await LightClientProviderFixture.start({
            withoutEndpoints: true
        });
        const { node, provider, proxy } = fixture;
        const [endpoint] = provider.nodes;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(provider.lightClientCounters.unsupported).to.equal(1);

        // the endpoint behind the same URL now serves the light client
        proxy.stopAnsweringRequests("rpc_methods");
        proxy.cut();
        await waitFor(() => !endpoint.isConnected);
        proxy.restore();
        await waitFor(() => endpoint.isConnected);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        // asked of the node itself now, no longer answered by the proxy
        expect(proxy.forwardedCount("rpc_methods")).to.be.at.least(1);
        expect(provider.lightClientCounters).to.deep.include({
            unsupported: 1,
            withFallbackRead: 1
        });
    });

    it("opens a subscription with a push out of order again when the endpoint fails its unsubscribe, with a warning and no error", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await waitFor(() => provider.pushedStateCounters.acceptedBlocks > 1);
        proxy.rejectRequests(UNSUBSCRIBE, {
            code: -32000,
            message: "unsubscribe failed"
        });
        let changed = false;
        proxy.changeNotifications(PUSHED_BLOCK, (params) => {
            if (changed) return params;
            changed = true;
            return outOfOrder(params);
        });

        const receipt = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 2);
        proxy.stopChangingNotifications(PUSHED_BLOCK);
        await fixture.pushedThrough(receipt.blockNumber + 1);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );
        expect(provider.pushedStateCounters).to.deep.include({
            refusedBlocks: 1,
            resubscriptions: 1
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
        expect(fixture.loggedWarningMessages()).to.include.members([
            OUT_OF_ORDER,
            UNSUBSCRIBE_FAILED
        ]);
    });

    it("hands on no push of a refused subscription that arrives before the endpoint ends it, and counts the refusal once", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        const other = await node.deploy(PARTITION_CONTRACT);
        await fixture.follow(contract, CHANNEL_A);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await waitFor(() => provider.pushedStateCounters.acceptedBlocks > 1);
        const [{ params }] = proxy.sentNotifications
            .filter(({ method }) => method === PUSHED_BLOCK)
            .slice(-1);
        const { subscription } = params as PushedParams;
        // the next subscription change waits for its answer, and the end of a refused subscription waits behind it
        const subscribing = proxy.holdReplies(SUBSCRIBE);
        provider.followChannel(other, CHANNEL_B);
        await waitFor(() => subscribing.heldReplies() === 1);
        let refused = 0;
        proxy.changeNotifications(PUSHED_BLOCK, (notified) => {
            const pushed = notified as PushedParams;
            if (pushed.subscription !== subscription) return notified;
            refused++;
            return outOfOrder(notified);
        });

        await waitFor(() => refused >= 3);
        expect(provider.pushedStateCounters.refusedBlocks).to.equal(1);
        proxy.stopChangingNotifications(PUSHED_BLOCK);
        subscribing.release();
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 3);
        const receipt = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await fixture.pushedThrough(receipt.blockNumber + 1);

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );
        expect(provider.pushedStateCounters.refusedBlocks).to.equal(1);
        expect(fixture.loggedErrors()).to.deep.equal([]);
        expect(
            fixture
                .loggedWarningMessages()
                .filter((message) => message === OUT_OF_ORDER)
        ).to.have.length(1);
    });

    it("reads the followed contract's slots from the push and proves another contract's account, then each of its slots as the call reaches it", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const probe = await ethers.getContractFactory("LightClientProbe");
        const followed = await node.deploy(probe.bytecode, PROBE_DEPLOY_GAS);
        // as an ERC-20 the channel's contract reads: no channel transaction touches it
        const token = await node.deploy(probe.bytecode, PROBE_DEPLOY_GAS);
        await node.transact(
            token,
            probe.interface.encodeFunctionData("link", [8n])
        );
        await fixture.follow(followed, CHANNEL_A);
        await node.transact(
            followed,
            probe.interface.encodeFunctionData("touch", [CHANNEL_A, 1n, 5n])
        );
        const last = await node.transact(
            followed,
            probe.interface.encodeFunctionData("touch", [CHANNEL_A, 2n, 6n])
        );
        await fixture.pushedThrough(last.blockNumber);
        const call = {
            from: node.senderAddress,
            to: followed,
            data: probe.interface.encodeFunctionData("sumWith", [
                token,
                [1n, 2n],
                [0n, 1n]
            ])
        };
        const sent = proxy.forwardedRequests.length;

        const answer = await provider.call(call);

        expect(answer).to.equal(await node.provider.call(call));
        // 5 + 6 from the push, 1 + 2 proven on request
        expect(BigInt(answer)).to.equal(14n);
        const proofKeyCounts = proxy.forwardedRequests
            .slice(sent)
            .filter(({ method }) => method === "state_getReadProof")
            .map(({ params }) => (params as [string[]])[0].length);
        // the token's account and code first; then its two slots
        expect(proofKeyCounts).to.deep.equal([2, 1, 1]);
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 0,
            withFallbackRead: 1
        });
    });

    it("reads an ERC-20 balance of a holder the push names, proving the token's account and code, then its balance, then its supply, and proves them again at a later block", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const probe = await ethers.getContractFactory("LightClientProbe");
        const tokenFactory =
            await ethers.getContractFactory("LightClientToken");
        const followed = await node.deploy(probe.bytecode, PROBE_DEPLOY_GAS);
        // the deployer holds the whole supply: no channel transaction touches it
        const token = await node.deploy(
            tokenFactory.bytecode,
            PROBE_DEPLOY_GAS
        );
        await fixture.follow(followed, CHANNEL_A);
        const named = await node.transact(
            followed,
            probe.interface.encodeFunctionData("touch", [
                CHANNEL_A,
                HOLDER_SLOT,
                BigInt(node.senderAddress)
            ])
        );
        await fixture.pushedThrough(named.blockNumber);
        const call = {
            from: node.senderAddress,
            to: followed,
            data: probe.interface.encodeFunctionData("tokenHolding", [
                token,
                HOLDER_SLOT
            ])
        };
        const proofRequests = (from: number) =>
            proxy.forwardedRequests
                .slice(from)
                .filter(({ method }) => method === "state_getReadProof")
                .map(({ params }) => params as [string[], string]);
        const sent = proxy.forwardedRequests.length;

        const answer = await provider.call(call);

        expect(answer).to.equal(await node.provider.call(call));
        expect(
            probe.interface.decodeFunctionResult("tokenHolding", answer)
        ).to.deep.equal([1000n, 1000n]);
        const first = proofRequests(sent);
        // the holder from the push; the token's account and code first, then
        // its balance and its supply, each as the call reaches it
        const tokenKeys = [
            [systemAccountKey(token), accountCodeKey(token)],
            [
                contractStorageKey(
                    token,
                    solidityPackedKeccak256(
                        ["uint256", "uint256"],
                        [node.senderAddress, TOKEN_BALANCES_SLOT]
                    )
                )
            ],
            [contractStorageKey(token, toBeHex(TOKEN_SUPPLY_SLOT, 32))]
        ].map((keys) => keys.map((key) => key.toLowerCase()).sort());
        const sortedKeys = (requests: [string[], string][]) =>
            requests.map(([keys]) =>
                keys.map((key) => key.toLowerCase()).sort()
            );
        expect(sortedKeys(first)).to.deep.equal(tokenKeys);

        // a transfer no push carries, then a block the push moves the read to
        await node.transact(
            token,
            tokenFactory.interface.encodeFunctionData("transfer", [
                CHANNEL_B.slice(0, 42),
                300n
            ])
        );
        const later = await node.transact(
            followed,
            probe.interface.encodeFunctionData("touch", [CHANNEL_A, 1n, 5n])
        );
        await fixture.pushedThrough(later.blockNumber);
        const sentLater = proxy.forwardedRequests.length;

        const laterAnswer = await provider.call(call);

        expect(laterAnswer).to.equal(await node.provider.call(call));
        expect(
            probe.interface.decodeFunctionResult("tokenHolding", laterAnswer)
        ).to.deep.equal([700n, 1000n]);
        // what the earlier block proved is stale: proven again at the new block
        const second = proofRequests(sentLater);
        expect(sortedKeys(second)).to.deep.equal(tokenKeys);
        expect(second.map(([, hash]) => hash)).to.not.include(first[0][1]);
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 0,
            withFallbackRead: 2
        });
    });
});
