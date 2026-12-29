// @spec-test-coverage-ignore: queue staging at the milestone bound, across a dispute and for an absent sender, exercised by explicit BlockQueueManager declarations
import { Block } from "@/models";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import type { ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import { buildAndEncodeBlock } from "@test/factory";
import type { BlockBundle } from "@test/fixtures/customRpc/harnessControl/services/query/QueryRpcMethods";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { MAX_MILESTONE_BLOCKS } from "@test/fixtures/StandaloneProofStaging";
import {
    peerIndexOfAddress,
    readIsAtMilestoneBound,
    readRetainedBlock,
    readTipEntry,
    recordForceExitRequests,
    setMilestoneBound,
    signBlockHash,
    stageOfflineLatestAuthor,
    withConfirmationSignatures,
    withEquivocatedBlock
} from "@test/fixtures/StateProofModuleStaging";
import { waitFor } from "@test/utils/waitFor";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

const EXECUTION_TASK = "BlockQueueManager.executeQueuedEntry";
const TIMEOUT_TASK = "BlockQueueManager.queueTimeout";

async function readTip(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<BlockBundle> {
    const tip = await h
        .control(peer)
        .query.getLatestBlockBundle(forkId)
        .request();
    if (!tip) throw new Error(`Peer ${peer.index} holds no block of ${forkId}`);
    return tip;
}

/** The next writer authors one block, which `waitForPeers` store; returns it. */
async function authorNext(
    h: MathPeerTestHarness,
    forkId: ForkId,
    writerIndex: number,
    waitForPeers: number[]
): Promise<BlockBundle> {
    const writer = h.getPeer(writerIndex);
    await h.transition.submit(writer, (contract) => contract.add(1), {
        waitForTurn: true,
        waitForPeers,
        waitForFinalization: false
    });
    return readTip(h, writer, forkId);
}

async function waitForSigners(
    h: MathPeerTestHarness,
    peerIndex: number,
    blockHash: string,
    signerIndices: number[]
): Promise<void> {
    await waitFor(async () => {
        const { signers } = await readRetainedBlock(h, peerIndex, blockHash);
        return signerIndices.every((index) =>
            signers.includes(h.getPeer(index).address)
        );
    }, h.event.protocolEventTimeoutMs());
}

/**
 * `writerIndex` authors one block that never reaches `unawareIndex` over the
 * network. `storingIndices` store it and `signerIndices` hold each other's
 * signatures before the gossip to that peer opens again.
 */
async function authorNextUnseenBy(
    h: MathPeerTestHarness,
    forkId: ForkId,
    writerIndex: number,
    indices: {
        unawareIndex: number;
        signerIndices: number[];
        storingIndices: number[];
    }
): Promise<BlockBundle> {
    const { unawareIndex, signerIndices, storingIndices } = indices;
    const restoreGossip =
        await h.rpcStub.dropNetworkConfirmations(unawareIndex);
    const block = await authorNext(h, forkId, writerIndex, storingIndices);
    for (const index of signerIndices)
        await waitForSigners(h, index, block.hash, signerIndices);
    await restoreGossip();
    return block;
}

/** `senderIndex` relays `block` to the observer with the offline peer's late signature alone. */
async function sendLateSignature(
    h: MathPeerTestHarness,
    block: BlockBundle,
    indices: {
        signerIndex: number;
        senderIndex: number;
        observerIndex: number;
    }
): Promise<void> {
    const signature = await signBlockHash(h, indices.signerIndex, block.hash);
    await h
        .control(h.getPeer(indices.senderIndex))
        .byzantine.sendBlockConfirmation(
            withConfirmationSignatures(block.encodedBlockConfirmation, [
                signature
            ]),
            h.getPeer(indices.observerIndex).address
        )
        .request();
}

/** The peer's own dispute marker freezes its proof of the current fork. */
async function freezeCurrentFork(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<void> {
    await h.execOnHost(peer, (sm) =>
        sm.withMutex(
            () => sm.storage.disputes.storeDisputedFork(sm.forkId, true),
            { taskName: "test freeze" }
        )
    );
}

/** Drops the peer's own dispute marker, as an attempt without a reason does. */
async function endFreeze(h: MathPeerTestHarness, peer: Peer): Promise<void> {
    await h.execOnHost(peer, (sm) =>
        sm.disputeManager["releaseFreeze"](sm.forkId)
    );
}

/** Whether the peer's queue holds the block paused, and who sent it. */
async function readPausedEntry(
    h: MathPeerTestHarness,
    peer: Peer,
    blockHash: string
): Promise<{ isPaused: boolean; sources: string[] }> {
    return h.execOnHost(
        peer,
        (sm, args) => {
            const hash = args.blockHash as Hash;
            const entry = sm.storage.queues.getQueuedEntry(hash);
            return {
                isPaused:
                    sm.blockQueueManager["pausedEntries"]
                        .get(sm.forkId)
                        ?.has(hash) ?? false,
                sources: [...(entry?.sourcesToSignatures.keys() ?? [])].map(
                    String
                )
            };
        },
        { blockHash }
    );
}

/** Records, without changing it, each entry the peer's queue keeps at the milestone bound. */
async function recordKeptAtBound(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<(blockHash: string) => Promise<number>> {
    await h.execOnHost(peer, (sm) => {
        const queue = sm.blockQueueManager;
        const original = queue.keepAtBound.bind(queue);
        const kept: string[] = [];
        queue.keepAtBound = (entry) => {
            original(entry);
            kept.push(String(entry.block.hash));
        };
        Object.defineProperty(queue, "recordedKeptAtBound", {
            value: kept,
            configurable: true
        });
        return true;
    });
    return (blockHash) =>
        h.execOnHost(
            peer,
            (sm, args) =>
                (
                    sm.blockQueueManager as unknown as {
                        recordedKeptAtBound: string[];
                    }
                ).recordedKeptAtBound.filter((hash) => hash === args.blockHash)
                    .length,
            { blockHash }
        );
}

/**
 * Five participants, one of them offline: the tail above the final block
 * lacks its signature and fills the online peers' (lowered) last milestone.
 * The next writer alone keeps the chain's bound and authors `next`, which
 * the others do not take over the network.
 */
export async function stageQueueAtBound(h: MathPeerTestHarness) {
    const bound = 3;
    const { forkId, onlineIndices, offlineIndex } =
        await stageOfflineLatestAuthor(h, {
            peerCount: 5,
            beforeOffline: async (online) => {
                // record-only: the bound's force exit would freeze the fork
                await recordForceExitRequests(h, online);
                await setMilestoneBound(h, online, bound);
            }
        });
    // the final block is the last milestone's first
    await h.transition.advanceState({
        count: bound - 1,
        waitForPeers: onlineIndices,
        waitForFinalization: false
    });
    const writerIndex = (await h.query.getNextPeerToWrite()).index;
    const observerIndex = onlineIndices.find((index) => index !== writerIndex)!;
    const observer = h.getPeer(observerIndex);
    const tip = await readTip(h, observer, forkId);
    await waitForSigners(h, observerIndex, tip.hash, onlineIndices);
    if (!(await readIsAtMilestoneBound(h, observerIndex, forkId)))
        throw new Error("The observer is not at its milestone bound");
    const keptCount = await recordKeptAtBound(h, observer);
    await setMilestoneBound(h, [writerIndex], MAX_MILESTONE_BLOCKS);
    // only `postNext` posts the block
    await h.rpcStub.holdScheduledTasks(writerIndex, "maybePostBlockOnChain");
    const next = await authorNext(h, forkId, writerIndex, [writerIndex]);
    const control = h.control(observer);
    const read = async () => ({
        isQueued: await control.query.isBlockQueued(next.hash).request(),
        tipHash: (await readTip(h, observer, forkId)).hash,
        isAtBound: await readIsAtMilestoneBound(h, observerIndex, forkId)
    });
    /**
     * Runs `act`, then returns the first read with `next` in the queue after
     * the queue kept it at the bound: each queue run takes the block out
     * while it checks it.
     */
    const readKeptAfter = async (act: () => Promise<unknown>) => {
        const keptBefore = await keptCount(next.hash);
        await act();
        let state = await read();
        await waitFor(async () => {
            if ((await keptCount(next.hash)) === keptBefore) return false;
            state = await read();
            return state.isQueued;
        }, h.event.protocolEventTimeoutMs());
        return state;
    };
    return {
        observer,
        writer: h.getPeer(writerIndex),
        tip,
        next,
        /** `next` is posted on chain and the observer's queue keeps it at the bound. */
        postNext: () =>
            readKeptAfter(() =>
                h.transition.postBlockCalldataOnChainWait(
                    h.getPeer(writerIndex),
                    next.encodedSignedBlock
                )
            ),
        sendLateTipSignature: () =>
            sendLateSignature(h, tip, {
                signerIndex: offlineIndex,
                senderIndex: writerIndex,
                observerIndex
            }),
        read,
        readKeptAfter,
        /** A block of the writer that extends `next`, which the observer does not hold. */
        buildBlockAfterNext: async () => {
            const encodedConfirmation = await buildAndEncodeBlock(
                h.getPeer(writerIndex).signer,
                {
                    header: {
                        channelId: h.channelId,
                        forkId,
                        transactionCnt: next.height + 1
                    },
                    previousBlockHash: next.hash,
                    stateSnapshotHash: next.stateSnapshotHash
                }
            );
            return {
                encodedConfirmation,
                hash: Block.fromBlockConfirmation(
                    Codec.decode(encodedConfirmation, Type.BlockConfirmation)
                ).hash
            };
        }
    };
}

/**
 * Five participants, one of them offline; the observer stores `stored`,
 * which lacks the offline peer's signature, then its own dispute marker
 * freezes the fork. The other peers author on.
 */
export async function stageFrozenQueue(h: MathPeerTestHarness) {
    const { forkId, onlineIndices, offlineIndex } =
        await stageOfflineLatestAuthor(h, { peerCount: 5 });
    // the author of `stored` writes again only after every other peer
    const observerIndex = (await h.query.getNextPeerToWrite()).index;
    const observer = h.getPeer(observerIndex);
    const stored = await authorNext(h, forkId, observerIndex, onlineIndices);
    await waitForSigners(h, observerIndex, stored.hash, onlineIndices);
    const others = onlineIndices.filter((index) => index !== observerIndex);
    await freezeCurrentFork(h, observer);
    const control = h.control(observer);
    return {
        observer,
        stored,
        offlineAddress: h.getPeer(offlineIndex).address,
        authorNext: async () =>
            authorNext(
                h,
                forkId,
                (await h.query.getNextPeerToWrite()).index,
                others
            ),
        /** The next block reaches the observer from the chain alone; returns its posting time. */
        postNextUnseen: async () => {
            const writerIndex = (await h.query.getNextPeerToWrite()).index;
            const block = await authorNextUnseenBy(h, forkId, writerIndex, {
                unawareIndex: observerIndex,
                signerIndices: others,
                storingIndices: others
            });
            const { onChainTimestamp } =
                await h.transition.postBlockCalldataOnChainWait(
                    h.getPeer(writerIndex),
                    block.encodedSignedBlock
                );
            return { block, onChainTimestamp };
        },
        sendLateStoredSignature: () =>
            sendLateSignature(h, stored, {
                signerIndex: offlineIndex,
                senderIndex: others[0],
                observerIndex
            }),
        waitUntilPaused: (blockHash: string) =>
            waitFor(
                async () =>
                    (await readPausedEntry(h, observer, blockHash)).isPaused,
                h.event.protocolEventTimeoutMs()
            ),
        waitUntilStored: (blockHash: string) =>
            waitFor(
                async () =>
                    (await readRetainedBlock(h, observerIndex, blockHash))
                        .isRetained,
                h.event.protocolEventTimeoutMs()
            ),
        readStored: (blockHash: string) =>
            readRetainedBlock(h, observerIndex, blockHash),
        readQueued: (blockHash: string) =>
            control.query.getQueuedRetention(blockHash as Hash).request(),
        endFreeze: () => endFreeze(h, observer)
    };
}

/**
 * Two blocks reach the frozen observer over the network; the freeze ends.
 * The queue timeout the resume armed for the later block, the order of the
 * executions, and both blocks' storage. A gossiped copy arms the remaining
 * time, before the resume or after it; the resume arms its timeouts and
 * schedules the first execution in one step, so its timeout is the last one
 * ahead of that execution.
 */
export async function runQueueAfterFreeze(h: MathPeerTestHarness) {
    const staged = await stageFrozenQueue(h);
    const blocks = [await staged.authorNext(), await staged.authorNext()];
    for (const { hash } of blocks) await staged.waitUntilPaused(hash);
    const storedWhileFrozen = [];
    for (const { hash } of blocks)
        storedWhileFrozen.push((await staged.readStored(hash)).isRetained);
    const recorder = await h.rpcStub.recordScheduledTasks(
        staged.observer.index
    );
    try {
        await staged.endFreeze();
        for (const { hash } of blocks) await staged.waitUntilStored(hash);
        const tasks = await recorder.tasks();
        const suffixes = blocks.map(({ height }) => ` - block ${height}`);
        const blockIndexOf = (taskName: string) =>
            suffixes.findIndex((suffix) => taskName.endsWith(suffix));
        const firstExecution = tasks.findIndex(({ taskName }) =>
            taskName.startsWith(EXECUTION_TASK)
        );
        return {
            storedWhileFrozen,
            executionOrder: tasks
                .filter(({ taskName }) => taskName.startsWith(EXECUTION_TASK))
                .map(({ taskName }) => blockIndexOf(taskName)),
            laterBlockDelayMs: tasks
                .slice(0, firstExecution)
                .filter(
                    ({ taskName }) =>
                        taskName.startsWith(TIMEOUT_TASK) &&
                        blockIndexOf(taskName) === 1
                )
                .pop()?.delayMs,
            agreementTimeMs: await h.execOnHost(
                staged.observer,
                (sm) => sm.timeConfig.agreementTime * 1000
            )
        };
    } finally {
        await recorder.restore();
    }
}

/**
 * Four blocks of three participants; peer 0's dispute parks inside its
 * construction, and peer 1's next block reaches it meanwhile. The block at
 * peer 0 while the dispute is in work and once it was sent (recorded only).
 */
export async function deliverBlockDuringOwnDispute(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 4);
    const disputer = h.getPeer(0);
    const forkId = h.activeForkId!;
    // a self-removal is the dispute's own reason: one without is never sent
    await h.control(disputer).dispute.setForceExit(true).request();
    const rebuild = await h.rpcStub.holdAuditingDataRebuild(disputer.index);
    const recorder = await h.rpcStub.recordDisputeSubmissions(disputer.index);
    const inFlight = h.execOnHost(
        disputer,
        async (sm, args) => {
            await sm.disputeManager.dispute(args.forkId);
            return sm.storage.disputes.didIDispute(args.forkId);
        },
        { forkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
    try {
        await rebuild.waitUntilHeld();
        const block = await authorNext(h, forkId, 1, [1, 2]);
        await waitForSigners(h, 1, block.hash, [1, 2]);
        const read = async () => ({
            ...(await readPausedEntry(h, disputer, block.hash)),
            isStored: (await readRetainedBlock(h, disputer.index, block.hash))
                .isRetained,
            isSignedByDisputer: (
                await readRetainedBlock(h, 1, block.hash)
            ).signers.includes(disputer.address)
        });
        await waitFor(
            async () =>
                (await readPausedEntry(h, disputer, block.hash)).isPaused,
            h.event.protocolEventTimeoutMs()
        );
        const whileInWork = await read();
        await rebuild.release();
        const isDisputeSent = await inFlight;
        return {
            whileInWork,
            isDisputeSent,
            afterSent: await read(),
            authorAddress: h.getPeer(1).address
        };
    } finally {
        await rebuild.release();
        await recorder.restore();
    }
}

/**
 * A synced spectator, absent from the observer's membership view, sends
 * the observer a block it does not hold. The observer's sync of the sender
 * is held when the answer arrived; meanwhile the sender's join lands and the
 * observer sees it. Then the sync goes on.
 * - `equivocated`: another block at the tip's height by the tip's author.
 *   The sync cannot store it: it is still to be processed.
 * - `missedWhileFrozen`: the next block, which the observer missed; the
 *   observer's own dispute marker freezes the fork, so the sync takes
 *   nothing.
 */
export async function admitJoinedSender(
    h: MathPeerTestHarness,
    sent: "equivocated" | "missedWhileFrozen"
) {
    const prepared = await h.scenario.syncSpectatorAndPrepareJoin(1);
    const { joiner } = prepared;
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const forkId = h.activeForkId!;
    const tip = await readTip(h, h.getPeer(0), forkId);
    const authorIndex = peerIndexOfAddress(h, tip.author);
    const writerIndex = (await h.query.getNextPeerToWrite()).index;
    const observerIndex = [0, 1, 2].find(
        (index) => index !== authorIndex && index !== writerIndex
    )!;
    const observer = h.getPeer(observerIndex);
    const control = h.control(observer);
    // record-only: a proven double signature requests a dispute
    const disputes = await h.rpcStub.recordDisputeSubmissions(observerIndex);
    let encoded: string;
    let blockHash: string;
    if (sent === "equivocated") {
        const confirmation = await withEquivocatedBlock(
            await readTipEntry(h, observerIndex),
            h.getPeer(authorIndex).signer
        );
        encoded = String(Codec.encode(confirmation, Type.BlockConfirmation));
        blockHash = String(Block.fromBlockConfirmation(confirmation).hash);
    } else {
        const others = [0, 1, 2].filter((index) => index !== observerIndex);
        // the author posts the block on chain when the observer's signature
        // stays out: the observer must not take it from there
        await h.byzantine.stubCalldataHandler(observerIndex);
        const missed = await authorNextUnseenBy(h, forkId, writerIndex, {
            unawareIndex: observerIndex,
            signerIndices: others,
            storingIndices: [...others, joiner.index]
        });
        await freezeCurrentFork(h, observer);
        encoded = missed.encodedBlockConfirmation;
        blockHash = missed.hash;
    }
    const readEligibility = () =>
        control.query.getSourceEligibility(joiner.address).request();
    const eligibilityBefore = await readEligibility();
    await control.stub.observeAdmission({ source: joiner.address }).request();
    const sync = await h.rpcStub.holdSpectateSyncApplication(
        observerIndex,
        joiner.index
    );
    try {
        await h
            .control(joiner)
            .byzantine.sendBlockConfirmation(encoded, observer.address)
            .request();
        await waitFor(
            async () => (await sync.entered()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        await joiner.p2pInstance.p2pSigner.joinChannel(
            prepared.confirmation,
            prepared.expectedSnapshotHash,
            prepared.expectedForkId
        );
        await waitFor(
            async () =>
                (await readEligibility()) === SourceEligibility.ELIGIBLE,
            h.event.protocolEventTimeoutMs()
        );
        const isQueuedBeforeProof = await control.query
            .isBlockQueued(blockHash as Hash)
            .request();
        await sync.release();
        await waitFor(
            async () =>
                (await control.stub.getAdmissionObservation().request())
                    .completedIntakes === 1,
            h.event.protocolEventTimeoutMs()
        );
        const { provenSources, syncRequests } = await control.stub
            .getAdmissionObservation()
            .request();
        return {
            observer,
            joiner,
            authorAddress: tip.author,
            blockHash,
            eligibilityBefore,
            isQueuedBeforeProof,
            provenSources,
            syncRequests,
            paused: await readPausedEntry(h, observer, blockHash),
            isStored: (await readRetainedBlock(h, observerIndex, blockHash))
                .isRetained,
            /** Resolves with the type of the fraud proof the observer stores against the author. */
            waitForAuthorFraudProof: async () => {
                const read = () =>
                    control.query.getFraudProofType(tip.author).request();
                await waitFor(
                    async () => (await read()) !== null,
                    h.event.protocolEventTimeoutMs()
                );
                return read();
            },
            restore: async () => {
                await disputes.restore();
                await h.byzantine.restoreCalldataHandler(observerIndex);
            }
        };
    } finally {
        await sync.release();
        await control.stub.restoreAdmissionObservation().request();
    }
}
