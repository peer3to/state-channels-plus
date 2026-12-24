// @spec-test-coverage-ignore: proof-owner staging shared by mapped AgreementManager and snapshot-update tests
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import type StateSnapshot from "@/models/StateSnapshot";
import {
    type BuiltStateProof,
    ProofScope
} from "@/stateProof/StateProofModule";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { BlockHeight, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import { chainSnapshot } from "@test/fixtures/MilestoneSyncStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { waitFor } from "@test/utils/waitFor";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { expect } from "chai";
import { ethers } from "ethers";

/** A snapshot projection: its hash, height, fork and state-machine state hash. */
export type SnapshotRef = {
    hash: string;
    height: number;
    forkId: string;
    stateHash: string;
};

/** One tier's walk of a proof (`AgreementManager.ProofTierWalk`). */
export type TierWalkView = {
    tier: string;
    /** null: the tier walked from the fork genesis */
    start: SnapshotRef | null;
    valid: boolean;
    snapshotMismatch: boolean;
    finalized: SnapshotRef;
    replayBlockIndex: number;
};

/** A proof the state-proof module keeps, with the chain's walk of it. */
export type BuiltProofView = {
    /** the proof itself, strings only */
    stateProof: StateProofStruct;
    milestoneHeights: number[][];
    /** per milestone, per block: the author and confirmation signers */
    milestoneSigners: string[][][];
    /** per milestone: the participants of its first block's snapshot */
    milestoneParticipants: string[][];
    start: SnapshotRef;
    startParticipants: string[];
    genesisHash: string;
    finalized: SnapshotRef;
    chainWalk: TierWalkView;
};

/** A strings-only copy of an encoded block confirmation. */
export function decodeConfirmation(encoded: string): BlockConfirmationStruct {
    const decoded = Codec.decode(encoded, Type.BlockConfirmation);
    return {
        signedBlock: {
            encodedBlock: String(decoded.signedBlock.encodedBlock),
            signature: String(decoded.signedBlock.signature)
        },
        signatures: [...decoded.signatures].map(String)
    };
}

/**
 * The peer's maintained proof (`StateProofModule.getProof`, through the tip
 * or of the final point alone), cut to `height` inside the kept unfinalized
 * tail, and the chain tier's walk of it. `thrown` carries a construction
 * error, a proof not held or provable, or a height outside the kept tail;
 * nothing else is returned then.
 */
export async function tryBuildProofView(
    h: MathPeerTestHarness,
    peerIndex: number,
    options: {
        forkId?: ForkId;
        height?: BlockHeight;
        finalizedOnly?: boolean;
    } = {}
): Promise<{ thrown: string | null; view: BuiltProofView | null }> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const am = sm.agreementManager;
            const forkId = args.forkId ?? sm.forkId;
            const ref = (snapshot: StateSnapshot) => ({
                hash: String(snapshot.hash),
                height: Number(snapshot.blockHeight),
                forkId: String(snapshot.forkID),
                stateHash: String(snapshot.snapshotData.stateMachineStateHash)
            });
            let built: BuiltStateProof | undefined;
            try {
                built = sm.stateProof.getProof(forkId, args.scope);
            } catch (error) {
                return {
                    thrown:
                        error instanceof Error ? error.message : String(error),
                    view: null
                };
            }
            if (!built)
                return {
                    thrown: `no provable proof of fork ${forkId}`,
                    view: null
                };
            // a height below the tip cuts the kept unfinalized tail
            if (args.height !== null && args.height !== built.blockHeight) {
                const heightOf = (confirmation: BlockConfirmationStruct) =>
                    am.getLatestBlockFromStateProof({
                        milestones: [{ blockConfirmations: [confirmation] }]
                    })!.height;
                const last = built.stateProof.milestones.at(-1)!;
                if (
                    args.height < heightOf(last.blockConfirmations[0]) ||
                    args.height > built.blockHeight
                )
                    return {
                        thrown: `height ${args.height} of fork ${forkId} is outside the kept tail`,
                        view: null
                    };
                const height = args.height;
                built = {
                    ...built,
                    blockHeight: height,
                    stateProof: {
                        milestones: [
                            ...built.stateProof.milestones.slice(0, -1),
                            {
                                blockConfirmations:
                                    last.blockConfirmations.filter(
                                        (confirmation) =>
                                            heightOf(confirmation) <= height
                                    )
                            }
                        ]
                    }
                };
            }
            const proof = built;
            const chain = await am.walkFromChainAnchor(
                forkId,
                proof.stateProof,
                proof.evidence
            );
            const blocksOf = (milestone: {
                blockConfirmations: BlockConfirmationStruct[];
            }) =>
                milestone.blockConfirmations.map(
                    (confirmation) =>
                        am.getLatestBlockFromStateProof({
                            milestones: [{ blockConfirmations: [confirmation] }]
                        })!
                );
            const genesis = sm.stateProof.getGenesis(forkId)!;
            const milestoneSnapshots = proof.stateProof.milestones.map(
                (milestone) =>
                    sm.stateProof.getSnapshot(
                        blocksOf(milestone)[0].stateSnapshotHash
                    )
            );
            return {
                thrown: null,
                view: {
                    stateProof: {
                        milestones: proof.stateProof.milestones.map(
                            (milestone) => ({
                                blockConfirmations:
                                    milestone.blockConfirmations.map(
                                        (confirmation) => ({
                                            signedBlock: {
                                                encodedBlock: String(
                                                    confirmation.signedBlock
                                                        .encodedBlock
                                                ),
                                                signature: String(
                                                    confirmation.signedBlock
                                                        .signature
                                                )
                                            },
                                            signatures:
                                                confirmation.signatures.map(
                                                    String
                                                )
                                        })
                                    )
                            })
                        )
                    },
                    milestoneHeights: proof.stateProof.milestones.map(
                        (milestone) =>
                            blocksOf(milestone).map((block) =>
                                Number(block.height)
                            )
                    ),
                    milestoneSigners: proof.stateProof.milestones.map(
                        (milestone) =>
                            blocksOf(milestone).map((block) =>
                                [...block.allSignerAddresses].map(String)
                            )
                    ),
                    milestoneParticipants: milestoneSnapshots.map((snapshot) =>
                        (snapshot?.snapshotData.participants ?? []).map(String)
                    ),
                    // the proof's start: the chain's anchor, else the fork genesis
                    start: ref(chain.start),
                    startParticipants:
                        chain.start.snapshotData.participants.map(String),
                    genesisHash: String(genesis.hash),
                    finalized: ref(proof.finalizedSnapshot),
                    chainWalk: {
                        tier: String(chain.tier),
                        start: chain.start ? ref(chain.start) : null,
                        valid: chain.valid,
                        snapshotMismatch: chain.snapshotMismatch,
                        finalized: ref(chain.finalizedSnapshot),
                        replayBlockIndex: chain.replayBlockIndex
                    }
                }
            };
        },
        {
            forkId: options.forkId ?? null,
            height: options.height ?? null,
            scope: options.finalizedOnly ? ProofScope.Final : ProofScope.Tip
        }
    );
}

/** {@link tryBuildProofView} that must succeed. */
export async function buildProofView(
    h: MathPeerTestHarness,
    peerIndex: number,
    options: {
        forkId?: ForkId;
        height?: BlockHeight;
        finalizedOnly?: boolean;
    } = {}
): Promise<BuiltProofView> {
    const { thrown, view } = await tryBuildProofView(h, peerIndex, options);
    if (thrown !== null || !view)
        throw new Error(`buildStateProof threw: ${thrown}`);
    return view;
}

/**
 * Every tier walk `walkStateProofTiers` yields for `stateProof` on the peer,
 * with the walk evidence read from the peer's storage (`getStoredEvidence`).
 */
export async function walkAllTiersView(
    h: MathPeerTestHarness,
    peerIndex: number,
    stateProof: StateProofStruct,
    forkId?: ForkId
): Promise<TierWalkView[]> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const am = sm.agreementManager;
            const fork = args.forkId ?? sm.forkId;
            const ref = (snapshot: StateSnapshot) => ({
                hash: String(snapshot.hash),
                height: Number(snapshot.blockHeight),
                forkId: String(snapshot.forkID),
                stateHash: String(snapshot.snapshotData.stateMachineStateHash)
            });
            const walks = [];
            const chain = await am.readChainSnapshot();
            const { evidence, localFinalized } = {
                evidence: am.getStoredEvidence(fork, args.stateProof),
                localFinalized: am.getLocalFinalizedSnapshot(fork, chain)
            };
            for await (const walk of am.walkStateProofTiers(
                fork,
                args.stateProof,
                evidence,
                localFinalized
            ))
                walks.push({
                    tier: String(walk.tier),
                    start: walk.start ? ref(walk.start) : null,
                    valid: walk.valid,
                    snapshotMismatch: walk.snapshotMismatch,
                    finalized: ref(walk.finalizedSnapshot),
                    replayBlockIndex: walk.replayBlockIndex
                });
            return walks;
        },
        { stateProof, forkId: forkId ?? null }
    );
}

/**
 * `verifyStateProof` on the peer with the evidence from its storage: the
 * accepted (or the chain's) walk, or the error it threw.
 */
export async function verifyProofView(
    h: MathPeerTestHarness,
    peerIndex: number,
    stateProof: StateProofStruct,
    forkId?: ForkId
): Promise<{ walk: TierWalkView | null; thrown: string | null }> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const am = sm.agreementManager;
            const fork = args.forkId ?? sm.forkId;
            const ref = (snapshot: StateSnapshot) => ({
                hash: String(snapshot.hash),
                height: Number(snapshot.blockHeight),
                forkId: String(snapshot.forkID),
                stateHash: String(snapshot.snapshotData.stateMachineStateHash)
            });
            try {
                const chain = await am.readChainSnapshot();
                const { evidence, localFinalized } = {
                    evidence: am.getStoredEvidence(fork, args.stateProof),
                    localFinalized: am.getLocalFinalizedSnapshot(fork, chain)
                };
                const walk = await am.verifyStateProof(
                    fork,
                    args.stateProof,
                    evidence,
                    localFinalized
                );
                return {
                    thrown: null,
                    walk: {
                        tier: String(walk.tier),
                        start: walk.start ? ref(walk.start) : null,
                        valid: walk.valid,
                        snapshotMismatch: walk.snapshotMismatch,
                        finalized: ref(walk.finalizedSnapshot),
                        replayBlockIndex: walk.replayBlockIndex
                    }
                };
            } catch (error) {
                return {
                    thrown:
                        error instanceof Error ? error.message : String(error),
                    walk: null
                };
            }
        },
        { stateProof, forkId: forkId ?? null }
    );
}

/** `getLocalFinalizedSnapshot` on the peer: the tier-1 start, or null. */
export async function localFinalizedView(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId?: ForkId
): Promise<SnapshotRef | null> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const chainSnapshot = await sm.agreementManager.readChainSnapshot();
            const snapshot = sm.agreementManager.getLocalFinalizedSnapshot(
                args.forkId ?? sm.forkId,
                chainSnapshot
            );
            return snapshot
                ? {
                      hash: String(snapshot.hash),
                      height: Number(snapshot.blockHeight),
                      forkId: String(snapshot.forkID),
                      stateHash: String(
                          snapshot.snapshotData.stateMachineStateHash
                      )
                  }
                : null;
        },
        { forkId: forkId ?? null }
    );
}

/**
 * The same-fork snapshot-update preparation on the peer
 * (`prepareUpdateSnapshotSameFork`): calldata count, target and proof shape.
 */
export async function prepareSameForkView(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<{
    canPost: boolean;
    callDataCount: number;
    expectedSnapshotHash: string | null;
    milestoneHeights: number[][];
}> {
    return h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const prepared = await sm.snapshotUpdateService[
            "prepareUpdateSnapshotSameFork"
        ](sm.forkId, await sm.agreementManager.readChainSnapshot());
        const [callData] = prepared.callData;
        const milestones = callData
            ? sm.stateChannelManagerContract.interface.decodeFunctionData(
                  "updateStateSnapshotSameFork",
                  callData
              )[1]
            : [];
        return {
            canPost: prepared.canPost,
            callDataCount: prepared.callData.length,
            expectedSnapshotHash: prepared.expectedSnapshot
                ? String(prepared.expectedSnapshot.hash)
                : null,
            milestoneHeights: [...milestones].map((milestone) =>
                [...milestone.blockConfirmations].map((confirmation) =>
                    Number(
                        sm.agreementManager.getLatestBlockFromStateProof({
                            milestones: [{ blockConfirmations: [confirmation] }]
                        })!.height
                    )
                )
            )
        };
    });
}

/**
 * `postStateSnapshotWait` on the peer: "posted" once it resolved, or the
 * custom error name of the chain's revert.
 */
export async function postSnapshotFrom(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<string> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, _, { tryDecodeCustomError }) => {
            try {
                await sm.snapshotUpdateService.postStateSnapshotWait(sm.forkId);
                return "posted";
            } catch (error) {
                const name = tryDecodeCustomError(error)?.name;
                if (!name) throw error;
                return name;
            }
        }
    );
}

/**
 * The proof growth's snapshot post on the peer's active fork, as its
 * trigger runs it: "resolved" once the post ended (a chain refusal ends it
 * quietly).
 */
export async function postFinalSnapshotFrom(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<string> {
    return h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        await sm["postGrowthSnapshot"](sm.forkId);
        return "resolved";
    });
}

/**
 * Strips the signatures from the final proof the peer's snapshot posts read,
 * so the chain refuses each post as an invalid state proof. Returns the
 * restore.
 */
export async function stripFinalProofSignatures(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<() => Promise<void>> {
    const peer = h.getPeer(peerIndex);
    await h.execOnHost(peer, (sm) => {
        const agreement = sm.agreementManager;
        const getFinalProof = agreement.getFinalProof.bind(agreement);
        Object.defineProperty(agreement, "getFinalProof", {
            configurable: true,
            value: (forkId: ForkId) => {
                const built = getFinalProof(forkId);
                if (!built) throw new Error(`No final proof of fork ${forkId}`);
                const stateProof = built.finalProof.stateProof;
                const milestones = stateProof.milestones.map((milestone) => ({
                    ...milestone,
                    blockConfirmations: milestone.blockConfirmations.map(
                        (confirmation) => ({
                            ...confirmation,
                            signatures: []
                        })
                    )
                }));
                return {
                    ...built,
                    finalProof: {
                        ...built.finalProof,
                        stateProof: { ...stateProof, milestones }
                    }
                };
            }
        });
        return true;
    });
    return async () => {
        await h.execOnHost(peer, (sm) =>
            Reflect.deleteProperty(sm.agreementManager, "getFinalProof")
        );
    };
}

/**
 * The service's own snapshot post with the final proof's signatures
 * stripped ({@link stripFinalProofSignatures}), not the growth trigger's,
 * which only logs a refusal. Resolves with the custom error name of the
 * refusal it rejected with ("posted" when it did not reject).
 */
export async function postStrippedFinalSnapshotFrom(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<string> {
    const restore = await stripFinalProofSignatures(h, peerIndex);
    try {
        return await postSnapshotFrom(h, peerIndex);
    } finally {
        await restore();
    }
}

/**
 * Records the proof growth's final snapshot posts the peer runs
 * (`stub.recordFinalSnapshotPosts`); `request` starts one on the peer's
 * active fork as the growth trigger does, without waiting for it.
 */
export async function recordFinalSnapshotPosts(
    h: MathPeerTestHarness,
    peerIndex: number
) {
    const peer = h.getPeer(peerIndex);
    const stub = () => h.control(peer).stub;
    await stub().recordFinalSnapshotPosts().request();
    return {
        request: () =>
            h.execOnHost(peer, (sm) => {
                sm.stateProof["requestPost"](sm.forkId);
                return true;
            }),
        records: () => stub().getFinalSnapshotPostRecords().request(),
        restore: async () => {
            await stub().restoreFinalSnapshotPostRecording().request();
        }
    };
}

/** A final snapshot post held by a stub: `waitUntilHeld` resolves once it is parked; `release` lets it continue. */
export type HeldFinalSnapshotPost = {
    waitUntilHeld: () => Promise<void>;
    release: () => Promise<void>;
};

/**
 * Hold the peer's next proof growth final snapshot post at its
 * preparation's first chain read, after the post's active-fork check
 * (`stub.holdFinalSnapshotPostPreparation`): `waitUntilHeld` resolves once
 * the post is parked there; `release` lets it continue. With
 * `releaseFailure`, the released read fails with an error of that message.
 */
export async function holdFinalSnapshotPostPreparation(
    h: MathPeerTestHarness,
    peerIndex: number,
    releaseFailure: string | null = null
): Promise<HeldFinalSnapshotPost> {
    const stub = () => h.control(h.getPeer(peerIndex)).stub;
    await stub().holdFinalSnapshotPostPreparation(releaseFailure).request();
    return {
        waitUntilHeld: async () =>
            await waitFor(
                async () =>
                    (await stub()
                        .getFinalSnapshotPostPreparationEntered()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs()
            ),
        release: async () => {
            await stub().restoreFinalSnapshotPostPreparationHold().request();
        }
    };
}

/**
 * Hold the peer's next proof growth final snapshot post after it ran to its
 * end (`stub.holdFinalSnapshotPostSettlement`): its submitted hash reaches
 * the service only on `release`. `waitUntilHeld` resolves once the post
 * ended there.
 */
export async function holdFinalSnapshotPostSettlement(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<HeldFinalSnapshotPost> {
    const stub = () => h.control(h.getPeer(peerIndex)).stub;
    await stub().holdFinalSnapshotPostSettlement().request();
    return {
        waitUntilHeld: async () =>
            await waitFor(
                async () =>
                    (await stub()
                        .getFinalSnapshotPostSettlementEntered()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs()
            ),
        release: async () => {
            await stub().restoreFinalSnapshotPostSettlementHold().request();
        }
    };
}

/**
 * Peer 0 posts the latest final point as the chain anchor; every peer waits
 * until its event pipeline has processed the post.
 */
export async function postAnchor(
    h: MathPeerTestHarness
): Promise<{ hash: string; height: number }> {
    const before = await chainSnapshot(h);
    expect(await postSnapshotFrom(h, 0), "the anchor post").to.equal("posted");
    const anchor = await chainSnapshot(h);
    expect(anchor.hash, "the post moved the chain anchor").to.not.equal(
        before.hash
    );
    await h.event.waitForSnapshotLogHandled(h.peers.map((peer) => peer.index));
    return { hash: String(anchor.hash), height: anchor.blockHeight };
}

/** The peer index whose address authored the block at `height`. */
export async function authorIndexAt(
    h: MathPeerTestHarness,
    observerIndex: number,
    height: BlockHeight
): Promise<number> {
    const block = await h
        .control(h.getPeer(observerIndex))
        .query.getBlockByHeight(h.activeForkId!, height)
        .request();
    const author = h.peers.find((peer) => peer.address === block!.author);
    if (!author) throw new Error(`No harness peer authored height ${height}`);
    return author.index;
}

/** The stored snapshot hash the block at `height` commits to. */
export async function blockSnapshotHashAt(
    h: MathPeerTestHarness,
    observerIndex: number,
    height: BlockHeight,
    forkId?: ForkId
): Promise<string> {
    const block = await h
        .control(h.getPeer(observerIndex))
        .query.getBlockByHeight(forkId ?? h.activeForkId!, height)
        .request();
    return block!.stateSnapshotHash;
}

/**
 * Three peers, two produced blocks final (fully signed), every timeout check
 * suppressed. With `postAnchor` peer 0 posts the latest final block's
 * snapshot as the chain anchor. Then the author of that block goes offline
 * and the two others author `tailBlocks` (at most 2) blocks without its
 * signature: an unfinalized tail. Returns the observer (an online peer), the
 * offline peer and the final height below the tail.
 */
export async function stageFinalThenUnfinalizedTail(
    h: MathPeerTestHarness,
    options: { postAnchor: boolean; tailBlocks?: number }
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    observerIndex: number;
    offlineIndex: number;
    finalHeight: number;
    latestHeight: number;
}> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const forkId = h.activeForkId!;
    const anchor = options.postAnchor ? await postAnchor(h) : null;
    const finalHeight = Number(
        await h
            .control(h.getPeer(0))
            .query.getLatestBlockHeight(forkId)
            .request()
    );
    // the latest author writes again only after both others
    const offlineIndex = await authorIndexAt(h, 0, finalHeight);
    const online = [0, 1, 2].filter((index) => index !== offlineIndex);
    await h.network.blacklistAndDisconnectPeer(offlineIndex);
    const tailBlocks = options.tailBlocks ?? 2;
    await h.transition.advanceState({
        count: tailBlocks,
        waitForPeers: online,
        waitForFinalization: false
    });
    const observerIndex = online[0];
    expect(
        await h
            .control(h.getPeer(observerIndex))
            .query.didEveryoneSignBlockAt(forkId, finalHeight)
            .request(),
        "the latest final block is fully signed"
    ).to.equal(true);
    expect(
        await h
            .control(h.getPeer(observerIndex))
            .query.didEveryoneSignBlockAt(forkId, finalHeight + tailBlocks)
            .request(),
        "the tail lacks the offline peer's signature"
    ).to.equal(false);
    return {
        forkId,
        anchor,
        observerIndex,
        offlineIndex,
        finalHeight,
        latestHeight: finalHeight + tailBlocks
    };
}

/**
 * Three peers, two produced blocks final, every timeout check suppressed.
 * With `postAnchor` peer 0 posts the latest final block's snapshot as the
 * chain anchor. Then `finalBlocks` more fully signed blocks.
 */
export async function stageFinalBlocks(
    h: MathPeerTestHarness,
    options: {
        postAnchor: boolean;
        finalBlocks: number;
    }
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    latestHeight: number;
}> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const anchor = options.postAnchor ? await postAnchor(h) : null;
    if (options.finalBlocks > 0)
        await h.transition.advanceState({
            count: options.finalBlocks,
            waitForFinalization: true
        });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    return {
        forkId,
        anchor,
        latestHeight: Number(
            await h
                .control(h.getPeer(0))
                .query.getLatestBlockHeight(forkId)
                .request()
        )
    };
}

/**
 * Three peers; peer 0's top-up is force-joined and two fully signed blocks
 * consume it. With `anchorBeforeTopUp` peer 0 posts block 1's snapshot as the
 * chain anchor before the top-up.
 */
export async function stageConsumedTopUp(
    h: MathPeerTestHarness,
    options: { anchorBeforeTopUp?: boolean } = {}
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    latestHeight: number;
}> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const anchor = options.anchorBeforeTopUp ? await postAnchor(h) : null;
    await h.join.forceInboundJoinWait({ participant: h.getPeer(0).address });
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const latestHeight = Number(
        await h
            .control(h.getPeer(0))
            .query.getLatestBlockHeight(h.activeForkId!)
            .request()
    );
    return { forkId: h.activeForkId!, anchor, latestHeight };
}

/**
 * An authentic block at `anchorHeight + 1` by the author of the stored block
 * at that height, but a different block: it links to the anchor block
 * (`linked`) or to a random hash, and commits a random snapshot. Returns the
 * proof holding the anchor block and that block. The anchor block is the
 * confirmation captured while it was still retained: a later final point
 * prunes it.
 */
export async function craftConflictingAnchorRun(
    h: MathPeerTestHarness,
    options: {
        observerIndex: number;
        anchorHeight: number;
        anchorConfirmation: BlockConfirmationStruct;
        linked: boolean;
    }
): Promise<StateProofStruct> {
    const forkId = h.activeForkId!;
    const anchorBlock = Block.fromBlockConfirmation(options.anchorConfirmation);
    expect(anchorBlock.height, "the captured anchor block").to.equal(
        options.anchorHeight
    );
    const authorIndex = await authorIndexAt(
        h,
        options.observerIndex,
        options.anchorHeight + 1
    );
    const encoded = await factory.buildAndEncodeBlock(
        h.getPeer(authorIndex).signer,
        {
            header: {
                channelId: h.channelId,
                forkId,
                transactionCnt: options.anchorHeight + 1,
                participant: h.getPeer(authorIndex).address
            },
            previousBlockHash: options.linked
                ? anchorBlock.hash
                : ethers.hexlify(ethers.randomBytes(32))
        }
    );
    return {
        milestones: [
            {
                blockConfirmations: [
                    options.anchorConfirmation,
                    decodeConfirmation(encoded)
                ]
            }
        ]
    };
}

/** The peer's encoded block confirmations at `heights`, as stored now. */
export async function storedConfirmations(
    h: MathPeerTestHarness,
    peerIndex: number,
    heights: number[]
): Promise<BlockConfirmationStruct[]> {
    const confirmations: BlockConfirmationStruct[] = [];
    for (const height of heights) {
        const block = await h
            .control(h.getPeer(peerIndex))
            .query.getBlockByHeight(h.activeForkId!, height)
            .request();
        confirmations.push(decodeConfirmation(block!.encodedBlockConfirmation));
    }
    return confirmations;
}

/** The address's harness peer index. */
function peerIndexOf(h: MathPeerTestHarness, address: string): number {
    const peer = h.peers.find((candidate) => candidate.address === address);
    if (!peer) throw new Error(`No harness peer at ${address}`);
    return peer.index;
}

/**
 * Two peers; a spectator syncs and joins (peer 2). With `postAnchor` peer 0
 * posts the final point as the chain anchor (and one more block refreshes
 * the authoring window) before the join. The two peers that do not author
 * the join block `j` are muted before it, so `j` carries only its author's
 * (the observer's) signature. After `j` the writers author in turn; the first
 * muted peer whose turn comes is unmuted and authors normally. The other
 * muted (late) peer authors its first block `t` while muted, and only the
 * observer (muted too) ingests it. The observer then holds the late signer's
 * signature only on `t`, and `t - 1` signed by both other participants: the
 * evidence of `t` finalizes `t - 1`, and the maintained proof prunes the
 * blocks below it. With `withholdLateBlock` the late signer authors no `t`:
 * the observer's tip is `t - 1`, it holds the late signer's signature on
 * none of `j..t - 1`, and `latestHeight` is `t - 1`.
 */
export async function stageJoinHopWithLaterFinalPoint(
    h: MathPeerTestHarness,
    options: {
        postAnchor: boolean;
        beforeJoin?: () => Promise<void>;
        withholdLateBlock?: boolean;
    }
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    joinHeight: number;
    /** the join block's snapshot, read before t prunes the blocks below t - 1 */
    joinSnapshotHash: string;
    observerIndex: number;
    /** the participant whose signature the observer lacks on j..t - 1 */
    lateIndex: number;
    latestHeight: number;
}> {
    await h.lifecycle.start(2, 0);
    await suppressTimeoutChecks(h, [0, 1]);
    const { peer: spectator } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await suppressTimeoutChecks(h, [spectator.index]);
    await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1, 2] });
    let anchor: { hash: string; height: number } | null = null;
    if (options.postAnchor) {
        anchor = await postAnchor(h);
        // the post idled the writer slot: a fresh block before the join
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
    }
    const forkId = h.activeForkId!;
    const q0 = h.control(h.getPeer(0)).query;
    // Keep the deliberately missing votes absent even when fallback posts
    // these blocks on chain while a caller connects a later spectator.
    for (const index of [0, 1, 2])
        await h
            .control(h.getPeer(index))
            .stub.stubHoldCalldataPostedEvents()
            .request();
    await options.beforeJoin?.();
    await h.join.joinChannelWait({ joiner: spectator });
    await h.assert.storage.honestPeersObserveInboundMessageWait();
    // j's author is the observer; the two others are muted before j exists
    const observerIndex = peerIndexOf(h, await q0.getNextToWrite().request());
    const observer = h.control(h.getPeer(observerIndex)).query;
    const muted = [0, 1, 2].filter((index) => index !== observerIndex);
    for (const index of muted) await h.byzantine.stubBroadcast(index);
    const joinHeight = Number(
        await observer.getNextBlockHeight(forkId).request()
    );
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: false
    });
    expect(
        await observer.getParticipantChangeHeights(forkId).request(),
        "the join lands in the next block"
    ).to.include(joinHeight);
    expect(
        await authorIndexAt(h, observerIndex, joinHeight),
        "the join block's author is the expected writer"
    ).to.equal(observerIndex);
    // writers author in turn until the second muted peer's turn; the first
    // muted peer to get a turn is unmuted first
    let unmutedIndex: number | undefined;
    let lateIndex: number | undefined;
    for (let block = 0; block < 6 && lateIndex === undefined; block++) {
        const next = peerIndexOf(h, await observer.getNextToWrite().request());
        if (
            unmutedIndex !== undefined &&
            muted.includes(next) &&
            next !== unmutedIndex
        ) {
            lateIndex = next;
            break;
        }
        if (unmutedIndex === undefined && muted.includes(next)) {
            unmutedIndex = next;
            await h.control(h.getPeer(next)).stub.restoreBroadcast().request();
        }
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: false
        });
    }
    if (lateIndex === undefined || unmutedIndex === undefined)
        throw new Error("The late signer's turn did not come");
    const latestHeight = Number(
        await observer.getNextBlockHeight(forkId).request()
    );
    // t - 1 carries both other participants' signatures at the observer
    const otherAddresses = [
        h.getPeer(observerIndex).address,
        h.getPeer(unmutedIndex).address
    ];
    await waitFor(async () => {
        const block = await observer
            .getBlockByHeight(forkId, latestHeight - 1)
            .request();
        const signers = [block!.author, ...block!.confirmationSignerAddresses];
        return otherAddresses.every((address) => signers.includes(address));
    }, h.event.protocolEventTimeoutMs());
    // the observer holds the late signer's signature on none of j..t - 1.
    // Checked before t: its evidence finalizes t - 1, which prunes j..t - 2
    for (let height = joinHeight; height < latestHeight; height++) {
        const block = await observer.getBlockByHeight(forkId, height).request();
        expect(
            [block!.author, ...block!.confirmationSignerAddresses],
            `block ${height} lacks the late signer`
        ).to.not.include(h.getPeer(lateIndex).address);
    }
    const joinSnapshotHash = (await observer
        .getBlockByHeight(forkId, joinHeight)
        .request())!.stateSnapshotHash;
    if (options.withholdLateBlock)
        return {
            forkId,
            anchor,
            joinHeight,
            joinSnapshotHash,
            observerIndex,
            lateIndex,
            latestHeight: latestHeight - 1
        };
    // the late signer authors t while muted; only the observer gets it
    await h.byzantine.stubBroadcast(observerIndex);
    await h.getPeer(lateIndex).p2pInstance.p2pContractInstance.add(1);
    const late = h.control(h.getPeer(lateIndex)).query;
    await waitFor(
        async () =>
            (await late.getNextBlockHeight(forkId).request()) ===
            latestHeight + 1,
        h.event.protocolEventTimeoutMs()
    );
    const lateBlock = await late
        .getBlockByHeight(forkId, latestHeight)
        .request();
    await h.transition.ingestBlockConfirmationWait({
        peerIndex: observerIndex,
        blockConfirmation: decodeConfirmation(
            lateBlock!.encodedBlockConfirmation
        ),
        ingestOptions: {
            origin: BlockOrigin.NETWORK,
            senderAddress: h.getPeer(lateIndex).address
        },
        keepConnection: true
    });
    await waitFor(
        async () =>
            (await observer.getNextBlockHeight(forkId).request()) ===
            latestHeight + 1,
        h.event.protocolEventTimeoutMs()
    );
    return {
        forkId,
        anchor,
        joinHeight,
        joinSnapshotHash,
        observerIndex,
        lateIndex,
        latestHeight
    };
}

/**
 * Two peers; a spectator syncs and joins (peer 2) and the join block is
 * fully signed. Then the participant whose turn is third after the join
 * goes offline and the two others author two blocks without its signature.
 */
export async function stageFinalJoinThenUnfinalizedTail(
    h: MathPeerTestHarness,
    options: {
        /** peer 0 posts the final point as the chain anchor before the join */
        postAnchor?: boolean;
        /**
         * the offline peer does not author the join block: its signature on
         * it is a confirmation that a test can strip
         */
        offlineConfirmsJoin?: boolean;
    } = {}
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    joinHeight: number;
    observerIndex: number;
    offlineIndex: number;
    latestHeight: number;
}> {
    await h.lifecycle.start(2, 0);
    await suppressTimeoutChecks(h, [0, 1]);
    const { peer: spectator } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await suppressTimeoutChecks(h, [spectator.index]);
    await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1, 2] });
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(0)).query;
    const anchor = options.postAnchor ? await postAnchor(h) : null;
    // the post idles the writer slot: fresh blocks before the join. The join
    // block j is written by roster[j % 2] and the offline peer below is
    // roster[j % 3] (the writer index is the block height); they differ
    // unless j % 6 is 0 or 1.
    let refresh = options.postAnchor ? 1 : 0;
    if (options.offlineConfirmsJoin)
        while (
            [0, 1].includes(
                (Number(await query.getNextBlockHeight(forkId).request()) +
                    refresh) %
                    6
            )
        )
            refresh++;
    if (refresh > 0)
        await h.transition.advanceState({
            count: refresh,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
    await h.join.joinChannelWait({ joiner: spectator });
    await h.assert.storage.honestPeersObserveInboundMessageWait();
    const joinHeight = Number(await query.getNextBlockHeight(forkId).request());
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: false
    });
    expect(
        await query.getParticipantChangeHeights(forkId).request(),
        "the join lands in the next block"
    ).to.include(joinHeight);
    // every peer holds the join block with every signature
    await waitFor(async () => {
        for (const index of [0, 1, 2])
            if (
                (await h
                    .control(h.getPeer(index))
                    .query.didEveryoneSignBlockAt(forkId, joinHeight)
                    .request()) !== true
            )
                return false;
        return true;
    }, h.event.protocolEventTimeoutMs());
    // after the join the writers cycle the roster [peer 0, peer 1, joiner]
    // from the next writer: the third in the cycle authors neither j + 1 nor
    // j + 2 and goes offline
    const roster = [0, 1, spectator.index];
    const nextWriter = peerIndexOf(h, await query.getNextToWrite().request());
    const offlineIndex = roster[(roster.indexOf(nextWriter) + 2) % 3];
    if (options.offlineConfirmsJoin)
        expect(
            await authorIndexAt(h, 0, joinHeight),
            "the offline peer did not author the join block"
        ).to.not.equal(offlineIndex);
    const online = [0, 1, 2].filter((index) => index !== offlineIndex);
    await h.network.blacklistAndDisconnectPeer(offlineIndex);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: online,
        waitForFinalization: false
    });
    for (const height of [joinHeight + 1, joinHeight + 2])
        expect(
            await authorIndexAt(h, online[0], height),
            `block ${height} is not the offline peer's`
        ).to.not.equal(offlineIndex);
    return {
        forkId,
        anchor,
        joinHeight,
        observerIndex: online[0],
        offlineIndex,
        latestHeight: joinHeight + 2
    };
}

/**
 * Two peers; a spectator syncs, peer 0 posts a snapshot as the chain anchor,
 * one block follows, and the spectator joins (peer 2) at `j`. Three fully signed blocks follow,
 * and on its next turn the joiner leaves at `k` (its own, fully signed leave
 * block). Two more fully signed blocks by the remaining participants follow.
 * The joiner's exit snapshot post is recorded and never run, so the chain
 * anchor stays below `j`: the joiner is in neither the anchor snapshot nor
 * the snapshot of `k`, and its JOIN is consumed after the anchor.
 */
export async function stageJoinThenLeave(h: MathPeerTestHarness): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number };
    joinHeight: number;
    leaveHeight: number;
    joinerIndex: number;
    latestHeight: number;
}> {
    await h.lifecycle.start(2, 0);
    await suppressTimeoutChecks(h, [0, 1]);
    const { peer: joiner } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await suppressTimeoutChecks(h, [joiner.index]);
    await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1, 2] });
    const anchor = await postAnchor(h);
    // the spawn and the post idled the table: the join starts a fresh window
    await h.transition.advanceState({ count: 1, waitForPeers: [0, 1, 2] });
    await h.join.joinChannelWait({ joiner });
    await h.assert.storage.honestPeersObserveInboundMessageWait();
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(0)).query;
    const joinHeight = Number(await query.getNextBlockHeight(forkId).request());
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: false
    });
    expect(
        await query.getParticipantChangeHeights(forkId).request(),
        "the join lands in the next block"
    ).to.include(joinHeight);
    await h.transition.advanceState({
        count: 3,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    for (
        let block = 0;
        block < 3 &&
        (await query.getNextToWrite().request()) !== joiner.address;
        block++
    )
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
    const leaveHeight = Number(
        await query.getNextBlockHeight(forkId).request()
    );
    await h.rpcStub.recordScheduledTasks(joiner.index, {
        suppressPrefix: "exit snapshot post"
    });
    await h.transition.participantLeaveStateTransition({
        leaverIndex: joiner.index
    });
    expect(
        await authorIndexAt(h, 0, leaveHeight),
        "the joiner authors its own leave"
    ).to.equal(joiner.index);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [0, 1],
        waitForFinalization: true
    });
    expect(
        (await chainSnapshot(h)).hash,
        "the exit snapshot is unposted: the chain anchor stays"
    ).to.equal(anchor.hash);
    return {
        forkId,
        anchor,
        joinHeight,
        leaveHeight,
        joinerIndex: joiner.index,
        latestHeight: leaveHeight + 2
    };
}

/**
 * Three participants and no posted anchor: the proof starts at the fork
 * genesis. After one block, on its turn peer 2 leaves at `k` (its own, fully signed leave
 * block); its exit snapshot post is recorded and never run, so the chain
 * anchor stays the genesis. Two fully signed blocks by the remaining
 * participants follow.
 */
export async function stageLeaveThenFinalBlocks(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    leaveHeight: number;
    leaverIndex: number;
    latestHeight: number;
}> {
    await h.lifecycle.start(3, 1);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(0)).query;
    const leaverIndex = 2;
    const leaver = h.getPeer(leaverIndex);
    for (
        let block = 0;
        block < 3 &&
        (await query.getNextToWrite().request()) !== leaver.address;
        block++
    )
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
    const leaveHeight = Number(
        await query.getNextBlockHeight(forkId).request()
    );
    const anchor = (await chainSnapshot(h)).hash;
    await h.rpcStub.recordScheduledTasks(leaverIndex, {
        suppressPrefix: "exit snapshot post"
    });
    await h.transition.participantLeaveStateTransition({ leaverIndex });
    expect(
        await authorIndexAt(h, 0, leaveHeight),
        "the leaver authors its own leave"
    ).to.equal(leaverIndex);
    expect(
        await query.getParticipantChangeHeights(forkId).request(),
        "the leave changes the participant set"
    ).to.include(leaveHeight);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [0, 1],
        waitForFinalization: true
    });
    expect(
        (await chainSnapshot(h)).hash,
        "the exit snapshot is unposted: the chain anchor stays"
    ).to.equal(anchor);
    return { forkId, leaveHeight, leaverIndex, latestHeight: leaveHeight + 2 };
}

/**
 * Two peers, then two spectators join one after the other (peers 2 and 3);
 * each join is followed by enough fully signed blocks to prove it, so the
 * latest block is final on its own.
 */
export async function stageTwoJoins(h: MathPeerTestHarness): Promise<{
    forkId: ForkId;
    changeHeights: number[];
    latestHeight: number;
}> {
    await h.lifecycle.start(2, 0);
    for (const authors of [
        [0, 1],
        [0, 1, 2]
    ]) {
        const { peer: joiner } = await h.join.addSpectatorAuthoring({
            authoringPeerIndices: authors,
            minimumBlocks: 2,
            maximumBlocks: 20
        });
        const members = [...authors, joiner.index];
        await h.assert.sync.peersInSyncWait({ peerIndices: members });
        await h.join.joinChannelWait({ joiner });
        await h.assert.storage.honestPeersObserveInboundMessageWait();
        await h.transition.advanceState({
            count: members.length + 1,
            waitForPeers: members,
            waitForFinalization: true
        });
    }
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(0)).query;
    return {
        forkId,
        changeHeights: await query
            .getParticipantChangeHeights(forkId)
            .request(),
        latestHeight: Number(await query.getLatestBlockHeight(forkId).request())
    };
}

/**
 * Three peers, two produced blocks final. The next block `b` (peer 2's turn)
 * misses peer 0's signature (peer 0 muted); peer 0 then authors `b + 1` while
 * muted and only peer 1 (muted too) ingests it. Peer 1 holds `b` signed by
 * peers 2 and 1 and `b + 1` signed by peers 0 and 1: the evidence of `b + 1`
 * finalizes `b`.
 */
export async function stageFinalityFromNextBlock(
    h: MathPeerTestHarness,
    beforeVirtualVotes?: () => Promise<void>
): Promise<{ forkId: ForkId; observerIndex: number; height: number }> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const forkId = h.activeForkId!;
    const observerIndex = 1;
    // Muted gossip must not be bypassed by fallback calldata while a caller
    // connects another peer: peer 2 must never learn and sign b + 1 here.
    // This drops subscription deliveries, with no paused call to release;
    // the fixture's peers and their patches are discarded with the session.
    await h.rpcStub.holdCalldataPostedEventsExceptLeader(0);
    await beforeVirtualVotes?.();
    const observer = h.control(h.getPeer(observerIndex)).query;
    const height = Number(await observer.getNextBlockHeight(forkId).request());
    expect(
        await observer.getNextToWrite().request(),
        "block b is peer 2's turn"
    ).to.equal(h.getPeer(2).address);
    await h.byzantine.stubBroadcast(0);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: false
    });
    expect(
        await observer.getNextToWrite().request(),
        "block b + 1 is peer 0's turn"
    ).to.equal(h.getPeer(0).address);
    await h.byzantine.stubBroadcast(observerIndex);
    await h.getPeer(0).p2pInstance.p2pContractInstance.add(1);
    const author = h.control(h.getPeer(0)).query;
    await waitFor(
        async () =>
            (await author.getNextBlockHeight(forkId).request()) === height + 2,
        h.event.protocolEventTimeoutMs()
    );
    const next = await author.getBlockByHeight(forkId, height + 1).request();
    await h.transition.ingestBlockConfirmationWait({
        peerIndex: observerIndex,
        blockConfirmation: decodeConfirmation(next!.encodedBlockConfirmation),
        ingestOptions: {
            origin: BlockOrigin.NETWORK,
            senderAddress: h.getPeer(0).address
        },
        keepConnection: true
    });
    await waitFor(
        async () =>
            (await observer.getNextBlockHeight(forkId).request()) ===
            height + 2,
        h.event.protocolEventTimeoutMs()
    );
    expect(
        await observer.didEveryoneSignBlockAt(forkId, height).request(),
        "block b alone is not final"
    ).to.equal(false);
    expect(
        await observer.didEveryoneSignBlockAt(forkId, height + 1).request(),
        "block b + 1 alone is not final"
    ).to.equal(false);
    return { forkId, observerIndex, height };
}

/**
 * A disputed four-peer fork whose source fork holds a posted non-genesis
 * anchor (block 1's snapshot). Peer 0 computes and installs the reduced
 * successor fork and is held at the reduction submit: the chain snapshot
 * stays on the source fork. `release` lets the submit go on.
 */
export async function stageUnpostedSuccessorFork(
    h: MathPeerTestHarness
): Promise<{
    sourceForkId: ForkId;
    successorForkId: ForkId;
    ancestorAnchor: StateSnapshot;
    release: () => Promise<void>;
}> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
        beforeDispute: async () => {
            expect(
                await postSnapshotFrom(h, 0),
                "the ancestor anchor post"
            ).to.equal("posted");
        }
    });
    const ancestorAnchor = await chainSnapshot(h);
    expect(ancestorAnchor.forkID).to.equal(sourceForkId);
    expect(
        ancestorAnchor.blockHeight,
        "a non-genesis ancestor anchor"
    ).to.be.greaterThan(0);
    const hold = await h.rpcStub.holdReductionAttempt(0, "submit");
    try {
        await h
            .control(h.getPeer(0))
            .stub.startTryReduce(sourceForkId)
            .request();
        await waitFor(async () => (await hold.entered()) === 1);
        const successorForkId = (await h
            .control(h.getPeer(0))
            .query.getForkId()
            .request()) as ForkId;
        expect(successorForkId).to.not.equal(sourceForkId);
        expect((await chainSnapshot(h)).forkID).to.equal(sourceForkId);
        return {
            sourceForkId,
            successorForkId,
            ancestorAnchor,
            release: hold.release
        };
    } catch (error) {
        await hold.release();
        throw error;
    }
}

/**
 * A disputed four-peer fork whose source fork holds a posted non-genesis
 * anchor. Peer 0 and the successor fork's first writer compute and install
 * the reduced successor fork and are held at the reduction submit, so the
 * chain snapshot stays on the source fork. The writer, muted, authors block 1
 * on the successor: block 1 links to the successor's genesis block zero and
 * carries only its author's signature. `release` lets every held submit go on.
 */
export async function stageSuccessorBlockZero(h: MathPeerTestHarness): Promise<{
    sourceForkId: ForkId;
    successorForkId: ForkId;
    ancestorAnchor: StateSnapshot;
    writerIndex: number;
    release: () => Promise<void>;
}> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
        beforeDispute: async () => {
            expect(
                await postSnapshotFrom(h, 0),
                "the ancestor anchor post"
            ).to.equal("posted");
        }
    });
    const ancestorAnchor = await chainSnapshot(h);
    expect(ancestorAnchor.forkID).to.equal(sourceForkId);
    expect(
        ancestorAnchor.blockHeight,
        "a non-genesis ancestor anchor"
    ).to.be.greaterThan(0);
    const holds: { release: () => Promise<void> }[] = [];
    const release = async () => {
        for (const hold of holds.splice(0)) await hold.release();
    };
    const installSuccessor = async (index: number) => {
        const hold = await h.rpcStub.holdReductionAttempt(index, "submit");
        holds.push(hold);
        await h
            .control(h.getPeer(index))
            .stub.startTryReduce(sourceForkId)
            .request();
        await waitFor(async () => (await hold.entered()) === 1);
    };
    try {
        await installSuccessor(0);
        const successorForkId = (await h
            .control(h.getPeer(0))
            .query.getForkId()
            .request()) as ForkId;
        expect(successorForkId).to.not.equal(sourceForkId);
        const writerIndex = peerIndexOf(
            h,
            await h.control(h.getPeer(0)).query.getNextToWrite().request()
        );
        if (writerIndex !== 0) await installSuccessor(writerIndex);
        const writer = h.control(h.getPeer(writerIndex)).query;
        expect(await writer.getForkId().request()).to.equal(successorForkId);
        await h.byzantine.stubBroadcast(writerIndex);
        await h.getPeer(writerIndex).p2pInstance.p2pContractInstance.add(1);
        await waitFor(
            async () =>
                (await writer.getNextBlockHeight(successorForkId).request()) ===
                2,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            (await chainSnapshot(h)).forkID,
            "the chain has not adopted the successor"
        ).to.equal(sourceForkId);
        return {
            sourceForkId,
            successorForkId,
            ancestorAnchor,
            writerIndex,
            release
        };
    } catch (error) {
        await release();
        throw error;
    }
}

/**
 * Every tier walk on peer 0 of its proof of `forkId` (block zero alone on a
 * fork without produced blocks), with the genesis data of `genesisForkId`
 * and, when given, `originForkId` in place of its origin.
 */
export async function walkGenesisProofWithGenesis(
    h: MathPeerTestHarness,
    options: { forkId: ForkId; genesisForkId: ForkId; originForkId?: string }
): Promise<{ tier: string; valid: boolean; startForkId: string | null }[]> {
    return h.execOnHost(
        h.getPeer(0),
        async (sm, args) => {
            const { genesis, built } = {
                genesis: sm.stateProof.getGenesis(args.genesisForkId),
                built: sm.stateProof.getProof(args.forkId)
            };
            if (!genesis)
                throw new Error(`No genesis stored for ${args.genesisForkId}`);
            if (!built) throw new Error(`No proof of fork ${args.forkId}`);
            const data = genesis.toStruct().snapshotData;
            const chain = await sm.agreementManager.readChainSnapshot();
            const walks = [];
            for await (const walk of sm.agreementManager.walkStateProofTiers(
                args.forkId,
                built.stateProof,
                {
                    genesisStateSnapshotData: {
                        ...data,
                        originForkId: args.originForkId ?? data.originForkId
                    },
                    milestoneSnapshots: built.evidence.milestoneSnapshots
                },
                sm.agreementManager.getLocalFinalizedSnapshot(
                    args.forkId,
                    chain
                )
            ))
                walks.push({
                    tier: String(walk.tier),
                    valid: walk.valid,
                    startForkId: walk.start ? String(walk.start.forkID) : null
                });
            return walks;
        },
        {
            forkId: options.forkId,
            genesisForkId: options.genesisForkId,
            originForkId: options.originForkId ?? null
        }
    );
}

/** The heights `from`..`to`, both included. */
export function heightRange(from: number, to: number): number[] {
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** The signers of `blocks` together cover every address of `required`. */
export function coversAll(blocks: string[][], required: string[]): boolean {
    const signers = new Set(blocks.flat());
    return required.every((address) => signers.has(address));
}

/** The previous and resulting participants of milestone `i`'s hop. */
export function hopUnion(view: BuiltProofView, i: number): string[] {
    const previous =
        i === 0 ? view.startParticipants : view.milestoneParticipants[i - 1];
    return [...new Set([...previous, ...view.milestoneParticipants[i]])];
}

/**
 * Advance the real anchor after a walk starts, before the verifier reads its
 * state. The proof's old history is a malformed confirmation and the anchor
 * block (captured while it is still the proof's start block); its last
 * milestone is the next final block, which the held post makes the chain
 * anchor. Returns the walk, whether the merge persisted, and the first
 * anchor's height.
 */
export async function walkAcrossAnchorAdvance(h: MathPeerTestHarness) {
    const { anchor } = await stageFinalBlocks(h, {
        postAnchor: true,
        finalBlocks: 0
    });
    const [anchorConfirmation] = await storedConfirmations(h, 0, [
        anchor!.height
    ]);
    await h.transition.advanceState({ count: 1, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const walked = await h.execOnHost(
        h.getPeer(0),
        async (sm, args) => {
            const am = sm.agreementManager;
            const forkId = sm.forkId;
            const contract = sm.stateChannelManagerContract;
            const proof = {
                milestones: [
                    {
                        blockConfirmations: [
                            {
                                signedBlock: {
                                    encodedBlock: "0x",
                                    signature: "0x"
                                },
                                signatures: []
                            },
                            args.anchorConfirmation
                        ]
                    },
                    {
                        blockConfirmations: [
                            sm.stateProof.getBlock(forkId, args.finalHeight)!
                                .blockConfirmationStruct
                        ]
                    }
                ]
            };
            const evidence = am.getStoredEvidence(forkId, proof);
            const method = contract.getFunction("verifyMilestones");
            const original = method.staticCall;
            const held = async (...callArgs: Parameters<typeof original>) => {
                await sm.snapshotUpdateService.postStateSnapshotWait(forkId);
                return original(...callArgs);
            };
            const replacement = Object.defineProperties(
                (...callArgs: Parameters<typeof method>) => method(...callArgs),
                {
                    ...Object.getOwnPropertyDescriptors(method),
                    staticCall: { value: held, configurable: true }
                }
            );
            Object.defineProperty(contract, "verifyMilestones", {
                value: replacement,
                configurable: true
            });
            try {
                const walk = await am.walkFromChainAnchor(
                    forkId,
                    proof,
                    evidence
                );
                // merging the verified proof skips its malformed old history
                sm.stateProof.mergeProof(proof);
                return {
                    valid: walk.valid,
                    start: walk.start?.blockHeight,
                    final: walk.finalizedSnapshot.blockHeight,
                    persisted: true
                };
            } finally {
                Reflect.deleteProperty(contract, "verifyMilestones");
            }
        },
        { anchorConfirmation, finalHeight: anchor!.height + 1 }
    );
    return { ...walked, anchorHeight: anchor!.height };
}

/**
 * Three peers, every timeout check suppressed; a peer that does not write
 * block 1 goes offline and the two others author block 1 without it. Nothing
 * is final above the genesis block zero. Returns the writer of block 1.
 */
export async function stageUnfinalizedFromGenesis(
    h: MathPeerTestHarness
): Promise<{ forkId: ForkId; observerIndex: number }> {
    await h.lifecycle.start(3, 0);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const forkId = h.activeForkId!;
    const writer = await h
        .control(h.getPeer(0))
        .query.getNextToWrite()
        .request();
    const observerIndex = peerIndexOf(h, writer);
    const offlineIndex = [0, 1, 2].find((index) => index !== observerIndex)!;
    const online = [0, 1, 2].filter((index) => index !== offlineIndex);
    await h.network.blacklistAndDisconnectPeer(offlineIndex);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: online,
        waitForFinalization: false
    });
    expect(
        await h
            .control(h.getPeer(observerIndex))
            .query.didEveryoneSignBlockAt(forkId, 1)
            .request(),
        "block 1 lacks the offline peer's signature"
    ).to.equal(false);
    return { forkId, observerIndex };
}

/**
 * A four-peer fork reduced to final on-chain (challenge period expired) that
 * peer 0 has not installed: peer 0's reduction entry points are held. Peers
 * 1-3 send no snapshot post, their reduction's fork adoption post included,
 * so the chain snapshot stays on the disputed fork until peer 0 posts.
 * `release` lets peer 0's held reduction run, once; `installedWait` resolves once
 * peer 0 holds the reduced fork's genesis.
 */
export async function stageUninstalledFinalReducedFork(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    reducedForkId: ForkId;
    release: () => Promise<void>;
    installedWait: () => Promise<void>;
}> {
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        timeConfig: { evidenceTime: 3 }
    });
    for (const index of [1, 2, 3])
        await h
            .control(h.getPeer(index))
            .stub.failStateSnapshotPost()
            .request();
    const lagging = await h.rpcStub.holdReductionRace(0);
    const forkId = h.activeForkId! as ForkId;
    try {
        await h.byzantine.submitInvalidStateTransitionBlock(1);
        const { newForkId } = await h.dispute.resolveDisputeWait({
            forkId,
            maliciousPeerIndices: [1],
            honestPeerIndices: [2, 3],
            syntheticOnChainParticipants: 1
        });
        const reducedForkId = newForkId as ForkId;
        await waitFor(
            async () =>
                await h.channelManager.isReduceChallengePeriodExpired(
                    h.channelId,
                    forkId
                ),
            h.event.protocolEventTimeoutMs()
        );
        const isInstalled = async () =>
            await h.execOnHost(
                h.getPeer(0),
                async (sm, { reducedForkId }) =>
                    sm.stateProof.getGenesis(reducedForkId) !== undefined,
                { reducedForkId }
            );
        let isReleased = false;
        return {
            forkId,
            reducedForkId,
            release: async () => {
                if (isReleased) return;
                isReleased = true;
                await lagging.release();
            },
            installedWait: async () =>
                await waitFor(isInstalled, h.event.protocolEventTimeoutMs())
        };
    } catch (error) {
        await lagging.release();
        throw error;
    }
}
