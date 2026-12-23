// @spec-test-coverage-ignore: staging of a chain ahead of or unknown to a node, exercised by explicit ChainAheadInvariants declarations
import { StateSnapshot } from "@/models";
import type { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import type { Address, Bytes, ForkId } from "@/types/types";
import { Type } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import { stageSyncedSpectator } from "@test/fixtures/AnchorAdoptionStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    chainSnapshot,
    encodePayload,
    latestHeight,
    servedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { postSnapshotFrom } from "@test/fixtures/ProofOwnerStaging";
import {
    mergeSignaturesInto,
    readTipEntry,
    signBlockHash
} from "@test/fixtures/StateProofModuleStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** What a node did with chain data it cannot follow. */
export type HandledOutcome = {
    /** the error message it threw, or null */
    thrown: string | null;
    status: Status;
    forkId: string;
    nextHeight: number;
    /** the abort flag, set in the same step as the abort itself */
    isAborted: boolean;
};

/** A sync's outcome at its requester. */
export type SyncOutcome = HandledOutcome & {
    verdict: SyncVerdict | null;
    rejections: string[];
    isResponderBlacklisted: boolean;
};

/**
 * The fatal failure `outcome` threw also reached the runtime's fatal
 * handler: that report is awaited here and expected.
 */
export async function expectFatal(
    outcome: HandledOutcome,
    message: string
): Promise<void> {
    expect(outcome.thrown).to.include(message);
    await TestSession.settleDetached({ expectedErrorIncludes: message });
}

/** The peer syncs its fork from `responder` with no target height. */
export async function syncOpenEnded(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer
): Promise<SyncOutcome> {
    const { stub, query } = h.control(requester);
    await stub.recordSyncRejections().request();
    const outcome = await h.execOnHost(
        requester,
        async (sm, args) => {
            const forkId = sm.forkId;
            const settled = await sm.p2pManager.localRpc.spectateService
                .requestSync(args.responder, sm.channelId)
                .then(
                    ({ verdict }) => ({ verdict, thrown: null }),
                    (error: unknown) => ({
                        verdict: null,
                        thrown:
                            error instanceof Error
                                ? error.message
                                : String(error)
                    })
                );
            return {
                ...settled,
                status: sm.status,
                forkId: String(sm.forkId),
                nextHeight: sm.stateProof.getNextBlockHeight(forkId),
                isAborted: sm.abortFlush !== undefined
            };
        },
        { responder: responder.address as Address }
    );
    return {
        ...outcome,
        rejections: await stub.restoreRecordedSyncRejections().request(),
        isResponderBlacklisted: await query
            .isBlacklisted(responder.address)
            .request()
    };
}

/**
 * Three participants with one final block and a synced spectator that
 * submitted its join with an unknown outcome: it is a pending participant and
 * the chain holds no pending join. Returns it.
 */
export async function stagePendingWithUnlandedJoin(
    h: MathPeerTestHarness
): Promise<Peer> {
    const prepared = await h.scenario.syncSpectatorAndPrepareJoin(1);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    await h.rpcStub.failMembershipSubmissionUncertain(
        prepared.joiner.index,
        "joinChannel"
    );
    // the submission's outcome is unknown: the join stays pending
    expect(
        await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
            prepared.confirmation,
            prepared.expectedSnapshotHash,
            prepared.expectedForkId
        )
    ).to.equal(false);
    return h.getPeer(prepared.joiner.index);
}

/** The role of the requester whose state and served proof are below the anchor. */
export type CommittedRole = "participant" | "pending participant";

/**
 * Peer `responder` serves its proof of the requester's tip; one more final
 * block follows, which the requester misses, and its snapshot is posted. The
 * requester handles neither that block nor the snapshot's event, so its
 * state and the served proof are both below the chain's anchor.
 *
 * A participant's signature is needed for that block's finality: it is made
 * with its key outside its runtime, as after a loss of its own state. The
 * pending participant submitted its join, which is not on chain.
 */
export async function stageRequesterBelowAnchor(
    h: MathPeerTestHarness,
    role: CommittedRole
) {
    let requesterIndex: number;
    if (role === "participant") {
        await h.lifecycle.start(3, 2);
        await suppressTimeoutChecks(h, [0, 1, 2]);
        const writer = (await h.query.getNextPeerToWrite()).index;
        requesterIndex = [0, 1, 2].find((index) => index !== writer)!;
    } else {
        requesterIndex = (await stagePendingWithUnlandedJoin(h)).index;
    }
    const forkId = h.activeForkId!;
    const requester = h.getPeer(requesterIndex);
    const online = [0, 1, 2].filter((index) => index !== requesterIndex);
    const responder = h.getPeer(online[0]);
    const head = await latestHeight(h, requester, forkId);
    await h.rpcStub.dropNetworkConfirmations(requesterIndex);
    await h.rpcStub.holdContractLogs(requesterIndex);
    await h.rpcStub.stubSpectateStaleProof([responder.index], head);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: online,
        waitForFinalization: role === "pending participant"
    });
    if (role === "participant") {
        const hash = String(
            await h
                .control(responder)
                .query.getLatestBlockHash(forkId)
                .request()
        );
        await mergeSignaturesInto(h, responder.index, hash, [
            await signBlockHash(h, requesterIndex, hash)
        ]);
    }
    expect(await postSnapshotFrom(h, responder.index)).to.equal("posted");
    expect((await chainSnapshot(h)).blockHeight).to.equal(head + 1);
    return { forkId, requester, responder, head };
}

/** A fork nobody holds and the chain does not know. */
const UNKNOWN_FORK_ID = ethers.id("fork nobody holds") as ForkId;

/** The peer's tip snapshot on a fork nobody holds, with the same participants. */
export async function unknownForkSnapshot(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<string> {
    const tip = await readTipEntry(h, peerIndex);
    return String(
        StateSnapshot.from({
            ...StateSnapshot.decode(tip.encodedSnapshot as Bytes).toStruct(),
            forkId: UNKNOWN_FORK_ID
        }).encode()
    );
}

/** The snapshot that closes the channel above the peer's tip: no participant left. */
export async function closingSnapshot(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<string> {
    const tip = await readTipEntry(h, peerIndex);
    const struct = StateSnapshot.decode(
        tip.encodedSnapshot as Bytes
    ).toStruct();
    return String(
        StateSnapshot.from({
            ...struct,
            blockHeight: BigInt(struct.blockHeight) + 1n,
            snapshotData: { ...struct.snapshotData, participants: [] }
        }).encode()
    );
}

/** The peer handles a snapshot event that carries `encodedSnapshot`. */
export async function deliverSnapshotEvent(
    h: MathPeerTestHarness,
    peerIndex: number,
    encodedSnapshot: string
): Promise<HandledOutcome> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args, { Codec }) => {
            const forkId = sm.forkId;
            const thrown = await sm.eventHandler
                .onStateSnapshotUpdated(
                    sm.channelId,
                    Codec.decode(args.encodedSnapshot as Bytes, args.type)
                )
                .then(
                    () => null,
                    (error: unknown) =>
                        error instanceof Error ? error.message : String(error)
                );
            return {
                thrown,
                status: sm.status,
                forkId: String(sm.forkId),
                nextHeight: sm.stateProof.getNextBlockHeight(forkId),
                isAborted: sm.abortFlush !== undefined
            };
        },
        { encodedSnapshot, type: Type.StateSnapshot as const }
    );
}

/**
 * {@link deliverSnapshotEvent} to a synced spectator, whose runtime stays
 * readable after an abort. `craft` builds the event's snapshot.
 */
export async function deliverSnapshotEventToSpectator(
    h: MathPeerTestHarness,
    craft: typeof unknownForkSnapshot
): Promise<HandledOutcome> {
    const { spectatorIndex } = await stageSyncedSpectator(h, {
        isCutOff: false
    });
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(spectatorIndex);
    try {
        return await deliverSnapshotEvent(
            h,
            spectatorIndex,
            await craft(h, spectatorIndex)
        );
    } finally {
        await releaseDisposal();
    }
}

/** What a node did with a snapshot of the fork it left, and the successor it is on. */
export type LeftForkOutcome = HandledOutcome & { successorForkId: string };

/**
 * A disputed four-peer fork whose posted anchor peer 2 has not handled yet.
 * Peer 2 reduces the fork and installs the successor, held before its own
 * chain submission: the chain still holds the anchor on the disputed fork.
 * The anchor's delayed event then reaches peer 2.
 */
export async function deliverAnchorOfReducedFork(
    h: MathPeerTestHarness
): Promise<LeftForkOutcome> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
        // peer 2 is behind the anchor: it need not dispute the invalid block
        disputingPeerIndices: [0, 3],
        beforeDispute: async () => {
            await h
                .control(h.getPeer(2))
                .stub.stubHoldSnapshotUpdatedEvents()
                .request();
            expect(await postSnapshotFrom(h, 0)).to.equal("posted");
        }
    });
    const target = h.getPeer(2);
    const { stub, query } = h.control(target);
    const submission = await h.rpcStub.holdReductionAttempt(
        target.index,
        "submit"
    );
    try {
        await stub.startTryReduce(sourceForkId).request();
        await waitFor(
            async () => (await submission.entered()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        const successorForkId = await query.getForkId().request();
        const anchor = await chainSnapshot(h);
        // premise - the chain holds the anchor on the fork peer 2 left
        expect(successorForkId).to.not.equal(sourceForkId);
        expect(anchor.forkID).to.equal(sourceForkId);
        expect(anchor.isGenesis).to.equal(false);
        await stub.restoreSnapshotUpdatedEvents(false).request();
        return {
            ...(await deliverSnapshotEvent(
                h,
                target.index,
                String(anchor.encode())
            )),
            successorForkId
        };
    } finally {
        await submission.release();
    }
}

/**
 * The peer leaves its undisputed fork through its real reduction completion,
 * for a successor genesis the chain knows nothing of: a transition the chain
 * contradicts. Peer 0 then posts its final snapshot on the fork the peer
 * left, and that snapshot's event reaches the peer.
 */
export async function deliverUpdateOfSupersededFork(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<LeftForkOutcome> {
    const leftForkId = h.activeForkId!;
    await h.rpcStub.holdContractLogs(peerIndex);
    const successorForkId = await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args, { Codec, ethers }) => {
            const tip = sm.stateProof.getFinalPoint(sm.forkId)!;
            const snapshotData = {
                ...tip.snapshot.toStruct().snapshotData,
                originForkId: sm.forkId
            };
            const forkId = ethers.keccak256(
                Codec.encode(snapshotData, args.type)
            ) as ForkId;
            await sm.reductionManager.completeWithGenesis(sm.forkId, forkId, {
                genesisSnapshot: {
                    ...tip.snapshot.toStruct(),
                    forkId,
                    blockHeight: 0,
                    snapshotData
                },
                encodedState: tip.state
            });
            return String(sm.forkId);
        },
        { type: Type.SnapshotData as const }
    );
    expect(successorForkId).to.not.equal(leftForkId);
    expect(await postSnapshotFrom(h, 0)).to.equal("posted");
    const update = await chainSnapshot(h);
    // premise - the chain moved on the fork the peer left, with no dispute
    expect(update.forkID).to.equal(leftForkId);
    expect(update.isGenesis).to.equal(false);
    expect(await h.query.killPeriod(leftForkId)).to.include({
        windowExists: false
    });
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(peerIndex);
    try {
        return {
            ...(await deliverSnapshotEvent(
                h,
                peerIndex,
                String(update.encode())
            )),
            successorForkId
        };
    } finally {
        await releaseDisposal();
    }
}

/**
 * Three participants at the same final tip. Participants 0 and 2 handle no
 * chain event, so participant 0 stays connected; it answers sync requests
 * with its proof of that tip. All three keys sign another block at that height
 * whose snapshot lists nobody, participant 2's outside its runtime, and its
 * post closes the channel: the chain deletes its snapshot, and participant 2
 * holds neither that block nor the closing snapshot. `deliverClose` lets
 * participant 2 handle the held chain events and returns each failed handler's
 * error.
 */
export async function closeChannelBehindParticipant(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    participant: Peer;
    responder: Peer;
    deliverClose: () => Promise<string[]>;
}> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const forkId = h.activeForkId!;
    const [responder, , participant] = h.peers;
    await h
        .control(responder)
        .stub.stubSpectatePayload(
            encodePayload(await servedPayload(h, responder, forkId))
        )
        .request();
    await h.rpcStub.holdContractLogs(responder.index);
    const deliverClose = await h.rpcStub.holdContractLogs(participant.index);
    const closing = await h.tamper.buildForgedSnapshot(
        responder.index,
        ({ originalSnapshotData }) => ({
            snapshotData: { ...originalSnapshotData, participants: [] }
        })
    );
    await h.byzantine.postForgedSnapshot(closing, responder.index);
    expect((await h.channelManager.isChannelOpen(h.channelId))[0]).to.equal(
        false
    );
    return { forkId, participant, responder, deliverClose };
}

/** The peer handles the channel's opening event (again), at the genesis it holds. */
export async function deliverOpeningEvent(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<HandledOutcome> {
    return h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const forkId = sm.forkId;
        const genesis = sm.stateProof.getGenesis(forkId);
        if (!genesis) throw new Error("No genesis of the opened fork");
        const thrown = await sm.eventHandler
            .onChannelOpened(
                sm.channelId,
                genesis.toStruct(),
                sm.stateProof.getTip(forkId)!.state
            )
            .then(
                () => null,
                (error: unknown) =>
                    error instanceof Error ? error.message : String(error)
            );
        return {
            thrown,
            status: sm.status,
            forkId: String(sm.forkId),
            nextHeight: sm.stateProof.getNextBlockHeight(forkId),
            isAborted: sm.abortFlush !== undefined
        };
    });
}

/**
 * Two initial participants; participant 1 handles no chain event. Block 1
 * gets participant 1's signature from its key, not from its runtime, and
 * its snapshot is posted. Participant 1 then handles that snapshot's event
 * before the opening event. Returns the errors of its later events.
 */
export async function handleSnapshotBeforeOpening(h: MathPeerTestHarness) {
    await h.setup(2, { autoConnect: false });
    const releaseLogs = await h.rpcStub.holdContractLogs(1);
    const forkId = await h.lifecycle.openChannelForParticipants([0, 1], {
        observePeerIndices: [0]
    });
    await h.rpcStub.suppressTimeoutCheck(0);
    await h.network.joinSelectedKey([0, 1], String(h.channelId));
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0],
        waitForFinalization: false
    });
    const hash = String(
        await h.control(h.getPeer(0)).query.getLatestBlockHash(forkId).request()
    );
    await mergeSignaturesInto(h, 0, hash, [await signBlockHash(h, 1, hash)]);
    expect(await postSnapshotFrom(h, 0)).to.equal("posted");
    const posted = await chainSnapshot(h);
    expect(posted.blockHeight).to.equal(1);
    const early = await deliverSnapshotEvent(h, 1, String(posted.encode()));
    return { early, openingErrors: await releaseLogs() };
}

/**
 * A synced spectator misses a final block and its posted snapshot's event.
 * A sender absent from its membership view then sends it a block, whose
 * intake refreshes the membership from the chain. Returns the spectator's
 * state after the intake and its sync requests.
 */
export async function refreshBehindAnchor(h: MathPeerTestHarness) {
    const { spectatorIndex } = await stageSyncedSpectator(h, {
        isCutOff: false
    });
    const spectator = h.getPeer(spectatorIndex);
    const forkId = h.activeForkId!;
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(spectatorIndex);
    await h.rpcStub.dropNetworkConfirmations(spectatorIndex);
    await h.rpcStub.holdContractLogs(spectatorIndex);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    expect(await postSnapshotFrom(h, 0)).to.equal("posted");
    const head = await latestHeight(h, spectator, forkId);
    expect((await chainSnapshot(h)).blockHeight).to.equal(head + 1);
    await h.rpcStub.recordSpectateSync(spectatorIndex, { forward: true });
    const block = (await h
        .control(h.getPeer(0))
        .query.getLatestBlockBundle(forkId)
        .request())!;
    const isKept = await h
        .control(spectator)
        .transition.ingestBlockConfirmation(block.encodedBlockConfirmation, {
            origin: BlockOrigin.NETWORK,
            senderAddress: ethers.Wallet.createRandom().address as Address
        })
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    try {
        return {
            isKept,
            isAborted: await h.execOnHost(
                spectator,
                (sm) => sm.abortFlush !== undefined
            ),
            isQueued: await h
                .control(spectator)
                .query.isBlockQueued(block.hash)
                .request(),
            headMoved: (await latestHeight(h, spectator, forkId)) - head,
            syncRequests: await h.rpcStub.spectateSyncCallCount(spectatorIndex)
        };
    } finally {
        await releaseDisposal();
    }
}

/**
 * {@link stageRequesterBelowAnchor}'s participant gets a block from a sender
 * absent from its membership view: the intake refreshes the membership,
 * which meets the chain's anchor ahead of its state. What the intake threw
 * and whether the block is queued.
 */
export async function ingestBehindAnchor(h: MathPeerTestHarness) {
    const { forkId, requester, responder, head } =
        await stageRequesterBelowAnchor(h, "participant");
    const block = (await h
        .control(responder)
        .query.getLatestBlockBundle(forkId)
        .request())!;
    const { transition, query } = h.control(requester);
    const thrown = await transition
        .ingestBlockConfirmation(block.encodedBlockConfirmation, {
            origin: BlockOrigin.NETWORK,
            senderAddress: ethers.Wallet.createRandom().address as Address
        })
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() })
        .then(() => null, errorMessage);
    return {
        thrown,
        isQueued: await query.isBlockQueued(block.hash).request(),
        headMoved: (await latestHeight(h, requester, forkId)) - head
    };
}
