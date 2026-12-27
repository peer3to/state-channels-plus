// @spec-test-coverage-ignore: atomic sync staging exercised by explicit SpectateService declarations
import { recordHostErrors } from "./BotConnectionFixesStaging";
import { joinAsPendingParticipant } from "./OlderDisputeStaging";
import { stageSpectatorBehindUnfinalizedTail } from "./SyncReplayBaseStaging";
import { Block, type StateSnapshot } from "@/models";
import {
    type SyncResult,
    SyncVerdict
} from "@/rpc/network/services/spectate/syncVerdict";
import { Status, type SyncPayload } from "@/types";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import type { Bytes, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import { type SyncObservation } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    committedSnapshotHash,
    encodePayload,
    finalPointHeight,
    latestHeight,
    nextWriters,
    proofHeights,
    servedPayload,
    syncFromResponder
} from "@test/fixtures/MilestoneSyncStaging";
import { openSelfRemovalDispute } from "@test/fixtures/PinnedSyncStaging";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import type {
    BlockConfirmationStruct,
    BlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type {
    DisputeAuditingDataStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** Why a sync rejects a payload whose tail its dry run found invalid. */
const TAIL_REJECTION = "tail block invalid";
export const TAIL_REJECTED: SyncResult = {
    verdict: SyncVerdict.Rejected,
    reason: TAIL_REJECTION
};

type BlockConfirmation =
    SyncPayload["stateProof"]["milestones"][number]["blockConfirmations"][number];

/**
 * What the peer holds of the fork: its proof as `getProof` builds it (null
 * while not provable), its tip, the tip's full state hash and the VM state.
 */
export async function heldProof(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
) {
    return {
        proof: await h.execOnHost(
            peer,
            (sm, args) => {
                const built = sm.stateProof.getProof(args.forkId as ForkId);
                return built
                    ? JSON.stringify({
                          blockHeight: built.blockHeight,
                          finalized: built.finalizedSnapshot.hash,
                          milestones: built.stateProof.milestones.map(
                              (milestone) =>
                                  milestone.blockConfirmations.map(
                                      (confirmation) => ({
                                          block: confirmation.signedBlock
                                              .encodedBlock,
                                          signatures: [
                                              ...confirmation.signatures
                                          ]
                                              .map(String)
                                              .sort()
                                      })
                                  )
                          )
                      })
                    : null;
            },
            { forkId }
        ),
        latestHeight: await latestHeight(h, peer, forkId),
        stateHash: await h
            .control(peer)
            .query.getLatestStateMachineStateHash(forkId)
            .request(),
        vmState: await h.execOnHost(peer, (sm) =>
            sm.diamondStateMachine.getState()
        )
    };
}

/**
 * One real sync of `requester` toward `responderAddress` (`blockHeight`
 * null: no request target), observed in the sync's own host call
 * (`stub.observeSync`) so a runtime the sync aborts is still read.
 */
export function observedSync(
    h: MathPeerTestHarness,
    requester: Peer,
    responderAddress: string,
    forkId: ForkId,
    blockHeight: number | null
): Promise<SyncObservation> {
    return h
        .control(requester)
        .stub.observeSync(responderAddress, forkId, blockHeight)
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
}

/** {@link observedSync} while `responder` answers with `encodedSyncPayload`. */
export async function observedSyncOnServedPayload(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    encodedSyncPayload: string,
    forkId: ForkId,
    blockHeight: number | null
): Promise<SyncObservation> {
    await h
        .control(responder)
        .stub.stubSpectatePayload(encodedSyncPayload)
        .request();
    try {
        return await observedSync(
            h,
            requester,
            responder.address,
            forkId,
            blockHeight
        );
    } finally {
        await h.control(responder).stub.restoreSpectateStaleProof().request();
    }
}

/**
 * Nothing the failed sync did left the node: nothing signed, no
 * block, status or state announced, no block reported processed.
 */
export function expectNothingEmitted(observed: SyncObservation): void {
    expect(observed.emissions).to.deep.equal({
        broadcasts: [],
        statusChanges: [],
        setStates: 0,
        signedDigests: [],
        processedBlocks: []
    });
}

/**
 * The sync changed nothing the peer holds and the peer then aborted: its
 * status change to OPENED is the only emission.
 */
export async function expectAbortedWithViewUnchanged(
    h: MathPeerTestHarness,
    peer: Peer,
    observed: SyncObservation
): Promise<void> {
    expect(
        { ...observed.after, status: observed.before.status },
        "nothing of the sync is kept"
    ).to.deep.equal(observed.before);
    expect(observed.emissions).to.deep.equal({
        broadcasts: [],
        statusChanges: [[observed.before.status, Status.OPENED]],
        setStates: 0,
        signedDigests: [],
        processedBlocks: []
    });
    await h.event.waitForPeers("onAbort", [peer.index], 1);
}

/** The payload with its last served block replaced by `replacement`. */
function withLastBlock(
    payload: SyncPayload,
    replacement: BlockConfirmation
): string {
    const milestones = payload.stateProof.milestones;
    const last = milestones.at(-1)!;
    return encodePayload({
        ...payload,
        stateProof: {
            milestones: [
                ...milestones.slice(0, -1),
                {
                    blockConfirmations: [
                        ...last.blockConfirmations.slice(0, -1),
                        replacement
                    ]
                }
            ]
        }
    });
}

function lastBlock(payload: SyncPayload): BlockConfirmation {
    return payload.stateProof.milestones.at(-1)!.blockConfirmations.at(-1)!;
}

/**
 * The payload with its last served block re-authored by `signer`: the same
 * block with `overrides`, signed by `signer` alone.
 */
export async function withForgedLastBlock(
    payload: SyncPayload,
    signer: ethers.Signer,
    overrides: factory.BlockFactoryOverrides
): Promise<string> {
    const struct = Codec.decode(
        lastBlock(payload).signedBlock.encodedBlock,
        Type.Block
    ) as BlockStruct;
    const forged = factory.block({ ...struct, ...overrides });
    return withLastBlock(
        payload,
        Codec.decode(
            await factory.encodeAuthoredConfirmation(forged, signer),
            Type.BlockConfirmation
        )
    );
}

/**
 * The served payload with its tip re-authored by an outsider: well-formed,
 * so the walk accepts it (the walk does not judge the unfinalized tail's
 * authors), and the pipeline rejects it after it appended the block below
 * it. With one final block while cut off the spectator stands one height
 * below the served base, so the dry run starts from the served base; with
 * none it holds the base, so the dry run starts from a copy of its proof.
 */
export async function stageRejectedTail(
    h: MathPeerTestHarness,
    options: {
        finalBlocksWhileCutOff: 0 | 1;
        withUnrelatedPeer: boolean;
        withChainAnchor?: boolean;
    }
) {
    const staged = await stageSpectatorBehindUnfinalizedTail(h, options);
    const { forkId, spectator, responder, tip } = staged;
    const payload = await servedPayload(h, responder, forkId);
    const baseHeight = proofHeights(payload).at(-1)![0];
    // premise - the served tail is two blocks above the base
    expect(proofHeights(payload).at(-1)).to.deep.equal([
        baseHeight,
        baseHeight + 1,
        tip
    ]);
    expect(await latestHeight(h, spectator, forkId)).to.equal(
        baseHeight - options.finalBlocksWhileCutOff
    );
    const outsider = ethers.Wallet.createRandom();
    const forged = await withForgedLastBlock(payload, outsider, {
        header: { participant: outsider.address }
    });
    return { ...staged, baseHeight, forged };
}

/**
 * A participant serves its payload with the tip, an unfinalized tail
 * block, re-signed by its author under another fork id, still linked to
 * the served block below. The walk checks every block of the last
 * milestone on the proof's fork, the tail included, so the block never
 * reaches the pipeline (where another fork's block is set aside without a
 * verdict): the proof is invalid, nothing is dry-run or kept, the relayer
 * is rejected and blacklisted, and the spectator, whose offender is a
 * participant, aborts.
 */
export async function assertTailBlockOfAnotherForkRejected(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    const payload = await servedPayload(h, responder, forkId);
    const baseHeight = proofHeights(payload).at(-1)![0];
    // premise - the tip is an unfinalized tail block above the base
    expect(proofHeights(payload).at(-1)).to.deep.equal([
        baseHeight,
        baseHeight + 1,
        tip
    ]);
    expect(await latestHeight(h, spectator, forkId)).to.equal(baseHeight - 1);
    const author = Block.fromBlockConfirmation(lastBlock(payload)).author;
    const forged = await withForgedLastBlock(
        payload,
        h.peers.find((peer) => peer.address === author)!.signer,
        { header: { forkId: ethers.id("another fork") } }
    );

    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        responder,
        forged,
        forkId,
        tip
    );

    expect(observed.result).to.deep.equal({
        verdict: SyncVerdict.Rejected,
        reason: "milestones invalid"
    });
    expect(observed.rejections).to.deep.equal(["milestones invalid"]);
    expect(observed.blacklisted).to.equal(true);
    expect(observed.replay).to.deep.equal([]);
    await expectAbortedWithViewUnchanged(h, spectator, observed);
}

/**
 * A participant relays a tail whose last block the pipeline rejects in the
 * sync's dry run: the spectator's view (proof, VM, fork, tip) stays and
 * nothing of the payload is kept or emitted, its verified final point and
 * valid tail block included; the relayer is rejected and blacklisted and
 * the spectator, which cannot follow the channel, aborts (its status
 * change to OPENED is the only one).
 */
export async function assertRejectedTailFromMemberAborts(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip, forged, baseHeight } =
        await stageRejectedTail(h, {
            finalBlocksWhileCutOff: 1,
            withUnrelatedPeer: false
        });

    // the abort disposes the spectator's runtime right after the sync
    // settles -> everything is read in the sync's own host call
    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        responder,
        forged,
        forkId,
        tip
    );

    expect(observed.result).to.deep.equal(TAIL_REJECTED);
    expect(observed.rejections).to.deep.equal([TAIL_REJECTION]);
    expect(
        observed.replay,
        "premise - the dry run appended the block above the served base before the rejection"
    ).to.deep.equal([
        { isAccepted: true, tipHeight: baseHeight + 1 },
        { isAccepted: false, tipHeight: baseHeight + 1 }
    ]);
    expect(observed.blacklisted).to.equal(true);
    expect(observed.after.latestHeight).to.equal(baseHeight - 1);
    await expectAbortedWithViewUnchanged(h, spectator, observed);
}

/**
 * A peer that is neither a participant nor a pending participant (another
 * spectator) relays a tail whose last block the pipeline rejects in the
 * sync's dry run. The sync is not synced and the relayer is rejected,
 * blacklisted and disconnected; the spectator does not abort. Its view
 * stays: no install and no block the dry run accepted is kept, the status
 * is unchanged and nothing the sync did is emitted. A participant's honest payload then syncs it to the tip.
 */
export async function assertRejectedTailFromUnrelatedPeerKeepsView(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip, unrelated, baseHeight, forged } =
        await stageRejectedTail(h, {
            finalBlocksWhileCutOff: 1,
            withUnrelatedPeer: true
        });

    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        unrelated!,
        forged,
        forkId,
        tip
    );

    expect(observed.result).to.deep.equal(TAIL_REJECTED);
    expect(observed.rejections).to.deep.equal([TAIL_REJECTION]);
    expect(
        observed.replay,
        "premise - the dry run appended the block above the served base before the rejection"
    ).to.deep.equal([
        { isAccepted: true, tipHeight: baseHeight + 1 },
        { isAccepted: false, tipHeight: baseHeight + 1 }
    ]);
    expect(observed.blacklisted).to.equal(true);
    expect(observed.after).to.deep.equal(observed.before);
    expect(observed.after.latestHeight).to.equal(baseHeight - 1);
    expect(observed.after.status).to.equal(Status.SYNCED);
    expectNothingEmitted(observed);
    const control = h.control(spectator);
    expect(
        await control.query.getBlockHashAt(forkId, baseHeight + 1).request(),
        "the block the failed sync accepted is not kept"
    ).to.equal(null);
    expect(
        await control.query.isConnectedTo(unrelated!.address).request()
    ).to.equal(false);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);

    // a participant's honest payload syncs it to the tip
    expect(
        await syncFromResponder(h, spectator, responder, forkId, tip)
    ).to.deep.equal({
        synced: true,
        rejections: [],
        blacklisted: false,
        latestHeight: tip
    });
    expect((await heldProof(h, spectator, forkId)).proof).to.not.equal(null);
}

/**
 * An unrelated peer relays the rejected tail to the spectator while the
 * chain's anchor is on the active fork past genesis: the sync ends with a
 * rejection. The relayer is blacklisted, nothing of the payload is kept or
 * emitted, the proof still starts where it did, and the spectator, whose
 * offender is an outsider, does not abort.
 */
export async function assertRejectedTailFromUnrelatedPeerOverChainAnchorCompletes(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, unrelated, tip, baseHeight, forged } =
        await stageRejectedTail(h, {
            finalBlocksWhileCutOff: 1,
            withUnrelatedPeer: true,
            withChainAnchor: true
        });
    const anchor = await h.query.getOnChainStateSnapshot();
    expect(
        anchor.forkID,
        "premise - the anchor is on the active fork"
    ).to.equal(forkId);
    expect(
        anchor.blockHeight,
        "premise - the chain's anchor is past genesis"
    ).to.be.greaterThan(0);

    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        unrelated!,
        forged,
        forkId,
        tip
    );

    expect(observed.result).to.deep.equal(TAIL_REJECTED);
    expect(observed.rejections).to.deep.equal([TAIL_REJECTION]);
    expect(
        observed.replay,
        "premise - the dry run appended the block above the served base before the rejection"
    ).to.deep.equal([
        { isAccepted: true, tipHeight: baseHeight + 1 },
        { isAccepted: false, tipHeight: baseHeight + 1 }
    ]);
    expect(observed.blacklisted).to.equal(true);
    expect(observed.after).to.deep.equal(observed.before);
    expect(observed.after.latestHeight).to.equal(baseHeight - 1);
    expectNothingEmitted(observed);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * The spectator, one height below the served base, joins as a pending
 * participant. The responder's served tip re-signed by its author over a
 * random state snapshot (`forged`): a provable invalid state transition.
 */
async function stageFraudInReplayedTail(h: MathPeerTestHarness) {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    await joinAsPendingParticipant(h, spectator.index, [0, 1, 2]);
    const payload = await servedPayload(h, responder, forkId);
    const baseHeight = proofHeights(payload).at(-1)![0];
    expect(await latestHeight(h, spectator, forkId)).to.equal(baseHeight - 1);

    const author = h.peers.find(
        (peer) =>
            peer.address ===
            Block.fromBlockConfirmation(lastBlock(payload)).author
    )!;
    const forged = await withForgedLastBlock(payload, author.signer, {
        stateSnapshotHash: ethers.hexlify(ethers.randomBytes(32))
    });
    // once slashed for it, the author's own runtime fails fatally on its
    // refused disputes
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: author.index });
    return { forkId, spectator, responder, tip, baseHeight, author, forged };
}

/**
 * The spectator, one height below the served base, joins as a pending
 * participant. The served tip is a block its author signed over another
 * state snapshot: in the sync's dry run, after the block below it, it is a
 * provable invalid state transition. The strategy stores the fraud proof,
 * the relayer of the invalid tail is rejected and blacklisted, and the
 * pending participant's view stays: nothing of the payload is kept or
 * emitted, it stays pending. The dispute the strategy requested acts on
 * that view: the pending participant's dispute of its own tip lands with
 * the fraud proof, which slashes the author.
 */
export async function assertFraudInReplayedTailKeepsView(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip, baseHeight, author, forged } =
        await stageFraudInReplayedTail(h);

    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        responder,
        forged,
        forkId,
        tip
    );

    expect(observed.result).to.deep.equal(TAIL_REJECTED);
    expect(observed.rejections).to.deep.equal([TAIL_REJECTION]);
    expect(observed.blacklisted).to.equal(true);
    expect(
        observed.replay,
        "premise - the dry run appended the block below the fraud"
    ).to.deep.equal([
        { isAccepted: true, tipHeight: baseHeight + 1 },
        { isAccepted: false, tipHeight: baseHeight + 1 }
    ]);
    expect(
        await h
            .control(spectator)
            .query.getFraudProofType(author.address)
            .request()
    ).to.equal(
        String(
            toSolidityFraudProofType(FraudProofType.BlockInvalidStateTransition)
        )
    );
    expect(observed.after).to.deep.equal(observed.before);
    expect(observed.after.latestHeight).to.equal(baseHeight - 1);
    expect(observed.after.status).to.equal(Status.PENDING_PARTICIPANT);
    expectNothingEmitted(observed);

    const dispute = await waitForCommittedDisputeOf(
        h,
        responder.index,
        spectator.address,
        forkId
    );
    expect(
        dispute.input.latestStateSnapshotHash,
        "the dispute carries the unchanged view's tip"
    ).to.equal(
        await committedSnapshotHash(h, spectator, forkId, baseHeight - 1)
    );
    await waitFor(
        async () =>
            (await h.query.onChainSlashedParticipants()).includes(
                author.address
            ),
        h.event.protocolEventTimeoutMs()
    );
}

/**
 * The spectator, one height below the served base, takes the base block
 * live with only its author's signature: its tip is at the served base,
 * its final point below it. An unrelated peer relays the served payload
 * with the tip re-authored by an outsider. The received final point is
 * above the spectator's: the dry run takes the served signatures on a copy
 * of its proof and appends the block above the base, then the tip is
 * rejected. The newer finality is not kept: the view (final point, proof,
 * VM, tip) stays, nothing emitted, the relayer rejected and blacklisted, no
 * abort.
 */
export async function assertNewerFinalityOfRejectedTailNotKept(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip, unrelated, baseHeight, forged } =
        await stageRejectedTail(h, {
            finalBlocksWhileCutOff: 1,
            withUnrelatedPeer: true
        });
    const payload = await servedPayload(h, responder, forkId);
    const [baseConfirmation] =
        payload.stateProof.milestones.at(-1)!.blockConfirmations;
    await h
        .control(responder)
        .byzantine.sendBlockConfirmation(
            String(
                Codec.encode(
                    { ...baseConfirmation, signatures: [] },
                    Type.BlockConfirmation
                )
            ),
            spectator.address
        )
        .request();
    await waitFor(
        async () => (await latestHeight(h, spectator, forkId)) === baseHeight,
        h.event.protocolEventTimeoutMs()
    );

    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        unrelated!,
        forged,
        forkId,
        tip
    );

    expect(
        observed.before.latestHeight,
        "premise - the spectator's tip is the served base"
    ).to.equal(baseHeight);
    expect(
        observed.before.finalized!.height,
        "premise - its final point is below the received one"
    ).to.be.lessThan(baseHeight);
    expect(
        observed.replay,
        "premise - the dry run appended the block above the base before the rejection"
    ).to.deep.equal([
        { isAccepted: true, tipHeight: baseHeight + 1 },
        { isAccepted: false, tipHeight: baseHeight + 1 }
    ]);
    expect(observed.result).to.deep.equal(TAIL_REJECTED);
    expect(observed.rejections).to.deep.equal([TAIL_REJECTION]);
    expect(observed.blacklisted).to.equal(true);
    expect(observed.after).to.deep.equal(observed.before);
    expect(observed.after.status).to.equal(Status.SYNCED);
    expectNothingEmitted(observed);
    expect(
        await h
            .control(spectator)
            .query.getBlockHashAt(forkId, baseHeight + 1)
            .request(),
        "the block the dry run appended is not kept"
    ).to.equal(null);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * {@link stageSpectatorBehindUnfinalizedTail}, the spectator one height
 * below the served base, or at it (`finalBlocksWhileCutOff: 0`). Its sync
 * from the honest responder passed its chain checks and its dry run, and is
 * held before its merge (`stub.holdSyncAtomicEntry`) while `during` runs; it
 * is released after. `beforeSync` runs before the sync starts.
 * Returns the sync's observation.
 */
export async function withVerifiedSyncHeldBeforeMerge(
    h: MathPeerTestHarness,
    during: (staged: {
        forkId: ForkId;
        spectator: Peer;
        responder: Peer;
        baseHeight: number;
        tip: number;
    }) => Promise<void>,
    beforeSync?: (spectator: Peer) => Promise<void>,
    finalBlocksWhileCutOff: 0 | 1 = 1
): Promise<{
    observed: SyncObservation;
    forkId: ForkId;
    spectator: Peer;
    responder: Peer;
    baseHeight: number;
    tip: number;
}> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff
        });
    const baseHeight = proofHeights(
        await servedPayload(h, responder, forkId)
    ).at(-1)![0];
    expect(
        await latestHeight(h, spectator, forkId),
        "premise - the spectator's height against the served base"
    ).to.equal(baseHeight - finalBlocksWhileCutOff);
    await beforeSync?.(spectator);
    const observed = await observedSyncHeldBeforeMerge(
        h,
        spectator,
        responder,
        forkId,
        tip,
        () => during({ forkId, spectator, responder, baseHeight, tip })
    );
    expect(
        observed.replay,
        "premise - the dry run passed the whole tail"
    ).to.deep.equal([
        { isAccepted: true, tipHeight: baseHeight + 1 },
        { isAccepted: true, tipHeight: tip }
    ]);
    return { observed, forkId, spectator, responder, baseHeight, tip };
}

/**
 * {@link observedSync} of `requester` up to `tip`, held before its merge
 * (`stub.holdSyncAtomicEntry`) while `during` runs and released after it.
 */
export async function observedSyncHeldBeforeMerge(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    forkId: ForkId,
    tip: number,
    during: () => Promise<void>
): Promise<SyncObservation> {
    const { stub } = h.control(requester);
    await stub.holdSyncAtomicEntry().request();
    let isReleased = false;
    try {
        const observing = observedSync(
            h,
            requester,
            responder.address,
            forkId,
            tip
        );
        await waitFor(
            async () =>
                (await stub.getSyncAtomicEntryEntered().request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        await during();
        await stub.releaseSyncAtomicEntry().request();
        isReleased = true;
        return await observing;
    } finally {
        if (!isReleased) await stub.releaseSyncAtomicEntry().request();
    }
}

/**
 * {@link withVerifiedSyncHeldBeforeMerge}: the spectator's application
 * calls the public signer meanwhile: a view call (`call`), the channel
 * status and a transaction (`sendTransaction`). Each answers at once from
 * the canonical view, never from the dry run's: the state and status from
 * before the sync, the transaction stamped with the canonical next height.
 * The sync then reaches the tip.
 */
export async function assertSignerDuringUnmergedSyncSeesCanonicalView(
    h: MathPeerTestHarness
): Promise<void> {
    let sumBeforeSync: bigint | undefined;
    const { observed, tip } = await withVerifiedSyncHeldBeforeMerge(
        h,
        async ({ forkId, spectator, baseHeight }) => {
            const { stub } = h.control(spectator);
            const signer = spectator.p2pInstance.p2pSigner;
            await stub.recordPlayedTransactions().request();
            try {
                expect(await spectator.contractInstance.getSum()).to.equal(
                    sumBeforeSync
                );
                expect(await signer.getChannelStatus()).to.equal(Status.SYNCED);
                // a spectator has no turn: only the stamp is judged
                await spectator.contractInstance.add(1).then(
                    () => undefined,
                    () => undefined
                );
                expect(
                    await stub.getPlayedTransactions().request(),
                    "stamped with the canonical next height"
                ).to.deep.equal([{ forkId, transactionCnt: baseHeight }]);
            } finally {
                await stub.restorePlayedTransactionRecording().request();
            }
        },
        async (spectator) => {
            sumBeforeSync = await spectator.contractInstance.getSum();
        }
    );
    expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
    expect(observed.after.latestHeight).to.equal(tip);
}

/**
 * {@link withVerifiedSyncHeldBeforeMerge}: a participant gossips the base
 * block meanwhile. The live pipeline executes it at once on the canonical
 * view: the unmerged sync neither delays nor judges it. The merge then
 * checks against that view, which holds the same block, and the sync
 * reaches the tip.
 */
export async function assertLiveBlockDuringUnmergedSyncExecutedAtOnce(
    h: MathPeerTestHarness
): Promise<void> {
    const { observed, spectator, tip } = await withVerifiedSyncHeldBeforeMerge(
        h,
        async ({ forkId, spectator, responder, baseHeight }) => {
            const baseBlock = (await h
                .control(responder)
                .query.getBlockByHeight(forkId, baseHeight)
                .request())!;
            await h
                .control(responder)
                .byzantine.sendBlockConfirmation(
                    baseBlock.encodedBlockConfirmation,
                    spectator.address
                )
                .request();
            await waitFor(
                async () =>
                    (await latestHeight(h, spectator, forkId)) === baseHeight,
                h.event.protocolEventTimeoutMs()
            );
            const { query } = h.control(spectator);
            expect(
                await query.getBlockHashAt(forkId, baseHeight).request()
            ).to.equal(baseBlock.hash);
            expect(
                await query.isBlacklisted(responder.address).request()
            ).to.equal(false);
        }
    );
    expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
    expect(observed.rejections).to.deep.equal([]);
    expect(observed.after.latestHeight).to.equal(tip);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * {@link withVerifiedSyncHeldBeforeMerge}: the spectator's runtime aborts
 * meanwhile. The verified sync then merges nothing: the view (proof, VM,
 * fork, tip) stays, nothing it did is signed, broadcast, reported or
 * announced, and it gives no verdict on the responder. The abort's disposal
 * is held after its cut, so the sync's own host call still reads the view.
 */
export async function assertAbortBeforeMergeTakesNothing(
    h: MathPeerTestHarness
): Promise<void> {
    let releaseDisposal: (() => Promise<void>) | undefined;
    try {
        const { observed, spectator, baseHeight } =
            await withVerifiedSyncHeldBeforeMerge(h, async (staged) => {
                releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
                    staged.spectator.index
                );
                expect(
                    await h.execOnHost(staged.spectator, (sm) => {
                        sm.abort();
                        return sm.status;
                    }),
                    "premise - the abort does not wait for the sync"
                ).to.equal(Status.OPENED);
            });
        expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Aborted });
        expect(observed.rejections).to.deep.equal([]);
        expect(observed.blacklisted).to.equal(false);
        expect(observed.after.latestHeight).to.equal(baseHeight - 1);
        await expectAbortedWithViewUnchanged(h, spectator, observed);
    } finally {
        await releaseDisposal?.();
    }
}

/**
 * The spectator, one height below the served base, syncs from the honest
 * responder. The merge installs the synced tip, and the effects of its
 * first accepted block are held after that commit. The runtime aborts
 * meanwhile. Released, the committed install is kept, and the sync reports
 * the abort with no verdict on the responder. The abort's disposal is held
 * after its cut, so the sync's own host call still reads the view.
 */
export async function assertAbortDuringCommitEffectsKeepsInstall(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    const payload = await servedPayload(h, responder, forkId);
    const baseHeight = proofHeights(payload).at(-1)![0];
    expect(
        await latestHeight(h, spectator, forkId),
        "premise - the spectator is one height below the served base"
    ).to.equal(baseHeight - 1);
    const control = h.control(spectator);
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        spectator.index
    );
    await control.stub.holdStagedCommitEffects().request();
    try {
        const observing = observedSync(
            h,
            spectator,
            responder.address,
            forkId,
            tip
        );
        await waitFor(
            async () =>
                (await control.stub
                    .getStagedCommitEffectEntered()
                    .request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            await latestHeight(h, spectator, forkId),
            "premise - the install committed the synced tip"
        ).to.equal(tip);
        await h.execOnHost(spectator, (sm) => {
            sm.abort();
            return true;
        });
        await control.stub.releaseStagedCommitEffects().request();

        const observed = await observing;
        expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Aborted });
        expect(observed.rejections).to.deep.equal([]);
        expect(observed.blacklisted).to.equal(false);
        expect(
            observed.after.latestHeight,
            "the committed install is kept"
        ).to.equal(tip);
        await h.event.waitForPeers("onAbort", [spectator.index], 1);
    } finally {
        await control.stub.restoreStagedCommitEffectHold().request();
        await releaseDisposal();
    }
}

/**
 * The spectator holds the served base (no final block while it was cut
 * off), so the dry run continues a copy of its own proof. An unrelated peer
 * relays the tail with the tip re-authored by an outsider: the block above
 * the base passes, the tip is rejected, the relayer blacklisted, the sync
 * not synced. The whole proof is rejected: the valid tail block is not
 * merged and the spectator's view stays.
 */
export async function assertRejectedContinuationKeepsView(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, tip, unrelated, baseHeight, forged } =
        await stageRejectedTail(h, {
            finalBlocksWhileCutOff: 0,
            withUnrelatedPeer: true
        });

    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        unrelated!,
        forged,
        forkId,
        tip
    );

    expect(observed.result).to.deep.equal(TAIL_REJECTED);
    expect(observed.rejections).to.deep.equal([TAIL_REJECTION]);
    expect(observed.blacklisted).to.equal(true);
    expect(
        observed.before.latestHeight,
        "premise - the spectator holds the served base"
    ).to.equal(baseHeight);
    expect(observed.replay).to.deep.equal([
        { isAccepted: true, tipHeight: baseHeight + 1 },
        { isAccepted: false, tipHeight: baseHeight + 1 }
    ]);
    expect(
        observed.after,
        "the valid tail block of the rejected proof is not kept"
    ).to.deep.equal(observed.before);
    expect(observed.after.status).to.equal(Status.SYNCED);
    expectNothingEmitted(observed);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * Three participants author two final blocks; the requester (a
 * participant) records the responder's payload then. Two more final blocks
 * follow, so the requester's final point is above that payload's proven
 * end. The responder serves that older payload.
 */
async function stageOlderServedProof(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 0);
    const participants = [0, 1, 2];
    await h.transition.advanceState({
        count: 2,
        waitForPeers: participants,
        waitForFinalization: true
    });
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const requester = h.getPeer(1);
    const older = await servedPayload(h, responder, forkId);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: participants,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: participants });
    for (const index of participants)
        await h.rpcStub.suppressTimeoutCheck(index);
    return {
        forkId,
        requester,
        responder,
        encodedOlder: encodePayload(older),
        olderEnd: proofHeights(older).at(-1)!.at(-1)!
    };
}

/**
 * A valid payload ending below the requester's own final point, with no
 * request target, is no fault: the requester keeps its view (nothing new
 * to replay) and the responder gets no verdict.
 */
export async function assertOlderProofKeepsView(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, requester, responder, encodedOlder, olderEnd } =
        await stageOlderServedProof(h);

    const observed = await observedSyncOnServedPayload(
        h,
        requester,
        responder,
        encodedOlder,
        forkId,
        null
    );

    expect(
        observed.before.finalized!.height,
        "premise - the requester's final point is above the served proof's end"
    ).to.be.greaterThan(olderEnd);
    expect(observed.rejections).to.deep.equal([]);
    expect(observed.blacklisted).to.equal(false);
    expect(observed.replay, "nothing new to replay").to.deep.equal([]);
    expect(observed.after).to.deep.equal(observed.before);
    expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
}

/**
 * The same older payload answers a request whose target is the requester's
 * own head, above the payload's proven end: the request is missed, so the
 * responder is rejected ("proved height is below request") and blacklisted;
 * the requester keeps its view.
 */
export async function assertOlderProofBelowTargetRejected(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, requester, responder, encodedOlder, olderEnd } =
        await stageOlderServedProof(h);
    const target = await latestHeight(h, requester, forkId);
    expect(
        target,
        "premise - the target is above the served proof's end"
    ).to.be.greaterThan(olderEnd);

    const observed = await observedSyncOnServedPayload(
        h,
        requester,
        responder,
        encodedOlder,
        forkId,
        target
    );

    expect(observed.result.verdict).to.equal(SyncVerdict.Rejected);
    expect(observed.rejections).to.deep.equal([
        "proved height is below request"
    ]);
    expect(observed.blacklisted).to.equal(true);
    expect(observed.replay).to.deep.equal([]);
    expect(observed.after).to.deep.equal(observed.before);
}

/**
 * Three participants and a spectator synced before block 0. The
 * participants author two final blocks; peer 0's payload then is recorded.
 * Two more final blocks follow, every peer holds them, and peer 0 posts the
 * fork's snapshot: the chain's anchor is above that payload's proven end.
 * Peer 0 serves the recorded payload to the spectator. With no request
 * target (`isTargeted` false) the older proof is no fault: not synced, no
 * verdict on peer 0, nothing emitted and no abort. With the spectator's own
 * head as the target, the proof misses it: rejected ("proved height is
 * below request"), peer 0 blacklisted, and the spectator, whose offender is
 * a participant, aborts. Either way nothing of the proof is kept.
 */
export async function assertProofBelowChainAnchorJudgedByTarget(
    h: MathPeerTestHarness,
    isTargeted: boolean
): Promise<void> {
    await h.lifecycle.start(3, 0);
    const participants = [0, 1, 2];
    const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: participants,
        waitForFinalization: true
    });
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const older = await servedPayload(h, responder, forkId);
    const olderEnd = proofHeights(older).at(-1)!.at(-1)!;
    await h.transition.advanceState({
        count: 2,
        waitForPeers: participants,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...participants, spectator.index]
    });
    for (const index of participants)
        await h.rpcStub.suppressTimeoutCheck(index);
    await h.transition.postSnapshotWait({ peerIndex: responder.index });
    const anchor = await h.query.getOnChainStateSnapshot();
    expect(anchor.forkID, "premise - the anchor is on the fork").to.equal(
        forkId
    );
    expect(
        anchor.blockHeight,
        "premise - the chain's anchor is above the served proof's end"
    ).to.be.greaterThan(olderEnd);
    const target = isTargeted ? await latestHeight(h, spectator, forkId) : null;

    const observed = await observedSyncOnServedPayload(
        h,
        spectator,
        responder,
        encodePayload(older),
        forkId,
        target
    );

    expect(observed.replay).to.deep.equal([]);
    if (isTargeted) {
        expect(observed.result.verdict).to.equal(SyncVerdict.Rejected);
        expect(observed.rejections).to.deep.equal([
            "proved height is below request"
        ]);
        expect(observed.blacklisted).to.equal(true);
        await expectAbortedWithViewUnchanged(h, spectator, observed);
        return;
    }
    expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Abstained });
    expect(observed.rejections).to.deep.equal([]);
    expect(observed.blacklisted).to.equal(false);
    expect(observed.after).to.deep.equal(observed.before);
    expect(observed.after.status).to.equal(Status.SYNCED);
    expectNothingEmitted(observed);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * {@link withVerifiedSyncHeldBeforeMerge}: a participant asks the spectator
 * for the fork's latest state meanwhile. The answer comes at once from the
 * canonical view (one below the base), never from the unmerged sync; after
 * the merge the spectator serves the synced tip.
 */
export async function assertSyncAnswerDuringUnmergedSyncServesCanonicalView(
    h: MathPeerTestHarness
): Promise<void> {
    let answer: (() => Promise<number>) | undefined;
    const { observed, tip } = await withVerifiedSyncHeldBeforeMerge(
        h,
        async ({ forkId, spectator, responder, baseHeight }) => {
            const asker = h.getPeer(
                [0, 1, 2].find((index) => index !== responder.index)!
            );
            // the tip the spectator's answer proves
            answer = async () => {
                const answered = await requestSyncAnswer(
                    h,
                    asker,
                    spectator,
                    forkId
                );
                expect(answered, "the asker gets a payload").to.not.equal(null);
                return proofHeights(Codec.decode(answered!, Type.SyncPayload))
                    .at(-1)!
                    .at(-1)!;
            };
            expect(await answer()).to.equal(baseHeight - 1);
        }
    );
    expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
    expect(await answer!()).to.equal(tip);
}

/**
 * {@link withVerifiedSyncHeldBeforeMerge}, the spectator a pending
 * participant: its dispute audit of the fork (a participant's dispute, built
 * and not uploaded) runs meanwhile. It does not wait for the sync, and its trusted start (this
 * node's latest final point) is the canonical one, never the unmerged
 * sync's newer final point. The sync then reaches the tip.
 */
export async function assertAuditDuringUnmergedSyncReadsCanonicalView(
    h: MathPeerTestHarness
): Promise<void> {
    const { observed, tip } = await withVerifiedSyncHeldBeforeMerge(
        h,
        async ({ forkId, spectator, responder, baseHeight }) => {
            const finalHeight = await finalPointHeight(h, spectator, forkId);
            expect(
                finalHeight,
                "premise - the sync's final point is above the spectator's own"
            ).to.be.lessThan(baseHeight);
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(
                    responder.index,
                    forkId
                );
            const audited = await runAuditRecordingTrustedStart(
                h,
                spectator,
                forkId,
                dispute,
                auditingData
            );
            expect(audited.outcome).to.equal("returned");
            expect(audited.trustedStartHeights).to.not.have.length(0);
            expect(new Set(audited.trustedStartHeights)).to.deep.equal(
                new Set([finalHeight])
            );
        },
        async (spectator) => {
            await joinAsPendingParticipant(h, spectator.index, [0, 1, 2]);
        }
    );
    expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
    expect(observed.after.latestHeight).to.equal(tip);
}

/**
 * The real dispute audit of `dispute` on `peer`, with the final point the
 * proof held at each read of its trusted start
 * (`AgreementManager.getLocalFinalizedSnapshot`).
 */
async function runAuditRecordingTrustedStart(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId,
    dispute: DisputeStruct,
    auditingData: DisputeAuditingDataStruct
): Promise<{ outcome: string; trustedStartHeights: (number | null)[] }> {
    return h.execOnHost(
        peer,
        async (sm, args) => {
            const agreement = sm.agreementManager;
            const read = agreement.getLocalFinalizedSnapshot;
            const trustedStartHeights: (number | null)[] = [];
            agreement.getLocalFinalizedSnapshot = (fork, chainSnapshot) => {
                if (fork === args.forkId)
                    trustedStartHeights.push(
                        sm.stateProof.getFinalPoint(fork)?.snapshot
                            .blockHeight ?? null
                    );
                return read.call(agreement, fork, chainSnapshot);
            };
            try {
                const run =
                    await sm.p2pManager.localRpc.dispute.runDisputeValidation(
                        args.encodedDispute,
                        { encodedAuditingData: args.encodedAuditingData }
                    );
                return { outcome: run.outcome, trustedStartHeights };
            } finally {
                agreement.getLocalFinalizedSnapshot = read;
            }
        },
        {
            forkId,
            encodedDispute: String(Codec.encode(dispute, Type.Dispute)),
            encodedAuditingData: String(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            )
        },
        { timeoutMs: h.event.protocolEventTimeoutMs() * 3 }
    );
}

/**
 * `asker`'s real sync request to `peer` for the fork's latest state: the
 * encoded payload `peer` answers with, null when it answers that it is
 * still syncing.
 */
async function requestSyncAnswer(
    h: MathPeerTestHarness,
    asker: Peer,
    peer: Peer,
    forkId: ForkId
): Promise<string | null> {
    return h.execOnHost(
        asker,
        async (sm, args) => {
            const response = await sm.p2pManager.remoteRpc.spectateService
                .onSpectateRequest({
                    channelId: sm.channelId,
                    forkId: args.forkId as ForkId
                })
                .request(args.peer, { timeoutMs: args.timeoutMs });
            return "encodedSyncPayload" in response
                ? String(response.encodedSyncPayload)
                : null;
        },
        {
            peer: peer.address,
            forkId,
            timeoutMs: h.event.protocolEventTimeoutMs()
        },
        { timeoutMs: h.event.protocolEventTimeoutMs() }
    );
}

/**
 * A synced spectator, blind to gossip, misses one finalized block. It
 * then retains a block at that height that it signed itself: no
 * validated gossip yields it (the all-participant threshold makes any two
 * signed histories share a signer), so it is appended through the proof
 * module directly. An honest participant's sync payload verifies a
 * different block at that height: the histories conflict and no signer
 * signed both, so nothing is provable. The spectator keeps its view and
 * keeps spectating; the relayer gets no verdict and the sync abstains.
 */
export async function assertUnprovableConflictingHistoryAbstains(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, conflictHeight } =
        await stageSpectatorRetainingConflictingBlock(h);

    const outcome = await observedSync(
        h,
        spectator,
        responder.address,
        forkId,
        await latestHeight(h, responder, forkId)
    );

    expect(outcome.result).to.deep.equal({ verdict: SyncVerdict.Abstained });
    expect(
        outcome.conflictHeights,
        "the walk-verified history conflicts at the retained block"
    ).to.deep.equal([conflictHeight]);
    expect(outcome.rejections).to.deep.equal([]);
    expect(outcome.blacklisted).to.equal(false);
    expect(outcome.after).to.deep.equal(outcome.before);
    expect(outcome.after.status).to.equal(Status.SYNCED);
    expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * {@link stageSpectatorRetainingConflictingBlock}: the honest participant's
 * real payload, which verifies a history conflicting with the spectator's
 * retained block, is served for an explicit target above the height it
 * proves. The missed target is judged first: rejected for "proved height
 * is below request", the relayer blacklisted, the conflict never checked. The
 * relayer is a participant, so the spectator aborts.
 */
export async function assertConflictingHistoryMissingTargetRejected(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, conflictHeight, payload } =
        await stageSpectatorRetainingConflictingBlock(h);
    const provenHeight = proofHeights(payload).at(-1)!.at(-1)!;
    // premise - the payload proves the conflicting height and stops below
    // the target
    expect(provenHeight).to.be.at.least(conflictHeight);
    const target = provenHeight + 10;

    const outcome = await observedSyncOnServedPayload(
        h,
        spectator,
        responder,
        encodePayload(payload),
        forkId,
        target
    );

    expect(outcome.result.verdict).to.equal(SyncVerdict.Rejected);
    expect(outcome.rejections).to.deep.equal([
        "proved height is below request"
    ]);
    expect(outcome.blacklisted).to.equal(true);
    expect(
        outcome.conflictHeights,
        "judged before the conflict check"
    ).to.deep.equal([]);
    await expectAbortedWithViewUnchanged(h, spectator, outcome);
}

/**
 * Three participants and a synced spectator; the honest responder's
 * payload of the fork is served while the fork is undisputed. A
 * participant's self-removal dispute then lands on chain (every
 * participant's reduction attempt held), which the spectator's event
 * pipeline does not learn. The payload is served for the fork with an
 * explicit target above the height it proves. The sync's chain view shows
 * the active dispute on the latest fork the payload lists: the spectator
 * aborts at once, before the missed target or any other check, with no
 * verdict on the relayer.
 */
export async function assertActiveDisputeAbortsSpectatorBeforeMissingTarget(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 1);
    const participants = [0, 1, 2];
    for (const index of participants)
        await h.rpcStub.suppressTimeoutCheck(index);
    const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...participants, spectator.index]
    });
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const payload = await servedPayload(h, responder, forkId);
    const provenHeight = proofHeights(payload).at(-1)!.at(-1)!;
    const attempts = await Promise.all(
        participants.map((index) =>
            h.rpcStub.holdReductionAttempt(index, "attempt")
        )
    );
    // held until the abort disposes the spectator
    await h.rpcStub.holdDisputeCommittedEvents(spectator.index, {
        passFirst: false
    });
    try {
        await openSelfRemovalDispute(h);
        expect(
            {
                isDisputedOnChain: await h.channelManager.isForkDisputed(
                    h.channelId,
                    forkId
                ),
                status: await h.control(spectator).query.getStatus().request()
            },
            "premise - the chain disputes the fork, which the spectator does not know"
        ).to.deep.equal({ isDisputedOnChain: true, status: Status.SYNCED });

        const observed = await observedSyncOnServedPayload(
            h,
            spectator,
            responder,
            encodePayload(payload),
            forkId,
            provenHeight + 10
        );

        expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Aborted });
        expect(observed.rejections).to.deep.equal([]);
        expect(observed.blacklisted).to.equal(false);
        await expectAbortedWithViewUnchanged(h, spectator, observed);
    } finally {
        for (const attempt of attempts) await attempt.release();
    }
}

/**
 * A synced spectator, blind to gossip, misses one finalized block. It
 * then retains a block at that height that it signed itself: no
 * validated gossip yields it (the all-participant threshold makes any two
 * signed histories share a signer), so it is appended through the proof
 * module directly. An honest participant's payload (served, returned)
 * verifies a different block at that height: the histories conflict and
 * no signer signed both.
 */
async function stageSpectatorRetainingConflictingBlock(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 1);
    const participants = [0, 1, 2];
    for (const index of participants)
        await h.rpcStub.suppressTimeoutCheck(index);
    const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...participants, spectator.index]
    });
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    await h.rpcStub.dropNetworkConfirmations(spectator.index);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: participants,
        waitForFinalization: true
    });

    const spectatorTip = await latestHeight(h, spectator, forkId);
    const conflictHeight = spectatorTip + 1;
    const payload = await servedPayload(h, responder, forkId);
    // premise - the payload serves another block at that height
    expect(proofHeights(payload).flat()).to.include(conflictHeight);

    await retainOwnBlockAboveTip(h, spectator, forkId);
    expect(
        await latestHeight(h, spectator, forkId),
        "the spectator retains its own block above its tip"
    ).to.equal(conflictHeight);
    return { forkId, spectator, responder, conflictHeight, payload };
}

/**
 * The spectator retains a block above its tip that it signed itself, with
 * its tip's snapshot and state: no validated gossip yields it, so it is
 * appended through the proof module directly.
 */
export async function retainOwnBlockAboveTip(
    h: MathPeerTestHarness,
    spectator: Peer,
    forkId: ForkId
): Promise<void> {
    const spectatorTip = await latestHeight(h, spectator, forkId);
    const conflictHeight = spectatorTip + 1;
    const tip = await h
        .control(spectator)
        .query.getBlockByHeight(forkId, spectatorTip)
        .request();
    const tipStruct = Codec.decode(
        Codec.decode(tip!.encodedSignedBlock, Type.SignedBlock).encodedBlock,
        Type.Block
    ) as BlockStruct;
    const retained = factory.block({
        ...tipStruct,
        previousBlockHash: tip!.hash,
        // the snapshot appended with it: the spectator's tip snapshot
        header: {
            participant: spectator.address,
            transactionCnt: conflictHeight
        }
    });
    const confirmation = Codec.decode(
        await factory.encodeAuthoredConfirmation(retained, spectator.signer),
        Type.BlockConfirmation
    ) as BlockConfirmationStruct;
    await h.execOnHost(
        spectator,
        (sm, args) => {
            const held = sm.stateProof.getTip(args.forkId)!;
            const BlockClass = held.block.constructor as typeof Block;
            sm.stateProof.append(
                BlockClass.fromBlockConfirmation(args.confirmation),
                held.snapshot,
                held.state
            );
            return true;
        },
        { forkId, confirmation }
    );
}

/**
 * The payload with an outsider's block appended to its unfinalized tail:
 * well-formed and linked to the served tip, so the walk accepts it (the walk
 * does not judge the tail's authors) and the pipeline rejects it.
 */
async function withOutsiderBlockAppended(
    payload: SyncPayload
): Promise<string> {
    const tip = lastBlock(payload);
    const struct = Codec.decode(
        tip.signedBlock.encodedBlock,
        Type.Block
    ) as BlockStruct;
    const outsider = ethers.Wallet.createRandom();
    const appended = factory.block({
        ...struct,
        previousBlockHash: Block.fromBlockConfirmation(tip).hash,
        header: {
            participant: outsider.address,
            transactionCnt:
                BigInt(struct.transaction.header.transactionCnt) + 1n
        }
    });
    const milestones = payload.stateProof.milestones;
    return encodePayload({
        ...payload,
        stateProof: {
            milestones: [
                ...milestones.slice(0, -1),
                {
                    blockConfirmations: [
                        ...milestones.at(-1)!.blockConfirmations,
                        Codec.decode(
                            await factory.encodeAuthoredConfirmation(
                                appended,
                                outsider
                            ),
                            Type.BlockConfirmation
                        )
                    ]
                }
            ]
        }
    });
}

/**
 * A disputed fork reduced on chain. The lagging participant (a successor
 * participant that does not author the successor's block 1) keeps its
 * reduction timers held, is blind to gossip and to the chain's events, so
 * it stays on the disputed fork. Every honest peer's fork adoption post is
 * parked at its send, so the chain's anchor stays on the disputed fork.
 * The source (peer 0) reduces, the other
 * honest peers follow the chain's commit, and the successor's first writer
 * authors block 1 above the deterministic block zero. Returns the source's
 * successor payload with an outsider's block appended to its tail, which
 * the dry run of the participant's sync rejects after block 1.
 */
async function stageLaggingParticipantOnReducedFork(h: MathPeerTestHarness) {
    const { sourceForkId, maliciousPeerIndex } =
        await h.scenario.stageReducibleDisputedFork();
    const source = h.getPeer(0);
    const honest = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== maliciousPeerIndex);
    for (const index of honest) await h.rpcStub.suppressTimeoutCheck(index);
    // the successor's writer order is the disputed fork's after the
    // malicious participant's removal: read once the source installed it
    const candidates = honest.filter((index) => index !== source.index);
    const blind = await Promise.all(
        candidates.map(async (index) => {
            await h
                .control(h.getPeer(index))
                .validation.clearChannelListener()
                .request();
            return h.rpcStub.dropNetworkConfirmations(index);
        })
    );
    // the chain's anchor stays on the disputed fork: a successor post
    // reaching the chain before the participant's sync would make the
    // sync's on-chain snapshot step reduce the participant itself
    for (const index of honest)
        await h
            .control(h.getPeer(index))
            .stub.stubHoldSnapshotPostSend(true)
            .request();
    const releaseAdoptionPosts = async () => {
        for (const index of honest)
            await h
                .control(h.getPeer(index))
                .stub.restoreSnapshotPostSend()
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    };
    await h.control(source).stub.startTryReduce(sourceForkId).request();
    const successor = await waitForForkChange(h, source.index, sourceForkId);
    // a reducer installs its successor before its reduce transaction is
    // mined: the chain's record of the reduction is awaited
    await waitFor(
        async () =>
            (await h.query.reducedForkOnChain(sourceForkId)) === successor,
        h.event.protocolEventTimeoutMs()
    );
    const [firstWriter] = await nextWriters(h, source.index, 1);
    const participant = h.getPeer(
        candidates.find((index) => index !== firstWriter)!
    );
    // every other honest peer follows the chain's commit
    for (const [offset, index] of candidates.entries()) {
        if (index === participant.index) continue;
        await blind[offset]();
        await h
            .control(h.getPeer(index))
            .validation.restoreChannelListener()
            .request();
        await h
            .control(h.getPeer(index))
            .stub.startTryReduce(sourceForkId)
            .request();
        await waitForForkChange(h, index, sourceForkId);
    }
    await h.transition.submit(
        h.getPeer(firstWriter),
        (contract) => contract.add(1),
        {
            waitForTurn: true,
            waitForSync: false
        }
    );
    // the source's served tail ends at the first produced block, block 1
    await waitFor(
        async () => (await latestHeight(h, source, successor)) === 1,
        h.event.protocolEventTimeoutMs()
    );
    const control = h.control(participant);
    // premise - the participant is still on the disputed fork, as a participant
    expect(await control.query.getForkId().request()).to.equal(sourceForkId);
    expect(await control.query.getStatus().request()).to.equal(
        Status.PARTICIPATING
    );
    const forged = await withOutsiderBlockAppended(
        await servedPayload(h, source, successor)
    );
    return {
        sourceForkId,
        successor,
        source,
        participant,
        forged,
        maliciousPeerIndex,
        releaseAdoptionPosts
    };
}

/**
 * {@link stageLaggingParticipantOnReducedFork}: the source serves the
 * successor with the outsider's block: the dry run accepts block 1 and
 * rejects the outsider's block. The sync is not synced and the relayer is
 * rejected and blacklisted; the participant stays on the disputed fork with
 * its proof, VM and status, holds nothing of the successor, signed and
 * broadcast nothing, and does not abort.
 */
export async function assertRejectedSuccessorTailKeepsPriorFork(
    h: MathPeerTestHarness
): Promise<void> {
    const {
        releaseAdoptionPosts,
        sourceForkId,
        successor,
        source,
        participant,
        forged
    } = await stageLaggingParticipantOnReducedFork(h);
    const hostErrors = recordHostErrors(participant);
    try {
        const observed = await observedSyncOnServedPayload(
            h,
            participant,
            source,
            forged,
            successor,
            1
        );
        expect(observed.result).to.deep.equal(TAIL_REJECTED);
        expect(observed.rejections).to.deep.equal([TAIL_REJECTION]);
        expect(
            observed.replay,
            "premise - the dry run appended block 1 of the successor before the rejection"
        ).to.deep.equal([
            { isAccepted: true, tipHeight: 1 },
            { isAccepted: false, tipHeight: 1 }
        ]);
        expect(observed.blacklisted).to.equal(true);
        expect(observed.after).to.deep.equal(observed.before);
        expect(observed.after.forkId).to.equal(sourceForkId);
        expect(observed.after.status).to.equal(Status.PARTICIPATING);
        expect(
            observed.after.latestHeight,
            "nothing of the successor is held"
        ).to.equal(null);
        expectNothingEmitted(observed);
        expect(participant.eventSpies.onAbort?.called ?? false).to.equal(false);
        expect(hostErrors.errors).to.deep.equal([]);
    } finally {
        await releaseAdoptionPosts();
        hostErrors.remove();
    }
}

/**
 * {@link stageLaggingParticipantOnReducedFork}: the participant syncs the
 * successor from the source, served honestly; the sync passed its dry run
 * and is held before its merge while `during` runs. Released, it reaches
 * block 1 of the successor with no abort and no fatal error, and the
 * disputed fork is deleted at its cleanup boundary.
 */
async function withVerifiedSuccessorSyncHeldBeforeMerge(
    h: MathPeerTestHarness,
    during: (staged: {
        sourceForkId: ForkId;
        successor: ForkId;
        source: Peer;
        participant: Peer;
        maliciousPeerIndex: number;
    }) => Promise<void>
): Promise<void> {
    const { releaseAdoptionPosts, ...staged } =
        await stageLaggingParticipantOnReducedFork(h);
    const { sourceForkId, successor, source, participant } = staged;
    const { stub, query } = h.control(participant);
    const hostErrors = recordHostErrors(participant);
    await stub.holdSyncAtomicEntry().request();
    try {
        const sync = syncFromResponder(h, participant, source, successor, 1);
        await waitFor(
            async () =>
                (await stub.getSyncAtomicEntryEntered().request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            await h.execOnHost(
                participant,
                (sm, args) => ({
                    forkId: sm.forkId,
                    isSuccessorHeld: sm.stateProof.holdsFork(args.successor),
                    isSuccessorGenesisHeld:
                        sm.stateProof.getGenesis(args.successor) !== undefined
                }),
                { successor }
            ),
            "the unmerged sync is not visible: the disputed fork stays active"
        ).to.deep.equal({
            forkId: sourceForkId,
            isSuccessorHeld: false,
            isSuccessorGenesisHeld: false
        });
        await during(staged);
        await stub.releaseSyncAtomicEntry().request();
        expect(await sync).to.deep.equal({
            synced: true,
            rejections: [],
            blacklisted: false,
            latestHeight: 1
        });
        expect(await query.getForkId().request()).to.equal(successor);
        await waitFor(
            async () =>
                (await query.getLatestBlockHeight(sourceForkId).request()) ===
                null,
            h.event.protocolEventTimeoutMs()
        );
        expect(participant.eventSpies.onAbort?.called ?? false).to.equal(false);
        expect(hostErrors.errors).to.deep.equal([]);
    } finally {
        await stub.releaseSyncAtomicEntry().request();
        await releaseAdoptionPosts();
        hostErrors.remove();
    }
}

/**
 * {@link withVerifiedSuccessorSyncHeldBeforeMerge}: the chain's final
 * reduction event of the disputed fork reaches the participant meanwhile;
 * it has no reduction of that fork of its own. The unmerged sync does not
 * change what the handler sees: the participant reduces the disputed fork
 * itself and installs the successor. The held sync then merges into that
 * fork.
 */
export async function assertReductionOfPriorForkDuringUnmergedSuccessorSync(
    h: MathPeerTestHarness
): Promise<void> {
    await withVerifiedSuccessorSyncHeldBeforeMerge(
        h,
        async ({ sourceForkId, successor, participant }) => {
            const { stub, query } = h.control(participant);
            expect(
                await query.getCompletedReductionForkId(sourceForkId).request(),
                "premise - the participant has no reduction of the disputed fork"
            ).to.equal(null);
            expect(
                await stub.deliverReducedResultEvents(sourceForkId).request(),
                "premise - the chain's reduction event reaches the participant"
            ).to.equal(1);
            expect(
                await waitForForkChange(h, participant.index, sourceForkId)
            ).to.equal(successor);
            await stub.awaitDeliveredReducedResultEvents().request();
        }
    );
}

/**
 * {@link withVerifiedSuccessorSyncHeldBeforeMerge}: another honest peer (the
 * asker, on the successor) asks the participant for the latest state
 * meanwhile. The participant is still on the disputed fork, whose reduction
 * is final on chain, and does not hold the successor: it computes the
 * successor from the disputed fork's window and serves it. The asker syncs
 * and neither side blacklists the other.
 */
export async function assertSyncAnswerDuringUnmergedSuccessorSync(
    h: MathPeerTestHarness
): Promise<void> {
    await withVerifiedSuccessorSyncHeldBeforeMerge(
        h,
        async ({ successor, source, participant, maliciousPeerIndex }) => {
            const asker = h.peers.find(
                (peer) =>
                    ![
                        source.index,
                        participant.index,
                        maliciousPeerIndex
                    ].includes(peer.index)
            )!;
            expect(
                await h.execOnHost(
                    asker,
                    (sm, args) =>
                        sm.p2pManager.localRpc.spectateService.requestSync(
                            args.responder,
                            sm.channelId
                        ),
                    { responder: participant.address }
                )
            ).to.deep.equal({
                verdict: SyncVerdict.Verified,
                provenForkId: successor
            });
            for (const [from, to] of [
                [asker, participant],
                [participant, asker]
            ])
                expect(
                    await h
                        .control(from)
                        .query.isBlacklisted(to.address)
                        .request()
                ).to.equal(false);
        }
    );
}

/**
 * {@link stageLaggingParticipantOnReducedFork}: the participant starts its
 * own reduction of the disputed fork, its candidate computation held. It
 * then syncs the successor from the source, served honestly: the disputed
 * fork is no longer active. The computation is released finding no
 * candidate (the executor's "data unavailable" branch): the reduction
 * stands down. No abort, no fatal reduction error; the participant stays on
 * the successor.
 */
export async function assertMissingReductionCandidateAfterSuccessorSyncStandsDown(
    h: MathPeerTestHarness
): Promise<void> {
    const {
        releaseAdoptionPosts,
        sourceForkId,
        successor,
        source,
        participant
    } = await stageLaggingParticipantOnReducedFork(h);
    const { stub, query } = h.control(participant);
    const hostErrors = recordHostErrors(participant);
    const compute = await h.rpcStub.holdReductionAttempt(
        participant.index,
        "compute",
        "undefined"
    );
    try {
        await stub.startTryReduce(sourceForkId).request();
        await waitFor(
            async () => (await compute.entered()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            await syncFromResponder(h, participant, source, successor, 1)
        ).to.deep.equal({
            synced: true,
            rejections: [],
            blacklisted: false,
            latestHeight: 1
        });
        await compute.release();
        // the parked posts are detached work of the other reducers
        await releaseAdoptionPosts();
        await MathTestSession.settleDetached();
        expect(await query.getForkId().request()).to.equal(successor);
        expect(participant.eventSpies.onAbort?.called ?? false).to.equal(false);
        expect(hostErrors.errors).to.deep.equal([]);
    } finally {
        await compute.release();
        await releaseAdoptionPosts();
        hostErrors.remove();
    }
}

/**
 * {@link stageLaggingParticipantOnReducedFork}: an audit keeps the
 * successor's genesis with its full state as a state a reduction may
 * select (`keepReductionState`). The participant then syncs the successor
 * with the outsider's block: the sync is rejected. It holds no proof of the
 * successor, the audit result keeps its genesis and full state, and the
 * audited genesis alone does not make the successor a fork it left
 * (`ValidationService.isKnownStaleForkLocally`).
 */
export async function assertAuditResultSurvivesRejectedSuccessorSync(
    h: MathPeerTestHarness
): Promise<void> {
    const { releaseAdoptionPosts, successor, source, participant, forged } =
        await stageLaggingParticipantOnReducedFork(h);
    const { encodedGenesis, state } = await h.execOnHost(
        source,
        (sm, args) => {
            const genesis = sm.stateProof.getGenesis(args.successor)!;
            return {
                encodedGenesis: String(genesis.encode()),
                state: String(
                    sm.stateProof.getFullState(genesis.stateMachineStateHash) ??
                        ""
                )
            };
        },
        { successor }
    );
    expect(
        state,
        "premise - the source still holds the genesis state"
    ).to.not.equal("");
    const readAudit = () =>
        h.execOnHost(
            participant,
            (sm, args) => {
                const { stateProof } = sm;
                const [audited] = sm.storage.auditResults.getSnapshotHashes(
                    args.successor
                );
                const held =
                    audited &&
                    stateProof.getReductionState(args.successor, audited);
                return {
                    hasProof: stateProof.hasProof(args.successor),
                    auditedForkId: held ? String(held.snapshot.forkID) : null,
                    auditedState: held ? String(held.state) : null,
                    isKnownStale: sm.validationService.isKnownStaleForkLocally(
                        args.successor
                    )
                };
            },
            { successor }
        );
    try {
        await h.execOnHost(
            participant,
            (sm, args) => {
                const SnapshotClass = sm.stateProof.getTip(sm.forkId)!.snapshot
                    .constructor as typeof StateSnapshot;
                sm.stateProof.keepReductionState(
                    SnapshotClass.decode(args.encodedGenesis as Bytes),
                    args.state as Bytes
                );
                return true;
            },
            { encodedGenesis, state }
        );
        const audited = {
            hasProof: false,
            auditedForkId: successor,
            auditedState: state,
            isKnownStale: false
        };
        expect(await readAudit()).to.deep.equal(audited);

        const observed = await observedSyncOnServedPayload(
            h,
            participant,
            source,
            forged,
            successor,
            1
        );
        expect(observed.result).to.deep.equal(TAIL_REJECTED);
        expect(await readAudit()).to.deep.equal(audited);
    } finally {
        await releaseAdoptionPosts();
    }
}

/** Waits until the peer leaves `forkId`; returns the fork it is on then. */
async function waitForForkChange(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<ForkId> {
    const query = h.control(h.getPeer(peerIndex)).query;
    let current = forkId;
    await waitFor(async () => {
        current = (await query.getForkId().request()) as ForkId;
        return current !== forkId;
    }, h.event.protocolEventTimeoutMs());
    return current;
}
