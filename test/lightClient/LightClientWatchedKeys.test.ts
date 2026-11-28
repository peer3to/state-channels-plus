// @distributed-requires: lightClient
import {
    LIGHT_CLIENT_METHODS,
    MAX_WATCHED_KEYS_PER_CALL
} from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import { contractStorageKey } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys";
import type { ChecksumAddress } from "@/types/types";
import { sleep } from "@/utils";
import { PARTITION_CONTRACT } from "@test/fixtures/lightClient/LightClientNodeFixture";
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import {
    newestPushedHash,
    proofKeyCounts,
    readProofAt,
    requestsOf,
    slotKey,
    watchedKeysOf
} from "@test/fixtures/lightClient/LightClientProxyRecords";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import {
    AbiCoder,
    Contract,
    getAddress,
    keccak256,
    toBeHex,
    ZeroHash
} from "ethers";
import { ethers } from "hardhat";

/** Channel ids, which the partition contract logs as its second topic. */
const CHANNEL_A = toBeHex(0xa1, 32);
const CHANNEL_B = toBeHex(0xa2, 32);
const WATCH = LIGHT_CLIENT_METHODS.watch;
const SUBSCRIBE = LIGHT_CLIENT_METHODS.subscribe;
/** The requests a proven read makes of the node without a watch. */
const PROOF_REQUESTS = ["chain_getHeader", "state_getReadProof"];
const FAILED_READ = "Light client failed a read; asking the nodes";
/** Long enough for a request the provider sends on to reach the endpoint's proxy. */
const UNSENT_REQUEST_WAIT_MS = 200;
/** Blocks the per-height read runs: each reads a key no block read before. */
const PER_HEIGHT_BLOCKS = 8;
/** The first of the slots the per-height read run reads. */
const PER_HEIGHT_FIRST_SLOT = 20;
/** A slot the partition contract writes to make a block, which no test reads. */
const FILLER_SLOT = 99;
/** Enough for the light client probe's deployment. */
const PROBE_DEPLOY_GAS = 9_000_000n;
/** Slots one `sumOf` read of the probe's list takes, few enough for one watch. */
const SLOTS_PER_WATCHED_READ = 1000;

/** Reads `slot` of `contract`, proven by a read proof, and waits for a later block. */
async function readThenAdvance(
    fixture: LightClientProviderFixture,
    contract: string,
    slot: number
): Promise<void> {
    await fixture.provider.getStorage(contract, slot);
    const between = await fixture.node.readWriteLog(
        contract,
        CHANNEL_A,
        5,
        FILLER_SLOT,
        0
    );
    await fixture.pushedThrough(between.blockNumber);
}

/**
 * Reads `slot` of `contract` twice with a block between: the first read is
 * proven by a read proof, and the repeat at a later block is watched. Returns
 * the repeat's answer.
 */
async function readTwice(
    fixture: LightClientProviderFixture,
    contract: string,
    slot: number
): Promise<string> {
    await readThenAdvance(fixture, contract, slot);
    return await fixture.provider.getStorage(contract, slot);
}

describe("Light client watched keys", function () {
    let fixture: LightClientProviderFixture | undefined;

    afterEach(async function () {
        await fixture?.stop();
        fixture = undefined;
    });

    it("proves the first read of a key no push holds by a read proof, watches it when read again at a later block and reads it from the pushes after", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.followContract(contract);
        await fixture.pushedThrough(first.blockNumber);
        const proofsBefore = fixture.forwardedCount("state_getReadProof");

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );

        // the first read is proven by a read proof, with no watch
        expect(proxy.forwardedCount(WATCH)).to.equal(0);
        expect(fixture.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore + 1
        );
        const second = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await fixture.pushedThrough(second.blockNumber);
        const proofsAfterFirst = fixture.forwardedCount("state_getReadProof");

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );

        const watches = requestsOf(proxy.forwardedRequests, WATCH);
        expect(watches).to.have.length(1);
        expect(watchedKeysOf(watches[0].params)).to.deep.equal([
            slotKey(contract, 10)
        ]);
        expect(fixture.forwardedCount("state_getReadProof")).to.equal(
            proofsAfterFirst
        );
        // the pushes after the watch carry the key: a read of a later value asks nothing
        const third = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await fixture.pushedThrough(third.blockNumber);
        const requestsBefore = fixture.forwardedCount(WATCH, ...PROOF_REQUESTS);
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(9, 32)
        );
        expect(fixture.forwardedCount(WATCH, ...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(fixture.forwardedReadCount()).to.equal(0);
        expect(provider.lightClientCounters).to.deep.include({
            fromPushedState: 1,
            withFallbackRead: 2,
            failed: 0
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("keeps no watch for keys new at every block, however many blocks are read", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);

        for (let height = 0; height < PER_HEIGHT_BLOCKS; height++) {
            const slot = PER_HEIGHT_FIRST_SLOT + height;
            const written = await node.readWriteLog(
                contract,
                CHANNEL_A,
                5,
                slot,
                height + 1
            );
            await fixture.pushedThrough(written.blockNumber);
            expect(await provider.getStorage(contract, slot)).to.equal(
                toBeHex(height + 1, 32)
            );
        }
        // a new subscription watches the kept keys again: it has none
        await fixture.follow(contract, CHANNEL_B);
        await sleep(UNSENT_REQUEST_WAIT_MS);

        expect(proxy.forwardedCount(WATCH)).to.equal(0);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: PER_HEIGHT_BLOCKS,
            failed: 0
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("proves a read of a repeated key and a first-read key by a watch and a read proof", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const probe = await node.deploy(factory.bytecode, PROBE_DEPLOY_GAS);
        await fixture.followContract(probe);
        const reader = new Contract(probe, factory.interface, provider);
        const proofsOf = (from: number) =>
            requestsOf(
                proxy.forwardedRequests.slice(from),
                "state_getReadProof"
            )
                .flatMap(({ params }) => params[0] as string[])
                .map((key) => key.toLowerCase());
        const watchedOf = (from: number) =>
            requestsOf(proxy.forwardedRequests.slice(from), WATCH).flatMap(
                ({ params }) => watchedKeysOf(params)
            );
        const sentFirst = proxy.forwardedRequests.length;
        await reader.sumOf([1n, 2n]);
        const firstKeys = new Set(proofsOf(sentFirst));
        expect(watchedOf(sentFirst)).to.deep.equal([]);
        const between = await node.transact(
            probe,
            factory.interface.encodeFunctionData("setValue", [1])
        );
        await fixture.pushedThrough(between.blockNumber);
        const sentAgain = proxy.forwardedRequests.length;

        await reader.sumOf([2n, 3n]);

        const watched = watchedOf(sentAgain);
        const proven = proofsOf(sentAgain);
        expect(watched.length).to.be.greaterThan(0);
        expect(proven.length).to.be.greaterThan(0);
        // the keys read before are watched, the new ones proven by a read proof
        expect(watched.every((key) => firstKeys.has(key))).to.equal(true);
        expect(proven.some((key) => firstKeys.has(key))).to.equal(false);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("proves a key the node did not take again at the next read, from no push, and does not keep it for a new subscription", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const probe = await node.deploy(factory.bytecode, PROBE_DEPLOY_GAS);
        await fixture.followContract(probe);
        const touch = async (slot: number, value: number) => {
            const touched = await node.transact(
                probe,
                factory.interface.encodeFunctionData("touch", [
                    CHANNEL_A,
                    slot,
                    value
                ])
            );
            await fixture!.pushedThrough(touched.blockNumber);
        };
        // the probe's `next` mapping is at storage slot 1
        const untaken = contractStorageKey(
            getAddress(probe) as ChecksumAddress,
            keccak256(
                AbiCoder.defaultAbiCoder().encode(
                    ["uint256", "uint256"],
                    [2, 1]
                )
            )
        ).toLowerCase();
        const reader = new Contract(probe, factory.interface, provider);
        await touch(1, 5);
        await touch(2, 7);
        // the first read of the keys is a read proof; a later block makes the next read a repeat
        expect(await reader.sumOf([1n, 2n])).to.equal(12n);
        await touch(3, 1);
        const stopLimiting = proxy.limitWatchedKeys((keys) =>
            keys.filter((key) => key.toLowerCase() !== untaken)
        );
        const sentRepeat = proxy.forwardedRequests.length;

        expect(await reader.sumOf([1n, 2n])).to.equal(12n);

        // the repeat asked the node to watch both slots, which took all but one
        const asks = requestsOf(
            proxy.forwardedRequests.slice(sentRepeat),
            WATCH
        ).map(({ params }) => watchedKeysOf(params));
        const asksUntaken = asks.filter((keys) => keys.includes(untaken));
        expect(asksUntaken).to.have.length(1);
        expect(asksUntaken[0]).to.have.length(2);
        expect(
            proxy.limitedWatches.map((keys) => watchedKeysOf([0, keys]))
        ).to.deep.equal(
            asks.map((keys) => keys.filter((key) => key !== untaken))
        );
        await touch(2, 100);
        const sentAfter = proxy.forwardedRequests.length;

        expect(await reader.sumOf([1n, 2n])).to.equal(105n);

        // the key is asked of the node again, and no other key is: the taken ones come from the pushes
        const asksAfter = proxy.forwardedRequests
            .slice(sentAfter)
            .filter(({ method }) =>
                [WATCH, "state_getReadProof"].includes(method)
            )
            .flatMap(({ method, params }) =>
                method === WATCH
                    ? watchedKeysOf(params as unknown[])
                    : ((params as unknown[])[0] as string[]).map((key) =>
                          key.toLowerCase()
                      )
            );
        expect(asksAfter).to.deep.equal([untaken]);
        // a new subscription watches the kept keys again, and the key not taken is not one of them
        const watchesBefore = proxy.forwardedCount(WATCH);
        await fixture.follow(probe, CHANNEL_B);
        await waitFor(() => proxy.forwardedCount(WATCH) > watchesBefore);
        const kept = requestsOf(proxy.forwardedRequests.slice(sentAfter), WATCH)
            .slice(asksAfter.length)
            .flatMap(({ params }) => watchedKeysOf(params));
        expect(kept.length).to.be.greaterThan(0);
        expect(kept).to.not.include(untaken);
        stopLimiting();
        expect(fixture.loggedErrors()).to.deep.equal([]);
        expect(provider.lightClientCounters).to.deep.include({ failed: 0 });
    });

    it("proves a read with a plain read proof at every block where the endpoint does not list the watch", async function () {
        fixture = await LightClientProviderFixture.start({
            withoutWatch: true
        });
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        const proofsBefore = proxy.forwardedCount("state_getReadProof");

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        const second = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await fixture.pushedThrough(second.blockNumber);
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );

        expect(proxy.forwardedCount(WATCH)).to.equal(0);
        expect(proxy.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore + 2
        );
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 2,
            failed: 0
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("watches the held keys again on the contract's new subscription once its first message arrived, and reads them from its pushes", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        expect(await readTwice(fixture, contract, 10)).to.equal(toBeHex(7, 32));

        // a followed channel changes the contract's topics: a new subscription
        // syncs, and its keys are watched again only once its first message arrived
        const firstMessages = proxy.holdNotifications(
            LIGHT_CLIENT_METHODS.notification
        );
        provider.followChannel(contract, CHANNEL_B);
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 2);
        await sleep(UNSENT_REQUEST_WAIT_MS);
        expect(proxy.forwardedCount(WATCH)).to.equal(1);
        firstMessages.release();
        await waitFor(() => proxy.forwardedCount(WATCH) === 2);
        const second = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await fixture.pushedThrough(second.blockNumber);

        const watches = requestsOf(proxy.forwardedRequests, WATCH);
        expect(watches).to.have.length(2);
        const [, again] = watches;
        expect(watchedKeysOf(again.params)).to.deep.equal([
            slotKey(contract, 10)
        ]);
        expect(again.params[2]).to.equal(null);
        const newId = again.params[0];
        expect(newId).to.not.equal(watches[0].params[0]);
        const firstMessage = proxy.sentNotifications.find(
            ({ params }) =>
                (params as { subscription?: unknown }).subscription === newId
        );
        expect(firstMessage?.sequence).to.be.below(again.sequence);
        // the new subscription pushes the key: the read asks nothing
        const requestsBefore = fixture.forwardedCount(WATCH, ...PROOF_REQUESTS);
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );
        expect(fixture.forwardedCount(WATCH, ...PROOF_REQUESTS)).to.equal(
            requestsBefore
        );
        expect(fixture.loggedErrors()).to.deep.equal([]);
        expect(fixture.loggedWarningMessages()).to.deep.equal([]);
    });

    it("warns when a new subscription cannot be asked to watch the kept keys, and the next read watches them again", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        expect(await readTwice(fixture, contract, 10)).to.equal(toBeHex(7, 32));
        proxy.failNextRequest(WATCH);

        await fixture.follow(contract, CHANNEL_B);
        await waitFor(() => fixture!.loggedWarningMessages().length > 0);

        expect(fixture.loggedWarningMessages()).to.deep.equal([
            "Light client could not watch the held keys on a new subscription; reads watch them again"
        ]);
        expect(fixture.loggedErrors()).to.deep.equal([]);
        const second = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await fixture.pushedThrough(second.blockNumber);
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );
        expect(proxy.forwardedCount(WATCH)).to.equal(3);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 3,
            failed: 0
        });
    });

    it("proves a read with a plain read proof while the followed contract's subscription has had no message", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        // the node's messages never reach the provider
        proxy.changeNotifications(
            LIGHT_CLIENT_METHODS.notification,
            () => undefined
        );
        provider.followContract(contract);
        await waitFor(() => proxy.forwardedCount(SUBSCRIBE) === 1);
        const proofsBefore = proxy.forwardedCount("state_getReadProof");

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );

        expect(proxy.forwardedCount(WATCH)).to.equal(0);
        expect(proxy.forwardedCount("state_getReadProof")).to.equal(
            proofsBefore + 1
        );
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("refuses a watch answered at another block than the read's, counts the failed read and answers through the endpoint", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        // read once before: the next read of the key is a repeat, which is watched
        await readThenAdvance(fixture, contract, 10);
        // a proof that decides the key, said to be of another block
        const { proof } = await readProofAt(fixture, contract, 10);
        proxy.answerNextRequest(WATCH, {
            at: ZeroHash,
            proof,
            watched: []
        });

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );

        expect(provider.lightClientCounters).to.deep.include({ failed: 1 });
        expect(fixture.loggedErrorMessages()).to.deep.equal([FAILED_READ]);
        expect(fixture.loggedErrors()[0].meta[0]).to.deep.include({
            reason: "proof rejected"
        });
        // a later read watches again, at the node
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(proxy.forwardedCount(WATCH)).to.equal(2);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 2,
            failed: 1
        });
    });

    it("refuses a watch that names a key the read did not ask, counts the failed read and answers through the endpoint", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        // read once before: the next read of the key is a repeat, which is watched
        await readThenAdvance(fixture, contract, 10);
        // a proof that decides the key, naming a key not asked as taken
        const { at, proof } = await readProofAt(fixture, contract, 10);
        proxy.answerNextRequest(WATCH, {
            at,
            proof,
            watched: [slotKey(contract, 11)]
        });

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );

        expect(provider.lightClientCounters).to.deep.include({ failed: 1 });
        expect(fixture.loggedErrorMessages()).to.deep.equal([FAILED_READ]);
        expect(fixture.loggedErrors()[0].meta[0]).to.deep.include({
            reason: "proof rejected"
        });
    });

    it("refuses a watch whose proof does not decide the asked key, counts the failed read and answers through the endpoint", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        // read once before: the next read of the key is a repeat, which is watched
        await readThenAdvance(fixture, contract, 10);
        proxy.answerNextRequest(WATCH, {
            at: newestPushedHash(fixture),
            proof: [],
            watched: [slotKey(contract, 10)]
        });

        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );

        expect(provider.lightClientCounters).to.deep.include({ failed: 1 });
        expect(fixture.loggedErrorMessages()).to.deep.equal([FAILED_READ]);
        expect(fixture.loggedErrors()[0].meta[0]).to.deep.include({
            reason: "proof rejected"
        });
    });

    it("keeps the followed contract's subscription without topics before a channel is followed and after the last one is unfollowed", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = (await node.deploy(PARTITION_CONTRACT)).toLowerCase();
        await fixture.followContract(contract);
        await fixture.follow(contract, CHANNEL_A);
        provider.unfollowChannel(contract, CHANNEL_A);
        const unfollowed = await fixture.nextPushedBlock();
        await fixture.pushedThrough(unfollowed + 1);

        const subscribes = requestsOf(proxy.forwardedRequests, SUBSCRIBE).map(
            ({ params }) => params[0]
        );
        expect(subscribes).to.deep.equal([
            { address: contract, topics: [] },
            { address: contract, topics: [CHANNEL_A] },
            { address: contract, topics: [] }
        ]);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("answers watched reads as the endpoint does at their blocks, with the reads compared", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const { node, provider } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        for (const add of [7, 1, 2]) {
            const written = await node.readWriteLog(
                contract,
                CHANNEL_A,
                5,
                10,
                add
            );
            await fixture.pushedThrough(written.blockNumber);
            await provider.getStorage(contract, 10);
            await provider.getStorage(contract, 5);
        }

        expect(provider.readComparisons).to.deep.equal({
            matched: 6,
            differed: 0,
            notCompared: 0
        });
        // the first block's reads are first reads, the second's repeats are watched, the third's are pushed
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: 4,
            fromPushedState: 2,
            failed: 0
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("watches the kept keys again on a new subscription however many blocks passed since their watch", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        expect(await readTwice(fixture, contract, 10)).to.equal(toBeHex(7, 32));
        const watchedBy = await node.provider.getBlockNumber();
        await fixture.pushedThrough(watchedBy + 3);
        // the node keeps a watched key until the subscription ends
        const second = await node.readWriteLog(contract, CHANNEL_A, 5, 11, 4);
        await fixture.pushedThrough(second.blockNumber);
        expect(await readTwice(fixture, contract, 11)).to.equal(toBeHex(4, 32));
        expect(proxy.forwardedCount(WATCH)).to.equal(2);

        await fixture.follow(contract, CHANNEL_B);
        await waitFor(() => proxy.forwardedCount(WATCH) === 3);

        const again = requestsOf(proxy.forwardedRequests, WATCH)[2];
        expect(watchedKeysOf(again.params)).to.deep.equal(
            [slotKey(contract, 10), slotKey(contract, 11)].sort()
        );
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("proves a repeated read of more keys than one watch takes with a read proof", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const probe = await node.deploy(factory.bytecode, PROBE_DEPLOY_GAS);
        await fixture.followContract(probe);
        const slots = Array.from(
            { length: MAX_WATCHED_KEYS_PER_CALL + 1 },
            (_, slot) => BigInt(slot)
        );
        const probeReader = new Contract(probe, factory.interface, provider);
        // the first read of the keys, and a later block that makes the next one a repeat
        await probeReader.sumOf(slots);
        const between = await node.transact(
            probe,
            factory.interface.encodeFunctionData("setValue", [1])
        );
        await fixture.pushedThrough(between.blockNumber);
        const sent = proxy.forwardedRequests.length;

        expect(await probeReader.sumOf(slots)).to.equal(
            await new Contract(probe, factory.interface, node.provider).sumOf(
                slots
            )
        );
        const watches = requestsOf(proxy.forwardedRequests.slice(sent), WATCH);
        expect(
            watches.filter(
                ({ params }) =>
                    watchedKeysOf(params).length > MAX_WATCHED_KEYS_PER_CALL
            )
        ).to.deep.equal([]);
        expect(Math.max(...proofKeyCounts(fixture, sent))).to.be.greaterThan(
            MAX_WATCHED_KEYS_PER_CALL
        );
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("watches more kept keys than one watch takes on a new subscription in several requests", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const probe = await node.deploy(factory.bytecode, PROBE_DEPLOY_GAS);
        await fixture.followContract(probe);
        const reader = new Contract(probe, factory.interface, provider);
        await reader.sumOf(
            Array.from({ length: SLOTS_PER_WATCHED_READ }, (_, slot) =>
                BigInt(slot)
            )
        );
        await reader.sumOf(
            Array.from({ length: SLOTS_PER_WATCHED_READ }, (_, slot) =>
                BigInt(SLOTS_PER_WATCHED_READ + slot)
            )
        );
        // a later block makes the next reads of the same keys repeats, which are watched
        const between = await node.transact(
            probe,
            factory.interface.encodeFunctionData("setValue", [1])
        );
        await fixture.pushedThrough(between.blockNumber);
        for (const first of [0, SLOTS_PER_WATCHED_READ])
            await reader.sumOf(
                Array.from({ length: SLOTS_PER_WATCHED_READ }, (_, slot) =>
                    BigInt(first + slot)
                )
            );
        const kept = [
            ...new Set(
                requestsOf(proxy.forwardedRequests, WATCH).flatMap(
                    ({ params }) => watchedKeysOf(params)
                )
            )
        ].sort();
        // premise: the reads were watched, and they keep more keys than one watch takes
        expect(kept.length).to.be.greaterThan(MAX_WATCHED_KEYS_PER_CALL);
        const from = proxy.forwardedRequests.length;
        const watchedAgain = () =>
            requestsOf(proxy.forwardedRequests.slice(from), WATCH);

        await fixture.follow(probe, CHANNEL_B);
        await waitFor(
            () =>
                new Set(
                    watchedAgain().flatMap(({ params }) =>
                        watchedKeysOf(params)
                    )
                ).size >= kept.length
        );

        expect(
            watchedAgain().map(({ params }) => watchedKeysOf(params).length)
        ).to.deep.equal([
            MAX_WATCHED_KEYS_PER_CALL,
            kept.length - MAX_WATCHED_KEYS_PER_CALL
        ]);
        expect(
            [
                ...new Set(
                    watchedAgain().flatMap(({ params }) =>
                        watchedKeysOf(params)
                    )
                )
            ].sort()
        ).to.deep.equal(kept);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });
});
