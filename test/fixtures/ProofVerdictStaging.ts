// @spec-test-coverage-ignore: verdict reads exercised by explicit ProofVerdict declarations
import type {
    ConflictBasis,
    ConflictLoser,
    ProofTier,
    ProofVerdict
} from "@/stateProof/types";
import type { SyncPayload } from "@/types";
import { Codec, Type } from "@/utils";
import { applyPinnedSyncPayload } from "@test/fixtures/HistoricSyncStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { localFinalizedView } from "@test/fixtures/ProofOwnerStaging";
import {
    lastServedBlock,
    servingSignedConflictAt,
    stageAnchoredHistory
} from "@test/fixtures/SyncProofStaging";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** What a received proof's verdict says, read across the port. */
export type VerdictView = {
    kind: ProofVerdict["kind"];
    /** of a conflict, else null */
    basis: ConflictBasis | null;
    /** of a conflict, null when none or no conflict */
    loser: ConflictLoser | null;
    /** a conflict found from this node's own final point */
    isFromFinalPoint: boolean | null;
    /** for `known` and `conflict`: the proof ends below the own final point */
    isBelowFinalPoint: boolean | null;
    /** for `lostOwnBlock`: the height of the block this node signed */
    lostHeight: number | null;
    /** for `invalid`: the reason */
    reason: string | null;
    /** the trusted start the verdict's walk passed from; null for `invalid` */
    tier: ProofTier | null;
    /** for an installable verdict: the heights of the blocks to replay */
    replayHeights: number[] | null;
    /** for `known` below the final point: the hop count of the smaller stored proof it gives; null without one */
    compactionHopCount: number | null;
    /** with `applyCompaction`: whether that smaller stored proof was written; null without one */
    isCompacted: boolean | null;
};

/** A received proof as `apply` judges it, encoded for the port. */
export type EncodedProof = {
    encodedStateProof: string;
    encodedMilestoneSnapshots: string[];
    encodedFinalizedState: string;
};

/** The proof `payload` serves. */
export function servedProof(payload: SyncPayload): EncodedProof {
    return {
        encodedStateProof: String(
            Codec.encode(payload.stateProof, Type.StateProof)
        ),
        encodedMilestoneSnapshots: payload.milestoneSnapshots.map((snapshot) =>
            String(Codec.encode(snapshot, Type.StateSnapshot))
        ),
        encodedFinalizedState: String(payload.latestFinalizedEncodedState)
    };
}

/**
 * `proof` with one more milestone: the block of `encodedConfirmation`
 * alone, and its snapshot `encodedSnapshot` as that milestone's snapshot.
 */
export function withMilestone(
    proof: EncodedProof,
    milestone: { encodedConfirmation: string; encodedSnapshot: string }
): EncodedProof {
    const stateProof = Codec.decode(proof.encodedStateProof, Type.StateProof);
    return {
        ...proof,
        encodedStateProof: String(
            Codec.encode(
                {
                    milestones: [
                        ...stateProof.milestones,
                        {
                            blockConfirmations: [
                                Codec.decode(
                                    milestone.encodedConfirmation,
                                    Type.BlockConfirmation
                                )
                            ]
                        }
                    ]
                },
                Type.StateProof
            )
        ),
        encodedMilestoneSnapshots: [
            ...proof.encodedMilestoneSnapshots,
            milestone.encodedSnapshot
        ]
    };
}

/** `peer`'s own proof of its active fork through its head. */
export async function ownProof(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<EncodedProof> {
    return await h.execOnHost(peer, async (sm, _args, modules) => {
        const built = await sm.stateProofModule.buildStateProof(sm.forkId);
        return {
            encodedStateProof: String(
                modules.Codec.encode(built.stateProof, modules.Type.StateProof)
            ),
            encodedMilestoneSnapshots: built.evidence.milestoneSnapshots.map(
                (snapshot) =>
                    String(
                        modules.Codec.encode(
                            snapshot,
                            modules.Type.StateSnapshot
                        )
                    )
            ),
            encodedFinalizedState: String(built.encodedFinalizedState)
        };
    });
}

/**
 * The verdict `requester`'s stored-proof module gives `proof` of its
 * active fork, with the blocks of `appendedConfirmations` (encoded block
 * confirmations) added to its last run (`apply` of the proof, whose
 * install this caller declines); nothing is written.
 * With `applyCompaction` the compaction of a `known` verdict below the
 * final point is applied, as a sync does.
 */
export async function classifyProof(
    h: MathPeerTestHarness,
    requester: Peer,
    proof: EncodedProof,
    appendedConfirmations: string[] = [],
    options: { applyCompaction?: boolean } = {}
): Promise<VerdictView> {
    return await h.execOnHost(
        requester,
        async (sm, args, modules) => {
            const { Codec: codec, Type: type } = modules;
            const stateProof = codec.decode(
                args.encodedStateProof,
                type.StateProof
            );
            const appended = args.appendedConfirmations.map((encoded) =>
                codec.decode(encoded, type.BlockConfirmation)
            );
            const milestones = stateProof.milestones.map(
                (milestone, index, all) => ({
                    blockConfirmations: [
                        ...milestone.blockConfirmations,
                        ...(index === all.length - 1 ? appended : [])
                    ]
                })
            );
            const genesis =
                sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                    sm.forkId
                )!;
            const { verdict } = await sm.stateProofModule.apply({
                kind: "proof",
                received: {
                    stateProof: { milestones },
                    evidence: {
                        genesisStateSnapshotData: genesis.snapshotData,
                        milestoneSnapshots: args.encodedMilestoneSnapshots.map(
                            (encoded) =>
                                codec.decode(encoded, type.StateSnapshot)
                        )
                    },
                    genesis,
                    encodedFinalizedState: args.encodedFinalizedState
                },
                // the verdict only: no install
                prepareInstall: async () => undefined
            });
            const compaction =
                verdict.kind === "known" && verdict.isBelowFinalPoint
                    ? verdict.compaction
                    : undefined;
            const isCompacted =
                args.applyCompaction && compaction
                    ? await sm.stateProofModule.apply({
                          kind: "compaction",
                          forkId: sm.forkId,
                          compaction
                      })
                    : null;
            return {
                kind: verdict.kind,
                basis: verdict.kind === "conflict" ? verdict.basis : null,
                loser:
                    verdict.kind === "conflict"
                        ? (verdict.loser ?? null)
                        : null,
                isFromFinalPoint:
                    verdict.kind === "conflict"
                        ? verdict.isFromFinalPoint
                        : null,
                isBelowFinalPoint:
                    verdict.kind === "conflict" || verdict.kind === "known"
                        ? verdict.isBelowFinalPoint
                        : null,
                lostHeight:
                    verdict.kind === "lostOwnBlock" ? verdict.height : null,
                reason: verdict.kind === "invalid" ? verdict.reason : null,
                tier: "walk" in verdict ? verdict.walk.tier : null,
                replayHeights:
                    "replay" in verdict
                        ? verdict.replay.map((block) => block.height)
                        : null,
                compactionHopCount: compaction ? compaction.hops.length : null,
                isCompacted
            };
        },
        {
            ...proof,
            appendedConfirmations,
            applyCompaction: options.applyCompaction ?? false
        },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/** The verdict `requester` gives the proof `payload` serves. */
export async function classifyPayload(
    h: MathPeerTestHarness,
    requester: Peer,
    payload: SyncPayload
): Promise<VerdictView> {
    return await classifyProof(h, requester, servedProof(payload));
}

/**
 * `requester` applies `payload` as peer 0's answer to a request pinned at
 * the payload's last block. Returns the verdict, the rejection reasons, and
 * `requester`'s own final point before and after.
 */
export async function applyAndReadFinalPoint(
    h: MathPeerTestHarness,
    requester: Peer,
    payload: SyncPayload
) {
    const forkId = String(payload.latestForkGenesisSnapshot.forkId);
    const before = await localFinalizedView(h, requester.index, forkId);
    const outcome = await applyPinnedSyncPayload(
        h,
        requester,
        h.getPeer(0),
        forkId,
        lastServedBlock(payload).height,
        payload
    );
    return {
        ...outcome,
        before,
        after: await localFinalizedView(h, requester.index, forkId)
    };
}

/**
 * Peer 2 is cut off after the anchor, so peers 0 and 1 hold tail blocks
 * above it that both signed. Peer 1 is served a final point at the first
 * tail height, signed by all three, that commits another snapshot than
 * its tail block there. Returns the verdict, the rejection reasons, peer
 * 1's block at that height before and after (hash and whether peer 1
 * signed it), and its own final point before and after.
 */
export async function applyFinalPointOverOwnSignedTail(h: MathPeerTestHarness) {
    const { anchor, forkId, payload } = await stageAnchoredHistory(h, {
        blocksAfter: 2,
        cutPeer: true
    });
    const requester = h.getPeer(1);
    const tailHeight = anchor.blockHeight + 1;
    const heldBlock = async () => {
        const bundle = await h
            .control(requester)
            .query.getBlockByHeight(forkId, tailHeight)
            .request();
        return bundle
            ? {
                  hash: bundle.hash,
                  isSignedByRequester: [
                      bundle.author,
                      ...bundle.confirmationSignerAddresses
                  ].includes(requester.address)
              }
            : null;
    };
    const tailBefore = await heldBlock();
    const conflicting = await servingSignedConflictAt(
        h,
        payload,
        anchor,
        tailHeight
    );
    const outcome = await applyAndReadFinalPoint(
        h,
        requester,
        conflicting.payload
    );
    return {
        ...outcome,
        tailHeight,
        tailBefore,
        tailAfter: await heldBlock()
    };
}
