// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import * as factory from "../factory";
import { Block } from "@/models";
import type { IngestBlockConfirmationOptions } from "@/stateManager/ingest/BlockQueueManager";
import { BlockOrigin } from "@/storage/QueueStorage";
import { BlockConfirmationEthersType } from "@/types/ethers";
import { Codec, Type } from "@/utils";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { ethers } from "ethers";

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
            failMembership?: boolean;
        } = {}
    ) {
        await this.h.lifecycle.start(2, options.transitionCount ?? 0, {
            maxChannelParticipants: 2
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
    async encodeFutureBlock(transactionCnt: number) {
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
            sm.blockQueueManager.clearFork(sm.forkId);
        });
        await this.control.stub.restoreAdmissionObservation().request();
    }
}

export async function receiveWithExplicitStrategy(stored: boolean) {
    const f = new QueueIntakeFixture();
    await f.start({ transitionCount: stored ? 1 : 0 });
    try {
        const result = await f.h.execOnHost(
            f.h.getPeer(0),
            async (sm, args, { ethers }) => {
                const block = args.stored
                    ? sm.storage.blocks.getLatestBlock(sm.forkId)!
                          .blockConfirmationStruct
                    : ethers.AbiCoder.defaultAbiCoder().decode(
                          [args.blockType],
                          args.encodedBlockConfirmation
                      )[0];
                const accepted =
                    await sm.blockQueueManager.ingestBlockConfirmation(block, {
                        origin: args.origin,
                        senderAddress: args.source,
                        validationStrategy: sm.spectatingValidationStrategy
                    });
                return {
                    accepted,
                    storedHeight: sm.storage.blocks.getNextBlockHeight(
                        sm.forkId
                    )
                };
            },
            {
                origin: BlockOrigin.NETWORK as const,
                stored,
                source: f.h.getPeer(1).address,
                encodedBlockConfirmation: f.encodedBlockConfirmation,
                blockType: BlockConfirmationEthersType
            }
        );
        return { ...result, queued: await f.retention() };
    } finally {
        await f.close();
    }
}

// The executor runs once by hand for a dequeued block whose confirmation
// then fails: "chain" fails the validation's chain read (the drain's own
// read passed), "other" throws an error that is no chain read.
export async function runExecutorWithFailingConfirmation(
    failure: "chain" | "other",
    duplicate = false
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
                const limiter = sm.p2pManager.rpcRateLimiter;
                const before = limiter.snapshot().blockWork;
                const receive = () =>
                    queue.ingestBlockConfirmation(block, {
                        origin: args.origin,
                        senderAddress: args.source
                    });
                await receive();
                if (args.duplicate) await receive();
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
                await queue.tryExecuteFromQueue();
                const dequeued = !sm.storage.queues.getQueuedEntry(args.hash);
                if (!execute)
                    throw new Error("the drain scheduled no executor");
                const scheduledBefore = scheduled.length;
                let threw = false;
                try {
                    await execute();
                } catch {
                    threw = true;
                }
                const after = limiter.snapshot().blockWork;
                return {
                    attempts: after.demand - before.demand,
                    starts: after.queued.started - before.queued.started,
                    active: after.active,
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
            failure,
            duplicate
        }
    );
}
