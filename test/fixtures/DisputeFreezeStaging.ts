// @spec-test-coverage-ignore: dispute freeze staging exercised by explicit BlockQueueManager declarations
import * as factory from "../factory";
import { Block } from "@/models";
import { BlockOrigin } from "@/storage/QueueStorage";
import { BlockConfirmationEthersType } from "@/types/ethers";
import type { ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import type { QueueIntakeFixture } from "@test/fixtures/QueueIntakeFixture";

/** The observer's queue and whether its fork is frozen (it knows the dispute), before and right after it learned the dispute. */
export type DisputeFreezeObservation = {
    queuedBefore: boolean[];
    queuedAfter: boolean[];
    isStoppedBefore: boolean;
    isStoppedAfter: boolean;
    isForkStillCurrent: boolean;
};

/** How many future blocks the observer holds queued when the dispute lands. */
const QUEUED_BLOCK_COUNT = 2;

/**
 * Four participants. The leader authors its next block off the wire, so the
 * others time it out and dispute the fork. Before that, the observer queues
 * the leader's later blocks (above its next height: they wait for their
 * queue timeout, which is held, as are the observer's reduction entry
 * points). The observation is read as soon as the observer's handler of the
 * committed dispute finished: no queue timeout ran and no successor is
 * installed.
 */
export async function observeQueueThroughDisputeFreeze(
    h: MathPeerTestHarness
): Promise<DisputeFreezeObservation> {
    await h.lifecycle.start(4, 2);
    const leaderIndex = (await h.query.getNextPeerToWrite()).index;
    const observerIndex = h.peers.find(
        (peer) => peer.index !== leaderIndex
    )!.index;
    const race = await h.rpcStub.holdReductionRace(observerIndex);
    const queueTimeouts = await h.rpcStub.holdScheduledTasks(
        observerIndex,
        "BlockQueueManager.queueTimeout"
    );
    const restoreLeaderTimeouts =
        await h.rpcStub.suppressTimeoutCheck(leaderIndex);
    try {
        const { leader, observer, startHeight, forkId } =
            await h.transition.authorNextBlockOffWireWait({ observerIndex });
        const control = h.control(observer);
        const hashes: Hash[] = [];
        for (let offset = 1; offset <= QUEUED_BLOCK_COUNT; offset++) {
            const encoded = await factory.buildAndEncodeBlock(leader.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: startHeight + offset,
                    participant: leader.address
                }
            });
            hashes.push(
                Block.fromBlockConfirmation(
                    Codec.decode(encoded, Type.BlockConfirmation)
                ).hash
            );
            await control.transition
                .ingestBlockConfirmation(encoded, {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: leader.address
                })
                .request();
        }
        const readQueued = () =>
            Promise.all(
                hashes.map((hash) =>
                    control.query.isBlockQueued(hash).request()
                )
            );
        const readStopped = () =>
            h.execOnHost(
                observer,
                (sm, args) =>
                    sm.validationService.isDisputedLocally(args.forkId),
                { forkId: forkId as ForkId }
            );
        const queuedBefore = await readQueued();
        const isStoppedBefore = await readStopped();

        await h.event.waitForPeers("onDisputeCommitted", [observerIndex], 1, {
            mode: "atLeast"
        });
        return {
            queuedBefore,
            queuedAfter: await readQueued(),
            isStoppedBefore,
            isStoppedAfter: await readStopped(),
            isForkStillCurrent:
                (await control.query.getForkId().request()) === forkId
        };
    } finally {
        await restoreLeaderTimeouts();
        await queueTimeouts.release(false);
        await race.release({
            replayEvents: false,
            runHeldTasks: false,
            keepTasksHeld: true
        });
    }
}

/** What a block on the observer's current fork left once that fork was frozen as disputed. */
export type FrozenForkBlockObservation = {
    keepConnection: boolean;
    isQueued: boolean;
    isForkStopped: boolean;
};

/**
 * {@link QueueIntakeFixture} (two idle participants): the observer's own
 * dispute marker freezes its current fork; then a sender absent from its
 * membership view delivers an authentic future block of that fork. Returns
 * the sender's eligibility, how many syncs the intake asked of it, and the
 * block's outcome.
 */
export async function ingestAbsentSenderBlockOnFrozenFork(
    f: QueueIntakeFixture
): Promise<
    FrozenForkBlockObservation & { eligibility: string; syncCalls: number }
> {
    return await f.h.execOnHost(
        f.h.getPeer(0),
        async (sm, args, { ethers }) => {
            await sm.withMutex(
                () => sm.storage.disputes.storeDisputedFork(sm.forkId, true),
                { taskName: "test freeze" }
            );
            const spectate = sm.p2pManager.localRpc.spectateService;
            const sync = spectate.requestSync;
            let syncCalls = 0;
            spectate.requestSync = (...parameters) => {
                syncCalls++;
                return sync.apply(spectate, parameters);
            };
            try {
                const block = ethers.AbiCoder.defaultAbiCoder().decode(
                    [args.blockType],
                    args.encoded
                )[0];
                const keepConnection =
                    await sm.blockQueueManager.ingestBlockConfirmation(block, {
                        origin: args.origin,
                        senderAddress: args.sender
                    });
                return {
                    eligibility: String(
                        await sm.membershipService.resolveSourceEligibility(
                            args.sender
                        )
                    ),
                    syncCalls,
                    keepConnection,
                    isQueued: !!sm.storage.queues.getQueuedEntry(args.hash),
                    isForkStopped: sm.validationService.isDisputedLocally(
                        sm.forkId
                    )
                };
            } finally {
                spectate.requestSync = sync;
            }
        },
        {
            blockType: BlockConfirmationEthersType,
            encoded: f.encodedBlockConfirmation,
            hash: f.block.hash,
            origin: BlockOrigin.NETWORK as const,
            sender: f.strangers[0]
        }
    );
}

/**
 * {@link QueueIntakeFixture}: a participant's future block on the
 * observer's current, undisputed fork reaches its intake, which is held
 * after its sender admission; the observer's own dispute marker then freezes
 * the fork before the intake goes on to its queue write.
 */
export async function ingestAcrossFreezeAfterDisputeCheck(
    f: QueueIntakeFixture
): Promise<FrozenForkBlockObservation & { isFirstCheckDisputed: boolean }> {
    return await f.h.execOnHost(
        f.h.getPeer(0),
        async (sm, args, { ethers }) => {
            const membership = sm.membershipService;
            const resolveEligibility = membership.resolveSourceEligibility;
            let entered!: () => void;
            const isEntered = new Promise<void>((resolve) => {
                entered = resolve;
            });
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            membership.resolveSourceEligibility = async (...parameters) => {
                membership.resolveSourceEligibility = resolveEligibility;
                const answer = await resolveEligibility.apply(
                    membership,
                    parameters
                );
                entered();
                await gate;
                return answer;
            };
            try {
                const block = ethers.AbiCoder.defaultAbiCoder().decode(
                    [args.blockType],
                    args.encoded
                )[0];
                const intake = sm.blockQueueManager.ingestBlockConfirmation(
                    block,
                    { origin: args.origin, senderAddress: args.sender }
                );
                await isEntered;
                const isFirstCheckDisputed =
                    await sm.validationService.isDisputedFork(
                        sm.forkId,
                        sm.channelId
                    );
                await sm.withMutex(
                    () =>
                        sm.storage.disputes.storeDisputedFork(sm.forkId, true),
                    { taskName: "test freeze" }
                );
                release();
                return {
                    isFirstCheckDisputed,
                    keepConnection: await intake,
                    isQueued: !!sm.storage.queues.getQueuedEntry(args.hash),
                    isForkStopped: sm.validationService.isDisputedLocally(
                        sm.forkId
                    )
                };
            } finally {
                membership.resolveSourceEligibility = resolveEligibility;
                release();
            }
        },
        {
            blockType: BlockConfirmationEthersType,
            encoded: f.encodedBlockConfirmation,
            hash: f.block.hash,
            origin: BlockOrigin.NETWORK as const,
            sender: f.h.getPeer(1).address
        }
    );
}
