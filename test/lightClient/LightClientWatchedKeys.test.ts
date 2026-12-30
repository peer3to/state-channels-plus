// @distributed-requires: lightClient
import {
    LIGHT_CLIENT_METHODS,
    MAX_WATCHED_KEYS_PER_CALL
} from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import { contractStorageKey } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys";
import type { ChecksumAddress } from "@/types/types";
import { sleep } from "@/utils";
import {
    connectStateChannelManager,
    getFixedManagerSlots
} from "@/utils/stateChannelManager";
import { PARTITION_CONTRACT } from "@test/fixtures/lightClient/LightClientNodeFixture";
import {
    CHANNEL_A,
    LightClientProviderFixture
} from "@test/fixtures/lightClient/LightClientProviderFixture";
import {
    keysOfLastSubscribe,
    newestPushedHash,
    readProofAt,
    requestsOf,
    slotKey,
    watchedKeysOf
} from "@test/fixtures/lightClient/LightClientProxyRecords";
import { exhaustedReadFailureOf } from "@test/fixtures/node/ExhaustedReadFixture";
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
const CHANNEL_B = toBeHex(0xa2, 32);
const WATCH = LIGHT_CLIENT_METHODS.watch;
const SUBSCRIBE = LIGHT_CLIENT_METHODS.subscribe;
/** The requests a proven read makes of the node without a watch. */
const PROOF_REQUESTS = ["state_getReadProof"];
/** Long enough for a request the provider sends on to reach the endpoint's proxy. */
const UNSENT_REQUEST_WAIT_MS = 200;
/** Blocks the per-height read runs: each reads a key no block read before. */
const PER_HEIGHT_BLOCKS = 8;
/** The first of the slots the per-height read run reads. */
const PER_HEIGHT_FIRST_SLOT = 20;
/** Enough for the light client probe's deployment. */
const PROBE_DEPLOY_GAS = 9_000_000n;
/** Slots of the probe's list one `sumOf` call reads. */
const SLOTS_PER_CALL = 2;

/** Four different times, so that each tells its own slot. */
const MANAGER_TIMES = {
    p2pTime: 11,
    agreementTime: 12,
    chainFallbackTime: 13,
    evidenceTime: 14
};
/** Where in a contract's storage key, as hex, the part that names the slot begins: after a 32-byte prefix and the 36-byte key of the contract. */
const SLOT_KEY_FROM = 2 + 2 * (32 + 36);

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
            withFallbackRead: 2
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
        // a new subscription names the kept keys and watches those it cannot name: there are none
        await fixture.followOnNewSubscription(contract, CHANNEL_B);
        await sleep(UNSENT_REQUEST_WAIT_MS);

        expect(keysOfLastSubscribe(proxy)).to.deep.equal([]);
        expect(proxy.forwardedCount(WATCH)).to.equal(0);
        expect(provider.lightClientCounters).to.deep.include({
            withFallbackRead: PER_HEIGHT_BLOCKS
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

        // the repeat asked the node to watch each slot, and it took all but one
        const asks = requestsOf(
            proxy.forwardedRequests.slice(sentRepeat),
            WATCH
        ).map(({ params }) => watchedKeysOf(params));
        const asksUntaken = asks.filter((keys) => keys.includes(untaken));
        expect(asksUntaken).to.have.length(1);
        expect(asksUntaken[0]).to.have.length(1);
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
        // a new subscription is opened with the kept keys, and the key not taken is not one of them
        await fixture.followOnNewSubscription(probe, CHANNEL_B);
        const kept = keysOfLastSubscribe(proxy);
        expect(kept.length).to.be.greaterThan(0);
        expect(kept).to.not.include(untaken);
        stopLimiting();
        expect(fixture.loggedErrors()).to.deep.equal([]);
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
            withFallbackRead: 2
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("refuses a watch answered at another block than the read's, ends the runtime and asks the endpoint no read", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        // read once before: the next read of the key is a repeat, which is watched
        await fixture.readThenAdvance(contract, 10);
        // a proof that decides the key, said to be of another block
        const { proof } = await readProofAt(fixture, contract, 10);
        proxy.answerNextRequest(WATCH, {
            at: ZeroHash,
            proof,
            watched: []
        });

        const failure = await exhaustedReadFailureOf(() =>
            provider.getStorage(contract, 10)
        );

        expect(failure.message).to.include(
            "no watch of the asked keys at the block"
        );
        expect(fixture.forwardedReadCount()).to.equal(0);
    });

    it("refuses a watch that names a key the read did not ask, ends the runtime and asks the endpoint no read", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        // read once before: the next read of the key is a repeat, which is watched
        await fixture.readThenAdvance(contract, 10);
        // a proof that decides the key, naming a key not asked as taken
        const { at, proof } = await readProofAt(fixture, contract, 10);
        proxy.answerNextRequest(WATCH, {
            at,
            proof,
            watched: [slotKey(contract, 11)]
        });

        const failure = await exhaustedReadFailureOf(() =>
            provider.getStorage(contract, 10)
        );

        expect(failure.message).to.include(
            "no watch of the asked keys at the block"
        );
        expect(fixture.forwardedReadCount()).to.equal(0);
    });

    it("refuses a watch whose proof does not decide the asked key, ends the runtime and asks the endpoint no read", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        // read once before: the next read of the key is a repeat, which is watched
        await fixture.readThenAdvance(contract, 10);
        proxy.answerNextRequest(WATCH, {
            at: newestPushedHash(fixture),
            proof: [],
            watched: [slotKey(contract, 10)]
        });

        const failure = await exhaustedReadFailureOf(() =>
            provider.getStorage(contract, 10)
        );

        expect(failure.message).to.include("holds no node with hash");
        expect(fixture.forwardedReadCount()).to.equal(0);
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
        const followed = { address: contract, wholeContracts: [], keys: [] };
        expect(subscribes).to.deep.equal([
            { ...followed, topics: [] },
            { ...followed, topics: [CHANNEL_A] },
            { ...followed, topics: [] }
        ]);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("gets the state channel manager's fixed slots with its first message, and asks the node for none of them", async function () {
        fixture = await LightClientProviderFixture.start();
        const { provider, proxy } = fixture;
        const { address, stateMachineAddress, contract } =
            await fixture.node.deployManager(MANAGER_TIMES);
        await fixture.followContract(
            address,
            [stateMachineAddress],
            getFixedManagerSlots(contract.interface)
        );
        const manager = connectStateChannelManager(address, provider);

        // every read of the manager that names no channel
        const reads: string[] = [];
        manager.interface.forEachFunction((read) => {
            if (read.constant && read.inputs.length === 0)
                reads.push(read.format());
        });
        for (const read of reads) await manager.getFunction(read).staticCall();

        expect(reads).to.include("getAllTimes()");
        expect([...(await manager.getAllTimes())]).to.deep.equal(
            [
                MANAGER_TIMES.p2pTime,
                MANAGER_TIMES.agreementTime,
                MANAGER_TIMES.chainFallbackTime,
                MANAGER_TIMES.evidenceTime
            ].map(BigInt)
        );
        const storagePrefix = slotKey(address, 0).slice(0, SLOT_KEY_FROM);
        const asked = proxy.forwardedRequests
            .filter(({ method }) => [WATCH, ...PROOF_REQUESTS].includes(method))
            .map(({ params }) => JSON.stringify(params).toLowerCase());
        // premise: the code the reads run was asked for
        expect(asked).to.not.deep.equal([]);
        expect(
            asked.filter((params) => params.includes(storagePrefix))
        ).to.deep.equal([]);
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
            fromPushedState: 2
        });
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("opens a new subscription with the kept keys, however many blocks passed since their watch, and reads them from its pushes", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const contract = await node.deploy(PARTITION_CONTRACT);
        await fixture.followContract(contract);
        const first = await node.readWriteLog(contract, CHANNEL_A, 5, 10, 7);
        await fixture.pushedThrough(first.blockNumber);
        expect(await fixture.readTwice(contract, 10)).to.equal(toBeHex(7, 32));
        const watchedBy = await node.provider.getBlockNumber();
        await fixture.pushedThrough(watchedBy + 3);
        // the node keeps a watched key until the subscription ends
        const second = await node.readWriteLog(contract, CHANNEL_A, 5, 11, 4);
        await fixture.pushedThrough(second.blockNumber);
        expect(await fixture.readTwice(contract, 11)).to.equal(toBeHex(4, 32));
        expect(proxy.forwardedCount(WATCH)).to.equal(2);

        await fixture.followOnNewSubscription(contract, CHANNEL_B);
        const sent = proxy.forwardedRequests.length;
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(7, 32)
        );
        expect(await provider.getStorage(contract, 11)).to.equal(
            toBeHex(4, 32)
        );

        // the later pushes of the new subscription carry them too
        const third = await node.readWriteLog(contract, CHANNEL_A, 10, 10, 1);
        await fixture.pushedThrough(third.blockNumber);
        expect(await provider.getStorage(contract, 10)).to.equal(
            toBeHex(8, 32)
        );

        expect(keysOfLastSubscribe(proxy)).to.deep.equal(
            [slotKey(contract, 10), slotKey(contract, 11)].sort()
        );
        expect(
            proxy.forwardedRequests
                .slice(sent)
                .filter(({ method }) =>
                    [WATCH, ...PROOF_REQUESTS].includes(method)
                )
        ).to.deep.equal([]);
        expect(proxy.forwardedCount(WATCH)).to.equal(2);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("watches each key of a call that reads them again, one request for each, and reads them from the pushes after", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const probe = await node.deploy(factory.bytecode, PROBE_DEPLOY_GAS);
        await fixture.followContract(probe);
        const slots = Array.from({ length: SLOTS_PER_CALL }, (_, slot) =>
            BigInt(slot)
        );
        const probeReader = new Contract(probe, factory.interface, provider);
        // the first read of the keys, and a later block that makes the next one a repeat
        await probeReader.sumOf(slots);
        const nextBlock = async (value: number) => {
            const moved = await node.transact(
                probe,
                factory.interface.encodeFunctionData("setValue", [value])
            );
            await fixture!.pushedThrough(moved.blockNumber);
        };
        await nextBlock(1);
        const sent = proxy.forwardedRequests.length;

        expect(await probeReader.sumOf(slots)).to.equal(
            await new Contract(probe, factory.interface, node.provider).sumOf(
                slots
            )
        );
        const watched = requestsOf(
            proxy.forwardedRequests.slice(sent),
            WATCH
        ).map(({ params }) => watchedKeysOf(params));
        for (const slot of slots) {
            const key = contractStorageKey(
                getAddress(probe) as ChecksumAddress,
                keccak256(
                    AbiCoder.defaultAbiCoder().encode(
                        ["uint256", "uint256"],
                        [slot, 1]
                    )
                )
            ).toLowerCase();
            expect(
                watched.filter((keys) => keys.includes(key)),
                `watches of slot ${slot}`
            ).to.deep.equal([[key]]);
        }

        await nextBlock(2);
        const sentAfter = proxy.forwardedRequests.length;
        await probeReader.sumOf(slots);
        expect(
            proxy.forwardedRequests
                .slice(sentAfter)
                .filter(({ method }) =>
                    [WATCH, ...PROOF_REQUESTS].includes(method)
                )
        ).to.deep.equal([]);
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });

    it("opens a new subscription with as many kept keys as it takes, and watches the others after its first message", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider, proxy } = fixture;
        const factory = await ethers.getContractFactory("LightClientProbe");
        const probe = await node.deploy(factory.bytecode, PROBE_DEPLOY_GAS);
        await fixture.followContract(probe);
        const readSlots = () =>
            Promise.all(
                Array.from({ length: MAX_WATCHED_KEYS_PER_CALL + 1 }, (_, n) =>
                    provider.getStorage(probe, n)
                )
            );
        await readSlots();
        // a later block makes the next reads of the same keys repeats, which are watched
        const between = await node.transact(
            probe,
            factory.interface.encodeFunctionData("setValue", [1])
        );
        await fixture.pushedThrough(between.blockNumber);
        await readSlots();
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
        const askedAgain = (method: string) =>
            requestsOf(proxy.forwardedRequests.slice(from), method);

        await fixture.followOnNewSubscription(probe, CHANNEL_B);
        await waitFor(() => askedAgain(WATCH).length === 1);

        const keys = keysOfLastSubscribe(proxy);
        const [watch] = askedAgain(WATCH);
        expect(keys).to.have.length(MAX_WATCHED_KEYS_PER_CALL);
        expect([...keys, ...watchedKeysOf(watch.params)].sort()).to.deep.equal(
            kept
        );
        expect(fixture.loggedErrors()).to.deep.equal([]);
    });
});
