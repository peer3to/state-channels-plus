// @spec-test-coverage-ignore: exit payment timing fixture for SyncExitTiming
import { Block } from "@/models";
import type { SyncResult } from "@/rpc/network/services/spectate/syncVerdict";
import { Status, type SyncPayload } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { holdChainRead } from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { decodeMathState, encodeMathState } from "@test/utils/mathHarnessAbi";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroHash } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** When the chain's snapshot moves, relative to the spectator's sync. */
export type AnchorMove = "beforeSync" | "duringBalanceRead" | "never";

/** What one sync of the spectator did. */
export type SyncOutcome = {
    isAccepted: boolean;
    /** the sync reached its balance read */
    readBalance: boolean;
    rejections: string[];
    blacklisted: boolean;
    aborted: boolean;
};

/**
 * Four participants, two final blocks, no snapshot posted, and a disconnected
 * spectator that handles no further chain event. `hasOpenDeposit`: a deposit no
 * block has taken in yet, known to every peer.
 */
async function stageSpectatorAtGenesisAnchor({ hasOpenDeposit = false } = {}) {
    const h = TestSession.getHarness();
    await h.setup(5);
    const members = [0, 1, 2, 3];
    const forkId = await h.lifecycle.openChannelForParticipants(members);
    const requester = h.getPeer(4);
    await h.network.blacklistAndDisconnectPeer(requester.index);
    for (const i of members)
        await h.control(h.getPeer(i)).stub.stubPostStateSnapshot().request();
    await h.transition.advanceState({
        count: 2,
        waitForPeers: members,
        waitForFinalization: true
    });
    const responder = h.getPeer(0);
    const source = h.control(responder);
    const height = (await source.query.getLatestBlockHeight(forkId).request())!;
    const { encodedSyncPayload } = (await source.spectate
        .generateSyncPayload(h.channelId, forkId, height)
        .request())!;
    if (hasOpenDeposit)
        await h.join.forceInboundJoinWait({
            participant: h.getPeer(members[0]).address,
            observePeerIndices: [...members, requester.index]
        });
    await h.rpcStub.holdContractLogs(requester.index);
    await h
        .control(requester)
        .network.unblacklistPeerByAddress(responder.address)
        .request();
    return {
        h,
        members,
        forkId,
        requester,
        responder,
        height,
        payload: Codec.decode(encodedSyncPayload, Type.SyncPayload)
    };
}

/** The spectator syncs from `payload`; `moveAnchor` runs at `move`. */
async function syncAcrossAnchorMove(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    request: { forkId: ForkId; height: number; payload: SyncPayload },
    move: AnchorMove,
    moveAnchor: () => Promise<void>
): Promise<SyncOutcome> {
    const { stub, spectate, query } = h.control(requester);
    expect(await query.isBlacklisted(responder.address).request()).to.equal(
        false
    );
    if (move === "beforeSync") await moveAnchor();
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        requester.index
    );
    await stub.recordSyncRejections().request();
    const hold = await holdChainRead(
        h,
        requester,
        "verifyBalanceInvariantCheckSnapshot"
    );
    try {
        let isSettled = false;
        const sync = spectate
            .applySyncResponse(
                responder.address,
                request.forkId,
                request.height,
                Codec.encode(request.payload, Type.SyncPayload) as string
            )
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() })
            .finally(() => {
                isSettled = true;
            });
        let readBalance = false;
        try {
            await waitFor(
                async () => isSettled || (await hold.entered()),
                h.event.protocolEventTimeoutMs()
            );
            readBalance = await hold.entered();
            if (move === "duringBalanceRead") await moveAnchor();
        } finally {
            await hold.release();
        }
        const isAccepted = await sync;
        return {
            isAccepted,
            readBalance,
            rejections: await stub.restoreRecordedSyncRejections().request(),
            blacklisted: await query.isBlacklisted(responder.address).request(),
            aborted: await h.execOnHost(
                requester,
                (sm) => sm.abortFlush !== undefined
            )
        };
    } finally {
        await releaseDisposal();
    }
}

/**
 * A participant's exit above the served proof is paid at `move`: its
 * snapshot post moves the chain's anchor to the leave block and raises the
 * chain's withdrawals. With `servesLeaveBlock` the proof also carries the
 * leave block, not final yet, as a responder serves it before the other
 * signatures arrive: the proof covers the new anchor. With
 * `consumesDeposit` the leave block takes in a deposit too: the post deletes
 * the chain's older deposit records. With `servesFinalBlockAbove` the proof
 * also carries the block after the leave, final: the replay passes the new
 * anchor and makes a later block final. With `paysNextExit` the first exit
 * is paid before the sync, and `move` pays a second one the proof does not
 * cover.
 */
export async function syncAcrossExitPayment(
    move: AnchorMove,
    {
        servesLeaveBlock,
        consumesDeposit = false,
        servesFinalBlockAbove = false,
        paysNextExit = false
    }: {
        servesLeaveBlock: boolean;
        consumesDeposit?: boolean;
        servesFinalBlockAbove?: boolean;
        paysNextExit?: boolean;
    }
): Promise<SyncOutcome> {
    const { h, members, forkId, requester, responder, height, payload } =
        await stageSpectatorAtGenesisAnchor({
            hasOpenDeposit: consumesDeposit
        });
    const leaver = await h.transition.participantLeaveStateTransition({
        waitForPeers: members,
        waitForFinalization: true
    });
    const poster = h.getPeer(members.find((i) => i !== leaver)!);
    if (servesLeaveBlock) {
        const leaveBlock = (await h
            .control(responder)
            .query.getBlockByHeight(forkId, height + 1)
            .request())!;
        const confirmation = Codec.decode(
            leaveBlock.encodedBlockConfirmation,
            Type.BlockConfirmation
        );
        payload.stateProof.milestones
            .at(-1)!
            .blockConfirmations.push(
                servesFinalBlockAbove
                    ? confirmation
                    : { ...confirmation, signatures: [] }
            );
    }
    const payExit = async () => {
        const before = await h.channelManager.getStateSnapshot(h.channelId);
        await h.control(poster).stub.restorePostStateSnapshot().request();
        await h.transition.postSnapshot({
            peerIndex: poster.index,
            forkId: String(forkId)
        });
        const after = await h.channelManager.getStateSnapshot(h.channelId);
        expect(Number(after.blockHeight)).to.equal(height + 1);
        expect(
            Number(after.snapshotData.latestInboundMessageBlockHeight) >
                Number(before.snapshotData.latestInboundMessageBlockHeight)
        ).to.equal(consumesDeposit);
        expect(
            Number(after.snapshotData.totalWithdrawals.amount)
        ).to.be.greaterThan(
            Number(before.snapshotData.totalWithdrawals.amount)
        );
    };
    const payNextExit = async () => {
        const remaining = members.filter((i) => i !== leaver);
        const nextLeaver = await h.transition.participantLeaveStateTransition({
            waitForPeers: remaining,
            waitForFinalization: true
        });
        const nextPoster = h.getPeer(remaining.find((i) => i !== nextLeaver)!);
        await h.control(nextPoster).stub.restorePostStateSnapshot().request();
        await h.transition.postSnapshot({
            peerIndex: nextPoster.index,
            forkId: String(forkId)
        });
        const { blockHeight } = await h.channelManager.getStateSnapshot(
            h.channelId
        );
        expect(Number(blockHeight)).to.equal(height + 2);
    };
    if (paysNextExit) await payExit();
    const payExitAndAdvance = async () => {
        await payExit();
        await h.transition.advanceState({
            waitForPeers: members.filter((i) => i !== leaver),
            waitForFinalization: true
        });
        const blockAbove = (await h
            .control(poster)
            .query.getBlockByHeight(forkId, height + 2)
            .request())!;
        payload.stateProof.milestones
            .at(-1)!
            .blockConfirmations.push(
                Codec.decode(
                    blockAbove.encodedBlockConfirmation,
                    Type.BlockConfirmation
                )
            );
    };
    return syncAcrossAnchorMove(
        h,
        requester,
        responder,
        { forkId, height, payload },
        move,
        paysNextExit
            ? payNextExit
            : servesFinalBlockAbove
              ? payExitAndAdvance
              : payExit
    );
}

/**
 * All participants leave at `move`: the last exit closes the channel and the
 * chain deletes its snapshot. The proof was correct when it was served.
 */
export async function syncAcrossChannelClose(
    move: AnchorMove
): Promise<SyncOutcome> {
    const { h, members, forkId, requester, responder, height, payload } =
        await stageSpectatorAtGenesisAnchor();
    return syncAcrossAnchorMove(
        h,
        requester,
        responder,
        { forkId, height, payload },
        move,
        async () => {
            for (const i of members)
                await h
                    .control(h.getPeer(i))
                    .stub.restorePostStateSnapshot()
                    .request();
            let remaining = members;
            while (remaining.length > 0) {
                const leaver =
                    await h.transition.participantLeaveStateTransition({
                        waitForPeers: remaining,
                        waitForFinalization: true
                    });
                remaining = remaining.filter((i) => i !== leaver);
            }
            await waitFor(
                async () =>
                    !(await h.channelManager.isChannelOpen(h.channelId))[0],
                h.event.protocolEventTimeoutMs()
            );
            const { forkId: chainForkId } =
                await h.channelManager.getStateSnapshot(h.channelId);
            expect(chainForkId).to.equal(ZeroHash);
        }
    );
}

/** What a sync held before its merge did once the channel had closed. */
export type HeldMergeOutcome = {
    forkId: ForkId;
    result: SyncResult;
    /** the verdict of each merge step since the hold */
    mergeSteps: string[];
    /** the requester's stored proof is the same before the release and after the sync */
    isProofUnchanged: boolean;
    rejections: string[];
    blacklisted: boolean;
    aborted: boolean;
    status: Status;
};

/**
 * Three participants, two final blocks and a synced spectator at the same
 * tip. The spectator syncs from peer 0: the proof passes its chain checks
 * and its dry run, and the sync is held before its merge. All participants
 * then leave: the last exit closes the channel, and the spectator follows
 * the channel to its close. Then the held sync is released.
 */
export async function syncHeldBeforeMergeAcrossChannelClose(): Promise<HeldMergeOutcome> {
    const h = TestSession.getHarness();
    await h.setup(4);
    const members = [0, 1, 2];
    const forkId = await h.lifecycle.openChannelForParticipants(members);
    const requester = h.getPeer(3);
    const responder = h.getPeer(0);
    await h.join.connectSpectator(requester);
    await h.event.waitUntilPeerStatus(requester.index, Status.SYNCED);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: members,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...members, requester.index]
    });
    const { stub, query } = h.control(requester);
    expect(
        await query.getLatestBlockHash(forkId).request(),
        "premise - the requester's tip is the responder's"
    ).to.equal(
        await h.control(responder).query.getLatestBlockHash(forkId).request()
    );
    const storedProof = () =>
        h.execOnHost(
            requester,
            (sm, args) =>
                JSON.stringify(
                    sm.storage.stateProof.getProof(args.forkId) ?? null
                ),
            { forkId }
        );
    await stub.recordSyncRejections().request();
    await stub.holdSyncAtomicEntry().request();
    const sync = h.execOnHost(
        requester,
        async (sm, args) =>
            sm.p2pManager.localRpc.spectateService.requestSync(
                args.source,
                sm.channelId,
                args.forkId
            ),
        { source: responder.address, forkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
    try {
        await waitFor(
            async () =>
                (await stub.getSyncAtomicEntryEntered().request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        let remaining = members;
        while (remaining.length > 0) {
            const leaver = await h.transition.participantLeaveStateTransition({
                waitForPeers: remaining,
                waitForFinalization: true
            });
            remaining = remaining.filter((i) => i !== leaver);
        }
        await waitFor(
            async () =>
                !(await h.channelManager.isChannelOpen(h.channelId))[0] &&
                (await query.getStatus().request()) === Status.NOT_OPENED,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            await stub.getSyncPersistenceRecords().request(),
            "premise - the verified answer is still held before its merge"
        ).to.deep.equal([]);
        const proofBefore = await storedProof();
        await stub.releaseSyncAtomicEntry().request();
        const result = await sync;
        return {
            forkId,
            result,
            mergeSteps: await stub.getSyncPersistenceRecords().request(),
            isProofUnchanged: (await storedProof()) === proofBefore,
            rejections: await stub.restoreRecordedSyncRejections().request(),
            blacklisted: await query.isBlacklisted(responder.address).request(),
            aborted: await h.execOnHost(
                requester,
                (sm) => sm.abortFlush !== undefined
            ),
            status: await query.getStatus().request()
        };
    } finally {
        await stub.restoreSyncAtomicEntryHold().request();
        await stub.restoreRecordedSyncRejections().request();
        await sync.catch(() => undefined);
    }
}

/** The responder's last block, re-signed by all participants over a state that holds one unit more than the deposits. */
async function forgeUnbalancedTip(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    forkId: ForkId
) {
    const state = await h.execOnHost(
        responder,
        (sm, { forkId }) => String(sm.stateProof.getTip(forkId)!.state),
        { forkId }
    );
    const decoded = decodeMathState(state);
    const unbalancedState = encodeMathState({
        ...decoded,
        balances: decoded.balances.map((balance, i) =>
            i === 0 ? balance + 1n : balance
        )
    });
    const forged = await h.tamper.buildForgedSnapshot(
        responder.index,
        ({ originalSnapshotData }) => ({
            snapshotData: {
                ...originalSnapshotData,
                stateMachineStateHash: hash(unbalancedState)
            },
            encodedStateMachineStateOverride: unbalancedState
        }),
        { withoutSignerIndices: [requester.index] }
    );
    return { forged, unbalancedState };
}

/**
 * All participants signed a last block whose state holds one unit more than
 * the deposits. The proof ends at that block, and the block's snapshot is
 * posted at `move`: the proof still covers the anchor then.
 */
export async function syncUnbalancedState(
    move: AnchorMove
): Promise<SyncOutcome> {
    const { h, forkId, requester, responder, height, payload } =
        await stageSpectatorAtGenesisAnchor();
    const { forged, unbalancedState } = await forgeUnbalancedTip(
        h,
        requester,
        responder,
        forkId
    );
    return syncAcrossAnchorMove(
        h,
        requester,
        responder,
        {
            forkId,
            height,
            payload: {
                ...payload,
                stateProof: {
                    milestones: [
                        {
                            blockConfirmations: [
                                forged.forgedBlock.blockConfirmationStruct
                            ]
                        }
                    ]
                },
                milestoneSnapshots: [forged.forgedSnapshot.toStruct()],
                latestFinalizedEncodedState: unbalancedState
            }
        },
        move,
        async () => {
            await h.byzantine.postForgedSnapshot(forged, responder.index);
            const { blockHeight } = await h.channelManager.getStateSnapshot(
                h.channelId
            );
            expect(Number(blockHeight)).to.equal(height);
        }
    );
}

/**
 * All participants signed two blocks whose states hold one unit more than the
 * deposits, and posted the second one's snapshot. The responder serves the
 * first one's state: the replay starts below the chain's anchor.
 */
export async function syncUnbalancedStateBelowAnchor(): Promise<SyncOutcome> {
    const { h, members, forkId, requester, responder, height, payload } =
        await stageSpectatorAtGenesisAnchor();
    const lower = await forgeUnbalancedTip(h, requester, responder, forkId);
    await h.transition.advanceState({
        waitForPeers: members,
        waitForFinalization: true
    });
    const { forged: upper } = await forgeUnbalancedTip(
        h,
        requester,
        responder,
        forkId
    );
    const author = h.peers.find(
        ({ address }) => address === upper.forgedBlock.author
    )!;
    // the second block follows the first forged one
    const linked = await Block.fromBlockStruct(
        {
            ...Codec.decode(
                upper.forgedBlock.signedBlock.encodedBlock as string,
                Type.Block
            ),
            previousBlockHash: lower.forged.forgedBlock.hash
        },
        author.signer
    );
    const { signedBlock } = linked;
    linked.expandSignatures(
        await Promise.all(
            members
                .filter((i) => i !== author.index)
                .map((i) => linked.sign(h.getPeer(i).signer))
        )
    );
    return syncAcrossAnchorMove(
        h,
        requester,
        responder,
        {
            forkId,
            height,
            payload: {
                ...payload,
                stateProof: {
                    milestones: [
                        {
                            blockConfirmations: [
                                lower.forged.forgedBlock
                                    .blockConfirmationStruct,
                                { signedBlock, signatures: [] }
                            ]
                        }
                    ]
                },
                milestoneSnapshots: [lower.forged.forgedSnapshot.toStruct()],
                latestFinalizedEncodedState: lower.unbalancedState
            }
        },
        "beforeSync",
        async () => {
            await h.byzantine.postForgedSnapshot(
                { ...upper, forgedBlock: linked },
                responder.index
            );
            const { blockHeight } = await h.channelManager.getStateSnapshot(
                h.channelId
            );
            expect(Number(blockHeight)).to.equal(height + 1);
        }
    );
}
