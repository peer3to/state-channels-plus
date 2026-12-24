import { findAnswerSizeViolation, type SyncRequest } from "./syncMessages";
import { orderOutboundSnapshots } from "./SyncPayloadGenerator";
import {
    ABORTED,
    abstain,
    outdatedFork,
    reject,
    suspect,
    type SyncResult,
    SyncVerdict
} from "./syncVerdict";
import SyncWindowLineage, { type SyncChainView } from "./SyncWindowLineage";
import {
    ProofTier,
    type ProofTierWalk,
    type StateProofEvidence
} from "@/agreementManager/AgreementManager";
import Clock from "@/Clock";
import { Block, StateSnapshot } from "@/models";
import type P2PManager from "@/P2PManager";
import { Status, SyncPayload } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import { Address, Bytes, ChannelId, ForkId, Timestamp } from "@/types/types";
import { Codec, hash, Logger, Type } from "@/utils";
import { channelKey } from "@/utils/channelKey";
import { config } from "@/utils/config";
import { reportFatal } from "@/utils/reportFatal";
import type {
    MessageBlockStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ZeroHash } from "ethers";

/** A payload that passed the chain checks: what the dry run needs. */
export type VerifiedPayload = {
    syncPayload: SyncPayload;
    /** the latest fork the payload proves */
    forkId: ForkId;
    walk: ProofTierWalk;
    base: SyncReplayBase;
    /** the unfinalized blocks of the last run above the base */
    tail: Block[];
    /** the unresolved windows whose reduce input this sync's own reduction checked */
    selfReducedForkIds: Set<ForkId>;
    /** the served windows whose reduction is final on chain */
    finalForkIds: Set<ForkId>;
    /** the verified outbound runs: before and on the latest fork */
    outboundMessageBlocks: MessageBlockStruct[];
    /** the chain's snapshot the payload was verified against */
    chainSnapshot: StateSnapshotStruct;
    /**
     * the synced fork's anchor on chain: the newer of the chain's snapshot
     * and the chain walk's start, else the fork genesis
     */
    chainAnchor: StateSnapshot;
};

/** A verified payload carries its checked parts. */
type PayloadVerification = SyncResult & { payload?: VerifiedPayload };

/** What was fixed when the payload arrived: a repeated check judges it the same. */
type PayloadArrival = {
    receivedAt: Timestamp;
    /** this node was still in its initial sync */
    isInitialSync: boolean;
    /** an initial sync's verdict when this node's chain view did not reach the peer's */
    behindServerView?: SyncResult;
};

/** The state the detached proof starts from and where the tail starts. */
type SyncReplayBase = {
    snapshot: StateSnapshot;
    state: Bytes;
    /** at an earlier point of the last run: its block there */
    block?: Block;
    fromIndex: number;
};

/** The walk evidence the payload serves. */
export function getPayloadEvidence(
    syncPayload: SyncPayload
): StateProofEvidence {
    return {
        genesisStateSnapshotData:
            syncPayload.latestForkGenesisSnapshot.snapshotData,
        milestoneSnapshots: syncPayload.milestoneSnapshots
    };
}

/**
 * The first step of a sync on the requester side: checks a received
 * payload against the chain. A payload that passes goes to the dry run of
 * its tail (`SyncDryRun`).
 */
export default class SyncPayloadVerifier {
    private readonly windowLineage: SyncWindowLineage;
    // The end of each replaced fork's grace period, fixed at the first answer
    // that serves it: a later chain read never extends it.
    private readonly graceEnds = new Map<ForkId, Timestamp>();

    constructor(
        private readonly p2pManager: P2PManager,
        private readonly logger: Logger,
        /** ends the wait for the chain head when the service is disposed */
        private readonly disposal: AbortSignal
    ) {
        this.windowLineage = new SyncWindowLineage(p2pManager, logger);
    }

    /**
     * Verifies `encodedSyncPayload` from `peerAddress` for `syncRequest`
     * against the chain. The channel is taken from the request, never from
     * the payload. Order: answer size, decode, admission, conflicting blocks within the
     * proof, chain head wait, an outdated fork (initial sync), the dispute
     * windows and their reductions, the genesis, the outbound runs, the
     * latest fork and the requested height, the proof walk, the replay base,
     * the balance invariant.
     * - `Verified`: the checked payload facts for the dry run.
     * - `Rejected`: the responder's fault. One found by a chain check is
     *   judged against a chain snapshot that still stood after it.
     * - `Abstained`: a disposed runtime, a chain view still behind the
     *   payload's `chainBlock` after one agreement time outside the initial
     *   sync, a channel that closed on chain when this node is no spectator
     *   any more, a window the chain has not reduced, a latest fork disputed
     *   on chain (reduced, not adopted), or a proof below the chain's anchor
     *   this node holds the state of.
     * - `OutdatedFork`: in the initial sync, the payload's latest fork was
     *   replaced on chain less than one agreement time ago
     *   (`judgeOutdatedFork`); after that it is `Rejected`.
     * - `Suspected`: in the initial sync, a chain view still behind the
     *   payload's `chainBlock` after the next chain block.
     * - `Aborted`: a spectator found an active dispute of the latest fork
     *   the proof lists (a dispute of an earlier fork alone never aborts),
     *   a proof below the chain's anchor whose state it does not hold, or
     *   the channel closed on chain.
     * A throw is an internal failure, no verdict on the peer; fatal for a
     * chain snapshot that seats this signer while it is a synced spectator,
     * and for a participant or pending participant whose state and proof are
     * both below the chain's anchor.
     */
    public async verify(
        peerAddress: string,
        syncRequest: SyncRequest,
        encodedSyncPayload: Bytes
    ): Promise<PayloadVerification> {
        const channelId = syncRequest.channelId;

        // A malicious/broken peer can return bytes that aren't a valid
        // Codec.encode(SyncPayload): that is the peer's fault.
        let syncPayload: SyncPayload;
        try {
            const sizeViolation = findAnswerSizeViolation(encodedSyncPayload);
            if (sizeViolation) return reject(sizeViolation);
            syncPayload = Codec.decode(encodedSyncPayload, Type.SyncPayload);
        } catch (e) {
            this.logger.warn(e);
            return reject("payload undecodable");
        }
        const stateManager = this.p2pManager.stateManager;
        const admissionViolation = this.findAdmissionViolation(syncPayload);
        if (admissionViolation) return reject(admissionViolation);
        // two different blocks at one height of a fork are no history,
        // whatever part of the proof the chain's walk checks
        const conflictingBlocks = stateManager.stateProof.findConflictingBlocks(
            syncPayload.stateProof
        );
        if (conflictingBlocks.length > 0) {
            await this.handleDoubleSigners(channelId, conflictingBlocks);
            return reject("the proof holds different blocks at one height");
        }
        // every check below reads the chain: judge only once this node's chain
        // view has reached the server's. a view still behind it after one
        // agreement window is no verdict - a lagging provider and a server
        // naming a future block look the same. the initial sync waits for the
        // next chain block only and then suspects the peer; its own deadline
        // bounds that wait
        const isInitialSync = stateManager.status === Status.OPENED;
        const receivedAt = Clock.getTimeInSeconds();
        const reachedServerView =
            await stateManager.eventSyncService.waitForChainHead(
                Number(syncPayload.chainBlock),
                stateManager.timeConfig.agreementTime *
                    (isInitialSync ? 2 : 1) *
                    1000,
                this.disposal,
                isInitialSync
            );
        // a disposed runtime ends the wait: no evidence against the peer
        if (this.disposal.aborted) return abstain();
        if (!reachedServerView && !isInitialSync) {
            this.logger.warn("chain view behind the peer's, no verdict", {
                peerAddress,
                chainBlock: String(syncPayload.chainBlock)
            });
            return abstain();
        }
        this.logger.debug(`Sync payload received`, { syncPayload });

        const arrival: PayloadArrival = {
            receivedAt,
            isInitialSync,
            // the initial sync first checks for an outdated fork
            behindServerView: reachedServerView
                ? undefined
                : suspect(
                      `chain view behind the peer's chainBlock ${syncPayload.chainBlock}`
                  )
        };
        // a failed check is evidence only while the chain's snapshot it was
        // judged against stands: one that moved meanwhile (an exit paid
        // between two reads) starts the checks again from the new one
        for (;;) {
            const chainView = await this.windowLineage.readChainView(
                channelId,
                syncPayload
            );
            const result = await this.verifyAgainstChainView(
                peerAddress,
                syncRequest,
                syncPayload,
                chainView,
                arrival
            );
            if (result.verdict !== SyncVerdict.Rejected) return result;
            const latestSnapshot =
                await stateManager.agreementManager.readChainSnapshot();
            if (latestSnapshot.hash === chainView.onChainSnapshot.hash)
                return result;
            this.logger.debug(
                "the chain's snapshot moved during a failed check, judging the proof again",
                { peerAddress, reason: result.reason }
            );
        }
    }

    // ====================================
    // PRIVATE
    // ====================================

    /**
     * Why a served payload is refused before any verification, chain read or
     * replay: too many dispute windows, a window with more than one reduce
     * input or with a dispute listed twice, an oversized start snapshot, a
     * proof above the admission limits, or another count of milestone
     * snapshots than of milestones (the walk takes one each). Undefined when
     * it is admitted.
     */
    private findAdmissionViolation(
        syncPayload: SyncPayload
    ): string | undefined {
        const { stateProof } = this.p2pManager.stateManager;
        const { disputeWindows, milestoneSnapshots } = syncPayload;
        const { milestones } = syncPayload.stateProof;
        if (disputeWindows.length > config.MAX_SYNC_DISPUTE_WINDOWS)
            return `${disputeWindows.length} dispute windows, above ${config.MAX_SYNC_DISPUTE_WINDOWS}`;
        for (const { reduction } of disputeWindows) {
            // a window carries zero or one reduce input
            if (reduction.length > 1)
                return "more than one reduce input in a window";
            const disputes = (reduction[0]?.disputeConfirmations ?? []).map(
                ({ signedDispute }) => signedDispute.encodedDispute
            );
            if (new Set(disputes).size < disputes.length)
                return "a dispute listed twice in a window";
        }
        const snapshotViolation = stateProof.findSizeViolation(
            Codec.encode(
                syncPayload.latestForkGenesisSnapshot,
                Type.StateSnapshot
            )
        );
        if (snapshotViolation)
            return `the start snapshot is ${snapshotViolation}`;
        const proofViolation = stateProof.findAdmissionViolation(
            syncPayload.stateProof
        );
        if (proofViolation) return proofViolation;
        if (milestoneSnapshots.length !== milestones.length)
            return `${milestoneSnapshots.length} milestone snapshots for ${milestones.length} milestones`;
        return undefined;
    }

    /**
     * Hands every member of the channel (participant or pending participant)
     * that signed two of the conflicting blocks at one height, as author or
     * confirmer, to the strategy as a double signer, once each. Any key can
     * sign blocks of the fork, so another signer proves nothing; serving the
     * blocks proves nothing either.
     */
    private async handleDoubleSigners(
        channelId: ChannelId,
        conflictingBlocks: Block[][]
    ): Promise<void> {
        const { stateManager } = this.p2pManager;
        const members =
            await stateManager.membershipService.getOnChainThresholdSet(
                channelId
            );
        // the chain judges only blocks of this channel
        const channelBlocks = conflictingBlocks.map((blocks) =>
            blocks.filter(
                (block) => channelKey(block.channelId) === channelKey(channelId)
            )
        );
        const doubleSigns = members.flatMap((member) => {
            const signed = channelBlocks
                .map((blocks) =>
                    blocks.filter((block) => block.didSign(member))
                )
                .find((blocks) => blocks.length > 1);
            return signed
                ? [signed.map((block) => this.toSignedBy(block, member))]
                : [];
        });
        if (doubleSigns.length === 0) return;
        // the strategy acts under the validation mutex, as in the pipeline
        await stateManager.withMutex(
            async () => {
                for (const [first, second] of doubleSigns)
                    await stateManager.spectatingValidationStrategy.doubleSignDetected(
                        first,
                        second
                    );
            },
            { taskName: "sync double signers" }
        );
    }

    /** `block` with the signature of `signer`, which signed it, in the author's place: the form a double-sign proof takes. */
    private toSignedBy(block: Block, signer: Address): Block {
        return Block.fromSignedBlock({
            encodedBlock: block.encode(),
            signature: block.findSignature(signer)! as Bytes
        });
    }

    /**
     * The chain checks of `verify` against one read of the chain view.
     */
    private async verifyAgainstChainView(
        peerAddress: string,
        syncRequest: SyncRequest,
        syncPayload: SyncPayload,
        chainView: SyncChainView,
        { receivedAt, isInitialSync, behindServerView }: PayloadArrival
    ): Promise<PayloadVerification> {
        const channelId = syncRequest.channelId;
        const stateManager = this.p2pManager.stateManager;

        // The checks (a failed check rejects the peer unless it says abstain):
        // 1) read the chain view in one call: the on-chain snapshot and the
        //    served and latest windows; a spectator aborts at once on an
        //    active dispute of the latest fork the payload lists, before any
        //    later check
        // 2) follow the served dispute windows from the on-chain fork
        //    (`SyncWindowLineage`):
        //      2.2) each window exists on chain and links to the fork reached so far
        //      2.3) an unresolved window carries its reduce input: each served
        //           dispute is committed on chain, then an eth_call of the
        //           chain's reduceAndFinalize checks it; a revert on a window the
        //           chain has not reduced abstains
        //      2.4) at most one unresolved window
        //      2.5) a window final on chain is followed by its chain result
        //      2.6) the lineage ends at the latest fork the payload names; the
        //           latest fork's genesis: its timestamp is bound to the
        //           chain, except past genesis on the same fork (no chain
        //           value authenticates it there)
        //      2.7) the outbound runs from the on-chain snapshot to that genesis
        //      2.8) a latest fork disputed on chain abstains
        //      2.9) the state proof walks from the latest trusted start; a proof
        //           below the chain's anchor abstains while this node holds
        //           the anchor's state
        //      2.10) the outbound runs of the latest fork up to the replay base
        //      2.11) the balance invariant of a replay base at or above the anchor
        // 3) the dry run of the unfinalized tail is `SyncDryRun`'s

        // ******* TODO - updateStateSnapshotFork/updateStateSnapshotSameFork need dummy contracts to process withdrawals
        const diamondStateMachine = stateManager.diamondStateMachine;

        // 1) the chain view: snapshot and windows at one chain block
        const { onChainSnapshot, originKillPeriod, latestWindow } = chainView;
        // the channel closed while the proof was in flight and the chain
        // deleted its snapshot: nothing left to judge the proof by, so no
        // verdict on the peer. A spectator aborts; for a participant the
        // closing snapshot's own event ends the channel
        if (onChainSnapshot.forkID === ZeroHash) {
            if (stateManager.validationService.isChannelEngaged())
                stateManager.abortSpectator("the channel closed on chain");
            return stateManager.abortFlush !== undefined ? ABORTED : abstain();
        }
        // the chain is authoritative for membership: a chain snapshot that
        // seats this signer while this node is a synced spectator breaks an
        // invariant. A join awaiting inclusion is pending here. A node that
        // holds nothing of the channel yet (`OPENED`) syncs as any new
        // connection and takes the seat its key holds
        if (
            stateManager.status !== Status.OPENED &&
            !isCommittedParticipantStatus(stateManager.status) &&
            stateManager.membershipService.includesSigner(
                onChainSnapshot.snapshotData.participants as Address[]
            )
        )
            throw reportFatal(
                new Error(
                    `Sync - the chain's snapshot ${onChainSnapshot.hash} seats this signer while its status is ${Status[stateManager.status]}`
                )
            );
        if (isInitialSync) {
            const outdated = this.judgeOutdatedFork(
                syncPayload.latestForkGenesisSnapshot.forkId as ForkId,
                chainView,
                receivedAt
            );
            if (outdated) return outdated;
        }
        if (behindServerView) return behindServerView;
        // the latest fork the payload lists has an active dispute on chain:
        // a spectator aborts at once, no verdict on the peer. Only that
        // fork's dispute counts: an undisputed latest fork is verified as
        // usual, also when the chain's snapshot is on an earlier disputed fork
        if (
            stateManager.validationService.isAbortedOnWindow(
                syncPayload.latestForkGenesisSnapshot.forkId as ForkId,
                latestWindow
            )
        )
            return ABORTED;

        // 2) follow the served dispute windows to the latest fork (2.2-2.5)
        const followed = await this.windowLineage.follow(
            peerAddress,
            channelId,
            syncPayload,
            chainView
        );
        if (!followed.lineage) return followed;
        const {
            forkId: currentForkId,
            adoptedWindowCount,
            selfReducedForkIds,
            finalForkIds
        } = followed.lineage;
        // 2.6) the lineage ends at the payload's latest fork -> reject
        // otherwise
        if (currentForkId !== syncPayload.latestForkGenesisSnapshot.forkId)
            return reject("genesis snapshot invalid");
        const isLatestForkDisputed =
            latestWindow.evidence.creationTimestamp != 0n;

        // 2.6) the genesis: forkId == keccak256(snapshotData). Its full
        // state is checked only when the genesis is the replay base (2.9).
        const isGenesisValid =
            await diamondStateMachine.localUtilityChecks.isGenesisSnapshotWithoutTimeCheck(
                syncPayload.latestForkGenesisSnapshot
            );
        if (!isGenesisValid) return reject("genesis snapshot invalid");

        // the timestamp sits outside snapshotData -> bind it to chain values read in this sync
        const genesisSnapshot = StateSnapshot.from(
            syncPayload.latestForkGenesisSnapshot
        );
        const forkId = genesisSnapshot.forkID;
        // the payload's fork is not the chain snapshot's fork
        const isSuccessorFork = forkId !== onChainSnapshot.forkID;

        // chain still at genesis -> the payload genesis must be exactly that snapshot
        const isChainAtGenesis = !isSuccessorFork && onChainSnapshot.isGenesis;
        if (isChainAtGenesis && genesisSnapshot.hash !== onChainSnapshot.hash)
            return reject("genesis timestamp mismatch");

        // successor fork -> its timestamp must be the origin kill period end, once the chain says expired.
        // before that the chain has not reduced the origin window -> no verdict
        if (isSuccessorFork) {
            if (!originKillPeriod.isExpired) return abstain();
            if (
                originKillPeriod.killPeriodEnd !==
                BigInt(genesisSnapshot.timestamp)
            )
                return reject("genesis timestamp mismatch");
        }
        // chain past genesis on this fork -> no chain value authenticates the timestamp; the install keeps a held genesis

        // 2.7) verify outboundMessageBlocks from onChainSnapshot (lower/older) to final genesisSnapshot (upper/newer)
        // the skipped prefix's blocks are already below the on-chain outbound tip
        const outboundMessageBlocksUpToLatestGenesis =
            adoptedWindowCount > 0
                ? await diamondStateMachine.localUtilityChecks.pruneOutboundMessageBlocks(
                      syncPayload.outboundMessageBlocksUpToLatestGenesis,
                      onChainSnapshot.latestOutboundMessageBlockHash
                  )
                : syncPayload.outboundMessageBlocksUpToLatestGenesis;
        let areValidExitBlocks =
            outboundMessageBlocksUpToLatestGenesis.length === 0;
        if (isSuccessorFork) {
            const { lowerOutboundSnapshot, upperOutboundSnapshot } =
                orderOutboundSnapshots(onChainSnapshot, genesisSnapshot);
            areValidExitBlocks =
                await diamondStateMachine.localDisputeExecutor.verifyOutboundMessageBlocks.staticCall(
                    outboundMessageBlocksUpToLatestGenesis,
                    lowerOutboundSnapshot.toStruct().snapshotData,
                    upperOutboundSnapshot.toStruct().snapshotData
                );
        }
        if (!areValidExitBlocks)
            return reject("pre-genesis outbound blocks invalid");

        // 2.8) the proof is of the latest fork. A latest fork disputed on
        // chain when the proof arrives is ignored, with no verdict on the peer
        if (isLatestForkDisputed) {
            this.logger.debug("latest fork disputed, proof ignored", {
                peerAddress,
                forkId: currentForkId
            });
            return abstain();
        }

        // a height applies to the block's fork only when it is the latest
        // fork: a block on another fork is an old-fork block
        const requestedHeight =
            syncRequest.blockHeight !== undefined &&
            !(
                syncRequest.forkId !== undefined &&
                currentForkId !== syncRequest.forkId
            )
                ? syncRequest.blockHeight
                : undefined;

        // 2.9) verify stateProof from the latest trusted start: the local
        // finalized state, then the chain's anchor
        const agreementManager = stateManager.agreementManager;
        const localFinalized = agreementManager.getLocalFinalizedSnapshot(
            forkId,
            onChainSnapshot
        );
        const walk = await agreementManager.verifyStateProof(
            forkId,
            syncPayload.stateProof,
            getPayloadEvidence(syncPayload),
            localFinalized
        );
        if (!walk.valid) return reject("milestones invalid");
        const milestones = syncPayload.stateProof.milestones;
        // blocks below the anchor are unchecked and may not decode
        const lastRun = (milestones.at(-1)?.blockConfirmations ?? []).map(
            (bc) => Block.tryFromBlockConfirmation(bc) ?? undefined
        );
        // the walk decoded the last block: a valid proof is never empty
        const provenHeight = lastRun.at(-1)!.height;
        // the chain's anchor: the newer of step 1's read and the chain
        // walk's start (a snapshot posted since step 1), else the fork
        // genesis (block zero, height 0). The anchor check, the outbound
        // run and the re-root all use it. A proof older than this node's own
        // view is no fault: the merge keeps the view this node holds, and
        // only a missed request target is judged
        const readAnchor = isSuccessorFork ? genesisSnapshot : onChainSnapshot;
        const chainAnchor =
            walk.tier === ProofTier.Chain && readAnchor.isLower(walk.start)
                ? walk.start
                : readAnchor;
        const chainAnchorHeight = chainAnchor.blockHeight;
        // a proof older than the chain's anchor cannot be followed. When
        // this node does not hold the anchor's state either, the channel
        // has advanced beyond what it can sync: a spectator aborts at once,
        // and for a participant or pending participant it breaks an
        // invariant. The anchor's movement alone is no verdict on the peer
        const isBelowAnchor = provenHeight < chainAnchorHeight;
        if (
            isBelowAnchor &&
            stateManager.stateProof.getNextBlockHeight(forkId) <=
                chainAnchorHeight
        ) {
            const reason = `the chain's anchor at ${chainAnchorHeight} is ahead of the proof and of this node's state`;
            if (isCommittedParticipantStatus(stateManager.status))
                throw reportFatal(new Error(`Sync - ${reason}`));
            stateManager.abortSpectator(reason);
            return ABORTED;
        }
        // a proof below the request's explicit target is not accepted,
        // whatever else the sync finds: judged
        // before anything is installed, on a frozen fork too
        if (requestedHeight !== undefined && provenHeight < requestedHeight)
            return reject("proved height is below request");
        // otherwise a proof below the anchor is no verdict
        if (isBelowAnchor) {
            this.logger.debug(
                "the proof ends below the chain's anchor, no verdict",
                { peerAddress, provenHeight, chainAnchorHeight }
            );
            return abstain();
        }

        const base = this.getReplayBase(syncPayload, walk, lastRun);
        if (!base) return reject("served state does not reach the final point");

        // 2.10) verify outboundMessageBlocks of the latest fork from the chain's anchor (2.9) to the
        // base state. Only the run above the anchor is kept: a later snapshot post and a dispute
        // carry nothing below it, and the chain holds the run up to the anchor. An anchor at or above
        // the base state leaves nothing to keep; the dry run adds the later blocks.
        // A base at this node's own final point (a walk from it that no hop
        // passed) needs no served run: this node holds its own run to it,
        // and the responder's run may end at a lower final point of its own.
        const isOwnFinalPoint =
            walk.tier === ProofTier.LocalFinalized &&
            walk.finalizedSnapshot.hash === walk.start.hash;
        const {
            isValid: areValidLatestForkExitBlocks,
            aboveAnchor: outboundMessageBlocksOfTheLatestFork
        } = isOwnFinalPoint
            ? { isValid: true, aboveAnchor: [] }
            : await diamondStateMachine.localDisputeExecutor.verifyOutboundRunAboveAnchor.staticCall(
                  syncPayload.outboundMessageBlocksOfTheLatestFork,
                  chainAnchor.snapshotData,
                  base.snapshot.snapshotData
              );
        if (!areValidLatestForkExitBlocks)
            return reject("latest-fork outbound blocks invalid");

        // 2.11) verify balance invariant of the base state -> reject otherwise.
        // The chain keeps no totals for a state below its anchor: for such a
        // base the dry run judges the state it rebuilds at the anchor
        const isValidBalance =
            base.snapshot.isLower(chainAnchor) ||
            (await stateManager.stateChannelManagerContract.verifyBalanceInvariantCheckSnapshot.staticCall(
                stateManager.channelId,
                base.snapshot.snapshotData,
                base.state
            ));
        if (!isValidBalance) return reject("balance invariant failed");

        // the walk checked the last run from the walk start's block in it,
        // else from its first block, through its end: each block decodes,
        // is on the fork and the channel, links to the one below and
        // carries its author's signature. An earlier replay base can start
        // the tail below that position: a block there that does not decode,
        // is not signed by its author, or is not of the requested channel
        // and the synced fork is the responder's
        const checkedFromIndex = Math.max(
            0,
            walk.start.blockHeight - (provenHeight - (lastRun.length - 1))
        );
        const servedTail = lastRun.slice(base.fromIndex);
        const unchecked = lastRun.slice(base.fromIndex, checkedFromIndex);
        if (unchecked.some((block) => !block))
            return reject("tail block undecodable");
        const tail = servedTail as Block[];
        if ((unchecked as Block[]).some((block) => !block.isAuthentic))
            return reject("tail block not signed by its author");
        if (
            (unchecked as Block[]).some(
                (block) =>
                    channelKey(block.channelId) !== channelKey(channelId) ||
                    block.forkId !== forkId
            )
        )
            return reject("tail block not of the synced channel and fork");

        return {
            verdict: SyncVerdict.Verified,
            payload: {
                syncPayload,
                forkId,
                walk,
                base,
                tail,
                selfReducedForkIds,
                finalForkIds,
                outboundMessageBlocks: [
                    ...outboundMessageBlocksUpToLatestGenesis,
                    ...outboundMessageBlocksOfTheLatestFork
                ],
                chainSnapshot: chainView.onChainSnapshot.toStruct(),
                chainAnchor
            }
        };
    }

    /**
     * The verdict on a payload whose latest fork the chain already replaced:
     * no verdict on the peer (`OutdatedFork`) for one agreement time from
     * the fork change, then a rejection; undefined for any other fork. The
     * change is the end of the replaced fork's kill period. Once a snapshot
     * past the new fork's genesis cleared that window, no chain value holds
     * it: the snapshot's own time is the nearest one after it.
     */
    private judgeOutdatedFork(
        forkId: ForkId,
        { onChainSnapshot, latestWindow, latestKillPeriod }: SyncChainView,
        receivedAt: Timestamp
    ): SyncResult | undefined {
        const isReduced = latestWindow.reducedResult.forkId !== ZeroHash;
        const isOrigin =
            forkId !== ZeroHash &&
            forkId === onChainSnapshot.snapshotData.originForkId;
        if (!isReduced && !isOrigin) return undefined;
        const changedAt = isReduced
            ? Number(latestKillPeriod.killPeriodEnd)
            : onChainSnapshot.timestamp;
        const graceEnd = Math.min(
            this.graceEnds.get(forkId) ?? Infinity,
            changedAt + this.p2pManager.stateManager.timeConfig.agreementTime
        );
        this.graceEnds.set(forkId, graceEnd);
        return receivedAt < graceEnd
            ? outdatedFork(graceEnd)
            : reject("outdated fork after the grace period");
    }

    /**
     * The state the detached proof starts from and the last-run index its
     * tail starts at: the walk's final point with this peer's own state or
     * the served state, else an earlier point of the last run whose served
     * state the dry run carries to the final point. An earlier point must
     * link by hash to the verified final block, so the dry run can only
     * reach the verified state. A later point would skip unfinalized
     * blocks: none.
     */
    private getReplayBase(
        syncPayload: SyncPayload,
        walk: ProofTierWalk,
        lastRun: (Block | undefined)[]
    ): SyncReplayBase | undefined {
        const finalized = walk.finalizedSnapshot;
        const ownState = this.p2pManager.stateManager.stateProof.getFullState(
            finalized.stateMachineStateHash
        );
        const servedState = syncPayload.latestFinalizedEncodedState as Bytes;
        const servedHash = hash(servedState);
        if (
            ownState !== undefined ||
            servedHash === finalized.stateMachineStateHash
        )
            return {
                snapshot: finalized,
                state: ownState ?? servedState,
                fromIndex: walk.replayBlockIndex
            };
        // the verified final block is the one before the walk's tail
        const finalIndex = walk.replayBlockIndex - 1;
        const linksToFinal = (from: number) => {
            for (let i = from; i < finalIndex; i++) {
                const [lower, upper] = [lastRun[i], lastRun[i + 1]];
                if (!lower || !upper || upper.previousBlockHash !== lower.hash)
                    return false;
            }
            return true;
        };
        for (const struct of syncPayload.milestoneSnapshots) {
            const snapshot = StateSnapshot.from(struct);
            if (snapshot.stateMachineStateHash !== servedHash) continue;
            const index = lastRun.findIndex(
                (block) => block?.stateSnapshotHash === snapshot.hash
            );
            const block = lastRun[index];
            if (block && index < finalIndex && linksToFinal(index))
                return {
                    snapshot,
                    state: servedState,
                    block,
                    fromIndex: index + 1
                };
        }
        return undefined;
    }
}
