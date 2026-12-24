// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import * as factory from "../factory";
import { Block } from "@/models";
import type { IngestBlockConfirmationOptions } from "@/stateManager/ingest/BlockQueueManager";
import { BlockOrigin } from "@/storage/QueueStorage";
import { BlockConfirmationEthersType } from "@/types/ethers";
import { Codec, Type } from "@/utils";
import type {
    ChainReadFault,
    ChainReadObservation
} from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import type { MembershipReadFailure } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

export const INJECTED_MERGE_FAILURE = "injected merge failure";

/** Values a peer can send in place of a block confirmation. */
export const MALFORMED_CONFIRMATIONS: unknown[] = [
    null,
    "0x",
    {},
    { signedBlock: null, signatures: [] },
    { signedBlock: { encodedBlock: "0x12", signature: "0x" } },
    { signedBlock: { encodedBlock: 7, signature: {} }, signatures: "junk" },
    { signedBlock: { encodedBlock: "junk", signature: null }, signatures: [1] },
    {
        signedBlock: { encodedBlock: ["0x12"], signature: "0x12" },
        signatures: [null, {}, "junk"]
    }
];

/** Real intake with a future signed block, so retention is directly observable. */
export class QueueIntakeFixture {
    public readonly h = MathTestSession.getHarness();
    public readonly strangers = Array.from(
        { length: 3 },
        () => ethers.Wallet.createRandom().address
    );
    public encodedBlockConfirmation = "";
    public block!: Block;

    async start(
        options: {
            transitionCount?: number;
            wrongChannel?: boolean;
            forgedAuthor?: boolean;
            holdMembership?: boolean;
            failMembership?: MembershipReadFailure;
            maxBlockBytes?: number;
        } = {}
    ) {
        await this.h.lifecycle.start(2, options.transitionCount ?? 0, {
            maxChannelParticipants: 2,
            configOverrides:
                options.maxBlockBytes === undefined
                    ? undefined
                    : { MAX_BLOCK_BYTES: options.maxBlockBytes }
        });
        this.encodedBlockConfirmation = await factory.buildAndEncodeBlock(
            this.h.getPeer(1).signer,
            {
                header: {
                    channelId: options.wrongChannel
                        ? factory.hash()
                        : this.h.channelId,
                    forkId: this.h.activeForkId!,
                    transactionCnt: 20,
                    participant: this.h.getPeer(options.forgedAuthor ? 0 : 1)
                        .address
                }
            }
        );
        this.block = Block.fromBlockConfirmation(
            Codec.decode(this.encodedBlockConfirmation, Type.BlockConfirmation)
        );
        await this.control.stub.observeAdmission(options).request();
    }

    /** Another future block by the same author on the active fork. */
    async encodeFutureBlock(transactionCnt: number | bigint) {
        const encoded = await factory.buildAndEncodeBlock(
            this.h.getPeer(1).signer,
            {
                header: {
                    channelId: this.h.channelId,
                    forkId: this.h.activeForkId!,
                    transactionCnt,
                    participant: this.h.getPeer(1).address
                }
            }
        );
        const block = Block.fromBlockConfirmation(
            Codec.decode(encoded, Type.BlockConfirmation)
        );
        return { encoded, hash: block.hash };
    }

    get control() {
        return this.h.control(this.h.getPeer(0));
    }

    receive(
        source = this.h.getPeer(1).address,
        options?: IngestBlockConfirmationOptions
    ) {
        return this.control.transition
            .ingestBlockConfirmation(
                this.encodedBlockConfirmation,
                options ?? {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: source
                }
            )
            .request({ timeoutMs: this.h.event.protocolEventTimeoutMs() });
    }

    /** Each malformed value arrives from its own sender; returns whether each was blacklisted. */
    async receiveMalformed(): Promise<boolean[]> {
        const copies = MALFORMED_CONFIRMATIONS.map((confirmation) => ({
            confirmation,
            sender: ethers.Wallet.createRandom().address
        }));
        await this.ingestRaw(copies);
        return Promise.all(
            copies.map(({ sender }) =>
                this.control.query.isBlacklisted(sender).request()
            )
        );
    }

    /** A copy of the stored tip arrives, and its merge throws an internal error. */
    async receiveStoredCopyWithFailingMerge(): Promise<void> {
        await this.h.execOnHost(
            this.h.getPeer(0),
            async (sm, args) => {
                sm.storedBlockMergeService.tryMergeStoredBlockConfirmation =
                    async () => {
                        throw new Error(args.failure);
                    };
                const tip = sm.stateProof.getTip(sm.forkId);
                if (!tip) throw new Error("premise - a tip is stored");
                await sm.blockQueueManager.ingestBlockConfirmation(
                    tip.block.blockConfirmationStruct,
                    { origin: args.origin, senderAddress: args.sender }
                );
            },
            {
                failure: INJECTED_MERGE_FAILURE,
                origin: BlockOrigin.NETWORK as const,
                sender: this.h.getPeer(1).address
            }
        );
    }

    /** The author's block arrives with confirmation values that are no signatures. */
    async receiveWithJunkSignatures(): Promise<boolean> {
        const { signedBlock } = this.block.blockConfirmationStruct;
        const [isKept] = await this.ingestRaw([
            {
                confirmation: {
                    signedBlock,
                    signatures: [7, null, {}, "junk", "0x12"]
                },
                sender: this.h.getPeer(1).address
            }
        ]);
        return isKept;
    }

    /**
     * The author's future block, its transaction data filled with zero bytes
     * until it encodes to `blockBytes` bytes, arrives from the author.
     */
    async receiveBlockOfSize(
        blockBytes: number
    ): Promise<{ isQueued: boolean; isSenderBlacklisted: boolean }> {
        const { transaction } = this.block.blockStruct;
        const { data } = transaction.body;
        const filled = await Block.fromBlockStruct(
            {
                ...this.block.blockStruct,
                transaction: {
                    ...transaction,
                    body: {
                        data: ethers.concat([
                            data,
                            new Uint8Array(
                                blockBytes -
                                    ethers.dataLength(this.block.encode())
                            )
                        ])
                    }
                }
            },
            this.h.getPeer(1).signer
        );
        expect(ethers.dataLength(filled.encode()), "premise").to.equal(
            blockBytes
        );
        const sender = this.h.getPeer(1).address;
        await this.ingestRaw([
            { confirmation: filled.blockConfirmationStruct, sender }
        ]);
        return {
            isQueued: await this.control.query
                .isBlockQueued(filled.hash)
                .request(),
            isSenderBlacklisted: await this.control.query
                .isBlacklisted(sender)
                .request()
        };
    }

    async receiveFutureBlock(height: bigint) {
        const { encoded, hash } = await this.encodeFutureBlock(height);
        this.encodedBlockConfirmation = encoded;
        await this.receive();
        return { hash };
    }

    private ingestRaw(
        copies: { confirmation: unknown; sender: string }[]
    ): Promise<boolean[]> {
        return this.h.execOnHost(
            this.h.getPeer(0),
            async (sm, args) => {
                const verdicts: boolean[] = [];
                for (const { confirmation, sender } of args.copies)
                    verdicts.push(
                        await sm.blockQueueManager.ingestBlockConfirmation(
                            confirmation as never,
                            { origin: args.origin, senderAddress: sender }
                        )
                    );
                return verdicts;
            },
            { copies, origin: BlockOrigin.NETWORK as const }
        );
    }

    retention() {
        return this.control.query.getQueuedRetention(this.block.hash).request();
    }
    observation() {
        return this.control.stub.getAdmissionObservation().request();
    }

    async waitForRead() {
        await waitFor(async () => (await this.observation()).chainReads > 0);
    }

    async close() {
        await this.h.execOnHost(this.h.getPeer(0), (sm) => {
            sm.storage.queues.clearFork(sm.forkId);
        });
        await this.control.stub.restoreAdmissionObservation().request();
    }
}

// The executor runs once by hand for a dequeued block whose confirmation
// then fails: "chain" fails the validation's chain read (the drain's own
// read passed), "other" throws an error that is no chain read.
export async function runExecutorWithFailingConfirmation(
    failure: "chain" | "other"
) {
    const f = new QueueIntakeFixture();
    await f.start();
    const observer = f.h.getPeer(0);
    const nextHeight = await f.h
        .control(observer)
        .query.getNextBlockHeight(f.h.activeForkId!)
        .request();
    const { encoded, hash } = await f.encodeFutureBlock(nextHeight);
    return await f.h.execOnHost(
        observer,
        async (sm, args, { ethers }) => {
            const queue = sm.blockQueueManager;
            const chain = sm.stateChannelManagerContract;
            const isForkDisputed = chain.isForkDisputed.bind(chain);
            const ingest = sm.blockIngestService;
            const onBlockConfirmation = ingest.onBlockConfirmation.bind(ingest);
            const schedule = sm.timeoutManager.scheduleTask.bind(
                sm.timeoutManager
            );
            const scheduled: string[] = [];
            let execute: (() => void | Promise<void>) | undefined;
            // the drain and the executor run once, by hand, below
            sm.timeoutManager.scheduleTask = (task, delay, name) => {
                scheduled.push(name ?? "");
                if (name?.startsWith("BlockQueueManager.executeQueuedEntry")) {
                    execute ??= task;
                    return schedule(() => undefined, delay, name);
                }
                return name?.startsWith("BlockQueueManager.tryExecuteFromQueue")
                    ? schedule(() => undefined, delay, name)
                    : schedule(task, delay, name);
            };
            let checks = 0;
            try {
                const block = ethers.AbiCoder.defaultAbiCoder().decode(
                    [args.blockType],
                    args.encoded
                )[0];
                await queue.ingestBlockConfirmation(block, {
                    origin: args.origin,
                    senderAddress: args.source
                });
                if (args.failure === "chain") {
                    chain.isForkDisputed = (async (...parameters) => {
                        checks += 1;
                        if (checks > 1) throw new Error("chain read failed");
                        return await isForkDisputed(...parameters);
                    }) as typeof chain.isForkDisputed;
                } else {
                    ingest.onBlockConfirmation = async () => {
                        throw new Error("not a chain read");
                    };
                }
                // the drain's own check passes and hands the block over
                await queue["tryExecuteFromQueue"](sm.forkId);
                const dequeued = !sm.storage.queues.getQueuedEntry(args.hash);
                if (!execute)
                    throw new Error("the drain scheduled no executor");
                const scheduledBefore = scheduled.length;
                const run = execute;
                // through the real scheduler, as its timer would run it
                const threw = await new Promise<boolean>((resolve) => {
                    schedule(
                        async () => {
                            try {
                                await run();
                            } catch (error) {
                                resolve(true);
                                throw error;
                            }
                            resolve(false);
                        },
                        0,
                        "executor run by hand"
                    );
                });
                return {
                    dequeued,
                    checks,
                    threw,
                    queuedAfter: !!sm.storage.queues.getQueuedEntry(args.hash),
                    scheduledAfter: scheduled.slice(scheduledBefore)
                };
            } finally {
                chain.isForkDisputed = isForkDisputed;
                ingest.onBlockConfirmation = onBlockConfirmation;
                sm.timeoutManager.scheduleTask = schedule;
            }
        },
        {
            blockType: BlockConfirmationEthersType,
            encoded,
            hash,
            origin: BlockOrigin.NETWORK as const,
            source: f.h.getPeer(1).address,
            failure
        }
    );
}

/** What the queue timeout's disputed-fork check throws in {@link failQueueTimeoutCheck} for an internal failure. */
export const INJECTED_QUEUE_CHECK_FAILURE =
    "injected internal disputed-fork check failure";

/** How a queue work's disputed-fork check fails: an internal error, or a chain read no RPC provider answers. */
export type QueueCheckFailure = "internal" | "chainRead";

/**
 * The observer's next disputed-fork check fails with `failure`. A
 * participant's future block on its current fork is then put back past its
 * queue window, so its queue timeout runs at once, as a scheduled task, and
 * makes that check. Returns once the check failed, with the observation of
 * a failed chain read.
 */
export async function failQueueTimeoutCheck(
    f: QueueIntakeFixture,
    failure: QueueCheckFailure
): Promise<ChainReadObservation | undefined> {
    const observer = f.h.getPeer(0);
    if (failure === "internal")
        await f.h.execOnHost(
            observer,
            async (sm, args) => {
                const validation = sm.validationService;
                const check = validation.isDisputedFork;
                validation.isDisputedFork = async () => {
                    validation.isDisputedFork = check;
                    throw new Error(args.message);
                };
            },
            { message: INJECTED_QUEUE_CHECK_FAILURE }
        );
    const observed =
        failure === "chainRead"
            ? await f.h.chainReads.observe(observer.index, "isForkDisputed")
            : undefined;
    if (observed)
        await f.h.chainReads.failNextChainRead(
            observer.index,
            "isForkDisputed",
            "transport"
        );
    try {
        await f.control.stub
            .putBackExpiredNetworkEntry(
                f.encodedBlockConfirmation,
                f.h.getPeer(1).address
            )
            .request();
        if (!observed) {
            await waitFor(
                async () =>
                    await f.h.execOnHost(
                        observer,
                        (sm) =>
                            sm.validationService.isDisputedFork ===
                            Object.getPrototypeOf(sm.validationService)
                                .isDisputedFork
                    )
            );
            return undefined;
        }
        await waitFor(
            async () => (await observed.observation()).chain.failures.length > 0
        );
        return await observed.observation();
    } finally {
        await observed?.restore();
    }
}

/**
 * A participant's block at the observer's next height is ingested, and the
 * queue drain it schedules dequeues the block; the drain's disputed-fork
 * chain read fails with `fault` (no answer
 * from any RPC provider, or a revert). Returns once that read failed, with
 * its observation.
 */
export async function failQueueDrainCheck(
    f: QueueIntakeFixture,
    fault: ChainReadFault
): Promise<{ hash: string; observation: ChainReadObservation }> {
    const observer = f.h.getPeer(0);
    const nextHeight = await f.control.query
        .getNextBlockHeight(f.h.activeForkId!)
        .request();
    const { encoded, hash } = await f.encodeFutureBlock(nextHeight);
    const observed = await f.h.chainReads.observe(
        observer.index,
        "isForkDisputed"
    );
    await f.h.chainReads.failNextChainRead(
        observer.index,
        "isForkDisputed",
        fault
    );
    try {
        await f.control.transition
            .ingestBlockConfirmation(encoded, {
                origin: BlockOrigin.NETWORK,
                senderAddress: f.h.getPeer(1).address
            })
            .request({ timeoutMs: f.h.event.protocolEventTimeoutMs() });
        await waitFor(
            async () => (await observed.observation()).chain.failures.length > 0
        );
        return {
            hash: String(hash),
            observation: await observed.observation()
        };
    } finally {
        await observed.restore();
    }
}
