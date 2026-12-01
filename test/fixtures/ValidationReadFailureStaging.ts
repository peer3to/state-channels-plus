// @spec-test-coverage-ignore: queue executor staging exercised by explicit BlockQueueManager declarations
import { QueueIntakeFixture } from "./QueueIntakeFixture";
import { BlockOrigin } from "@/storage/QueueStorage";
import { BlockConfirmationEthersType } from "@/types/ethers";
import type { ChainReadFault } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";

/** The reads of a block's validation that the queue executor restores the block for. */
export type ValidationRead =
    | "head"
    | "getBlockCallDataCommitment"
    | "hasInvalidTimestamp";

/**
 * A real next block, authored off the wire, is queued on the observer and
 * drained by hand. Its validation `read` fails once with `fault`; then the
 * queue timeout and the executor run by hand again, as the restored entry's
 * timeout would run them.
 */
export async function runExecutorWithFailingValidationRead(
    read: ValidationRead,
    fault: ChainReadFault
) {
    const f = new QueueIntakeFixture();
    // two stored blocks: the candidate's previous block has no on-chain timestamp
    await f.h.lifecycle.start(3, 2);
    const { observer, authored, startHeight, forkId } =
        await f.h.transition.authorNextBlockOffWireWait();
    const observed =
        read === "head"
            ? undefined
            : await f.h.chainReads.observe(observer.index, read);
    if (read === "head") await f.h.chainReads.failNextHeadRead(observer.index);
    else await f.h.chainReads.failNextChainRead(observer.index, read, fault);
    const result = await f.h.execOnHost(
        observer,
        async (sm, args, { ethers }) => {
            const queue = sm.blockQueueManager;
            const schedule = sm.timeoutManager.scheduleTask.bind(
                sm.timeoutManager
            );
            const queueTimeouts: (() => void | Promise<void>)[] = [];
            const executors: (() => void | Promise<void>)[] = [];
            const scheduled: string[] = [];
            // the drain, the queue timeout and the executor run by hand, below
            sm.timeoutManager.scheduleTask = (task, delay, name) => {
                scheduled.push(name ?? "");
                if (name?.startsWith("BlockQueueManager.executeQueuedEntry")) {
                    executors.push(task);
                    return schedule(() => undefined, delay, name);
                }
                if (name?.startsWith("BlockQueueManager.queueTimeout -")) {
                    queueTimeouts.push(task);
                    return schedule(() => undefined, delay, name);
                }
                return name?.startsWith("BlockQueueManager.tryExecuteFromQueue")
                    ? schedule(() => undefined, delay, name)
                    : schedule(task, delay, name);
            };
            const isQueued = () =>
                !!sm.storage.queues.getQueuedEntry(args.hash);
            try {
                const block = ethers.AbiCoder.defaultAbiCoder().decode(
                    [args.blockType],
                    args.encoded
                )[0];
                await queue.ingestBlockConfirmation(block, {
                    origin: args.origin,
                    senderAddress: args.source
                });
                await queue.tryExecuteFromQueue();
                const dequeued = !isQueued();
                if (executors.length !== 1)
                    throw new Error("the drain scheduled no executor");
                const timeoutsBefore = queueTimeouts.length;
                let threw = false;
                try {
                    await executors[0]();
                } catch {
                    threw = true;
                }
                const afterFailure = {
                    threw,
                    isQueued: isQueued(),
                    queueTimeoutsArmed: queueTimeouts.length - timeoutsBefore,
                    nextHeight: sm.storage.blocks.getNextBlockHeight(
                        args.forkId
                    )
                };
                // the restored entry's timeout runs, and the executor with it
                if (afterFailure.isQueued) {
                    await queueTimeouts.at(-1)!();
                    await executors.at(-1)!();
                }
                return {
                    dequeued,
                    afterFailure,
                    isQueuedAfterRetry: isQueued(),
                    nextHeightAfterRetry: sm.storage.blocks.getNextBlockHeight(
                        args.forkId
                    ),
                    scheduledAfter: scheduled
                };
            } finally {
                sm.timeoutManager.scheduleTask = schedule;
            }
        },
        {
            blockType: BlockConfirmationEthersType,
            encoded: authored.encodedBlockConfirmation,
            hash: authored.hash,
            origin: BlockOrigin.NETWORK as const,
            source: f.h.getPeer(1).address,
            forkId
        }
    );
    const observation = await observed?.observation();
    await observed?.restore();
    return { ...result, startHeight, observation };
}
