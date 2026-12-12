// @spec-test-coverage-ignore: queue executor staging exercised by explicit BlockQueueManager declarations
import { encodeLinkedNextBlock } from "./BlockEncodingFixture";
import { QueueIntakeFixture } from "./QueueIntakeFixture";
import { Block } from "@/models";
import { BlockOrigin } from "@/storage/QueueStorage";
import { BlockConfirmationEthersType } from "@/types/ethers";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import type { ChainReadFault } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import type {
    BalanceStruct,
    MessageBlockStruct,
    MessageStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ethers } from "ethers";

/** The reads of a block's validation that the queue executor restores the block for. */
export type ValidationRead =
    | "head"
    | "getBlockCallDataCommitment"
    | "hasInvalidTimestamp"
    | "recovery"
    | "isUncommittedInboundMessageBlock";

// wide enough that the wait for the parent's post stays clear of the timeouts
const RECOVERY_TIME_CONFIG = {
    p2pTime: 2,
    agreementTime: 8,
    chainFallbackTime: 10,
    evidenceTime: 20
};

/**
 * A real next block, authored off the wire, is queued on the observer and
 * drained by hand. Its validation `read` fails once with `fault`; then the
 * queue timeout and the executor run by hand again, as the restored entry's
 * timeout would run them. The "recovery" read is the recovery of the
 * previous block's calldata: the chain holds the previous block's calldata,
 * the observer does not, and the recovery's commitment read (the validation's
 * own read of it passes first) fails.
 */
export async function runExecutorWithFailingValidationRead(
    read: ValidationRead,
    fault: ChainReadFault
) {
    const f = new QueueIntakeFixture();
    const { observer, authored, startHeight, forkId, source } =
        read === "recovery"
            ? await stageNextBlockAfterUnrecoveredParent(f)
            : read === "isUncommittedInboundMessageBlock"
              ? await stageNextBlockWithInventedInbound(f)
              : await stageNextBlock(f);
    const observedRead =
        read === "recovery" ? "getBlockCallDataCommitment" : read;
    const observed =
        observedRead === "head"
            ? undefined
            : await f.h.chainReads.observe(observer.index, observedRead);
    if (observedRead === "head")
        await f.h.chainReads.failNextHeadRead(observer.index);
    else
        await f.h.chainReads.failNextChainRead(
            observer.index,
            observedRead,
            fault,
            // the validation's own commitment read passes, the recovery's fails
            read === "recovery" ? 1 : 0
        );
    // one host call: the entry's agreement time must not run out between the steps
    const result = await f.h.execOnHost(
        observer,
        async (sm, args, { ethers }) => {
            const { stub } = sm.p2pManager.localRpc;
            // the drain, the queue timeout and the executor run by hand, below
            const drain = "BlockQueueManager.tryExecuteFromQueue";
            const queueTimeout = "BlockQueueManager.queueTimeout -";
            const executor = "BlockQueueManager.executeQueuedEntry";
            const prefixes = [drain, queueTimeout, executor];
            for (const prefix of prefixes) stub.stubHoldScheduledTasks(prefix);
            const isQueued = () =>
                !!sm.storage.queues.getQueuedEntry(args.hash);
            try {
                const block = ethers.AbiCoder.defaultAbiCoder().decode(
                    [args.blockType],
                    args.encoded
                )[0];
                await sm.blockQueueManager.ingestBlockConfirmation(block, {
                    origin: args.origin,
                    senderAddress: args.source
                });
                await sm.blockQueueManager.tryExecuteFromQueue();
                const dequeued = !isQueued();
                if (stub.getHeldScheduledTaskCount(executor) !== 1)
                    throw new Error("the drain scheduled no executor");
                const timeoutsBefore =
                    stub.getHeldScheduledTaskCount(queueTimeout);
                const failed = await stub.runNextHeldScheduledTask(executor);
                const afterFailure = {
                    threw: failed.errors.length > 0,
                    isQueued: isQueued(),
                    queueTimeoutsArmed:
                        stub.getHeldScheduledTaskCount(queueTimeout) -
                        timeoutsBefore,
                    nextHeight: sm.storage.blocks.getNextBlockHeight(
                        args.forkId
                    )
                };
                // the restored entry's timeout runs, and the executor it schedules with it
                if (afterFailure.isQueued) {
                    await stub.runNextHeldScheduledTask(queueTimeout);
                    await stub.runNextHeldScheduledTask(executor);
                }
                return {
                    dequeued,
                    afterFailure,
                    isQueuedAfterRetry: isQueued(),
                    nextHeightAfterRetry: sm.storage.blocks.getNextBlockHeight(
                        args.forkId
                    )
                };
            } finally {
                // the drain is released without running
                for (const prefix of prefixes)
                    stub.restoreHeldScheduledTasks(prefix, false);
            }
        },
        {
            blockType: BlockConfirmationEthersType,
            encoded: authored.encodedBlockConfirmation,
            hash: authored.hash,
            origin: BlockOrigin.NETWORK as const,
            source,
            forkId
        }
    );
    const observation = await observed?.observation();
    await observed?.restore();
    return { ...result, startHeight, observation };
}

/** A real next block, authored off the wire after two stored blocks; its previous block has no on-chain timestamp. */
async function stageNextBlock(f: QueueIntakeFixture) {
    await f.h.lifecycle.start(3, 2);
    const staged = await f.h.transition.authorNextBlockOffWireWait();
    return { ...staged, source: f.h.getPeer(1).address };
}

/**
 * The previous block is posted on chain and its calldata event is held from
 * the observer. The next writer authors its block off the wire after the
 * post, so its timestamp is valid only once the observer has recovered the
 * post time.
 */
async function stageNextBlockAfterUnrecoveredParent(f: QueueIntakeFixture) {
    const { observer } = await f.h.scenario.previousBlockUnsignedByNextWriter({
        timeConfig: RECOVERY_TIME_CONFIG
    });
    const staged = await f.h.transition.authorNextBlockOffWireWait({
        observerIndex: observer.index
    });
    return { ...staged, source: staged.leader.address };
}

/**
 * A real next block, authored off the wire, that carries an inbound message
 * block the chain never committed: its validation must read the chain to
 * judge it.
 */
async function stageNextBlockWithInventedInbound(f: QueueIntakeFixture) {
    await f.h.lifecycle.start(3, 2);
    const forkId = f.h.activeForkId!;
    const nextWriter = await f.h
        .control(f.h.getPeer(0))
        .query.getNextToWrite()
        .request();
    const leader = f.h.peers.find((p) => p.address === nextWriter)!;
    const observer = f.h.peers.find((p) => p.index !== leader.index)!;
    const ctx = await f.h
        .control(leader)
        .query.getBlockBuildingContext(forkId)
        .request();
    const message: MessageStruct = {
        messageType: ethers.hexlify(ethers.randomBytes(32)),
        participant: leader.address,
        balance: { amount: 1n, data: "0x" },
        data: ethers.hexlify(ethers.randomBytes(32))
    };
    const totalBalance: BalanceStruct = {
        amount: message.balance.amount,
        data: "0x"
    };
    const inventedInbound: MessageBlockStruct = {
        previousBlockHash: ctx.latestInboundMessageBlockHash || ethers.ZeroHash,
        blockHeight: BigInt(ctx.latestInboundMessageBlockHeight) + 1n,
        messages: [message],
        totalBalance,
        timestamp: BigInt(ctx.currentTimestamp)
    };
    const encodedBlockConfirmation = await encodeLinkedNextBlock(
        f.h,
        leader.index,
        observer.index,
        forkId,
        [inventedInbound]
    );
    const block = Block.fromBlockConfirmation(
        Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
    );
    const startHeight = await f.h
        .control(observer)
        .query.getNextBlockHeight(forkId)
        .request();
    return {
        observer,
        authored: { hash: block.hash, encodedBlockConfirmation },
        startHeight,
        forkId,
        source: leader.address
    };
}

/**
 * A queued future block has no previous snapshot, so the author check reads
 * the chain's participants. The check runs twice at the observer, the
 * first time with that read failing once with `fault`: what each run throws,
 * or the check's answer.
 */
export async function runAuthorCheckWithFailingChainRead(
    fault: ChainReadFault
) {
    const f = new QueueIntakeFixture();
    await f.start();
    await f.receive();
    const observer = f.h.getPeer(0);
    const observed = await f.h.chainReads.observe(
        observer.index,
        "getParticipants"
    );
    try {
        await f.h.chainReads.failNextChainRead(
            observer.index,
            "getParticipants",
            fault
        );
        const runs = await f.h.execOnHost(
            observer,
            async (sm, args) => {
                const service = sm.validationService;
                const check = Reflect.get(service, "isBlockAuthorParticipant");
                const entry = sm.storage.queues.getQueuedEntry(args.hash);
                if (!entry) throw new Error("the block is not queued");
                const outcomes: string[] = [];
                for (let run = 0; run < 2; run++)
                    try {
                        outcomes.push(
                            String(await Reflect.apply(check, service, [entry]))
                        );
                    } catch (error) {
                        outcomes.push(
                            error instanceof Error ? error.name : "unknown"
                        );
                    }
                return outcomes;
            },
            { hash: f.block.hash }
        );
        return { runs, observation: await observed.observation() };
    } finally {
        await observed.restore();
        await f.close();
    }
}

/**
 * A queued future block on the active fork reaches `wrongGenesisDetected` of
 * the participant or the spectating strategy, whose read of the chain's
 * snapshot fails once with `fault`. Returns what the call threw (its error
 * name and code, joined by a colon), or "returned", and the failures the read saw. The failed call
 * decides nothing: the chain read is its first side effect.
 */
export async function runWrongGenesisWithFailingChainRead(
    strategy: "participant" | "spectating",
    fault: ChainReadFault
) {
    const f = new QueueIntakeFixture();
    let observerIndex: number;
    let encoded: string;
    let source: string;
    if (strategy === "participant") {
        await f.start();
        observerIndex = 0;
        encoded = f.encodedBlockConfirmation;
        source = f.h.getPeer(1).address;
    } else {
        await f.h.lifecycle.start(3, 1);
        const spectator = await f.h.join.addSpectatorWait();
        observerIndex = spectator.index;
        encoded = await factory.buildAndEncodeBlock(f.h.getPeer(1).signer, {
            header: {
                channelId: f.h.channelId,
                forkId: f.h.activeForkId!,
                transactionCnt: 20,
                participant: f.h.getPeer(1).address
            }
        });
        source = f.h.getPeer(1).address;
    }
    const observer = f.h.getPeer(observerIndex);
    const hash = Block.fromBlockConfirmation(
        Codec.decode(encoded, Type.BlockConfirmation)
    ).hash;
    const observed = await f.h.chainReads.observe(
        observer.index,
        "getStateSnapshot"
    );
    try {
        const outcome = await f.h.execOnHost(
            observer,
            async (sm, args, { ethers }) => {
                const block = ethers.AbiCoder.defaultAbiCoder().decode(
                    [args.blockType],
                    args.encoded
                )[0];
                await sm.blockQueueManager.ingestBlockConfirmation(block, {
                    origin: args.origin,
                    senderAddress: args.source
                });
                const entry = sm.storage.queues.getQueuedEntry(args.hash);
                if (!entry) throw new Error("the block is not queued");
                const target =
                    args.strategy === "participant"
                        ? sm.blockValidationStrategy
                        : sm.spectatingValidationStrategy;
                // armed last: nothing else may consume the failure
                sm.p2pManager.localRpc.chainReads.failNextChainRead(
                    "getStateSnapshot",
                    args.fault
                );
                try {
                    await target.wrongGenesisDetected(entry);
                    return "returned";
                } catch (error) {
                    const code =
                        typeof error === "object" &&
                        error !== null &&
                        "code" in error &&
                        typeof error.code === "string"
                            ? error.code
                            : "";
                    return `${error instanceof Error ? error.name : "unknown"}:${code}`;
                }
            },
            {
                blockType: BlockConfirmationEthersType,
                encoded,
                hash,
                origin: BlockOrigin.NETWORK as const,
                source,
                strategy,
                fault
            }
        );
        return { outcome, observation: await observed.observation() };
    } finally {
        await observed.restore();
        await f.h.execOnHost(observer, (sm) => {
            sm.blockQueueManager.clearFork(sm.forkId);
        });
    }
}
