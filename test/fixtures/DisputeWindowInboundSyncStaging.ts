// @spec-test-coverage-ignore: dispute-window sync staging exercised by explicit SpectateService, SpectateSimulateReduceAndFinalize and E2E-Spectate declarations
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import {
    type SyncResult,
    SyncVerdict
} from "@/rpc/network/services/spectate/syncVerdict";
import type SyncWindowLineage from "@/rpc/network/services/spectate/SyncWindowLineage";
import type { SyncPayload } from "@/types";
import type { ChannelId, ForkId, Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import type { ReductionNodeFailure } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { servedSyncPayload } from "@test/fixtures/SpectateResponseFixture";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { ethers, ZeroHash } from "ethers";

type HeldWindowLineage = SyncWindowLineage & {
    judgementHold?: { isEntered: boolean; release?: () => void };
};

const RESPONDER_INDEX = 0;
const REQUESTER_INDEX = 2;
// seconds; outlasts the staging's payload fetch and chain call
const OPEN_KILL_PERIOD_EVIDENCE_TIME = 60;
// The dispute-window inbound sync staging keeps the top-up out of peer 2's
// inbound storage while the dispute runs. A missing inbound run is fatal for
// dispute and audit work, so peer 2's own dispute and each of its audits fail.
const OWN_DISPUTE_MISSING_INBOUND_RUN_MESSAGE =
    "dispute - the inbound run up to the chain's head is unavailable";
const AUDIT_MISSING_INBOUND_RUN_MESSAGE =
    "Dispute audit: the inbound run is unavailable after event recovery";

function inboundMessageBlockHash(block: MessageBlockStruct): Hash {
    return hash(Codec.encode(block, Type.MessageBlock));
}

/**
 * Append a fabricated successor of the window's last applied inbound block:
 * it links to that block and repeats its messages one height above it.
 */
export function appendForgedInboundSuccessor(payload: SyncPayload): void {
    const inbound =
        payload.disputeWindows[0].reduction[0]
            .inboundMessageBlocksAppliedInReduce;
    const tip = inbound.at(-1)!;
    inbound.push({
        ...tip,
        previousBlockHash: inboundMessageBlockHash(tip),
        blockHeight: BigInt(tip.blockHeight) + 1n
    });
}

const FORGED_SIGNATURE = new ethers.Wallet(
    ethers.id("forged window signer")
).signingKey.sign(ethers.id("forged window confirmation")).serialized;

/** Append a signature no participant made to every window confirmation. */
export function forgeWindowConfirmationSignatures(payload: SyncPayload): void {
    for (const confirmation of payload.disputeWindows[0].reduction[0]
        .disputeConfirmations)
        confirmation.signatures = [
            ...confirmation.signatures,
            FORGED_SIGNATURE
        ];
}

/**
 * Forge the inputs of the window's committed disputes: add a signature by a
 * non-participant to every dispute confirmation and move the window
 * snapshot's timestamp.
 */
function forgeCommittedReductionInputs(payload: SyncPayload): void {
    forgeWindowConfirmationSignatures(payload);
    const [reduction] = payload.disputeWindows[0].reduction;
    reduction.latestStateSnapshot = {
        ...reduction.latestStateSnapshot,
        timestamp: BigInt(reduction.latestStateSnapshot.timestamp) + 1n
    };
}

/**
 * Forge the window's reduction inputs that a local reduction would check:
 * those of its committed disputes, and a confirmation of a dispute the chain
 * never committed.
 */
export function forgeWindowReductionInputs(payload: SyncPayload): void {
    forgeCommittedReductionInputs(payload);
    const window = payload.disputeWindows[0];
    const { signedDispute } = window.reduction[0].disputeConfirmations[0];
    const dispute = Codec.decode(signedDispute.encodedDispute, Type.Dispute);
    window.reduction[0].disputeConfirmations.push({
        signedDispute: {
            ...signedDispute,
            encodedDispute: Codec.encode(
                {
                    ...dispute,
                    outputSnapshotDataHash: ethers.id("uncommitted dispute")
                },
                Type.Dispute
            )
        },
        signatures: [FORGED_SIGNATURE]
    });
}

/**
 * Re-encode every dispute of the window with `input` overriding its input,
 * and claim a fabricated reduced fork whose genesis hashes its own data. The
 * proof then starts at that genesis with no milestone and no outbound block.
 */
function redirectDisputesAndFabricateReducedFork(
    payload: SyncPayload,
    input: { forkId: ForkId } | { channelId: string }
): void {
    const window = payload.disputeWindows[0];
    const channelId = Codec.decode(
        window.reduction[0].disputeConfirmations[0].signedDispute
            .encodedDispute,
        Type.Dispute
    ).input.channelId as ChannelId;
    for (const { signedDispute } of window.reduction[0].disputeConfirmations) {
        const dispute = Codec.decode(
            signedDispute.encodedDispute,
            Type.Dispute
        );
        signedDispute.encodedDispute = Codec.encode(
            { ...dispute, input: { ...dispute.input, ...input } },
            Type.Dispute
        );
    }
    const genesis = payload.latestForkGenesisSnapshot;
    const snapshotData = {
        ...genesis.snapshotData,
        originForkId: ethers.id("fabricated origin fork")
    };
    const fabricatedForkId = StateSnapshot.from({
        ...genesis,
        snapshotData
    }).snapshotDataHash;
    payload.latestForkGenesisSnapshot = {
        ...genesis,
        snapshotData,
        forkId: fabricatedForkId
    };
    window.reducedForkId = fabricatedForkId;
    // a proof is never empty: at the genesis it is block zero alone
    const fabricatedGenesis = StateSnapshot.from(
        payload.latestForkGenesisSnapshot
    );
    payload.milestoneSnapshots = [fabricatedGenesis.toStruct()];
    payload.stateProof.milestones = [
        {
            blockConfirmations: [
                Block.genesis(channelId, fabricatedGenesis)
                    .blockConfirmationStruct
            ]
        }
    ];
    // the reduced fork's genesis state is the window's reduced state
    payload.latestFinalizedEncodedState =
        window.reduction[0].latestEncodedStateMachineState;
    payload.outboundMessageBlocksOfTheLatestFork = [];
}

/**
 * Point every dispute of the window at a fork with no dispute window, and
 * claim a fabricated reduced fork whose genesis hashes its own data. The
 * proof then starts at that genesis with no milestone and no outbound block.
 */
export function redirectDisputesToForkWithoutWindow(
    payload: SyncPayload
): void {
    redirectDisputesAndFabricateReducedFork(payload, {
        forkId: ethers.id("fork without a dispute window")
    });
}

/**
 * Keep every dispute of the window on the window's fork but point it at a
 * channel with no dispute window, and claim the same fabricated reduced fork
 * as `redirectDisputesToForkWithoutWindow`.
 */
export function redirectDisputesToChannelWithoutWindow(
    payload: SyncPayload
): void {
    redirectDisputesAndFabricateReducedFork(payload, {
        channelId: ethers.id("channel without a dispute window")
    });
}

/**
 * Holds the peer's next sync once: it has read the chain's view of the
 * served windows and has not judged them yet (`SyncWindowLineage.follow`).
 */
export async function holdWindowJudgement(
    h: MathPeerTestHarness,
    peer: ReturnType<MathPeerTestHarness["getPeer"]>
): Promise<{
    isEntered: () => Promise<boolean>;
    release: () => Promise<void>;
}> {
    await h.execOnHost(peer, (sm) => {
        const lineage: HeldWindowLineage =
            sm.p2pManager.localRpc.spectate.windowLineage;
        const follow = lineage.follow;
        lineage.judgementHold = { isEntered: false };
        const { judgementHold } = lineage;
        const gate = new Promise<void>((resolve) => {
            judgementHold.release = resolve;
        });
        lineage.follow = async (...args) => {
            lineage.follow = follow;
            judgementHold.isEntered = true;
            await gate;
            return await follow.apply(lineage, args);
        };
        return true;
    });
    return {
        isEntered: () =>
            h.execOnHost(peer, (sm) => {
                const lineage: HeldWindowLineage =
                    sm.p2pManager.localRpc.spectate.windowLineage;
                return lineage.judgementHold?.isEntered ?? false;
            }),
        release: async () => {
            await h.execOnHost(peer, (sm) => {
                const lineage: HeldWindowLineage =
                    sm.p2pManager.localRpc.spectate.windowLineage;
                lineage.judgementHold?.release?.();
                return true;
            });
        }
    };
}

/**
 * A reducible disputed fork whose reduce applies a top-up of peer 0 that
 * peer 2's inbound storage never gets from its subscription. From before the
 * top-up, peer 2 holds its whole InboundMessagesProcessed handler
 * (`chainEvent`), holds only the handler's storage write (`storageWrite`, so
 * its local diamond still applies the top-up and a local reduction can run),
 * or loses the subscribed log (`droppedLog`, which chain-log recovery can
 * heal). Every peer's reduction entry points are held. Peer 0 serves a
 * payload for the source fork and `mutate` alters it. Peer 2 applies it
 * while `reduction` picks who reduces the window:
 * - `local`: nobody else, so peer 2's sync checks it with the chain's reduction call;
 * - `chainBeforeSync`: peer 0 lands only the reduction on chain first;
 * - `chainAfterViewRead`: peer 0 lands it after peer 2 read the chain's view
 *   of the window and before peer 2 runs the chain's reduction call.
 * A missing inbound run is fatal for dispute and audit work, so with the
 * whole handler held (`chainEvent`) peer 2 is also kept out of that work while
 * it lacks the top-up: its own dispute is suppressed and its subscribed
 * dispute logs are dropped. A replaying `releaseHolds` gives it back that work
 * only once the replayed top-up is stored. With the other holds peer 2's
 * dispute and audits fail, and the caller settles those errors.
 * The chain snapshot stays on the source fork. The holds stay until
 * `releaseHolds`. Besides the inbound storage it reports whether peer 2
 * blacklisted peer 0 and peer 2's fork.
 */
async function stageAndApplyDisputeWindowInboundSync(
    h: MathPeerTestHarness,
    options: {
        reduction: "local" | "chainBeforeSync" | "chainAfterViewRead";
        requesterInboundHold: "chainEvent" | "storageWrite" | "droppedLog";
        mutate: (payload: SyncPayload) => void;
        /** the requester's node answers its reduction call with a failure; the sync's error is reported, not thrown */
        nodeFailureOnReduction?: ReductionNodeFailure;
    }
) {
    let inboundHold: {
        release: (options: { replay: boolean }) => Promise<void>;
    };
    let restoreRequesterDisputeWork: (() => Promise<void>) | undefined;
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
        // its node socket answers the reduction call with the failure, which
        // a light client's local answer would not send
        ...(options.nodeFailureOnReduction
            ? {
                  rpcNodeProxiesByPeer: { [REQUESTER_INDEX]: 1 },
                  rpcNodeProxiesWithoutLightClient: { [REQUESTER_INDEX]: [0] }
              }
            : {}),
        // peer 2 lacks the top-up, so only the others are awaited
        disputingPeerIndices: [0, 3],
        beforeDispute: async () => {
            if (options.requesterInboundHold === "chainEvent") {
                const requesterStub = h.control(
                    h.getPeer(REQUESTER_INDEX)
                ).stub;
                await requesterStub.stubSuppressDisputeInitiation().request();
                const restoreDisputeLogs =
                    await h.rpcStub.holdDisputeCommittedEvents(
                        REQUESTER_INDEX,
                        { passFirst: false }
                    );
                restoreRequesterDisputeWork = async () => {
                    await restoreDisputeLogs(false);
                    await requesterStub.restoreDisputeInitiation().request();
                };
            }
            const dropped =
                options.requesterInboundHold === "droppedLog"
                    ? await h.rpcStub.dropInboundMessageLogs(REQUESTER_INDEX)
                    : undefined;
            inboundHold = dropped
                ? { release: async () => await dropped.release() }
                : options.requesterInboundHold === "chainEvent"
                  ? await h.rpcStub.holdInboundMessageEvents(REQUESTER_INDEX)
                  : await h.rpcStub.holdInboundMessageStorage(REQUESTER_INDEX);
            // a top-up of an existing participant keeps the block turns intact
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(RESPONDER_INDEX).address,
                observePeerIndices: [0, 1, 3]
            });
            await dropped?.waitUntilDropped();
        }
    });
    const responder = h.getPeer(RESPONDER_INDEX);
    const requester = h.getPeer(REQUESTER_INDEX);
    const requesterControl = h.control(requester);
    const reductionRaces = await Promise.all(
        h.peers.map((peer) => h.rpcStub.holdReductionRace(peer.index))
    );
    const releaseHolds = async (replay: boolean) => {
        await inboundHold.release({ replay });
        if (restoreRequesterDisputeWork) {
            // the replay is fire-and-forget: peer 2 takes dispute and audit
            // work back only once it stores the top-up the reduce applies
            if (replay)
                await waitFor(
                    async () =>
                        (await requesterControl.query
                            .getInboundMessageBlock(servedInboundHashes.at(-1)!)
                            .request()) !== null,
                    h.event.protocolEventTimeoutMs()
                );
            await restoreRequesterDisputeWork();
        }
        for (const race of reductionRaces)
            await race.release({
                replayEvents: replay,
                keepTasksHeld: !replay
            });
    };

    const response = await h.execOnHost(
        requester,
        async (sm, args) =>
            sm.p2pManager.remoteRpc.spectateService
                .onSpectateRequest({
                    channelId: sm.channelId,
                    forkId: args.forkId
                })
                .request(args.source),
        { source: responder.address, forkId: sourceForkId }
    );
    const payload = Codec.decode(servedSyncPayload(response), Type.SyncPayload);
    expect(payload.disputeWindows.map((window) => window.forkId)).to.deep.equal(
        [sourceForkId]
    );
    const reducedForkId = payload.disputeWindows[0].reducedForkId as ForkId;
    const servedInboundHashes =
        payload.disputeWindows[0].reduction[0].inboundMessageBlocksAppliedInReduce.map(
            inboundMessageBlockHash
        );
    // premise: the reduce applies the top-up
    expect(servedInboundHashes.length).to.be.greaterThan(0);
    // a held handler keeps it from peer 2; a dropped log can already be
    // recovered while peer 2 audits the dispute
    if (options.requesterInboundHold !== "droppedLog")
        for (const blockHash of servedInboundHashes)
            expect(
                await requesterControl.query
                    .getInboundMessageBlock(blockHash)
                    .request()
            ).to.equal(null);
    const servedConfirmations =
        payload.disputeWindows[0].reduction[0].disputeConfirmations;
    const servedDisputeHashes = servedConfirmations.map(
        (confirmation) =>
            hash(confirmation.signedDispute.encodedDispute) as Hash
    );
    // hex signatures the responder served on the window's confirmations
    const servedSignatures = new Set(
        servedConfirmations.flatMap((confirmation) =>
            confirmation.signatures.map(String)
        )
    );
    const servedWindowSnapshotHash = StateSnapshot.from(
        payload.disputeWindows[0].reduction[0].latestStateSnapshot
    ).hash;
    options.mutate(payload);
    const appliedInboundHashes =
        payload.disputeWindows[0].reduction[0].inboundMessageBlocksAppliedInReduce.map(
            inboundMessageBlockHash
        );
    const appliedConfirmations =
        payload.disputeWindows[0].reduction[0].disputeConfirmations;
    const appliedDisputeHashes = appliedConfirmations.map(
        (confirmation) =>
            hash(confirmation.signedDispute.encodedDispute) as Hash
    );
    const unservedSignatures = [
        ...new Set(
            appliedConfirmations.flatMap((confirmation) =>
                confirmation.signatures
                    .map(String)
                    .filter((signature) => !servedSignatures.has(signature))
            )
        )
    ];
    const appliedWindowSnapshotHash = StateSnapshot.from(
        payload.disputeWindows[0].reduction[0].latestStateSnapshot
    ).hash;

    if (options.reduction === "chainBeforeSync")
        expect(
            await h.scenario.finalizeReductionOnChainOnly(
                RESPONDER_INDEX,
                sourceForkId
            )
        ).to.equal(true);

    const inboundHeadBefore = await requesterControl.query
        .getLatestInboundMessageHash()
        .request();
    const requesterStub = requesterControl.stub;
    const applyPayload = (encodedSyncPayload: string) =>
        h.execOnHost(
            requester,
            async (sm, args) =>
                sm.p2pManager.localRpc.spectate
                    .spectateAnsweredWith(args.encodedSyncPayload)
                    .requestSync(args.source, sm.channelId, args.forkId),
            {
                source: responder.address,
                forkId: sourceForkId,
                encodedSyncPayload
            }
        );
    const encodedPayload = Codec.encode(payload, Type.SyncPayload) as string;
    await requesterStub.recordSyncRejections().request();
    let outcome: SyncResult | undefined;
    let syncError: string | undefined;
    // an apply that ends in an error is reported when the option expects it
    const settleApply = async (pending: Promise<SyncResult>) => {
        try {
            return await pending;
        } catch (error) {
            if (!options.nodeFailureOnReduction) throw error;
            syncError = errorMessage(error);
            return undefined;
        }
    };
    let rejections: string[];
    let reductionCallsFailed = 0;
    if (options.nodeFailureOnReduction)
        await requesterStub
            .stubNodeFailureOnReductionCalls(options.nodeFailureOnReduction)
            .request();
    try {
        if (
            options.reduction === "local" ||
            options.reduction === "chainBeforeSync"
        )
            outcome = await settleApply(applyPayload(encodedPayload));
        else {
            const held = await holdWindowJudgement(h, requester);
            const pending = applyPayload(encodedPayload);
            try {
                await waitFor(held.isEntered, h.event.protocolEventTimeoutMs());
                expect(
                    await h.scenario.finalizeReductionOnChainOnly(
                        RESPONDER_INDEX,
                        sourceForkId
                    )
                ).to.equal(true);
            } finally {
                await held.release();
                outcome = await settleApply(pending);
            }
        }
        rejections = await requesterStub
            .restoreRecordedSyncRejections()
            .request();
        if (options.nodeFailureOnReduction)
            reductionCallsFailed = (
                await requesterStub.getReductionCallObservation().request()
            ).failed;
    } finally {
        await requesterStub.restoreRecordedSyncRejections().request();
        if (options.nodeFailureOnReduction)
            await requesterStub.restoreNodeFailureOnReductionCalls().request();
    }
    // premise: the chain has not adopted the reduced fork
    expect(
        StateSnapshot.from(await h.channelManager.getStateSnapshot(h.channelId))
            .forkID
    ).to.equal(sourceForkId);

    const storedInboundHashes: Hash[] = [];
    for (const blockHash of new Set([
        ...servedInboundHashes,
        ...appliedInboundHashes
    ]))
        if (
            await requesterControl.query
                .getInboundMessageBlock(blockHash)
                .request()
        )
            storedInboundHashes.push(blockHash);
    const storedConfirmationSignatures = await h.execOnHost(
        requester,
        async (sm, args) =>
            args.disputeHashes.map((disputeHash) => {
                const confirmation =
                    sm.storage.disputes.getDisputeConfirmation(disputeHash);
                return confirmation
                    ? confirmation.signatures.map(String)
                    : null;
            }),
        { disputeHashes: appliedDisputeHashes }
    );
    // hex signatures the requester holds on the applied confirmations
    const storedSignatures = new Set(
        storedConfirmationSignatures.flatMap((signatures) => signatures ?? [])
    );

    return {
        accepted: outcome && outcome.verdict === SyncVerdict.Verified,
        result: outcome,
        syncError,
        reductionCallsFailed,
        rejections,
        responderBlacklisted: await requesterControl.query
            .isBlacklisted(responder.address)
            .request(),
        requesterForkId: await requesterControl.query.getForkId().request(),
        sourceForkId,
        reducedForkId,
        servedInboundHashes,
        appliedInboundHashes,
        storedInboundHashes,
        // applied disputes the responder did not serve, held after the sync
        storedUnservedDisputeHashes: appliedDisputeHashes.filter(
            (disputeHash, index) =>
                !servedDisputeHashes.includes(disputeHash) &&
                storedConfirmationSignatures[index] !== null
        ),
        // served disputes held after the sync
        storedServedDisputeHashes: appliedDisputeHashes.filter(
            (disputeHash, index) =>
                servedDisputeHashes.includes(disputeHash) &&
                storedConfirmationSignatures[index] !== null
        ),
        servedDisputeHashes,
        // applied signatures the responder did not serve, held after the sync
        storedUnservedSignatures: unservedSignatures.filter((signature) =>
            storedSignatures.has(signature)
        ),
        unservedSignatures,
        servedWindowSnapshotHash,
        appliedWindowSnapshotHash,
        appliedWindowSnapshotStored:
            (await requesterControl.query
                .getStateSnapshotStructByHash(appliedWindowSnapshotHash)
                .request()) !== null,
        inboundHeadBefore,
        inboundHeadAfter: await requesterControl.query
            .getLatestInboundMessageHash()
            .request(),
        releaseHolds
    };
}

/**
 * Settles the errors of peer 2's dispute and audits and, when its sync threw
 * `syncError`, that error's fatal report: a read no node answers has one.
 */
async function settleRequesterErrors(syncError?: string): Promise<void> {
    // the first settle leaves the other errors for the next ones; the last
    // fails on anything else still left
    await MathTestSession.settleDetached({
        expectedErrorIncludes: OWN_DISPUTE_MISSING_INBOUND_RUN_MESSAGE,
        throwOnError: false
    });
    await MathTestSession.settleDetached({
        expectedErrorIncludes: AUDIT_MISSING_INBOUND_RUN_MESSAGE,
        throwOnError: syncError === undefined
    });
    if (syncError !== undefined)
        await MathTestSession.expectFirstDetachedError({
            includes: syncError,
            required: false
        });
}

/**
 * `stageAndApplyDisputeWindowInboundSync` with the storage-write hold;
 * releases the holds without replay, then settles the missing-inbound-run
 * errors that the hold causes in peer 2's dispute and audits.
 */
export async function applyDisputeWindowInboundSyncPayload(
    h: MathPeerTestHarness,
    options: {
        reduction: "local" | "chainBeforeSync" | "chainAfterViewRead";
        mutate: (payload: SyncPayload) => void;
        nodeFailureOnReduction?: ReductionNodeFailure;
    }
) {
    const { releaseHolds, ...result } =
        await stageAndApplyDisputeWindowInboundSync(h, {
            ...options,
            requesterInboundHold: "storageWrite"
        });
    await releaseHolds(false);
    await settleRequesterErrors(result.syncError);
    return result;
}

/**
 * Peer 2, a participant, syncs a chain-final but unadopted window whose
 * inbound list a byzantine responder extended with a fabricated successor.
 * The chain then adopts the reduced fork and the participants author blocks
 * on it, so peer 2 authors and signs one of them. Neither peer 2 nor any
 * other participant may ever hold the fabricated block, and peer 2's block
 * carries none of it. Peer 2 ends with the genuine top-up: from its replayed
 * chain event (`heldEvent`) or, when its subscribed log was lost
 * (`droppedLog`), from chain-log recovery, which may already run while peer 2
 * audits the dispute, so this mode checks only the end state.
 */
export async function assertSyncedParticipantNeverSignsInjectedInbound(
    h: MathPeerTestHarness,
    requesterInboundLoss: "heldEvent" | "droppedLog"
): Promise<void> {
    const participantIndices = [0, REQUESTER_INDEX, 3];
    const {
        accepted,
        rejections,
        sourceForkId,
        reducedForkId,
        servedInboundHashes,
        appliedInboundHashes,
        releaseHolds
    } = await stageAndApplyDisputeWindowInboundSync(h, {
        reduction: "chainBeforeSync",
        requesterInboundHold:
            requesterInboundLoss === "heldEvent" ? "chainEvent" : "droppedLog",
        mutate: appendForgedInboundSuccessor
    });
    expect(rejections).to.deep.equal([]);
    expect(accepted).to.equal(true);
    const forgedHash = appliedInboundHashes.at(-1)!;
    const genuineTopUpHash = servedInboundHashes.at(-1)!;

    await releaseHolds(true);
    const keptOutOfAudits = requesterInboundLoss === "heldEvent";
    // a held handler kept peer 2 out of audit work: it never handled the
    // window's dispute logs, its window came from the sync
    if (keptOutOfAudits)
        expect(
            h.event.getEventCallCount(REQUESTER_INDEX, "onDisputeCommitted")
        ).to.equal(0);
    const { newForkId } = await h.dispute.resolveDisputeWait({
        forkId: sourceForkId,
        honestPeerIndices: participantIndices,
        // peers 0 and 3 committed during staging; peer 2 handled none
        expectedDisputesCommittedPerPeer: keptOutOfAudits ? 0 : 1
    });
    expect(newForkId).to.equal(reducedForkId);
    const requester = h.getPeer(REQUESTER_INDEX);
    const requesterQuery = h.control(requester).query;
    // the sync dropped the window's list -> a chain event or chain-log
    // recovery (before or after the sync) delivers the genuine block
    await h.eventCountsBarrier.waitFor(
        async () =>
            (await requesterQuery
                .getInboundMessageBlock(genuineTopUpHash)
                .request()) !== null,
        {
            timeoutMs: h.event.protocolEventTimeoutMs(),
            timeoutMessage: "peer 2 did not receive the genuine top-up"
        }
    );

    // one block per participant -> peer 2 authors and signs one of them.
    // Blocks below the final point are pruned: each new final block is read
    // while it is the tip
    const firstNewHeight = await requesterQuery
        .getNextBlockHeight(newForkId)
        .request();
    const requesterBlocks: Block[] = [];
    for (let count = 0; count < participantIndices.length; count++) {
        await h.transition.advanceState({
            count: 1,
            waitForPeers: participantIndices,
            waitForFinalization: true
        });
        const tipHeight =
            (await requesterQuery.getNextBlockHeight(newForkId).request()) - 1;
        const bundle = await requesterQuery
            .getBlockByHeight(newForkId, tipHeight)
            .request();
        expect(bundle).to.not.equal(null);
        const block = Block.fromSignedBlock(
            Codec.decode(bundle!.encodedSignedBlock, Type.SignedBlock)
        );
        if (block.author === requester.address) requesterBlocks.push(block);
    }
    await h.assert.sync.peersInSyncWait({ peerIndices: participantIndices });
    const nextHeight = await requesterQuery
        .getNextBlockHeight(newForkId)
        .request();
    expect(nextHeight - firstNewHeight).to.be.at.least(
        participantIndices.length
    );
    expect(requesterBlocks.length).to.be.greaterThan(0);
    for (const block of requesterBlocks) {
        expect(block.signerAddress).to.equal(requester.address);
        expect(block.messageBlocks.map(inboundMessageBlockHash)).to.not.include(
            forgedHash
        );
    }

    const responderHead = await h
        .control(h.getPeer(RESPONDER_INDEX))
        .query.getLatestInboundMessageHash()
        .request();
    for (const index of participantIndices) {
        const peer = h.getPeer(index);
        expect(
            await h
                .control(peer)
                .query.getInboundMessageBlock(forgedHash)
                .request()
        ).to.equal(null);
        expect(
            await h.control(peer).query.getLatestInboundMessageHash().request()
        ).to.equal(responderHead);
    }
    expect(responderHead).to.equal(genuineTopUpHash);
}

/**
 * Peer 2, a participant kept out of the window's dispute logs, syncs a
 * chain-final but unadopted window whose reduction inputs a byzantine
 * responder forged (`forgeCommittedReductionInputs`). Peer 3 then fetches the
 * window from peer 2: a reduction final on chain is served by its result
 * alone (no execution inputs), so none of the forged confirmations.
 */
export async function assertSyncedParticipantServesOnlyGenuineWindowInputs(
    h: MathPeerTestHarness
): Promise<void> {
    const r = await stageAndApplyDisputeWindowInboundSync(h, {
        reduction: "chainBeforeSync",
        requesterInboundHold: "chainEvent",
        mutate: forgeCommittedReductionInputs
    });
    expect(r.rejections).to.deep.equal([]);
    expect(r.accepted).to.equal(true);
    expect(r.storedUnservedSignatures).to.deep.equal([]);
    expect(r.storedUnservedDisputeHashes).to.deep.equal([]);
    await r.releaseHolds(true);
    // premise: peer 2 handled none of the window's dispute logs, so the sync
    // was its only source of the window's confirmations
    expect(
        h.event.getEventCallCount(REQUESTER_INDEX, "onDisputeCommitted")
    ).to.equal(0);

    const response = await h.execOnHost(
        h.getPeer(3),
        async (sm, args) =>
            sm.p2pManager.remoteRpc.spectateService
                .onSpectateRequest({
                    channelId: sm.channelId,
                    forkId: args.forkId
                })
                .request(args.source),
        {
            source: h.getPeer(REQUESTER_INDEX).address,
            forkId: r.sourceForkId
        }
    );
    const served = Codec.decode(servedSyncPayload(response), Type.SyncPayload);
    expect(served.disputeWindows.map((window) => window.forkId)).to.deep.equal([
        r.sourceForkId
    ]);
    const [window] = served.disputeWindows;
    expect(window.reducedForkId).to.equal(r.reducedForkId);
    expect(r.unservedSignatures.length).to.be.greaterThan(0);
    // the chain's final result is authoritative: the window carries no
    // reduce input, so none of the forged confirmations
    expect(window.reduction).to.deep.equal([]);
}

/**
 * Peer 2, kept out of the window's dispute logs, syncs peer 0's genuine
 * payload for a chain-final but unadopted window and moves to its reduced
 * fork, so the source fork's dispute logs are no longer relevant to it. The
 * sync stores none of the window's confirmations and deletes the source
 * fork, whose reduction is final on chain. Peer 2 then loads the window
 * again. Reports the commitments that load returns (null: none readable), the served dispute hashes peer 2 then holds, and peer 2's
 * audit reads during the recovery.
 */
export async function recoverWindowDisputesAfterSyncPastFork(
    h: MathPeerTestHarness
) {
    const r = await stageAndApplyDisputeWindowInboundSync(h, {
        reduction: "chainBeforeSync",
        requesterInboundHold: "chainEvent",
        mutate: () => {}
    });
    await r.releaseHolds(false);
    const requester = h.getPeer(REQUESTER_INDEX);
    const disputeLogsHandledDuringSync = h.event.getEventCallCount(
        REQUESTER_INDEX,
        "onDisputeCommitted"
    );
    // the audit's first chain-backed check (DisputeValidationService)
    const audit = await h.chainReads.observe(
        REQUESTER_INDEX,
        "isDisputeInboundHashValid"
    );
    const recoveredCommitments = await h.execOnHost(
        requester,
        async (sm, args) => {
            const window = await sm.eventSyncService.loadSynchronizedWindow(
                sm.channelId,
                args.forkId
            );
            return window ? window.commitments.map(String) : null;
        },
        { forkId: r.sourceForkId }
    );
    const auditReads = await audit.observation();
    await audit.restore();
    const heldDisputeHashes: Hash[] = [];
    for (const disputeHash of r.servedDisputeHashes)
        if (
            await h
                .control(requester)
                .query.hasDisputeConfirmation(disputeHash)
                .request()
        )
            heldDisputeHashes.push(disputeHash);
    return {
        accepted: r.accepted,
        rejections: r.rejections,
        sourceForkId: r.sourceForkId,
        reducedForkId: r.reducedForkId,
        requesterForkId: r.requesterForkId,
        storedServedDisputeHashesAfterSync: r.storedServedDisputeHashes,
        servedDisputeHashes: r.servedDisputeHashes,
        disputeLogsHandledDuringSync,
        recoveredCommitments,
        heldDisputeHashes,
        auditReads: auditReads.local.reads + auditReads.chain.reads
    };
}

/**
 * A reducible disputed fork, whose reduce applies a top-up of peer 0, with
 * every peer's reduction tasks held. Peer 2 fetches peer 0's payload for it.
 * `reduce` runs peer 2's real `simulateReduceAndFinalize` on the (altered)
 * payload's window, expecting its `reducedForkId`; `chainReducedForkId` reads
 * the chain's result for the window. `killPeriod: "open"` returns before the
 * window's kill period ends.
 */
export async function stageChainWindowReduction(
    h: MathPeerTestHarness,
    options?: { killPeriod?: "open" }
) {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
        // a top-up of an existing participant -> the reduce applies an inbound block
        beforeDispute: async () => {
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(RESPONDER_INDEX).address
            });
        },
        // a long evidence time keeps the kill period open through the call
        ...(options?.killPeriod === "open" && {
            skipEvidenceWait: true,
            timeConfig: { evidenceTime: OPEN_KILL_PERIOD_EVIDENCE_TIME }
        })
    });
    const responder = h.getPeer(RESPONDER_INDEX);
    const requester = h.getPeer(REQUESTER_INDEX);
    const requesterControl = h.control(requester);
    const response = await h.execOnHost(
        requester,
        async (sm, args) =>
            sm.p2pManager.remoteRpc.spectateService
                .onSpectateRequest({
                    channelId: sm.channelId,
                    forkId: args.forkId
                })
                .request(args.source),
        { source: responder.address, forkId: sourceForkId }
    );
    const payload = Codec.decode(servedSyncPayload(response), Type.SyncPayload);
    expect(payload.disputeWindows.map((window) => window.forkId)).to.deep.equal(
        [sourceForkId]
    );
    const chainReducedForkId = () => h.query.reducedForkOnChain(sourceForkId);
    // premise: nobody reduced the window yet, and its reduce applies the top-up
    expect(await chainReducedForkId()).to.equal(ZeroHash);
    expect(
        payload.disputeWindows[0].reduction[0]
            .inboundMessageBlocksAppliedInReduce.length
    ).to.be.greaterThan(0);
    return {
        sourceForkId,
        payload,
        reducedForkId: payload.disputeWindows[0].reducedForkId as ForkId,
        chainReducedForkId,
        reduce: (alteredPayload: SyncPayload) =>
            requesterControl.spectate
                .simulateSyncWindowReduction(
                    Codec.encode(alteredPayload, Type.SyncPayload) as string,
                    0
                )
                .request()
    };
}
