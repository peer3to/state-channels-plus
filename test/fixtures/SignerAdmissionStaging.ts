// @spec-test-coverage-ignore: signer-admission staging shared by mapped ingest, merge and e2e tests
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { BlockHeight, Bytes, ForkId } from "@/types/types";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import {
    decodeConfirmation,
    localFinalizedView,
    stageJoinThenLeave
} from "@test/fixtures/ProofOwnerStaging";
import { waitFor } from "@test/utils/waitFor";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { ethers } from "ethers";

/** A join-then-leave channel (`stageJoinThenLeave`) as peer 0 now sees it. */
export type JoinExitStaging = {
    forkId: ForkId;
    joinHeight: number;
    leaveHeight: number;
    joinerIndex: number;
    latestHeight: number;
};

/**
 * Peer `signerIndex` signs the block at `height` as peer `peerIndex` stores
 * it. Returns that stored confirmation, the block hash and the signature.
 */
export async function signStoredBlockAs(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: BlockHeight,
    signerIndex: number
): Promise<{
    confirmation: BlockConfirmationStruct;
    blockHash: string;
    signature: string;
}> {
    const block = await h
        .control(h.getPeer(peerIndex))
        .query.getBlockByHeight(h.activeForkId!, height)
        .request();
    expect(block, `a stored block at height ${height}`).to.not.equal(null);
    return {
        confirmation: decodeConfirmation(block!.encodedBlockConfirmation),
        blockHash: block!.hash,
        signature: await h
            .getPeer(signerIndex)
            .signer.signMessage(ethers.getBytes(block!.hash))
    };
}

/**
 * `stageJoinThenLeave` (with its `exitPost` option), then peer 0 has not
 * advanced over its blocks yet: it holds no final point above the genesis.
 * Its one hop from the genesis spans the join and the exit, and the joiner
 * is in neither the genesis nor the post-exit snapshot. With
 * `otherNextWriter`, one more fully signed block follows first when peer 0
 * writes next, so peer 1 writes the next block.
 */
export async function stageJoinAndExitInOneHop(
    h: MathPeerTestHarness,
    options: {
        exitPost?: "landed" | "suppressed";
        otherNextWriter?: boolean;
    } = {}
): Promise<JoinExitStaging> {
    const staging = await stageJoinThenLeave(h, options);
    if (options.otherNextWriter) {
        const query = h.control(h.getPeer(0)).query;
        if ((await query.getNextToWrite().request()) === h.getPeer(0).address) {
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1],
                waitForFinalization: true
            });
            staging.latestHeight++;
        }
        expect(
            await query.getNextToWrite().request(),
            "premise: peer 1 writes next"
        ).to.equal(h.getPeer(1).address);
    }
    await h
        .control(h.getPeer(0))
        .stub.rebuildStoredProof(staging.forkId, { finalizeThrough: -1 })
        .request();
    expect(
        await localFinalizedView(h, 0),
        "peer 0 proves no final point above the genesis"
    ).to.equal(null);
    return staging;
}

/**
 * `stageJoinAndExitInOneHop`, then peer 0 loses the newest inbound block of
 * the run its one hop consumes up to the block at `leaveHeight + 1`, and
 * holds its inbound storage writes so event recovery cannot restore it: a
 * signer admission over that hop stays unresolved until `arrive` delivers
 * the block through the inbound-message handler.
 */
export async function stageHopRunLost(
    h: MathPeerTestHarness,
    options: { otherNextWriter?: boolean } = {}
): Promise<
    JoinExitStaging & {
        lostInboundBlockHash: string;
        arrive: () => Promise<void>;
    }
> {
    const staging = await stageJoinAndExitInOneHop(h, options);
    const peer = h.getPeer(0);
    const lostInboundBlockHash = await hopRunHeadHash(h, staging);
    const storageHold = await h.rpcStub.holdInboundMessageStorage(peer.index);
    const lost = await h.rpcStub.forgetInboundMessageBlock(
        peer.index,
        lostInboundBlockHash
    );
    return {
        ...staging,
        lostInboundBlockHash,
        arrive: async () => {
            await storageHold.release({ replay: false });
            await lost.arrive();
        }
    };
}

/**
 * `stageJoinAndExitInOneHop`, then peer 0 loses the newest inbound block of
 * the run its one hop consumes up to the block at `leaveHeight + 1`. The
 * chain still holds its log: only event recovery from the chain restores it.
 */
export async function stageHopRunRecoverable(
    h: MathPeerTestHarness,
    options: { otherNextWriter?: boolean } = {}
): Promise<JoinExitStaging & { lostInboundBlockHash: string }> {
    const staging = await stageJoinAndExitInOneHop(h, options);
    const lostInboundBlockHash = await hopRunHeadHash(h, staging);
    await h.rpcStub.forgetInboundMessageBlock(0, lostInboundBlockHash);
    return { ...staging, lostInboundBlockHash };
}

/** The newest inbound block of the run peer 0's one hop consumes up to the block at `leaveHeight + 1`. */
async function hopRunHeadHash(
    h: MathPeerTestHarness,
    staging: JoinExitStaging
): Promise<string> {
    return h.execOnHost(
        h.getPeer(0),
        (sm, args) =>
            String(
                sm.stateProofModule.previous({
                    forkId: args.forkId,
                    height: args.height
                }).snapshot!.snapshotData.latestInboundMessageBlockHash
            ),
        { forkId: staging.forkId, height: staging.leaveHeight + 1 }
    );
}

/** Waits until peer `peerIndex` processed `count` confirmations of `blockHash`. */
export async function waitForConfirmationsProcessed(
    h: MathPeerTestHarness,
    peerIndex: number,
    blockHash: string,
    count: number
): Promise<void> {
    const timeoutMs = h.event.protocolEventTimeoutMs();
    await h.eventCountsBarrier.waitFor(
        () =>
            (h
                .getPeer(peerIndex)
                .eventSpies.onBlockConfirmationProcessed?.getCalls()
                .filter((call) => call.args[0] === blockHash).length ?? 0) >=
            count,
        {
            timeoutMs,
            timeoutMessage: `Peer ${peerIndex} did not process ${count} confirmations of ${blockHash} within ${timeoutMs}ms`
        }
    );
}

/**
 * `stageJoinThenLeave`, then the leaver's departure hop is not final at peer
 * 0, which has not advanced over the blocks above the join block `j` yet.
 * Its final point is the join block, where the leaver is a participant.
 */
export async function stageDepartureHopNotFinal(
    h: MathPeerTestHarness
): Promise<JoinExitStaging> {
    const staging = await stageJoinThenLeave(h);
    const { forkId, joinHeight } = staging;
    // the next block is not peer 0's own
    if ((await h.query.getNextPeerToWrite()).index === 0) {
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1],
            waitForFinalization: true
        });
        staging.latestHeight += 1;
    }
    await h
        .control(h.getPeer(0))
        .stub.rebuildStoredProof(forkId, { finalizeThrough: joinHeight })
        .request();
    expect(
        (await localFinalizedView(h, 0))?.height,
        "peer 0's final point is the join block"
    ).to.equal(joinHeight);
    return staging;
}

/**
 * Three peers, every timeout check suppressed. `laggingIndex` holds its
 * InboundMessagesProcessed events (event recovery cannot heal them), then a
 * top-up of peer 0 lands that only the other peers observe. Peer `laggingIndex`
 * is not the next writer, so the next block can carry the top-up.
 */
export async function stageUnobservedInboundTopUp(
    h: MathPeerTestHarness,
    laggingIndex: number
) {
    await h.lifecycle.start(3, 0);
    const allPeers = h.peers.map((peer) => peer.index);
    await suppressTimeoutChecks(h, allPeers);
    return holdUnobservedInboundTopUp(h, {
        laggingIndex,
        participantIndices: allPeers,
        topUpIndex: 0
    });
}

/**
 * Among the channel's `participantIndices`, `laggingIndex` holds its
 * InboundMessagesProcessed events (event recovery cannot heal them), then a
 * top-up of peer `topUpIndex` lands that only the other participants
 * observe. Peer `laggingIndex` is not the next writer, so the next block can
 * carry the top-up.
 */
export async function holdUnobservedInboundTopUp(
    h: MathPeerTestHarness,
    options: {
        laggingIndex: number;
        participantIndices: number[];
        topUpIndex: number;
    }
) {
    const { laggingIndex, participantIndices, topUpIndex } = options;
    const observers = participantIndices.filter(
        (index) => index !== laggingIndex
    );
    const held = await h.rpcStub.holdInboundMessageEvents(laggingIndex);
    for (
        let block = 0;
        block < 3 &&
        (await h.query.getNextPeerToWrite()).index === laggingIndex;
        block++
    )
        await h.transition.advanceState({
            count: 1,
            waitForPeers: participantIndices,
            waitForFinalization: false
        });
    expect(
        (await h.query.getNextPeerToWrite()).index,
        "the next writer observes the top-up"
    ).to.not.equal(laggingIndex);
    await h.join.forceInboundJoinWait({
        participant: h.getPeer(topUpIndex).address,
        observePeerIndices: observers
    });
    const topUpHash = (await h
        .control(h.getPeer(observers[0]))
        .query.getLatestInboundMessageHash()
        .request()) as string;
    return { held, topUpHash };
}

/**
 * `getSignerAdmission` at peer `peerIndex` for its stored block at `height`
 * over `signatures`, with the snapshot `previousSnapshotHash` as the
 * previous one: each kind's signatures, sorted.
 */
export async function signerAdmissionView(
    h: MathPeerTestHarness,
    peerIndex: number,
    options: {
        height: BlockHeight;
        previousSnapshotHash: string;
        signatures: string[];
    }
): Promise<{
    foreign: string[];
    viewDependent: string[];
    unresolved: string[];
} | null> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const block = sm.stateProofModule.executedBlock(
                sm.forkId,
                args.height
            );
            const previous = sm.storage.stateSnapshots.getStateSnapshotByHash(
                args.previousSnapshotHash
            );
            if (!block || !previous) return null;
            const admission =
                await sm.signerAdmissionService.getSignerAdmission(
                    block,
                    new Set(args.signatures),
                    previous,
                    sm.storage.stateSnapshots.getStateSnapshotByHash(
                        block.stateSnapshotHash
                    )
                );
            const sorted = (signatures: Set<unknown>) =>
                [...signatures].map(String).sort();
            return {
                foreign: sorted(admission.foreign),
                viewDependent: sorted(admission.viewDependent),
                unresolved: sorted(admission.unresolved)
            };
        },
        options
    );
}

/**
 * `stageHopRunLost` with peer 1 as the next writer; it authors its block
 * off-wire and peer 0 ingests it from the network with the joiner's
 * signature added. That signature needs the inbound run peer 0 lost, so the
 * block waits for it.
 */
export async function ingestFreshBlockAwaitingLostRun(h: MathPeerTestHarness) {
    const { forkId, joinerIndex, arrive } = await stageHopRunLost(h, {
        otherNextWriter: true
    });
    const { leader, observer, authored, startHeight } =
        await h.transition.authorNextBlockOffWireWait({
            observerIndex: 0
        });
    const confirmation = decodeConfirmation(authored.encodedBlockConfirmation);
    const joinerSignature = await h
        .getPeer(joinerIndex)
        .signer.signMessage(ethers.getBytes(authored.hash));
    h.event.resetEventSpies(observer.index);

    await h.transition.ingestBlockConfirmationWait({
        peerIndex: observer.index,
        blockConfirmation: {
            signedBlock: confirmation.signedBlock,
            signatures: [...confirmation.signatures, joinerSignature as Bytes]
        },
        ingestOptions: {
            origin: BlockOrigin.NETWORK,
            senderAddress: leader.address
        },
        keepConnection: true
    });
    return {
        forkId,
        observer,
        blockHash: authored.hash,
        startHeight,
        joinerSignature,
        arrive
    };
}

/**
 * Waits until peer `peerIndex` neither holds the block `blockHash` for an
 * inbound run nor queues it.
 */
export async function waitUntilBlockLeftQueue(
    h: MathPeerTestHarness,
    peerIndex: number,
    blockHash: string
): Promise<void> {
    const query = h.control(h.getPeer(peerIndex)).query;
    await waitFor(
        async () =>
            !(await query.getBlocksAwaitingInboundRun().request()).includes(
                blockHash
            ) && !(await query.isBlockQueued(blockHash).request()),
        h.event.protocolEventTimeoutMs()
    );
}
