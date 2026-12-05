import { chooseFinalHistoryCounter } from "./chooseFinalHistoryCounter";
import DisputeFraudProofService from "./DisputeFraudProofService";
import type StateManager from "../StateManager";
import DisputeValidationStrategy, {
    ReplayAccusation
} from "../validationStrategy/DisputeValidationStrategy";
import ADiamondStateMachine from "@/ADiamondStateMachine";
import AgreementManager from "@/agreementManager";
import { getEmptyTimeoutStruct } from "@/disputeManager/DisputeBuilder";
import { Block, StateSnapshot } from "@/models";
import {
    type AgreedBlock,
    type FinalHistoryCandidates,
    selectAgreedBlock,
    selectAgreedBlocks,
    selectFinalHistoryCandidates
} from "@/stateManager/dispute/selectFinalHistoryCandidates";
import type StateProofModule from "@/stateProof/StateProofModule";
import {
    type FinalHistory,
    type FinalHistoryKill,
    ProofTier,
    type ProofTierWalk,
    type StateProofEvidence
} from "@/stateProof/types";
import Storage from "@/storage";
import type { BlockPredecessor } from "@/storage/QueueStorage";
import { timeoutWaitTime } from "@/types";
import {
    DisputeFraudProofType,
    FraudProofType,
    toSolidityDisputeFraudProofType,
    toSolidityFraudProofType
} from "@/types/sol-enums";
import {
    Address,
    BlockOrSnapshot,
    Bytes,
    ChannelId,
    ForkId,
    Hash,
    Signature,
    Timestamp
} from "@/types/types";
import {
    Codec,
    getChecksumAddress,
    hash,
    isSubset,
    Logger,
    Type
} from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import { tryDecodeCustomError } from "@/utils/evmErrorHandler";
import { preferLocal } from "@/utils/localDiamond";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { StateChannelManagerInterface } from "@typechain-types";
import {
    MessageBlockStruct,
    SnapshotDataStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeConflictsWithFinalStateStruct,
    DisputeFinalPointRegressionStruct,
    DisputeInvalidStateProofStruct
} from "@typechain-types/contracts/V1/types/DisputeFraudProofTypes";
import {
    DisputeAuditingDataStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ConflictingFinalHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { type BytesLike, ethers } from "ethers";

/** The chain errors that give no verdict on a final-history counter (custom error name -> log message). */
const NO_CHAIN_VERDICT: Record<string, string> = {
    ErrorInboundMessageBlockNotStored:
        "Chain knows no inbound height for a compared snapshot: no final-history counter",
    RaceConditionAnchorSnapshotMoved:
        "Chain snapshot moved since the conflicting-final-histories proof read it: no proof"
};

enum FinalHistoryOutcome {
    /** no final-history counter */
    None,
    /** a counter is stored */
    Stored,
    /** the chosen counter's kill is too large to send: it is not stored yet */
    Unsendable
}

enum ReplayOutcome {
    Valid,
    Invalid,
    /** the chain protects the failing block now: walk again from the new anchor */
    AnchorMoved,
    /** the chain tier's replay base state is not held: the tail is not judged */
    NotJudged,
    /** the replay from this peer's own final point stored a counter */
    Countered
}

/** The counters a replay from each trusted start may store. */
const REPLAY_ACCUSATIONS: Record<ProofTier, ReplayAccusation> = {
    [ProofTier.LocalFinalized]: ReplayAccusation.InvalidBlock,
    // a lagging mirror can start below the chain anchor
    [ProofTier.LocalDiamond]: ReplayAccusation.None,
    [ProofTier.Chain]: ReplayAccusation.Any
};

export default class DisputeValidationService {
    private readonly disputeFraudProofService: DisputeFraudProofService;
    private readonly storage: Storage;
    private readonly diamondStateMachine: ADiamondStateMachine;
    private readonly stateChannelManagerContract: StateChannelManagerInterface;
    private readonly agreementManager: AgreementManager;
    private readonly stateProofModule: StateProofModule;
    private readonly logger: Logger;
    constructor(private readonly stateManager: StateManager) {
        this.logger = stateManager.logger.child({
            component: "DisputeValidationService"
        });
        this.storage = stateManager.storage;
        this.diamondStateMachine = stateManager.diamondStateMachine;
        this.stateChannelManagerContract =
            stateManager.stateChannelManagerContract;
        this.agreementManager = stateManager.agreementManager;
        this.stateProofModule = stateManager.stateProofModule;
        this.disputeFraudProofService = new DisputeFraudProofService(
            this.storage,
            this.logger
        );
    }

    /**
     * Audits `dispute`. True when no counter applies; false when a dispute
     * fraud proof is stored. The proof is verified and its tail replayed from
     * the latest locally finalized state, then the local diamond's anchor,
     * then the chain's anchor. Only the chain tier establishes a fault, but a
     * replay from this peer's own final point that finds an invalid block the
     * chain makes challengeable does too: it needs no milestone snapshot of
     * the proof. A dispute that ends below the trusted final point is not replayed
     * backward. Absent local data is never evidence: a proof this peer
     * cannot judge for a missing own snapshot or replay base state stores no
     * counter from the proof, only the checks that need no state
     * (`concludeNotJudged`). Other missing required local data and
     * read errors throw, unless a final-history counter too large to send
     * was found: that counter is then stored. The audit never writes the
     * stored proof or moves the view, even for a proof it accepts: what it
     * keeps is the audit result (`persistVerifiedProof`), for reduction.
     */
    public validateDispute(
        dispute: DisputeStruct,
        onChainDisputeAuditingData?: DisputeAuditingDataStruct
    ): Promise<boolean> {
        return this.stateProofModule.holdForkDuring(dispute.input.forkId, () =>
            this.auditDispute(dispute, onChainDisputeAuditingData)
        );
    }

    /** The chain's eligibility of the last milestone's block at `blockIndex` for a block-specific challenge. */
    public isBlockChallengeEligible(
        dispute: DisputeStruct,
        blockIndex: number
    ): Promise<boolean> {
        return this.stateChannelManagerContract.isBlockChallengeEligible.staticCall(
            dispute,
            blockIndex
        );
    }

    /**
     * Each final-history kill the chain accepts against `stateProof` with F
     * from `history`, none stored. The proof is judged
     * as the state proof of a synthetic dispute of `forkId` that carries
     * nothing else, so it never reaches a commitment check. Empty when no
     * kill holds: the proof then shows no conflict with that history.
     */
    public async findSyntheticDisputeKills(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        history: FinalHistory
    ): Promise<FinalHistoryKill[]> {
        const dispute: DisputeStruct = {
            input: {
                channelId: this.stateManager.channelId,
                forkId,
                latestStateSnapshotHash: ethers.ZeroHash,
                latestInboundMessageBlockHash: ethers.ZeroHash,
                lastInboundMessageBlockHeight: 0,
                stateProof,
                onChainSlashes: [],
                disputeAuditingDataHash: ethers.ZeroHash,
                disputer: ethers.ZeroAddress,
                timeout: getEmptyTimeoutStruct(),
                selfRemoval: false,
                requireExistingDisputeWindow: false
            },
            postedAuditingData: false,
            outputSnapshotDataHash: ethers.ZeroHash
        };
        return (
            await this.findFinalHistoryCounters(dispute, evidence, history)
        ).map(({ slashes, killType, kill }) => ({
            slashes,
            killType,
            encodedKill: Codec.encode(kill, killType)
        }));
    }

    /**
     * The fraud proof that `stateProof`, the history H, conflicts with a
     * final history: H with one of `kills` (each found against H judged as a
     * dispute's state proof, `findSyntheticDisputeKills`) and the chain
     * snapshot both walks start from. The chain judges each
     * (`isConflictingFinalHistories`: H final, the kill holds, its slash set
     * not empty); among those it accepts, the one whose `applyFraudProofs`
     * fits one transaction and slashes the most addresses
     * (`chooseFinalHistoryCounter`). Undefined when the chain accepts none,
     * or none fits.
     */
    public async proveConflictingFinalHistories(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        kills: FinalHistoryKill[]
    ): Promise<ConflictingFinalHistoriesProofStruct | undefined> {
        const channelId = this.stateManager.channelId;
        const anchorSnapshotHash = StateSnapshot.from(
            await this.stateChannelManagerContract.getStateSnapshot(channelId)
        ).hash;
        const { maxTransactionBytes } = this.stateManager.disputeManager;
        const candidates = [];
        for (const { slashes, killType, encodedKill } of kills) {
            const proof: ConflictingFinalHistoriesProofStruct = {
                history: {
                    channelId,
                    forkId,
                    stateProof,
                    genesisStateSnapshotData: evidence.genesisStateSnapshotData,
                    milestoneSnapshots: evidence.milestoneSnapshots
                },
                killType: toSolidityDisputeFraudProofType(killType),
                encodedKill,
                anchorSnapshotHash,
                slashes
            };
            const accepted = await this.acceptedSlashes(
                this.stateChannelManagerContract.isConflictingFinalHistories.staticCall(
                    channelId,
                    proof
                )
            );
            if (!accepted) continue;
            const chosen = { ...proof, slashes: accepted };
            candidates.push({
                proof: chosen,
                slashes: accepted,
                killBytes: ethers.dataLength(
                    this.stateChannelManagerContract.interface.encodeFunctionData(
                        "applyFraudProofs",
                        [
                            [
                                {
                                    proofType: toSolidityFraudProofType(
                                        FraudProofType.ConflictingFinalHistories
                                    ),
                                    participant: accepted[0],
                                    encodedProof: Codec.encode(
                                        chosen,
                                        FraudProofType.ConflictingFinalHistories
                                    )
                                }
                            ],
                            { channelId }
                        ]
                    )
                )
            });
        }
        const chosen = chooseFinalHistoryCounter(
            candidates,
            maxTransactionBytes
        );
        if (!chosen) return undefined;
        if (chosen.killBytes > maxTransactionBytes) {
            this.logger.warn(
                "Conflicting-final-histories proof exceeds the transaction calldata limit: it is not sent",
                {
                    forkId,
                    ...LoggerUtils.getTransactionSizeMetadata(
                        chosen.killBytes,
                        maxTransactionBytes
                    ),
                    ...LoggerUtils.getSlashSetMetadata(chosen.slashes)
                }
            );
            return undefined;
        }
        return chosen.proof;
    }

    /** `validateDispute` while its fork is held. */
    private async auditDispute(
        dispute: DisputeStruct,
        onChainDisputeAuditingData?: DisputeAuditingDataStruct
    ): Promise<boolean> {
        if (!(await this.isDisputeInboundHashValid(dispute))) {
            this.logger.warn("Dispute inbound hash not in chain", {
                dispute: LoggerUtils.getDisputeMetadata(dispute)
            });
            this.disputeFraudProofService.createDisputeInboundHashNotInChain(
                dispute
            );
            return false;
        }

        const data = onChainDisputeAuditingData;
        if (dispute.postedAuditingData && !data)
            throw new Error(
                "Dispute posted with auditing data, but auditing data missing"
            );
        // the data obligation comes before any proof verification
        if (!data && !(await this.isAuditingDataOmissionAllowed(dispute))) {
            this.disputeFraudProofService.createDisputeLastMilestoneNotFinalAndNoAuditingData(
                dispute
            );
            return false;
        }

        if (await this.tryCreateBelowOnChainAnchorProof(dispute)) return false;
        if (await this.tryCreateHeaderMismatchProof(dispute)) return false;
        if (await this.tryCreateInvalidBlockStructureProof(dispute))
            return false;
        // before any walk: a false slash list also shrinks the threshold set
        // that allowed the omission, and the walk may then lack evidence
        if (await this.tryCreateOnChainSlashesNotSubsetProof(dispute))
            return false;

        const evidence: StateProofEvidence = data
            ? {
                  genesisStateSnapshotData: data.genesisStateSnapshotData,
                  milestoneSnapshots: data.milestoneSnapshots
              }
            : this.agreementManager.getStoredEvidence(
                  dispute.input.forkId,
                  dispute.input.stateProof
              );
        if (!(await this.isLatestStateCommitted(dispute, evidence, data)))
            return this.rejectStateProof(dispute, evidence, data);

        // a conflict with this peer's final history needs no replay state
        const finalHistory = await this.tryCreateFinalHistoryProof(
            dispute,
            evidence
        );
        if (finalHistory.outcome === FinalHistoryOutcome.Stored) return false;
        if (finalHistory.outcome === FinalHistoryOutcome.None)
            return await this.runRemainingChecks(dispute, evidence, data);

        // that counter's kill is too large to send: the remaining checks may
        // still find a counter that can be sent. When they find none or cannot
        // finish, the unsendable counter is stored, though it is never sent,
        // so this peer still uploads its own dispute
        try {
            if (!(await this.runRemainingChecks(dispute, evidence, data)))
                return false;
        } catch (error) {
            this.logger.warn(
                "Dispute audit failed after an unsendable final-history counter: that counter is stored",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute),
                    error: errorMessage(error)
                }
            );
        }
        finalHistory.storeUnsendable();
        return false;
    }

    /**
     * A counter against this peer's final history: a block of the dispute
     * that conflicts with a final block, or a final block of its last
     * milestone that regresses this peer's final point's inbound. Every
     * counter the chain accepts is measured; the one stored is the one whose
     * kill fits one transaction and slashes the most addresses
     * (`chooseFinalHistoryCounter`). A counter whose kill is too large to
     * send is not stored: the caller stores it with `storeUnsendable` once no
     * other check found a counter.
     */
    private async tryCreateFinalHistoryProof(
        dispute: DisputeStruct,
        evidence: StateProofEvidence
    ): Promise<
        | { outcome: FinalHistoryOutcome.None }
        | { outcome: FinalHistoryOutcome.Stored }
        | {
              outcome: FinalHistoryOutcome.Unsendable;
              storeUnsendable: () => void;
          }
    > {
        const counters = await this.findFinalHistoryCounters(
            dispute,
            evidence,
            await this.stateProofModule.getOwnFinalHistory(dispute.input.forkId)
        );
        const { maxTransactionBytes } = this.stateManager.disputeManager;
        const chosen = chooseFinalHistoryCounter(counters, maxTransactionBytes);
        if (!chosen) return { outcome: FinalHistoryOutcome.None };
        if (chosen.killBytes <= maxTransactionBytes) {
            chosen.store();
            return { outcome: FinalHistoryOutcome.Stored };
        }
        const sizeMetadata = {
            dispute: LoggerUtils.getDisputeMetadata(dispute),
            ...LoggerUtils.getTransactionSizeMetadata(
                chosen.killBytes,
                maxTransactionBytes
            ),
            ...LoggerUtils.getSlashSetMetadata(chosen.slashes)
        };
        this.logger.warn(
            "Final-history kill exceeds the transaction calldata limit: the audit looks for another counter",
            sizeMetadata
        );
        return {
            outcome: FinalHistoryOutcome.Unsendable,
            storeUnsendable: () => {
                this.logger.warn(
                    "Final-history kill exceeds the transaction calldata limit and no other counter applies: it is stored but not sent",
                    sizeMetadata
                );
                chosen.store();
            }
        };
    }

    /**
     * Every final-history counter the chain accepts against `dispute`, none
     * stored: the conflicts with the final points of `history` and the
     * regressions of its final points' inbound (each with its slash set,
     * kill size and `store`).
     */
    private async findFinalHistoryCounters(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        history: FinalHistory
    ) {
        const { forkId, stateProof } = dispute.input;
        const anchor = await this.agreementManager.getChainAnchor(forkId);
        const agreedBlocks = this.findAgreedBlocks(dispute, evidence);
        const candidates = selectFinalHistoryCandidates(
            forkId,
            stateProof,
            history,
            agreedBlocks,
            anchor?.blockHeight
        );
        const agreed = selectAgreedBlock(
            agreedBlocks,
            evidence.milestoneSnapshots.at(-1)
        );
        return [
            ...(agreed
                ? await this.findConflictsWithFinalStateCounters(
                      dispute,
                      agreed,
                      history,
                      candidates
                  )
                : []),
            ...(await this.findFinalPointRegressionCounters(
                dispute,
                evidence,
                history,
                candidates
            ))
        ];
    }

    /**
     * The agreed blocks B a final-history kill can measure from
     * (`selectAgreedBlocks`): the first block of the dispute's last milestone
     * counts with `evidence`'s snapshot of it (the posted data, else this
     * peer's stored snapshot); a block of this peer's own history counts with
     * the snapshot this peer holds for it.
     */
    private findAgreedBlocks(
        dispute: DisputeStruct,
        evidence: StateProofEvidence
    ): AgreedBlock[] {
        const { forkId, stateProof } = dispute.input;
        return selectAgreedBlocks(
            forkId,
            stateProof.milestones.at(-1)?.blockConfirmations ?? [],
            evidence.milestoneSnapshots.at(-1),
            (block) =>
                this.stateProofModule.executedBlock(forkId, block.hash)
                    ? this.storage.stateSnapshots
                          .getStateSnapshotByHash(block.stateSnapshotHash)
                          ?.toStruct()
                    : undefined
        );
    }

    /** The walk and replay of the proof, then the checks of its latest state: false when they store a counter. */
    private async runRemainingChecks(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        data?: DisputeAuditingDataStruct
    ): Promise<boolean> {
        const verified = await this.verifyAndReplay(dispute, evidence, data);
        if (typeof verified === "boolean") return verified;
        return await this.continueOtherChecks(
            dispute,
            verified.walk,
            verified.latest,
            data
        );
    }

    /**
     * The dispute's proof holds a block that commits another snapshot than a
     * final point of `history` at that height: its history conflicts
     * with the final history (under one honest peer, two realities cannot
     * both be final). For this peer's own history the final points are its
     * stored proof's (its hop points and its latest final point,
     * `getProvableFinalPoints`). A block at any other height is no
     * conflict, even when this peer holds a block there. Each conflict is
     * offered to the chain with the prefix that proves that point; every one
     * the chain accepts is a counter. A block the dispute's walk does not
     * check is no conflict.
     * The chain also compares the final point's inbound height with that of
     * the dispute's agreed block (`agreed`, `selectAgreedBlock`). The
     * conflicts come from `candidates` (`selectFinalHistoryCandidates`).
     */
    private async findConflictsWithFinalStateCounters(
        dispute: DisputeStruct,
        agreed: AgreedBlock,
        history: FinalHistory,
        candidates: FinalHistoryCandidates
    ) {
        const counters = [];
        for (const { height, ...conflict } of candidates.conflicts) {
            const finalProof = await history.proveAt(height);
            // the stored proof changed since its points were read, or its walk
            // fails: skipping is safe for the verdict, the walk and the replay
            // still judge the dispute in full
            if (!finalProof) continue;
            const finalizedSnapshot = StateSnapshot.from(
                finalProof.milestoneSnapshots.at(-1)!
            );
            const proof = { finalProof, ...conflict, ...agreed };
            const slashes = await this.acceptedSlashes(
                this.stateChannelManagerContract.isDisputeConflictingWithFinalState.staticCall(
                    dispute,
                    proof
                )
            );
            if (!slashes) continue;
            counters.push({
                slashes,
                killType:
                    DisputeFraudProofType.DisputeConflictsWithFinalState as const,
                kill: proof,
                killBytes: this.killBytes(
                    dispute,
                    DisputeFraudProofType.DisputeConflictsWithFinalState,
                    proof
                ),
                store: () => {
                    this.logger.warn(
                        "Dispute proof holds a block that conflicts with this peer's final state",
                        {
                            dispute: LoggerUtils.getDisputeMetadata(dispute),
                            finalized:
                                LoggerUtils.getSnapshotMetadata(
                                    finalizedSnapshot
                                ),
                            ...conflict,
                            ...LoggerUtils.getSlashSetMetadata(slashes)
                        }
                    );
                    this.disputeFraudProofService.createDisputeConflictsWithFinalState(
                        dispute,
                        proof
                    );
                }
            });
        }
        return counters;
    }

    /**
     * The dispute's agreed block B, a block of its last milestone, is above
     * a final point F of this peer and consumed fewer inbound blocks than F:
     * on one history the inbound height never goes down, so when the chain
     * proves B final, the dispute's final history conflicts with F's. F comes
     * from `history`'s regression points (for this peer's own history its
     * stored proof, `getProvableFinalPoints`: its hop points and its latest
     * final point), each with the lowest agreed block above it
     * (`selectFinalHistoryCandidates`). When this peer's own inbound blocks
     * put B's inbound head at or above F's, the chain is not asked. B's hop
     * is proven from the first block of the milestone before the last, whose
     * snapshot comes from `evidence`. The proof is a counter only when the
     * chain agrees.
     */
    private async findFinalPointRegressionCounters(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        history: FinalHistory,
        candidates: FinalHistoryCandidates
    ) {
        const counters = [];
        for (const { finalPoint, agreed } of candidates.regressions) {
            if (
                !this.mayConsumeFewerInbound(
                    agreed.agreedSnapshot.snapshotData,
                    finalPoint.latestInboundMessageBlockHash
                )
            )
                continue;
            const finalProof = await history.proveAt(finalPoint.blockHeight);
            if (!finalProof) continue;
            const proof = {
                finalProof,
                ...agreed,
                // not read when the last milestone is the only one
                previousSnapshot:
                    evidence.milestoneSnapshots.at(-2) ?? agreed.agreedSnapshot
            };
            const slashes = await this.acceptedSlashes(
                this.stateChannelManagerContract.isDisputeFinalPointRegression.staticCall(
                    dispute,
                    proof
                )
            );
            if (!slashes) continue;
            counters.push({
                slashes,
                killType:
                    DisputeFraudProofType.DisputeFinalPointRegression as const,
                kill: proof,
                killBytes: this.killBytes(
                    dispute,
                    DisputeFraudProofType.DisputeFinalPointRegression,
                    proof
                ),
                store: () => {
                    this.logger.warn(
                        "Dispute proof finalizes a point above this peer's final state with fewer inbound blocks",
                        {
                            dispute: LoggerUtils.getDisputeMetadata(dispute),
                            finalized:
                                LoggerUtils.getSnapshotMetadata(finalPoint),
                            agreed: LoggerUtils.getSnapshotMetadata(
                                StateSnapshot.from(agreed.agreedSnapshot)
                            ),
                            ...LoggerUtils.getSlashSetMetadata(slashes)
                        }
                    );
                    this.disputeFraudProofService.createDisputeFinalPointRegression(
                        dispute,
                        proof
                    );
                }
            });
        }
        return counters;
    }

    /**
     * False when this peer's own stored inbound blocks put the agreed
     * snapshot's inbound head at or above `finalInboundHash`. Heads are looked
     * up by hash, never by a snapshot's height field; a head this peer does
     * not hold leaves the verdict to the chain.
     */
    private mayConsumeFewerInbound(
        agreed: SnapshotDataStruct,
        finalInboundHash: Hash
    ): boolean {
        const { inboundMessages } = this.storage;
        const agreedInbound = inboundMessages.getMessageBlock(
            agreed.latestInboundMessageBlockHash as Hash
        );
        const finalInbound = inboundMessages.getMessageBlock(finalInboundHash);
        return (
            agreed.latestInboundMessageBlockHash !== finalInboundHash &&
            !(
                agreedInbound &&
                finalInbound &&
                BigInt(agreedInbound.blockHeight) >=
                    BigInt(finalInbound.blockHeight)
            )
        );
    }

    /**
     * Walks the proof and replays the last milestone's unfinalized tail tier
     * by tier. The first tier whose walk and replay both succeed is accepted:
     * the latest state is then proved, so its posted outbound run is judged
     * (`verifyOutboundRun`) and the verified material persisted; the walk is
     * returned with the latest point and its state, held in memory only. A failure at
     * a lower tier falls through, except that the replay from this peer's own
     * final point stores the invalid-block counter for a block the chain makes
     * challengeable (false); at the chain tier it stores the counter (false). A proof the chain tier cannot judge for absent local data
     * stores no counter from the proof (`concludeNotJudged`, true when none
     * of the checks that need no state applies).
     */
    private async verifyAndReplay(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        data?: DisputeAuditingDataStruct
    ): Promise<{ walk: ProofTierWalk; latest?: BlockPredecessor } | boolean> {
        const { forkId, stateProof } = dispute.input;
        for await (const walk of this.stateProofModule.walkStateProofTiers(
            forkId,
            stateProof,
            evidence
        )) {
            const isChain = walk.tier === ProofTier.Chain;
            if (!walk.valid) {
                if (isChain)
                    return this.rejectStateProof(dispute, evidence, data, walk);
                continue;
            }
            // Another audit may have finalized conflicting history while this walk awaited its verifier.
            if (
                (await this.tryCreateFinalHistoryProof(dispute, evidence))
                    .outcome === FinalHistoryOutcome.Stored
            )
                return false;
            const { outcome, latest } = await this.replayLastMilestoneTail(
                dispute,
                walk,
                data
            );
            if (outcome === ReplayOutcome.Valid) {
                // a forged latest state never reaches this check: the walk or
                // the replay already stored its counter
                const outboundRun = data
                    ? await this.verifyOutboundRun(dispute, data)
                    : [];
                if (!outboundRun) return false;
                // audits of one window run concurrently: a final block another
                // audit verified after this audit's conflict check can be
                // stored now, so a conflicting proof is judged again
                if (
                    !this.persistVerifiedProof(
                        dispute,
                        evidence,
                        walk,
                        latest,
                        outboundRun,
                        data
                    ) &&
                    (await this.tryCreateFinalHistoryProof(dispute, evidence))
                        .outcome === FinalHistoryOutcome.Stored
                )
                    return false;
                return { walk, latest };
            }
            // the chain's anchor advanced during the replay: walk again from it
            if (outcome === ReplayOutcome.AnchorMoved)
                return (await this.tryCreateBelowOnChainAnchorProof(dispute))
                    ? false
                    : this.verifyAndReplay(dispute, evidence, data);
            if (outcome === ReplayOutcome.NotJudged)
                return this.concludeNotJudged(dispute);
            if (outcome === ReplayOutcome.Countered) return false;
            if (isChain) return false;
        }
        throw new Error("Dispute audit: the chain tier did not answer");
    }

    /**
     * Keeps the dispute's `latest` point (the replayed tail's end, else the
     * final point the accepted walk ends at) with its state, when the audit
     * has it, as this dispute's audit result, outside block history. With posted data it
     * also stores its inbound run and the verified outbound run above the
     * chain anchor (`verifyOutboundRun`). False when a final block of the
     * proof conflicts with this peer's stored history (the audit result is
     * kept anyway: the reduction of the window needs it).
     */
    private persistVerifiedProof(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk,
        latest: BlockPredecessor | undefined,
        outboundRun: MessageBlockStruct[],
        data?: DisputeAuditingDataStruct
    ): boolean {
        const { forkId, stateProof } = dispute.input;
        // the audit result is kept also when a final block conflicts with
        // this peer's history
        const agreesWithHistory = this.agreementManager.persistAuditResult(
            hash(Codec.encode(dispute, Type.Dispute)),
            forkId,
            stateProof,
            evidence,
            walk,
            {
                snapshot: latest?.snapshot ?? walk.finalizedSnapshot,
                encodedState: latest?.state
            }
        );
        if (!agreesWithHistory)
            this.logger.warn(
                "Dispute proof conflicts with stored history: its audit result is kept for the reduction",
                { dispute: LoggerUtils.getDisputeMetadata(dispute) }
            );
        if (!data) return agreesWithHistory;
        for (const messageBlock of data.inboundMessageBlocks) {
            this.storage.inboundMessages.store(messageBlock, {
                justPersist: true
            });
        }
        if (data.inboundMessageBlocks.length > 0)
            this.stateManager.blockQueueManager.onInboundRunStored();
        for (const messageBlock of outboundRun) {
            this.storage.outboundMessages.store(messageBlock, {
                justPersist: true
            });
        }
        return agreesWithHistory;
    }

    /**
     * Replays the last milestone's tail from `walk`'s final point on the
     * dispute's own chain, each block judged from the block before it.
     * No replayed block, snapshot or state is stored: a valid replay returns
     * its last point (`latest`; without a tail, the final point with its
     * state when held). Invalid when a block fails; only the chain tier, and
     * for the invalid-block counter this peer's own final point, stores its
     * counter. A base state this peer does not hold is no
     * evidence: the tail is then not judged.
     */
    private async replayLastMilestoneTail(
        dispute: DisputeStruct,
        walk: ProofTierWalk,
        data: DisputeAuditingDataStruct | undefined
    ): Promise<{ outcome: ReplayOutcome; latest?: BlockPredecessor }> {
        const { forkId } = dispute.input;
        const accusation = REPLAY_ACCUSATIONS[walk.tier];
        const establishesFault = walk.tier === ProofTier.Chain;
        const tail =
            dispute.input.stateProof.milestones.at(-1)?.blockConfirmations ??
            [];
        if (walk.replayBlockIndex >= tail.length) {
            const state = await this.getFinalizedState(walk, data);
            return {
                outcome: ReplayOutcome.Valid,
                latest:
                    state === undefined
                        ? undefined
                        : { snapshot: walk.finalizedSnapshot, state }
            };
        }
        const base = await this.getReplayBase(dispute, walk, data);
        // a lower tier without the state falls through; at the chain tier
        // the tail is not judged
        if (!base) {
            if (!establishesFault) return { outcome: ReplayOutcome.Invalid };
            this.logger.warn(
                "Dispute replay: the full state of the finalized snapshot is not held, the tail is not judged",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute),
                    finalized: LoggerUtils.getSnapshotMetadata(
                        walk.finalizedSnapshot
                    )
                }
            );
            return { outcome: ReplayOutcome.NotJudged };
        }
        let predecessor = base;
        // snapshot hash -> a snapshot this replay produced (the base and each
        // replayed block's); held in memory for this audit only
        const replayedSnapshots = new Map<Hash, StateSnapshot>([
            [base.snapshot.hash, base.snapshot]
        ]);
        for (
            let blockIndex = walk.replayBlockIndex;
            blockIndex < tail.length;
            blockIndex++
        ) {
            const strategy = new DisputeValidationStrategy(
                this.storage,
                dispute,
                blockIndex,
                predecessor,
                this,
                accusation,
                this.logger,
                replayedSnapshots
            );
            const isOk =
                await this.stateManager.blockIngestService.onBlockConfirmationStruct(
                    tail[blockIndex],
                    { validationStrategy: strategy, predecessor }
                );
            if (!isOk) {
                if (strategy.isAccused && !establishesFault)
                    return { outcome: ReplayOutcome.Countered };
                if (strategy.isIneligible && establishesFault) {
                    // the chain protects the failing block: only an advanced
                    // anchor explains that; anything else is a bug
                    const anchor =
                        await this.agreementManager.getChainAnchor(forkId);
                    if (anchor?.hash !== walk.start?.hash)
                        return { outcome: ReplayOutcome.AnchorMoved };
                    throw new Error(
                        `Dispute replay: the chain does not make block ${blockIndex} challengeable from the anchor it replayed from`
                    );
                }
                if (
                    establishesFault &&
                    !this.hasStoredDisputeFraudProof(dispute)
                )
                    throw new Error(
                        `Dispute replay refused block ${blockIndex} without a dispute fraud proof`
                    );
                this.logger.warn("Replayed block is invalid", {
                    tier: walk.tier,
                    dispute: LoggerUtils.getDisputeMetadata(dispute),
                    block: LoggerUtils.getBlockConfirmationStructMetadata(
                        tail[blockIndex]
                    )
                });
                return { outcome: ReplayOutcome.Invalid };
            }
            if (!strategy.replayed)
                throw new Error(
                    `Replayed block ${blockIndex} left no snapshot and state`
                );
            predecessor = strategy.replayed;
            replayedSnapshots.set(
                predecessor.snapshot.hash,
                predecessor.snapshot
            );
        }
        return { outcome: ReplayOutcome.Valid, latest: predecessor };
    }

    /**
     * The verified start of the tail replay: the block before the tail (none
     * for a genesis block-0 run) with the walk's final snapshot and its full
     * state, held locally or posted and bound to that snapshot. Undefined
     * when that state is not available: a snapshot commitment is no
     * substitute for it.
     */
    private async getReplayBase(
        dispute: DisputeStruct,
        walk: ProofTierWalk,
        data?: DisputeAuditingDataStruct
    ): Promise<BlockPredecessor | undefined> {
        const { forkId } = dispute.input;
        if (walk.replayBlockIndex === 0)
            return this.stateProofModule.getGenesisPredecessor(forkId);
        const tail = dispute.input.stateProof.milestones.at(-1)!;
        const block = Block.fromBlockConfirmation(
            tail.blockConfirmations[walk.replayBlockIndex - 1]
        );
        const snapshot = walk.finalizedSnapshot;
        const state = await this.getFinalizedState(walk, data);
        return state === undefined ? undefined : { block, snapshot, state };
    }

    /**
     * The full state at the walk's final snapshot: from this peer's history
     * as it held it when the walk began (a prune meanwhile cannot take it;
     * a point of its open tail is replayed from its final point), else held
     * now, else the posted one when it is that state.
     */
    private async getFinalizedState(
        walk: ProofTierWalk,
        data?: DisputeAuditingDataStruct
    ): Promise<Bytes | undefined> {
        const finalized = walk.finalizedSnapshot;
        // the posted finalized state is used only when it is the walk's
        const posted = data?.latestFinalizedStateStateMachineState as
            | Bytes
            | undefined;
        return (
            (walk.heldHistory &&
                (await this.stateProofModule.stateAt(
                    walk.heldHistory,
                    finalized
                ))) ??
            this.storage.stateMachineStates.getStateMachineState(
                finalized.stateMachineStateHash
            ) ??
            (posted !== undefined && finalized.commitsToState(posted)
                ? posted
                : undefined)
        );
    }

    /**
     * The chain's walk rejects the proof, or its latest state is not the
     * proof's. The counter points at the walk step that fails (any step when
     * only the latest state is wrong), at its block for a per-block fault.
     * With posted data the committed data is the evidence. With omitted data
     * the evidence is this peer's own snapshots; a snapshot it does not hold
     * is no evidence, so the proof is not judged (`concludeNotJudged`). The
     * chain judges the counter before it is stored: a counter it rejects is
     * fatal.
     */
    private async rejectStateProof(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        data?: DisputeAuditingDataStruct,
        chainWalk?: ProofTierWalk
    ): Promise<boolean> {
        this.logger.warn("Auditing: Invalid state proof", {
            dispute: LoggerUtils.getDisputeMetadata(dispute)
        });
        const walk =
            chainWalk ??
            (await this.stateProofModule.walkFromChainAnchor(
                dispute.input.forkId,
                dispute.input.stateProof,
                evidence
            ));
        if (!data && walk.snapshotMismatch) {
            this.logger.warn(
                "Dispute audit: this peer lacks the milestone snapshots to prove the proof invalid on chain, the proof is not judged",
                { dispute: LoggerUtils.getDisputeMetadata(dispute) }
            );
            return this.concludeNotJudged(dispute);
        }
        const genesis = this.storage.stateSnapshots
            .getGenesisSnapshotByForkId(dispute.input.forkId)!
            .toStruct();
        const milestoneIndex = walk.valid ? 0 : walk.failedMilestoneIndex;
        const blockIndex = walk.valid ? undefined : walk.failedBlockIndex;
        const proof: DisputeInvalidStateProofStruct = {
            milestoneIndex,
            hasBlockIndex: blockIndex !== undefined,
            blockIndex: blockIndex ?? 0,
            // the omitted-data counter reads only the genesis data here
            auditingData: data ?? {
                genesisStateSnapshotData: evidence.genesisStateSnapshotData,
                milestoneSnapshots: [],
                latestStateSnapshot: genesis,
                latestFinalizedStateStateMachineState: "0x",
                inboundMessageBlocks: [],
                outboundMessageBlocks: []
            },
            previousStateSnapshot:
                evidence.milestoneSnapshots[milestoneIndex - 1] ?? genesis,
            resultingStateSnapshot:
                evidence.milestoneSnapshots[milestoneIndex] ?? genesis
        };
        if (
            !(await this.stateChannelManagerContract.isStateProofStepInvalid.staticCall(
                dispute,
                proof
            ))
        )
            throw new Error(
                `Dispute audit: the chain rejects the invalid-state-proof counter at milestone ${milestoneIndex}`
            );
        this.disputeFraudProofService.createDisputeInvalidStateProof(
            dispute,
            proof
        );
        return false;
    }

    /**
     * The dispute's latest state is the proof's: its last block commits it
     * (or, for an empty proof, it is the dated genesis), and posted data
     * carries that same snapshot.
     */
    private async isLatestStateCommitted(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        data?: DisputeAuditingDataStruct
    ): Promise<boolean> {
        if (
            data &&
            StateSnapshot.from(data.latestStateSnapshot).hash !==
                dispute.input.latestStateSnapshotHash
        )
            return false;
        return this.isCorrectLatestState(
            dispute,
            evidence.genesisStateSnapshotData
        );
    }

    /**
     * The posted outbound run above the chain's anchor, verified up to the
     * dispute's latest state, which the walk and the replay proved
     * (`verifyOutboundRunAboveAnchor`): the part this peer persists for a
     * later snapshot post and its withdrawals. A run that
     * does not verify stores `DisputeInvalidOutboundRun` once the chain
     * accepts it (undefined). The anchor is read from the chain; a counter the
     * chain refuses means the anchor moved after that read, so the run is
     * judged again from the new anchor. The anchor moves when the audit runs
     * while the chain's anchor advances, e.g. a slow auditor audits after a
     * snapshot post or a reduction moved it, not only on RPC view skew. A
     * refusal from the same anchor is a bug.
     */
    private async verifyOutboundRun(
        dispute: DisputeStruct,
        data: DisputeAuditingDataStruct
    ): Promise<MessageBlockStruct[] | undefined> {
        const readAnchor = async () =>
            StateSnapshot.from(
                await this.stateChannelManagerContract.getStateSnapshot(
                    dispute.input.channelId
                )
            );
        const anchor = await readAnchor();
        const run = data.outboundMessageBlocks;
        const { isValid, aboveAnchor } =
            await this.diamondStateMachine.localDiamondContract.verifyOutboundRunAboveAnchor(
                run,
                anchor.snapshotData,
                data.latestStateSnapshot.snapshotData
            );
        // the part above the anchor is a suffix of the posted run
        if (isValid) return run.slice(run.length - aboveAnchor.length);
        const proof = { auditingData: data };
        if (
            !(await this.stateChannelManagerContract.isDisputeOutboundRunInvalid.staticCall(
                dispute,
                proof
            ))
        ) {
            if ((await readAnchor()).hash === anchor.hash)
                throw new Error(
                    "Dispute audit: the chain rejects the invalid-outbound-run counter from the anchor it was judged on"
                );
            // the anchor advanced while this audit ran: judge from the new one
            return this.verifyOutboundRun(dispute, data);
        }
        this.logger.warn(
            "Dispute outbound run does not link the chain anchor to its latest state",
            {
                dispute: LoggerUtils.getDisputeMetadata(dispute),
                anchor: LoggerUtils.getSnapshotMetadata(anchor)
            }
        );
        this.disputeFraudProofService.createDisputeInvalidOutboundRun(
            dispute,
            proof
        );
        return undefined;
    }

    /**
     * The dispute's latest state is strictly below the chain's same-fork
     * non-genesis anchor (an empty proof claims the genesis). Decided from
     * the chain's anchor, never the mirror's.
     */
    private async tryCreateBelowOnChainAnchorProof(
        dispute: DisputeStruct
    ): Promise<boolean> {
        if (
            !(await this.stateChannelManagerContract.isStateProofBelowOnChainAnchor.staticCall(
                dispute
            ))
        )
            return false;
        this.logger.warn("Dispute claims a state below the on-chain anchor", {
            dispute: LoggerUtils.getDisputeMetadata(dispute)
        });
        this.disputeFraudProofService.createDisputeStateProofBelowOnChainAnchor(
            dispute
        );
        return true;
    }

    /** A block after the protected boundary names another channel or fork. */
    private async tryCreateHeaderMismatchProof(
        dispute: DisputeStruct
    ): Promise<boolean> {
        const hasHeaderMismatch = await this.localFirst(
            (contract) =>
                contract.hasStateProofHeaderMismatch.staticCall(dispute),
            (hasMismatch) => !hasMismatch
        );
        if (!hasHeaderMismatch) return false;
        this.logger.warn(
            "DisputeStateProofHeaderMismatch: a challengeable block names another channel or fork",
            { dispute: LoggerUtils.getDisputeMetadata(dispute) }
        );
        this.disputeFraudProofService.createDisputeStateProofHeaderMismatch(
            dispute
        );
        return true;
    }

    /**
     * The first block after the protected boundary of the last milestone that
     * is not authentic or does not link to its predecessor in the run.
     */
    private async tryCreateInvalidBlockStructureProof(
        dispute: DisputeStruct
    ): Promise<boolean> {
        const run =
            dispute.input.stateProof.milestones.at(-1)?.blockConfirmations ??
            [];
        for (let blockIndex = 0; blockIndex < run.length; blockIndex++) {
            // the check reads only the block and the one before it
            const pair = run.slice(Math.max(0, blockIndex - 1), blockIndex + 1);
            const isInvalid =
                await this.diamondStateMachine.localDiamondContract.isInvalidBlockStructureInStateProof.staticCall(
                    { milestones: [{ blockConfirmations: pair }] },
                    pair.length - 1
                );
            if (!isInvalid) continue;
            if (!(await this.isBlockChallengeEligible(dispute, blockIndex)))
                continue;
            this.logger.warn("Auditing: invalid state-proof block structure", {
                dispute: LoggerUtils.getDisputeMetadata(dispute),
                blockIndex
            });
            this.disputeFraudProofService.createDisputeInvalidBlockStructure(
                dispute,
                blockIndex
            );
            return true;
        }
        return false;
    }

    /**
     * The end of an audit that cannot judge the proof for absent local data:
     * no counter from the proof, only the checks that need no state:
     * `DisputeNotLatestState`, a timeout not linked to the proof's latest
     * state, and a timeout this peer's threshold-final state supersedes.
     * True when it applies no counter: the caller then treats the dispute as
     * audited and may add its own evidence.
     */
    private async concludeNotJudged(dispute: DisputeStruct): Promise<boolean> {
        const latestBlock = this.agreementManager.getLatestBlockFromStateProof(
            dispute.input.stateProof
        );
        if (
            this.tryCreateDisputeNotLatestStateProof(
                dispute,
                latestBlock ? latestBlock.height : -1
            )
        )
            return false;
        if (dispute.input.timeout.participant == ethers.ZeroAddress)
            return true;
        if (
            this.tryCreateTimeoutNotLinkedToLatestStateProof(
                dispute,
                latestBlock
            )
        )
            return false;
        return !(await this.tryCreateTimeoutSupersededByFinalStateProof(
            dispute
        ));
    }

    /** Stores `DisputeNotLatestState` when the disputer signed a block above `latestHeight`. */
    private tryCreateDisputeNotLatestStateProof(
        dispute: DisputeStruct,
        latestHeight: number
    ): boolean {
        const result = this.agreementManager.getLatestSignedBlockByParticipant(
            dispute.input.forkId,
            dispute.input.disputer
        );
        if (!result || result.block.height <= latestHeight) return false;
        this.logger.debug("Dispute not latest state", {
            dispute: LoggerUtils.getDisputeMetadata(dispute)
        });
        this.disputeFraudProofService.createDisputeNotLatestState(
            dispute,
            result.block.encode(),
            result.signature
        );
        return true;
    }

    private async tryCreateDisputeInboundAnchorBehindLatestStateProof(
        dispute: DisputeStruct,
        latestStateSnapshot: StateSnapshot
    ): Promise<boolean> {
        // the forward walk can never reach a
        // lastInboundMessageBlockHeight below the pinned snapshot's
        // -> objective fraud
        const isInboundAnchorBehind =
            await this.diamondStateMachine.localDiamondContract.isDisputeInboundAnchorBehindLatestState.staticCall(
                dispute,
                latestStateSnapshot.toStruct()
            );
        if (!isInboundAnchorBehind) return false;

        this.logger.warn(
            "Dispute lastInboundMessageBlockHeight is behind its pinned snapshot's latestInboundMessageBlockHeight",
            { dispute: LoggerUtils.getDisputeMetadata(dispute) }
        );
        this.disputeFraudProofService.createDisputeInboundAnchorBehindLatestState(
            dispute,
            latestStateSnapshot.toStruct()
        );
        return true;
    }

    /** Stores `DisputeOnChainSlashesNotSubset`; a lagging mirror is double-checked on chain. */
    private async tryCreateOnChainSlashesNotSubsetProof(
        dispute: DisputeStruct
    ): Promise<boolean> {
        const disputeOnChainSlashes = new Set<Address>(
            dispute.input.onChainSlashes
        );
        const isSlashSubset = (slashes: string[]) =>
            isSubset(disputeOnChainSlashes, new Set(slashes as Address[]));
        const onChainSlashes = await this.localFirst(
            (contract) =>
                contract.getOnChainSlashedParticipants(dispute.input.channelId),
            isSlashSubset
        );
        if (isSlashSubset(onChainSlashes)) return false;
        this.disputeFraudProofService.createDisputeOnChainSlashesNotSubset(
            dispute
        );
        return true;
    }

    /**
     * The checks on the dispute's latest state. A dispute that ends below the
     * accepted tier's trusted start is older than this peer's final state: it
     * is not replayed backward, so only a newer signature by the disputer and
     * the state-free timeout checks apply; the caller then submits its own
     * newer state. Otherwise the latest state must be known: the audit's
     * own `latest` point (kept in memory only), else a held one. A latest
     * point at the walk's final point whose state this peer does not hold
     * is not judged (`concludeNotJudged`).
     */
    private async continueOtherChecks(
        dispute: DisputeStruct,
        walk: ProofTierWalk,
        latest: BlockPredecessor | undefined,
        data?: DisputeAuditingDataStruct
    ): Promise<boolean> {
        const { forkId, stateProof } = dispute.input;
        const latestBlock =
            this.agreementManager.getLatestBlockFromStateProof(stateProof);
        const latestHeight = latestBlock ? latestBlock.height : -1;
        const isOlderDispute =
            !!walk.start && latestHeight < walk.start.blockHeight;
        const replayedLatest =
            latest?.snapshot.hash === dispute.input.latestStateSnapshotHash
                ? latest
                : undefined;
        const latestStateSnapshot =
            replayedLatest?.snapshot ??
            this.storage.getSnapshotIncludingAudited(
                dispute.input.latestStateSnapshotHash as Hash
            ) ??
            (data ? StateSnapshot.from(data.latestStateSnapshot) : undefined) ??
            (latestBlock
                ? undefined
                : this.storage.stateSnapshots.getGenesisSnapshotByForkId(
                      forkId
                  ));
        // an open tail block this peer executed is replayed from its final
        // point: only the final point and head states are held
        const latestStateMachineState =
            replayedLatest?.state ??
            (latestStateSnapshot &&
                (await this.stateProofModule.readState(latestStateSnapshot)));

        if (this.tryCreateDisputeNotLatestStateProof(dispute, latestHeight))
            return false;

        if (isOlderDispute && latestStateMachineState === undefined) {
            this.logger.info(
                "Dispute ends below this peer's finalized state: no backward replay",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute),
                    trustedStart: LoggerUtils.getSnapshotMetadata(walk.start!)
                }
            );
            return await this.checkTimeout(dispute, latestBlock);
        }
        // the latest point is the walk's final point, whose state this peer
        // never held: absent local data is no evidence
        if (
            latestStateMachineState === undefined &&
            latestStateSnapshot?.hash === walk.finalizedSnapshot.hash
        )
            return await this.concludeNotJudged(dispute);
        if (!latestStateSnapshot || latestStateMachineState === undefined)
            throw new Error(
                `Dispute audit: the latest state ${dispute.input.latestStateSnapshotHash} is not known after replay`
            );

        if (
            await this.tryCreateDisputeInboundAnchorBehindLatestStateProof(
                dispute,
                latestStateSnapshot
            )
        )
            return false;

        if (
            await this.tryCreateBalanceInvariantProof(
                dispute,
                latestStateSnapshot,
                latestStateMachineState
            )
        )
            return false;

        if (
            !(await this.checkTimeout(
                dispute,
                latestBlock,
                latestStateSnapshot,
                latestStateMachineState,
                data?.genesisStateSnapshotData
            ))
        )
            return false;

        // [check] dispute input states a reason (same rule as DisputeUtils / InvalidDisputeReason)
        const hasReason =
            await this.diamondStateMachine.localDiamondContract.hasDisputeReason(
                dispute.input,
                latestStateSnapshot.toStruct()
            );

        if (!hasReason) {
            this.logger.warn(
                "Dispute input has no stated reason (timeout, slashes, self-removal, forced inbound, or existing window)",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute)
                }
            );
            this.disputeFraudProofService.createInvalidDisputeReason(
                dispute,
                latestStateSnapshot.toStruct()
            );
            return false;
        }

        const inboundMessageBlocks =
            await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                dispute.input.latestInboundMessageBlockHash as Hash,
                latestStateSnapshot.latestInboundMessageBlockHash,
                latestStateSnapshot.timestamp,
                dispute.input.channelId
            );
        if (!inboundMessageBlocks)
            throw new Error(
                "Dispute audit: the inbound run is unavailable after event recovery"
            );
        const isCorrectDisputeOutput =
            await this.diamondStateMachine.localDiamondContract.isDisputeOutputCorrect.staticCall(
                dispute,
                latestStateSnapshot.toStruct(),
                latestStateMachineState,
                inboundMessageBlocks
            );

        if (!isCorrectDisputeOutput) {
            this.disputeFraudProofService.createDisputeInvalidOutputState(
                dispute,
                latestStateSnapshot.toStruct(),
                latestStateMachineState,
                inboundMessageBlocks
            );
            return false;
        }

        return !this.hasStoredDisputeFraudProof(dispute);
    }

    /**
     * The timeout counters. Without the latest state (an older dispute) only
     * the state-free checks run: the timeout links to the latest state, is
     * not too early, and the accused block is not threshold-signed. The
     * counters with the accused block's own evidence come first; when none
     * applies, this peer's threshold-final state at or above the timeout
     * height is the last counter.
     */
    private async checkTimeout(
        dispute: DisputeStruct,
        latestBlock: Block | undefined,
        latestStateSnapshot?: StateSnapshot,
        latestStateMachineState?: Bytes,
        postedGenesisStateSnapshotData?: SnapshotDataStruct
    ): Promise<boolean> {
        const { timeout, forkId } = dispute.input;
        if (timeout.participant == ethers.ZeroAddress) return true;
        const coordinates = { forkId, height: Number(timeout.blockHeight) };
        const block = this.stateProofModule.executedBlock(
            coordinates.forkId,
            coordinates.height
        );
        const participants = this.stateProofModule.getParticipantsUnion(
            coordinates,
            block?.stateSnapshotHash
        );

        // [check] isLinked to stateProof
        if (
            this.tryCreateTimeoutNotLinkedToLatestStateProof(
                dispute,
                latestBlock
            )
        )
            return false;

        // [check] isParticipantNext. The peek is one simulated call, so it
        // needs no lock.
        if (latestStateSnapshot && latestStateMachineState !== undefined) {
            const nextToWrite = await this.diamondStateMachine.peekNextToWrite(
                latestStateMachineState
            );
            if (nextToWrite !== timeout.participant) {
                this.disputeFraudProofService.createTimeoutParticipantNotNext(
                    dispute,
                    latestStateSnapshot.toStruct(),
                    latestStateMachineState
                );
                return false;
            }
        }

        // [check] isTimedoutTooEarly
        const timeoutTimestamp = Number(
            await this.diamondStateMachine.localDiamondContract.getDisputeWindowCreationTimestamp(
                dispute.input.channelId,
                forkId
            )
        );
        if (!timeoutTimestamp)
            throw new Error(
                "Timeout timestamp not found, dispute state not synced locally"
            );
        // TODO - cross-audit race: calldata may be posted after the kill decision
        // the chain judges the previous block by the dispute's own latest
        // block; without one, the timeout is at the genesis
        const previousBlockOrSnapshot: BlockOrSnapshot = latestBlock
            ? { block: latestBlock }
            : this.stateProofModule.getPreviousBlockOrSnapshot(coordinates);
        const genesisStateSnapshotData =
            postedGenesisStateSnapshotData ??
            this.storage.stateSnapshots.getGenesisSnapshotByForkId(forkId)!
                .snapshotData;
        const previousTimestamp = this.getTimeoutPreviousTimestamp(
            dispute,
            previousBlockOrSnapshot
        );
        if (
            previousTimestamp !== undefined &&
            this.isTimeoutTooEarly(dispute, timeoutTimestamp, previousTimestamp)
        ) {
            this.disputeFraudProofService.createTimeoutTooEarly(
                dispute,
                genesisStateSnapshotData,
                previousBlockOrSnapshot.block &&
                    this.storage.blockCalldata.getMatchingBlockCalldata(
                        previousBlockOrSnapshot.block
                    )?.onChainTimestamp
            );
            return false;
        }

        // [check] N/N Threshold, with the direct signatures on the accused
        // block; another author's block at that height is no such evidence
        const latestSnapshotForThreshold =
            latestStateSnapshot ??
            (latestBlock &&
                this.storage.getSnapshotIncludingAudited(
                    latestBlock.stateSnapshotHash
                ));
        // the snapshot of a block below the final point can be gone: the
        // final state is then the counter
        const blockSnapshot =
            block &&
            this.storage.stateSnapshots.getStateSnapshotByHash(
                block.stateSnapshotHash
            );
        if (
            block &&
            blockSnapshot &&
            block.author === timeout.participant &&
            latestSnapshotForThreshold &&
            block.didEveryoneSign(participants)
        ) {
            this.disputeFraudProofService.createTimeoutThreshold(
                dispute,
                block.blockConfirmationStruct,
                latestSnapshotForThreshold.toStruct(),
                blockSnapshot.toStruct()
            );
            return false;
        }
        // [check] isPostedOnChain
        if (
            block?.onChainTimestamp &&
            latestStateSnapshot &&
            latestStateMachineState !== undefined
        ) {
            const previousBlockCalldata = previousBlockOrSnapshot?.block
                ? this.storage.blockCalldata.getBlockCalldata(
                      previousBlockOrSnapshot.block.forkId,
                      previousBlockOrSnapshot.block.height,
                      previousBlockOrSnapshot.block.author
                  )
                : undefined;
            const proof =
                this.disputeFraudProofService.buildTimeoutCalldataPosted(
                    genesisStateSnapshotData,
                    latestStateSnapshot.toStruct(),
                    latestStateMachineState,
                    block.signedBlock,
                    block.onChainTimestamp,
                    previousBlockCalldata?.onChainTimestamp || 0,
                    previousBlockCalldata?.signedBlock || block.signedBlock // block.signedBlock if set won't be used it should be fill(0, sizeof(SignedBlockStruct))
                );
            // The contract owns every predicate used by the apply handler.
            // Preflight the exact proof so an auditor never submits an
            // invalid proof and gets itself slashed.
            // A proof the local mirror rejects is not pursued; one it
            // accepts is confirmed on-chain before it is stored.
            const isValid = await this.localFirst(
                (contract) =>
                    contract.validateTimeoutCalldataPostedProof.staticCall(
                        proof,
                        dispute
                    ),
                (isValid) => !isValid
            );
            if (isValid) {
                this.disputeFraudProofService.storeTimeoutCalldataPosted(
                    dispute,
                    proof
                );
                return false;
            }
            this.logger.warn(
                "TimeoutCalldataPosted proof is not valid on-chain; continuing dispute audit",
                {
                    dispute: LoggerUtils.getDisputeMetadata(dispute)
                }
            );
        }
        // [check] a threshold-final state on this fork reaches the timeout height
        if (await this.tryCreateTimeoutSupersededByFinalStateProof(dispute))
            return false;
        return true;
    }

    /** Stores `TimeoutNotLinkedToLatestState` when the timeout height is not the one after the proof's latest block. */
    private tryCreateTimeoutNotLinkedToLatestStateProof(
        dispute: DisputeStruct,
        latestBlock: Block | undefined
    ): boolean {
        const expectedTimeoutHeight = latestBlock ? latestBlock.height + 1 : 0;
        if (expectedTimeoutHeight === Number(dispute.input.timeout.blockHeight))
            return false;
        this.disputeFraudProofService.createTimeoutNotLinkedToLatestState(
            dispute
        );
        return true;
    }

    /**
     * This peer's latest threshold-final state on the dispute's fork is at or
     * above the timeout height: that height was produced, so the timeout is
     * false. It needs no state, block or calldata at the timeout height. The
     * chain judges the counter before it is stored; a counter it rejects is
     * fatal, as an invalid proof without evidence the chain accepts is.
     */
    private async tryCreateTimeoutSupersededByFinalStateProof(
        dispute: DisputeStruct
    ): Promise<boolean> {
        const { forkId, timeout } = dispute.input;
        const finalized =
            await this.stateProofModule.getLocalFinalizedSnapshot(forkId);
        if (!finalized || finalized.blockHeight < Number(timeout.blockHeight))
            return false;
        const { finalProof, finalizedSnapshot } =
            await this.stateProofModule.buildFinalProof(forkId);
        const proof = { finalProof };
        const logMetadata = {
            dispute: LoggerUtils.getDisputeMetadata(dispute),
            finalized: LoggerUtils.getSnapshotMetadata(finalizedSnapshot)
        };
        if (
            !(await this.stateChannelManagerContract.isTimeoutSupersededByFinalState.staticCall(
                dispute,
                proof
            ))
        ) {
            throw new Error(
                `Dispute audit: the chain rejects this peer's final state at height ${finalizedSnapshot.blockHeight} against the timeout at height ${timeout.blockHeight}`
            );
        }
        this.logger.warn(
            "Dispute timeout height is at or below this peer's threshold-final state",
            logMetadata
        );
        this.disputeFraudProofService.createTimeoutSupersededByFinalState(
            dispute,
            proof
        );
        return true;
    }

    /**
     * The timestamp the timed-out participant's turn counts from, by the
     * rules of DisputeFraudProofFacet._handleTimeoutTooEarly: the time of the
     * previous block's on-chain post (unless the participant's on-chain
     * signature on that block forfeits its extra time), else the previous
     * block's own, else the genesis'. Undefined when the post at the previous
     * block's coordinates is of another signed block: the chain then accepts
     * no counter.
     */
    private getTimeoutPreviousTimestamp(
        dispute: DisputeStruct,
        { block, stateSnapshot }: BlockOrSnapshot
    ): Timestamp | undefined {
        if (!block) return stateSnapshot!.timestamp;
        const { timeout } = dispute.input;
        // only the timed-out participant's on-chain signature on the
        // previous block forfeits its extra time
        const isTimeForfeited = this.isSignatureOn(
            block,
            timeout.participantSignatureOnPreviousBlock as Signature,
            timeout.participant as Address
        );
        if (isTimeForfeited) return block.timestamp;
        const posted = this.storage.blockCalldata.getBlockCalldata(
            block.forkId,
            block.height,
            block.author
        );
        if (!posted) return block.timestamp;
        return Codec.encode(posted.signedBlock, Type.SignedBlock) ===
            Codec.encode(block.signedBlock, Type.SignedBlock)
            ? posted.onChainTimestamp
            : undefined;
    }

    /** Whether `signature` is `signer`'s on `block`; one the contracts reject is nobody's. */
    private isSignatureOn(
        block: Block,
        signature: Signature,
        signer: Address
    ): boolean {
        try {
            return block.signatureToAddress(signature) === signer;
        } catch {
            return false;
        }
    }

    /** The timeout window had not elapsed after `previousTimestamp` when the dispute window opened. */
    private isTimeoutTooEarly(
        dispute: DisputeStruct,
        timeoutTimestamp: number,
        previousTimestamp: Timestamp
    ): boolean {
        const { timeout } = dispute.input;
        // Strict `<` mirrors DisputeFraudProofFacet._handleTimeoutTooEarly:
        // contract slashes when timeoutTimestamp < previousTimestamp + waitTime;
        // at equality the contract accepts the timeout, so we must too.
        return (
            timeoutTimestamp <
            previousTimestamp +
                timeoutWaitTime(
                    this.stateManager.timeConfig,
                    Number(timeout.blockHeight)
                )
        );
    }

    // ── Local-first checks ────────────────────────────────────────────────
    // Each check runs on the local diamond; only the answer that would make this
    // node act against the disputer is confirmed on-chain (see preferLocal).

    private localFirst<T>(
        read: (contract: StateChannelManagerInterface) => Promise<T>,
        acceptLocal: (answer: T) => boolean
    ): Promise<T> {
        return preferLocal(
            () => read(this.diamondStateMachine.localDiamondContract),
            () => read(this.stateChannelManagerContract),
            acceptLocal
        );
    }

    private isAuditingDataOmissionAllowed(
        dispute: DisputeStruct
    ): Promise<boolean> {
        return this.localFirst(
            (contract) =>
                contract.isAuditingDataOmissionAllowed.staticCall(dispute),
            (isAllowed) => isAllowed
        );
    }

    private isCorrectLatestState(
        dispute: DisputeStruct,
        genesisStateSnapshotData: SnapshotDataStruct
    ): Promise<boolean> {
        return this.localFirst(
            (contract) =>
                contract.isCorrectLatestState.staticCall(
                    dispute,
                    genesisStateSnapshotData
                ),
            (isCorrect) => isCorrect
        );
    }

    private async tryCreateBalanceInvariantProof(
        dispute: DisputeStruct,
        latestStateSnapshot: StateSnapshot,
        latestStateMachineState: Bytes
    ): Promise<boolean> {
        const isValid = await this.isBalanceInvariantValid(
            dispute.input.channelId,
            latestStateSnapshot.snapshotData,
            latestStateMachineState
        );
        if (isValid) return false;
        this.logger.debug("Balance invariant failed", {
            dispute: LoggerUtils.getDisputeMetadata(dispute)
        });
        this.disputeFraudProofService.createDisputeInvalidBalanceInvariant(
            dispute,
            latestStateSnapshot.toStruct(),
            latestStateMachineState
        );
        return true;
    }

    private isBalanceInvariantValid(
        channelId: ChannelId,
        snapshotData: SnapshotDataStruct,
        encodedStateMachineState: BytesLike
    ): Promise<boolean> {
        return this.localFirst(
            (contract) =>
                contract.verifyBalanceInvariantCheckSnapshot.staticCall(
                    channelId,
                    snapshotData,
                    encodedStateMachineState
                ),
            (isValid) => isValid
        );
    }

    private isDisputeInboundHashValid(
        dispute: DisputeStruct
    ): Promise<boolean> {
        return this.localFirst(
            (contract) =>
                contract.isDisputeInboundHashValid.staticCall(dispute),
            (isValid) => isValid
        );
    }

    private hasStoredDisputeFraudProof(dispute: DisputeStruct): boolean {
        return !!this.storage.disputeFraudProofs.getDisputeFraudProofForDispute(
            dispute
        );
    }

    /**
     * The chain's verdict on a final-history counter: the addresses its kill
     * slashes when the chain accepts it, else undefined. The chain has no
     * verdict when it knows no inbound height for a compared snapshot, or
     * when its snapshot moved since a conflicting-final-histories proof read
     * it: no counter then. Any other error is rethrown.
     */
    private async acceptedSlashes(
        verdict: Promise<[boolean, string[]]>
    ): Promise<Address[] | undefined> {
        try {
            const [isKill, slashes] = await verdict;
            return isKill ? slashes.map(getChecksumAddress) : undefined;
        } catch (error) {
            const custom = tryDecodeCustomError(error);
            const reason = custom && NO_CHAIN_VERDICT[custom.name];
            if (!reason) throw error;
            this.logger.info(reason, {
                customError: LoggerUtils.getCustomEvmErrorMetadata(custom)
            });
            return undefined;
        }
    }

    /** The calldata bytes of the kill of `dispute` by `proof`, sent alone. */
    private killBytes(
        dispute: DisputeStruct,
        type:
            | DisputeFraudProofType.DisputeConflictsWithFinalState
            | DisputeFraudProofType.DisputeFinalPointRegression,
        proof:
            | DisputeConflictsWithFinalStateStruct
            | DisputeFinalPointRegressionStruct
    ): number {
        return this.stateManager.disputeManager.encodeKill(
            this.disputeFraudProofService.toDisputeFraudProof(dispute, {
                type,
                struct: proof
            })
        ).killBytes;
    }
}
