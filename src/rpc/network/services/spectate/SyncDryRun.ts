import {
    getPayloadEvidence,
    type VerifiedPayload
} from "./SyncPayloadVerifier";
import {
    ABORTED,
    abstain,
    reject,
    type SyncResult,
    SyncVerdict
} from "./syncVerdict";
import { ProofTier } from "@/agreementManager/AgreementManager";
import { Block, StateSnapshot } from "@/models";
import type P2PManager from "@/P2PManager";
import {
    BlockPosition,
    type ForkInstall,
    type StateProofModule
} from "@/stateProof/StateProofModule";
import { ReRootOutcome } from "@/stateProof/types";
import { DisputeWindowVerification } from "@/types";
import { isHigher } from "@/types/channelHeight";
import { isCommittedParticipantStatus } from "@/types/flags";
import { Address, ForkId } from "@/types/types";
import { Logger } from "@/utils";
import type { StateSnapshotStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type { ConflictingHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";

/** A verified sync whose tail passed its dry run: what the apply step needs. */
export type VerifiedSync = {
    forkId: ForkId;
    /** the verified proof after the dry run of its tail, within the milestone bound */
    detached: StateProofModule;
    disputeWindows: DisputeWindowVerification[];
    /** the unresolved windows whose reduce input this sync's own reduction checked */
    selfReducedForkIds: Set<ForkId>;
    /** the served windows whose reduction is final on chain */
    finalForkIds: Set<ForkId>;
    /** the chain's snapshot the payload was verified against */
    chainSnapshot: StateSnapshotStruct;
    /**
     * the whole tail passed, but the full last milestone has no slot for a
     * block of it: `detached` ends before that block, and the rest of the
     * tail is not applied
     */
    isTailCutAtBound: boolean;
};

/** An incoming conflicting run with the proof the chain judged for it. */
type ProvenConflictingRun = {
    run: Block[];
    histories: { proof: ConflictingHistoriesProofStruct; slashes: Address[] };
};

/** A verified sync carries its proof. */
type SyncVerification = SyncResult & { sync?: VerifiedSync };

/**
 * The second step of a sync on the requester side: takes a payload whose
 * chain checks passed (`SyncPayloadVerifier`), builds the verified proof as
 * a detached state proof module and dry-runs its unfinalized tail through
 * the block pipeline on it. Nothing reaches the canonical proof here: the
 * caller merges the detached proof.
 */
export default class SyncDryRun {
    constructor(
        private readonly p2pManager: P2PManager,
        private readonly logger: Logger
    ) {}

    /**
     * Dry-runs the checked `payload` from `peerAddress`. Order: a
     * conflicting history (the walk-verified blocks and the tail against
     * the retained ones; the strategy acts on it), the detached proof with
     * the verified outbound runs, then the tail through the ordinary
     * validation pipeline, block by block, as live blocks run, with the
     * balance check when a replay from below reaches the chain's anchor. A local
     * freeze of the fork does not stop the check: the merge decides on it.
     * - `Verified`: every tail block passed, also past the milestone
     *   bound. The detached proof holds them all, or every block before the
     *   one the full last milestone has no slot for (`isTailCutAtBound`),
     *   starts at the chain's anchor when the chain holds the fork past
     *   genesis, and is provable.
     * - `Rejected`: a conflicting block its author did not sign, or a tail
     *   block the pipeline found invalid, also when its validation aborted
     *   a spectator, or a wrong balance at the chain's anchor. The peer
     *   serves each tail block as its source; the top level punishes it
     *   (idempotent with the strategy's punishment of the block's sources).
     * - `Abstained`: a conflicting history without proven fraud, an
     *   install the chain cannot back yet, a tail block the pipeline did
     *   not append and did not find invalid, a failed balance check after
     *   the chain's snapshot moved past the anchor, or a proof that does not
     *   follow the chain's anchor or is not provable after the tail.
     * - `Aborted`: the channel aborted during the dry run: a spectator on
     *   proven fraud in a conflicting history, on an active dispute of the
     *   synced fork that stopped the replay, or on what the validation of a
     *   tail block it accepted found.
     * A throw is an internal failure, no verdict on the peer.
     */
    public async run(
        peerAddress: string,
        payload: VerifiedPayload
    ): Promise<SyncVerification> {
        const stateManager = this.p2pManager.stateManager;
        const { syncPayload, forkId, walk } = payload;

        // a verified history that conflicts with the one this node
        // retains is evidence: the strategy acts on it, the relayer is
        // not punished for relaying it. The retained side is copied at once
        const stateProof = stateManager.stateProof;
        const incomingBlocks = stateProof.getIncomingBlocks(
            syncPayload.stateProof,
            walk,
            payload.tail
        );
        const conflictingRuns = stateProof.findConflictingRuns(
            forkId,
            incomingBlocks
        );
        if (conflictingRuns.length > 0)
            return this.onConflictingHistory(
                peerAddress,
                conflictingRuns,
                stateProof.copy(forkId)
            );

        // the detached proof with the verified outbound runs, then the dry
        // run of the tail on it
        const dryRun = await this.buildDetachedProof(payload);
        if (!dryRun) return abstain();
        // the merge applies the live effects of the blocks the dry run
        // commits
        dryRun.startRecordingAccepted();
        for (const messageBlock of payload.outboundMessageBlocks)
            dryRun.storeOutboundMessageBlock(messageBlock);
        const strategy = stateManager.spectatingValidationStrategy;
        this.logger.debug(
            `Spectate sync - dry run of ${payload.tail.length} blocks from height ${payload.tail[0]?.height}`
        );
        for (const block of payload.tail) {
            const isOk =
                await stateManager.blockIngestService.onBlockConfirmationStruct(
                    block.blockConfirmationStruct,
                    {
                        validationStrategy: strategy,
                        stateProof: dryRun,
                        source: peerAddress as Address
                    }
                );
            // a provably invalid block: the top level punishes the peer, also
            // when the block's validation aborted the spectator; punishing a
            // sender the strategy already punished changes nothing
            if (!isOk) return reject("tail block invalid");
            // the block's validation can abort the channel also when the
            // block is appended (its stray signatures removed)
            if (stateManager.abortFlush !== undefined) return ABORTED;
            // held: appended, or below the tip where no other block is
            // held (pruned history)
            const position = dryRun.locateBlock(block);
            if (
                position === BlockPosition.Retained ||
                position === BlockPosition.Pruned
            ) {
                // judged at the anchor's block: later blocks can release
                // its state
                if (
                    payload.base.snapshot.isLower(payload.chainAnchor) &&
                    block.stateSnapshotHash === payload.chainAnchor.hash
                ) {
                    const fault = await this.findAnchorBalanceFault(
                        payload.chainAnchor,
                        dryRun
                    );
                    if (fault) return fault;
                }
                continue;
            }
            this.logger.info(
                "the dry run stopped at a block it did not append",
                { peerAddress, forkId, height: block.height }
            );
            // an active dispute of the synced fork stops the replay: a
            // spectator aborts; a participant or pending participant never
            // aborts on it, so only a spectator reads the window
            if (isCommittedParticipantStatus(stateManager.status))
                return abstain();
            const [disputeWindow] =
                await stateManager.stateChannelManagerContract.getDisputeWindows(
                    stateManager.channelId,
                    [forkId]
                );
            if (
                stateManager.validationService.isAbortedOnWindow(
                    forkId,
                    disputeWindow
                )
            )
                return ABORTED;
            return abstain();
        }
        // the whole tail passed: the milestone bound applies to what the
        // merge takes, and the checks below run on that proof
        const detached = dryRun.getProgressWithinBound();
        // a fork the chain holds past genesis starts at the chain's anchor
        // (the verifier's, the same one its outbound run starts from): what
        // the replay rebuilt below it (an unverified block zero) is not
        // kept. A genesis anchor, or one at or below the detached start, is
        // ignored; one above it is judged against the held blocks. A proof
        // that cannot follow the anchor is not installed
        if (detached.reRoot(payload.chainAnchor) === ReRootOutcome.Conflict) {
            this.logger.warn(
                "the dry-run proof does not follow the chain's anchor",
                { peerAddress, forkId, anchor: payload.chainAnchor.hash }
            );
            return abstain();
        }
        if (!detached.isProvable(forkId)) {
            this.logger.warn("the dry-run proof is not provable", {
                peerAddress,
                forkId
            });
            return abstain();
        }
        return {
            verdict: SyncVerdict.Verified,
            sync: {
                forkId,
                detached,
                disputeWindows: syncPayload.disputeWindows,
                selfReducedForkIds: payload.selfReducedForkIds,
                finalForkIds: payload.finalForkIds,
                chainSnapshot: payload.chainSnapshot,
                isTailCutAtBound: detached !== dryRun
            }
        };
    }

    /**
     * The balance invariant of a replay that started below the chain's anchor:
     * the chain keeps no totals for that start, so the state the replay
     * rebuilt at the anchor is judged (`SyncPayloadVerifier` judges every other
     * start). A failed check is evidence only while the chain's snapshot is
     * still that anchor; one that moved is no verdict. Undefined: no fault.
     */
    private async findAnchorBalanceFault(
        chainAnchor: StateSnapshot,
        dryRun: StateProofModule
    ): Promise<SyncResult | undefined> {
        const { stateManager } = this.p2pManager;
        // a block the replay appended is the tip, so its state is held; it
        // is not held only for a block this node already had and compacted
        const state = dryRun.getFullState(chainAnchor.stateMachineStateHash);
        if (state === undefined) return undefined;
        // no outbound blocks are needed here: the judged snapshot is the
        // chain's own, and the chain updates its snapshot and its paid
        // withdrawals together, so both stand at the same outbound block.
        // Only a state below the chain's snapshot needs the blocks between
        // the two (`isBalanceInvariantBroken`). An exit paid after the anchor
        // was read fails this check for an honest peer: hence the second
        // snapshot read below
        const isValidBalance =
            await stateManager.stateChannelManagerContract.verifyBalanceInvariantCheckSnapshot.staticCall(
                stateManager.channelId,
                chainAnchor.snapshotData,
                state
            );
        if (isValidBalance) return undefined;
        const latestSnapshot =
            await stateManager.agreementManager.readChainSnapshot();
        return latestSnapshot.hash === chainAnchor.hash
            ? reject("balance invariant failed")
            : abstain();
    }

    /**
     * Incoming runs that conflict with the retained history, found by the
     * dry run or at the merge (`theirRuns`, ascending). `retained`: a copy
     * of the retained proof taken when the conflict was found, so the
     * evidence of both sides is fixed. A run whose first block its author
     * did not sign is no evidence: the peer that served it is rejected
     * (`Rejected`), and the other runs are still judged. Each authentic
     * run is judged first; signers of both sides are slashable. Then the
     * role is read once, under the validation mutex: a spectator aborts on
     * the first proof (`Aborted`); a committed participant stores the proof
     * of every run and requests its dispute once, through the strategy. Without such a signer in any run nothing
     * is provable: this node keeps its history and abstains. Either way the
     * relayer is not punished for relaying.
     */
    public async onConflictingHistory(
        peerAddress: string,
        theirRuns: Block[][],
        retained: StateProofModule
    ): Promise<SyncResult> {
        const stateManager = this.p2pManager.stateManager;
        this.logger.warn("verified history conflicts with the retained one", {
            peerAddress,
            heights: theirRuns.map((run) => run[0].height)
        });
        const proven = await this.judgeConflictingRuns(
            theirRuns.filter((run) => run[0].isAuthentic),
            retained
        );
        const [first, ...others] = proven;
        if (first)
            // the strategy acts under the validation mutex, as in the
            // pipeline; the other proofs are stored only where the strategy
            // stores its own (a committed participant), with no await
            // between the status check and the strategy's own
            await stateManager.withMutex(
                () => {
                    if (isCommittedParticipantStatus(stateManager.status))
                        for (const { histories } of others)
                            stateManager.fraudProofService.createConflictingHistoriesProof(
                                histories.proof,
                                histories.slashes
                            );
                    return stateManager.spectatingValidationStrategy.conflictingHistoriesDetected(
                        first.run[0],
                        first.histories.proof,
                        first.histories.slashes
                    );
                },
                { taskName: "sync conflicting histories" }
            );
        if (stateManager.abortFlush !== undefined) return ABORTED;
        if (theirRuns.some((run) => !run[0].isAuthentic))
            return reject("conflicting block not signed by its author");
        return abstain();
    }

    // ====================================
    // PRIVATE
    // ====================================

    /**
     * The runs of `theirRuns` the chain proves against `retained`, in
     * order. The chain judges every run outside the validation mutex,
     * whatever this node's role: the role can change before the decision
     * on them.
     */
    private async judgeConflictingRuns(
        theirRuns: Block[][],
        retained: StateProofModule
    ): Promise<ProvenConflictingRun[]> {
        const stateManager = this.p2pManager.stateManager;
        const proven: ProvenConflictingRun[] = [];
        for (const run of theirRuns) {
            const histories =
                await stateManager.fraudProofService.findConflictingHistories(
                    run,
                    retained
                );
            if (histories) proven.push({ run, histories });
        }
        return proven;
    }

    /**
     * The detached proof the tail dry-runs on. The active fork held at or
     * past the base (`(inboundHeight, height)` order): a copy of it that
     * takes the payload's signatures.
     * Else a fresh detached proof started from the verified sync
     * (`prepareInstall`). Undefined when the chain cannot back that start
     * yet.
     */
    private async buildDetachedProof(
        payload: VerifiedPayload
    ): Promise<StateProofModule | undefined> {
        const { syncPayload, base } = payload;
        const stateManager = this.p2pManager.stateManager;
        const stateProof = stateManager.stateProof;
        const forkId = base.snapshot.forkID;
        const tip = stateProof.getTip(forkId)?.block;
        if (
            stateManager.forkId === forkId &&
            tip &&
            !isHigher(base.snapshot.channelHeight, tip)
        ) {
            const copy = stateProof.copy(forkId);
            copy.mergeProof(syncPayload.stateProof);
            return copy;
        }
        const install = await this.prepareInstall(payload);
        if (!install) return undefined;
        const detached = stateProof.detached();
        detached.installFork(install);
        return detached;
    }

    /**
     * The verified sync a fresh detached proof starts from. At the walk's
     * final point the proof starts from the chain tier's walk (the chain's
     * anchor, else the genesis), never this node's own final point: the
     * install replaces this node's proof, and the hops below that point
     * would be lost. Undefined when the chain tier does not reach the same
     * final point or the inbound run its hops consume is not available yet.
     */
    private async prepareInstall({
        syncPayload,
        walk,
        base
    }: VerifiedPayload): Promise<ForkInstall | undefined> {
        const stateManager = this.p2pManager.stateManager;
        const forkId = base.snapshot.forkID;
        // a held genesis is trusted; past genesis on chain the payload's timestamp is unchecked
        const genesis =
            stateManager.stateProof.getGenesis(forkId) ??
            StateSnapshot.from(syncPayload.latestForkGenesisSnapshot);
        // an earlier served point is the start: the dry run rebuilds the rest
        if (base.block)
            return {
                genesis,
                finalState: base.state,
                synced: { point: base.snapshot, block: base.block }
            };
        const chainWalk =
            walk.tier === ProofTier.Chain
                ? walk
                : await stateManager.agreementManager.walkFromChainAnchor(
                      forkId,
                      syncPayload.stateProof,
                      getPayloadEvidence(syncPayload)
                  );
        if (
            !chainWalk.valid ||
            chainWalk.finalizedSnapshot.hash !== walk.finalizedSnapshot.hash ||
            chainWalk.replayBlockIndex !== walk.replayBlockIndex
        ) {
            this.logger.debug(
                "the chain tier does not reach the verified final point, no install",
                { forkId, finalized: walk.finalizedSnapshot.hash }
            );
            return undefined;
        }
        // the inbound run the proof consumes above the chain tier's start,
        // from the chain when the local store lags
        const { start, finalizedSnapshot } = chainWalk;
        const consumed =
            await stateManager.eventSyncService.loadSynchronizedInboundRun(
                finalizedSnapshot.latestInboundMessageBlockHash,
                start.latestInboundMessageBlockHash,
                start.timestamp
            );
        if (!consumed) {
            this.logger.debug(
                "the verified proof's consumed inbound run is not available yet, no install",
                { forkId, finalized: finalizedSnapshot.hash }
            );
            return undefined;
        }
        return {
            genesis,
            finalState: base.state,
            synced: {
                stateProof: syncPayload.stateProof,
                milestoneSnapshots: syncPayload.milestoneSnapshots,
                walk: chainWalk
            }
        };
    }
}
