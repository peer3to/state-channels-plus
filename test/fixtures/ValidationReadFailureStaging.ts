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
            source: f.h.getPeer(1).address,
            forkId
        }
    );
    const observation = await observed?.observation();
    await observed?.restore();
    return { ...result, startHeight, observation };
}
