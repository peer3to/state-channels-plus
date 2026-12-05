import ADiamondStateMachine from "../ADiamondStateMachine";
import AgreementManager from "../agreementManager";
import DisputeBuilder, { type ConstructDisputeResult } from "./DisputeBuilder";
import { KillDelivery, planKillDelivery } from "./planKillDelivery";
import { Address, ChannelId, ForkId, Hash } from "../types/types";
import P2pEventHooks from "@/P2pEventHooks";
import {
    EARLY_TIMEOUT_RECHECK_REASON,
    MISMATCH_TIMEOUT_RECHECK_REASON,
    TIMEOUT_RECHECK_DELAY_MS
} from "@/stateManager/chainFallback/ParticipantTimeoutService";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import type StateManager from "@/stateManager/StateManager";
import type StateProofModule from "@/stateProof/StateProofModule";
import type { BuiltStateProof } from "@/stateProof/types";
import Storage from "@/storage";
import {
    DisputeFraudProofType,
    FraudProofType,
    toSolidityDisputeFraudProofType,
    toSolidityFraudProofType
} from "@/types/sol-enums";
import {
    DebugProxy,
    DetachedPromises,
    getChecksumAddress,
    hash,
    Codec,
    type ContractErrorName,
    CustomEvmError,
    Type,
    Mutex,
    isProvenSubmissionFailure,
    isReasonlessRevert,
    Logger,
    multicallLastCallRevertData,
    reExecuteTransaction,
    tryDecodeCustomError,
    tryHandleEvmError
} from "@/utils";
import { config } from "@/utils/config";
import { errorMessage } from "@/utils/errorMessage";
import { withGasHeadroom } from "@/utils/gas";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { memoizeRead } from "@/utils/memoizeRead";
import { StateChannelManagerInterface } from "@typechain-types";
import {
    DisputeAuditingDataStruct,
    DisputeConfirmationStruct,
    DisputeStruct,
    TimeoutStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import {
    DisputeFraudProofStruct,
    FraudProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers } from "ethers";

export type { ConstructDisputeResult };

/**
 * Whether the chain replays a state transition to judge `proof`, so the
 * transaction carrying it must fund the replay (see fraudProofGasLimit).
 * DisputeInvalidBlockInStateProofApplyFraudProof counts whatever proof it
 * wraps: funding a replay that does not run only raises the limit.
 */
function replaysStateTransition(
    proof: FraudProofStruct | DisputeFraudProofStruct
): boolean {
    const proofType = Number(proof.proofType);
    if (!("dispute" in proof))
        return (
            proofType ===
            toSolidityFraudProofType(FraudProofType.BlockInvalidStateTransition)
        );
    return (
        proofType ===
            toSolidityDisputeFraudProofType(
                DisputeFraudProofType.TimeoutCalldataPosted
            ) ||
        proofType ===
            toSolidityDisputeFraudProofType(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            )
    );
}

/** The options of one `DisputeManager.dispute` call. */
type DisputeOptions = {
    kill?: DisputeStruct;
    refusedInboundHead?: Hash;
    latestStateProof?: Promise<BuiltStateProof | undefined>;
};

/** What one `DisputeManager.dispute` call learned, read by its steps after the upload. */
type DisputeAttempt = {
    txResponse?: ethers.ContractTransactionResponse;
    // a replaying multicall's capped limit, kept by a retry of its revert
    replayGasLimit?: bigint;
    rethrow?: unknown;
    refreshSlashes: boolean;
    retryWithoutStaleProof: boolean;
    submittedTimeout?: TimeoutStruct;
    timeoutRetry?: { delayMs: number; reason: string };
    postedTimeout?: TimeoutStruct;
    uploadFailed: boolean;
    observedOnChainSlashes: Address[];
    // no lone kill after the upload: the kill went out (in our mined
    // multicall, or alone ahead of the upload), or the chain refused it alone
    killSent: boolean;
    latestStateTimestamp: number;
    inboundRetry?: { chainHead: Hash; anchor: Hash };
    // the mined multicall reported the upload's refusal
    uploadRefusedInMulticall: boolean;
    // the refusal the multicall's all-or-nothing estimate reverted with
    estimatedUploadRefusal?: CustomEvmError;
    lostEvidenceRace?: CustomEvmError;
    // the kill threw alone (sent alone, or checked alone after it reverted
    // our multicall): rethrown after our upload and its retry
    killAloneFailure?: { error: unknown };
    // the fraud proofs threw alone (sent alone ahead of the upload, which then
    // went without them): rethrown after our upload, its retry and the kill's
    proofsAloneFailure?: { error: unknown };
};

/**
 * Refusals of a kill whose evidence no longer holds on chain (`killDispute`
 * takes them as no-ops). Each is a change on chain after the kill was
 * built, never a duplicate kill: `applyDisputeFraudProofs` skips a dispute
 * that is no longer committed before any check, so a kill of a killed
 * dispute does not revert.
 * - `RaceConditionOnChainSlashes`: every slash the dispute lists is now on
 *   chain, so the on-chain-slashes counter no longer holds.
 * - `RaceConditionGenesisTimestampNotAvailable`: the chain no longer gives
 *   the fork's genesis timestamp a timeout counter needs (the on-chain
 *   snapshot moved past that genesis), or not yet (the origin fork's window
 *   is in its kill period).
 * - `RaceConditionUnexpectedBlockCalldataPosted`: the latest block's
 *   calldata was posted after the timeout counter was built without it.
 * - `RaceConditionBlockHeightTooOld`: the on-chain snapshot passed the
 *   block a nested fraud proof of the kill judges.
 * Our upload does not depend on the kill: a kill-and-dispute multicall one
 * of them reverts is sent again without the kill.
 */
const MOOT_KILL_REFUSALS = new Set<ContractErrorName>([
    "RaceConditionOnChainSlashes",
    "RaceConditionGenesisTimestampNotAvailable",
    "RaceConditionUnexpectedBlockCalldataPosted",
    "RaceConditionBlockHeightTooOld"
]);

/**
 * Refusals of a fraud proof the chain no longer judges: the snapshot passed
 * the block it judges, or moved off the snapshot a conflicting-final-histories
 * proof was built on. In the upload's multicall one reverts the whole
 * transaction; sent alone, it is handled the same way: as the upload's
 * refusal, so the dispute is built again (`retryDispute`).
 */
const STALE_FRAUD_PROOF_REFUSALS = new Set<ContractErrorName>([
    "RaceConditionBlockHeightTooOld",
    "RaceConditionAnchorSnapshotMoved"
]);

/** The calls of a dispute's upload transaction, as a resend without the kill changes them. */
type DisputeDelivery = {
    calls: string[];
    isKillInMulticall: boolean;
    bestEffort: boolean;
};

class DisputeManager {
    signer: ethers.Signer;
    signerAddress: Address;
    stateChannelManagerContract: StateChannelManagerInterface;
    channelId: ChannelId;
    p2pEventHooks: P2pEventHooks;
    self = config.DEBUG_DISPUTE_HANDLER ? DebugProxy.createProxy(this) : this;
    storage: Storage;
    mutex: Mutex;
    private eventSyncService: EventSyncService;
    private logger: Logger;
    private readonly disputeBuilder: DisputeBuilder;
    // The manager's getStateTransitionReplayGas, read on the first replaying
    // send. A failed read is retried on the next send.
    private readonly readStateTransitionReplayGas = memoizeRead(() =>
        this.stateChannelManagerContract.getStateTransitionReplayGas()
    );
    /** the chain's per-transaction calldata limit this peer sends against */
    maxTransactionBytes = config.MAX_TRANSACTION_BYTES;

    constructor(
        channelId: ChannelId,
        signer: ethers.Signer,
        signerAddress: Address,
        agreementManager: AgreementManager,
        stateProofModule: StateProofModule,
        stateChannelManagerContract: StateChannelManagerInterface,
        p2pEventHooks: P2pEventHooks,
        storage: Storage,
        diamondStateMachine: ADiamondStateMachine,
        eventSyncService: EventSyncService,
        logger: Logger,
        private readonly stateManager: StateManager
    ) {
        this.channelId = channelId;
        this.signer = signer;
        this.signerAddress = signerAddress;
        this.stateChannelManagerContract = stateChannelManagerContract;
        this.p2pEventHooks = p2pEventHooks;
        this.storage = storage;
        this.eventSyncService = eventSyncService;
        this.logger = logger.child({ component: "DisputeManager" });
        this.mutex = new Mutex(
            this.logger.child({ component: "DisputeManager:Mutex" })
        );
        this.disputeBuilder = new DisputeBuilder(
            channelId,
            signer,
            signerAddress,
            agreementManager,
            stateProofModule,
            stateChannelManagerContract,
            storage,
            diamondStateMachine,
            eventSyncService,
            this.logger,
            (forkId, stateProof, evidence, kills) =>
                this.stateManager.disputeValidationService.proveConflictingFinalHistories(
                    forkId,
                    stateProof,
                    evidence,
                    kills
                )
        );
        return this.self;
    }

    /**
     * Uploads this peer's dispute of `forkId`. With `kill`, the fraud proof
     * against that invalid dispute runs first in the same multicall. Our
     * dispute lists none of the kill's slashes (the chain admits a subset of
     * its slashes), so it never depends on the kill landing:
     * - kill and upload over the calldata limit: the kill goes alone first,
     *   and its failure is thrown after our upload and its retry; one too
     *   large to send alone is not sent (`killDispute`).
     * - fraud proofs and upload over the calldata limit: the proofs go alone
     *   first (after a lone kill) and the upload lists their slashes once
     *   they landed. Too large alone, or failed alone, they stay out and the
     *   upload goes without them and their slashes; a failure is thrown after
     *   our upload, its retry and the kill's failure.
     * - in a multicall the upload is best effort: the kill and fraud proofs
     *   land even when the upload is refused, handled as a refused lone upload.
     * - a kill that reverts the multicall: the upload is sent again without
     *   it. Moot alone (`MOOT_KILL_REFUSALS`) or no answer alone: the kill goes
     *   alone after. Refused alone: not sent again, its refusal is thrown
     *   after our upload and its retry. Taken alone, or its kill period over
     *   (our evidence period ended no later): the failure is the upload's.
     * - any other failure is handled as the upload's.
     * - a refusal for a newer chain inbound head loads the missing inbound run
     *   and disputes again; `refusedInboundHead` is that head, so a retry
     *   refused at the same head made no progress and is fatal.
     * - `lostEvidenceRace`: the upload's evidence period had already closed;
     *   a no-op, reported to the caller.
     */
    public async dispute(
        forkId: ForkId,
        options?: DisputeOptions
    ): Promise<{ lostEvidenceRace?: CustomEvmError }> {
        const attempt: DisputeAttempt = {
            refreshSlashes: false,
            retryWithoutStaleProof: false,
            uploadFailed: false,
            observedOnChainSlashes: [],
            killSent: false,
            latestStateTimestamp: 0,
            uploadRefusedInMulticall: false
        };
        let isSkipped = false;
        try {
            await this.mutex.lock({ taskName: "dispute" });
            isSkipped = !(await this.sendDispute(forkId, options, attempt));
        } catch (error) {
            await this.handleUploadFailure(
                error,
                forkId,
                options?.refusedInboundHead,
                attempt
            );
        } finally {
            this.mutex.unlock();
            // no upload carried the kill (we already disputed, the fork moved,
            // or the upload failed): the invalid dispute is still killed alone
            if (options?.kill && !attempt.killSent)
                await this.killDispute(options.kill);
        }
        let result: { lostEvidenceRace?: CustomEvmError } = {};
        if (!isSkipped) {
            // The failed upload has released both the signing marker and dispute
            // mutex. Recheck the timeout through its owner instead of resending it.
            this.scheduleTimeoutRecheck(forkId, attempt);
            // our marker dropped any posted block at ingest -> hand it back once
            if (attempt.uploadFailed)
                await this.handBackPostedBlock(forkId, attempt.postedTimeout);
            if (attempt.rethrow !== undefined) throw attempt.rethrow;
            // our own dispute is retried first; the kill's refusal surfaces after
            result = await this.retryDispute(forkId, attempt);
        }
        // the lone sends' failures, in the order they were sent
        if (attempt.killAloneFailure) throw attempt.killAloneFailure.error;
        if (attempt.proofsAloneFailure) throw attempt.proofsAloneFailure.error;
        return result;
    }

    /** Block-pipeline callers must release the state mutex before construction. */
    public requestDispute(forkId: ForkId): void {
        const attempt = this.dispute(forkId);
        DetachedPromises.observe(attempt, (error) => {
            // The detached branch reaches the owning context's existing error
            // funnel even when a diagnostic collector observes the original.
            throw error;
        });
    }

    /** Whether this node adds its own dispute to the window of `forkId`. */
    public shouldAddOwnEvidence(
        forkId: ForkId,
        dispute: DisputeStruct,
        latestStateProof?: Promise<BuiltStateProof | undefined>
    ): Promise<boolean> {
        return this.disputeBuilder.canAddEvidence(
            forkId,
            dispute,
            latestStateProof
        );
    }

    /** After a kill or a committed reduced result of `forkId`. */
    public clearCache(forkId: ForkId): void {
        this.disputeBuilder.clearCache(forkId);
    }

    /** The chain's dispute upload cap, read once. */
    public getMaxDisputeUploadBytes(): Promise<bigint> {
        return this.disputeBuilder.getMaxDisputeUploadBytes();
    }

    /**
     * The kill by `disputeFraudProof` sent alone: its calldata and its size,
     * which `maxTransactionBytes` bounds.
     */
    public encodeKill(disputeFraudProof: DisputeFraudProofStruct) {
        const killCalldata =
            this.stateChannelManagerContract.interface.encodeFunctionData(
                "applyDisputeFraudProofs",
                [[disputeFraudProof]]
            );
        return { killCalldata, killBytes: ethers.dataLength(killCalldata) };
    }

    /**
     * The upload of `dispute` sent alone: with its auditing data as calldata
     * when the dispute posts it, else the confirmation only. Its calldata and
     * its size.
     */
    public encodeUpload(
        dispute: DisputeStruct,
        disputeConfirmation: DisputeConfirmationStruct,
        auditingData: DisputeAuditingDataStruct
    ) {
        const uploadCalldata = dispute.postedAuditingData
            ? this.stateChannelManagerContract.interface.encodeFunctionData(
                  "uploadDisputeWithCalldata",
                  [disputeConfirmation, auditingData]
              )
            : this.stateChannelManagerContract.interface.encodeFunctionData(
                  "uploadDispute",
                  [disputeConfirmation]
              );
        return {
            uploadCalldata,
            uploadBytes: ethers.dataLength(uploadCalldata)
        };
    }

    public async killDispute(dispute: DisputeStruct): Promise<void> {
        const disputeMeta = LoggerUtils.getDisputeMetadata(dispute);
        const formattedHash = LoggerUtils.formatHash(disputeMeta.disputeHash);
        let txResponse;
        // a replaying kill's capped limit, kept by a retry of its revert
        let replayGasLimit: bigint | undefined;
        try {
            // a mutex is not needed since we observe and validate a dispute only once and create only 1 disputeFraudProof for it
            const disputeFraudProof = this.getStoredDisputeFraudProof(dispute);
            const { windowExists, isExpired, killPeriodEnd } =
                await this.stateChannelManagerContract.isKillPeriodExpired(
                    dispute.input.channelId,
                    dispute.input.forkId
                );
            if (!windowExists || isExpired) {
                this.logger.warn(
                    "killDispute no-op: dispute kill period is unavailable or expired",
                    { disputeMeta, windowExists, isExpired }
                );
                return;
            }
            this.logger.info(`killDispute: sending kill ${formattedHash}`, {
                disputeMeta,
                ...LoggerUtils.getDisputeDeadlineMetadata({
                    killPeriodEnd: Number(killPeriodEnd)
                })
            });
            const { killCalldata, killBytes } =
                this.encodeKill(disputeFraudProof);
            if (killBytes > this.maxTransactionBytes) {
                this.logger.warn(
                    "killDispute no-op: the kill exceeds the transaction calldata limit",
                    {
                        disputeMeta,
                        ...LoggerUtils.getTransactionSizeMetadata(
                            killBytes,
                            this.maxTransactionBytes
                        )
                    }
                );
                return;
            }
            const replays = replaysStateTransition(disputeFraudProof);
            const gasLimit = await this.fraudProofGasLimit(
                this.estimateGas(killCalldata),
                replays
            );
            if (replays) replayGasLimit = gasLimit;
            txResponse =
                await this.stateChannelManagerContract.applyDisputeFraudProofs(
                    [disputeFraudProof],
                    { gasLimit }
                );

            await txResponse.wait();
            this.logger.info(
                `✅ Dispute fraud-proof transaction accepted: ${formattedHash}`
            );
        } catch (error) {
            const success = await tryHandleEvmError(error, {
                tx: txResponse,
                gasLimit: replayGasLimit,
                logger: this.logger,
                forkId: dispute.input.forkId,
                signer: this.signer,
                handlers: {
                    // a late challenge is fatal: no recovery after the kill period
                    RaceConditionDisputeKillPeriodExpired: (customError) => {
                        this.logger.error(
                            `killDispute: kill period expired before the challenge of dispute ${formattedHash} landed`,
                            { disputeMeta }
                        );
                        throw customError;
                    },
                    RaceConditionOnChainSlashes: () => {
                        this.logger.info(
                            `killDispute no-op: on-chain slashes already cover dispute ${formattedHash}`,
                            { disputeMeta }
                        );
                    },
                    RaceConditionGenesisTimestampNotAvailable: () => {
                        this.logger.info(
                            `killDispute no-op: genesis timestamp not available for dispute ${formattedHash}`,
                            { disputeMeta }
                        );
                    },
                    RaceConditionUnexpectedBlockCalldataPosted: () => {
                        this.logger.info(
                            `killDispute no-op: unexpected block calldata posted for dispute ${formattedHash}`,
                            { disputeMeta }
                        );
                    },
                    RaceConditionBlockHeightTooOld: () => {
                        this.logger.info(
                            `killDispute no-op: a nested fraud proof the chain no longer judges for dispute ${formattedHash}`,
                            { disputeMeta }
                        );
                    }
                }
            });
            if (!success) {
                const custom = tryDecodeCustomError(error);
                this.logger.error(`❌ Error killing dispute ${formattedHash}`, {
                    disputeMeta,
                    custom,
                    error: errorMessage(error)
                });
                // an unhandled failure, a contract verdict included, is fatal
                throw error;
            }
        }
    }

    /**
     * This peer's dispute of `forkId` from its active view: the proof
     * through its latest block (a dispute replay never moves it).
     * undefined when the latest block is below the anchor (this view is
     * behind the chain) or the replay of a synced run is not finished.
     * `withoutFraudProofs` leaves the stored fraud proofs and their slashes out.
     * `chainSlashes` replaces the local diamond's slash set with the chain's.
     */
    public constructDispute(
        forkId: ForkId,
        options?: {
            latestStateProof?: Promise<BuiltStateProof | undefined>;
            withoutFraudProofs?: boolean;
            chainSlashes?: Address[];
        }
    ): Promise<ConstructDisputeResult | undefined> {
        return this.disputeBuilder.constructDispute(forkId, options);
    }

    public setChannelId(channelId: ChannelId) {
        this.channelId = channelId;
        this.disputeBuilder.channelId = channelId;
    }

    public setP2pEventHooks(p2pEventHooks: P2pEventHooks) {
        this.p2pEventHooks = p2pEventHooks;
    }

    /**
     * The upload step of `dispute`: closes admission, constructs the dispute
     * and sends it until a transaction is mined. False when nothing is sent:
     * we already disputed, the fork moved, or no dispute is constructed. A
     * refused upload throws.
     */
    private async sendDispute(
        forkId: ForkId,
        options: DisputeOptions | undefined,
        attempt: DisputeAttempt
    ): Promise<boolean> {
        if (!(await this.closeAdmission(forkId))) return false;

        const killProof = options?.kill
            ? this.getStoredDisputeFraudProof(options.kill)
            : undefined;
        const constructed = await this.constructDispute(forkId, {
            latestStateProof: options?.latestStateProof
        });
        if (!constructed) return this.skipUnconstructed(forkId);

        // Without fraud proofs no gas limit is passed: the chain signer
        // sends each upload with its estimate plus headroom (see
        // GAS_ESTIMATE_HEADROOM_PERCENT for the concurrent-dispute race
        // this protects against). A fraud-proof replay must also be
        // funded upfront (see fraudProofGasLimit).

        const planned = await this.planDelivery(
            forkId,
            constructed,
            options,
            killProof,
            attempt
        );
        if (!planned) return this.skipUnconstructed(forkId);
        this.startAttempt(planned.constructed, attempt);
        const { delivery } = planned;
        const receipt = await this.sendUntilMined(
            forkId,
            planned.constructed,
            killProof,
            delivery,
            attempt
        );
        if (delivery.isKillInMulticall) attempt.killSent = true;
        const refusal = delivery.bestEffort
            ? await this.lastCallRefusal(
                  receipt!,
                  attempt.estimatedUploadRefusal
              )
            : undefined;
        if (refusal) {
            attempt.uploadRefusedInMulticall = true;
            throw refusal;
        }
        return true;
    }

    /** No dispute was constructed for `forkId`: the dispute marker rolls back, nothing is sent. */
    private skipUnconstructed(forkId: ForkId): false {
        this.storage.disputes.storeDisputedFork(forkId, false);
        this.logger.info(
            "no dispute: this view is behind the chain's anchor, a synced run is not replayed to its end, or no valid dispute fits the upload cap",
            { forkId, channelId: this.channelId }
        );
        return false;
    }

    /** Records in `attempt` what the steps after the upload read of the dispute it sends, and logs its initiation. */
    private startAttempt(
        constructed: ConstructDisputeResult,
        attempt: DisputeAttempt
    ): void {
        const { dispute, auditingData, fraudProofsToApply } = constructed;
        attempt.observedOnChainSlashes = constructed.observedOnChainSlashes;
        attempt.submittedTimeout = dispute.input.timeout;
        attempt.latestStateTimestamp = Number(
            auditingData.latestStateSnapshot.timestamp
        );

        LoggerUtils.logDisputeInitiated(
            this.logger,
            dispute,
            fraudProofsToApply
        );
    }

    /**
     * Sets this peer's dispute marker on `forkId` once the admitted block
     * work drained. False when we already disputed it or it is no longer
     * the active fork.
     */
    private async closeAdmission(forkId: ForkId): Promise<boolean> {
        if (this.storage.disputes.didIDispute(forkId)) {
            this.logger.info(
                `Already initiated dispute for forkId ${forkId}, skipping dispute attempt.`
            );
            return false;
        }

        // Drain admitted block work before closing admission. Construction
        // and submission run outside the state mutex; the marker keeps
        // this peer from signing newer state until upload fails or settles.
        return await this.stateManager.withMutex(
            () => {
                if (!this.stateManager.isActiveFork(forkId)) return false;
                this.storage.disputes.storeDisputedFork(forkId, true);
                return true;
            },
            { taskName: "dispute signing barrier" }
        );
    }

    /**
     * The calls of the upload transaction and the dispute it uploads: the
     * fraud proofs and the upload, with the kill first when it fits the
     * calldata limit with them (`planKillDelivery`). A kill that does not fit
     * is sent alone here, before the upload; its failure is kept in
     * `attempt`. The fraud proofs follow the same rule against the upload:
     * when they do not fit with it, they are sent alone here (after a lone
     * kill) and mined before the upload, which lists their slashes while the
     * chain still holds them all. Too large alone, or failed alone, they stay
     * out and the dispute is built again without them and their slashes; a
     * failure is kept in `attempt`, except a proof the chain no longer judges
     * (`STALE_FRAUD_PROOF_REFUSALS`), which throws as the upload's refusal.
     * Undefined when that build constructs no dispute.
     */
    private async planDelivery(
        forkId: ForkId,
        constructed: ConstructDisputeResult,
        options: DisputeOptions | undefined,
        killProof: DisputeFraudProofStruct | undefined,
        attempt: DisputeAttempt
    ) {
        const {
            dispute,
            disputeConfirmation,
            auditingData,
            fraudProofsToApply
        } = constructed;
        const { uploadCalldata: uploadDisputeCalldata } = this.encodeUpload(
            dispute,
            disputeConfirmation,
            auditingData
        );
        const proofsCalldata =
            fraudProofsToApply.length > 0
                ? (
                      await this.stateChannelManagerContract.applyFraudProofs.populateTransaction(
                          fraudProofsToApply,
                          { channelId: this.channelId }
                      )
                  ).data
                : undefined;
        const calls: string[] = proofsCalldata ? [proofsCalldata] : [];
        const kill = killProof ? this.encodeKill(killProof) : undefined;
        const killDelivery =
            kill === undefined
                ? undefined
                : planKillDelivery(
                      kill.killBytes,
                      this.multicallBytes([
                          kill.killCalldata,
                          ...calls,
                          uploadDisputeCalldata
                      ]),
                      this.maxTransactionBytes
                  );
        const isKillInMulticall = killDelivery === KillDelivery.InMulticall;
        if (isKillInMulticall) calls.unshift(kill!.killCalldata);
        if (killDelivery === KillDelivery.Alone) {
            // the kill and our upload do not fit one transaction: the
            // kill goes alone first, then the upload without it
            attempt.killSent = true;
            try {
                await this.killDispute(options!.kill!);
            } catch (error) {
                // our upload never depends on the kill: it still goes,
                // and the kill's failure is rethrown after it
                this.logger.warn(
                    "dispute: the kill sent alone failed, our dispute is still uploaded",
                    {
                        forkId,
                        channelId: this.channelId,
                        error: errorMessage(error)
                    }
                );
                attempt.killAloneFailure = { error };
            }
        }
        // a kill too large to send alone stays out: `killDispute` in the
        // finally of `dispute` logs it and sends nothing

        // the fraud proofs fit with the upload whenever the kill does
        const proofsDelivery =
            proofsCalldata === undefined
                ? undefined
                : planKillDelivery(
                      ethers.dataLength(proofsCalldata),
                      this.multicallBytes([
                          proofsCalldata,
                          uploadDisputeCalldata
                      ]),
                      this.maxTransactionBytes
                  );
        if (
            proofsCalldata !== undefined &&
            proofsDelivery !== KillDelivery.InMulticall
        ) {
            // the upload goes alone: the kill is not in a multicall here
            const delivery: DisputeDelivery = {
                calls: [],
                isKillInMulticall: false,
                bestEffort: false
            };
            // the chain's slash set after the proofs landed alone
            let chainSlashes: Address[] | undefined;
            if (
                proofsDelivery === KillDelivery.Alone &&
                (await this.sendFraudProofsAlone(
                    forkId,
                    fraudProofsToApply,
                    proofsCalldata,
                    attempt
                ))
            ) {
                // a snapshot posted after them clears the chain's slashes,
                // and an upload that lists a slash the chain lacks kills
                // itself: the dispute as built goes only while the chain
                // holds every slash it lists
                chainSlashes = (
                    await this.eventSyncService.readPinnedChainMembership(
                        this.channelId
                    )
                ).slashed;
                if (
                    dispute.input.onChainSlashes.every((slash) =>
                        chainSlashes!.includes(getChecksumAddress(slash))
                    )
                )
                    return { delivery, constructed };
                this.logger.warn(
                    "dispute: the chain no longer holds every slash our dispute lists, it is built again from the chain's slashes without the fraud proofs",
                    {
                        forkId,
                        channelId: this.channelId,
                        ...LoggerUtils.getSlashSetMetadata(chainSlashes)
                    }
                );
            }
            if (proofsDelivery === KillDelivery.NotSent)
                this.logger.warn(
                    "dispute: the fraud proofs exceed the transaction calldata limit, our dispute is uploaded without them",
                    {
                        forkId,
                        channelId: this.channelId,
                        ...LoggerUtils.getTransactionSizeMetadata(
                            ethers.dataLength(proofsCalldata),
                            this.maxTransactionBytes
                        )
                    }
                );
            const withoutProofs = await this.constructDispute(forkId, {
                latestStateProof: options?.latestStateProof,
                withoutFraudProofs: true,
                chainSlashes
            });
            if (!withoutProofs) return undefined;
            return { delivery, constructed: withoutProofs };
        }
        const bestEffort = calls.length > 0;
        // the kill and fraud proofs land before the upload (which counts
        // the fraud proofs' slashes, not the kill's), and stay landed when
        // the upload is refused
        if (bestEffort) calls.push(uploadDisputeCalldata);
        return {
            delivery: { calls, isKillInMulticall, bestEffort },
            constructed
        };
    }

    /**
     * Sends `fraudProofs` alone ahead of the upload (their call
     * `proofsCalldata`) and waits until it is mined. True when it landed.
     * A refusal of a proof the chain no longer judges
     * (`STALE_FRAUD_PROOF_REFUSALS`) throws; any other failure is kept in
     * `attempt` and gives false.
     */
    private async sendFraudProofsAlone(
        forkId: ForkId,
        fraudProofs: FraudProofStruct[],
        proofsCalldata: string,
        attempt: DisputeAttempt
    ): Promise<boolean> {
        let txResponse: ethers.ContractTransactionResponse | undefined;
        // a replaying send's capped limit, kept by a retry of its revert
        let replayGasLimit: bigint | undefined;
        try {
            const replays = fraudProofs.some(replaysStateTransition);
            const gasLimit = await this.fraudProofGasLimit(
                this.estimateGas(proofsCalldata),
                replays
            );
            if (replays) replayGasLimit = gasLimit;
            txResponse =
                await this.stateChannelManagerContract.applyFraudProofs(
                    fraudProofs,
                    { channelId: this.channelId },
                    { gasLimit }
                );
            await txResponse.wait();
            return true;
        } catch (error) {
            // a mined send without revert data is checked and sent again, as
            // a kill's; a stale proof's refusal is thrown, also from that check
            let staleRefusal: CustomEvmError | undefined;
            const isResent = await tryHandleEvmError(error, {
                tx: txResponse,
                gasLimit: replayGasLimit,
                logger: this.logger,
                forkId,
                signer: this.signer,
                handlers: Object.fromEntries(
                    [...STALE_FRAUD_PROOF_REFUSALS].map((name) => [
                        name,
                        (refusal: CustomEvmError) => {
                            staleRefusal = refusal;
                        }
                    ])
                )
            });
            if (staleRefusal) throw staleRefusal;
            if (isResent) return true;
            // our upload still goes, without the proofs' slashes, and the
            // failure is rethrown after it
            this.logger.warn(
                "dispute: the fraud proofs sent alone failed, our dispute is uploaded without them",
                {
                    forkId,
                    channelId: this.channelId,
                    error: errorMessage(error)
                }
            );
            attempt.proofsAloneFailure = { error };
            return false;
        }
    }

    /**
     * Sends the upload as `delivery` plans it until a transaction is mined,
     * and returns its receipt. A multicall with the kill that a moot kill
     * reverts (`MOOT_KILL_REFUSALS`), or that a kill the chain also refuses
     * alone (or whose check alone gives no answer) reverts, is sent again
     * without the kill (`delivery` changes); its initiation is reported once.
     */
    private async sendUntilMined(
        forkId: ForkId,
        constructed: ConstructDisputeResult,
        killProof: DisputeFraudProofStruct | undefined,
        delivery: DisputeDelivery,
        attempt: DisputeAttempt
    ): Promise<ethers.TransactionReceipt | null> {
        const { dispute } = constructed;
        // a resend without the kill is the same dispute: its initiation is reported once
        let isInitiationReported = false;
        for (;;) {
            try {
                attempt.txResponse = await this.sendUpload(
                    constructed,
                    killProof,
                    delivery,
                    attempt
                );

                if (!isInitiationReported)
                    this.p2pEventHooks.onInitiatingDispute?.(
                        hash(Codec.encode(dispute, Type.Dispute)),
                        dispute
                    );
                isInitiationReported = true;
                return await attempt.txResponse.wait();
            } catch (error) {
                // only an earlier call reverts the best-effort multicall:
                // our upload does not depend on a kill whose evidence no
                // longer holds (`MOOT_KILL_REFUSALS`), so it is sent again
                // without it, and the kill goes alone in the finally of
                // `dispute`; nor on a kill the chain refuses alone too. A
                // duplicate kill never reverts, so it never causes a
                // resend. Any other failure (a late kill, a cap below the
                // replay, a refused upload) is the upload's
                const refusal = (
                    await this.multicallRefusal(error, delivery, attempt)
                )?.name;
                if (!delivery.isKillInMulticall || !refusal) throw error;
                if (!MOOT_KILL_REFUSALS.has(refusal)) {
                    // a late kill: our evidence period ended no later than
                    // the kill period, so our upload alone is refused too
                    if (refusal === "RaceConditionDisputeKillPeriodExpired")
                        throw error;
                    // the kill caused the revert only when the chain also
                    // refuses it alone, and not as moot; then it is not sent
                    // again, and its refusal is thrown after our upload and
                    // its retry
                    const killAlone = await this.killAloneAnswer(killProof!);
                    if (killAlone === "taken") throw error;
                    // a kill now moot, or one the check could not judge,
                    // goes alone after our upload, as a moot kill does
                    if (
                        killAlone !== "unknown" &&
                        !MOOT_KILL_REFUSALS.has(killAlone.name)
                    ) {
                        this.logger.warn(
                            "dispute: the chain refuses the kill alone, it is not sent again",
                            {
                                forkId,
                                channelId: this.channelId,
                                error: errorMessage(killAlone)
                            }
                        );
                        attempt.killSent = true;
                        attempt.killAloneFailure = { error: killAlone };
                    }
                }
                this.logger.warn(
                    "dispute: the multicall with the kill failed, our dispute is sent again without the kill",
                    {
                        forkId,
                        channelId: this.channelId,
                        error: errorMessage(error)
                    }
                );
                delivery.isKillInMulticall = false;
                delivery.calls.shift();
                delivery.bestEffort = delivery.calls.length > 1;
                if (!delivery.bestEffort) delivery.calls.length = 0;
                attempt.replayGasLimit = undefined;
                attempt.estimatedUploadRefusal = undefined;
                attempt.txResponse = undefined;
            }
        }
    }

    /**
     * The chain's answer when `killProof` is estimated alone: "taken", its
     * refusal, or "unknown" when the estimate failed without naming one (a
     * transport failure).
     */
    private async killAloneAnswer(
        killProof: DisputeFraudProofStruct
    ): Promise<CustomEvmError | "taken" | "unknown"> {
        try {
            await this.estimateGas(this.encodeKill(killProof).killCalldata);
            return "taken";
        } catch (error) {
            const refusal = tryDecodeCustomError(error);
            if (refusal) return refusal;
            this.logger.warn(
                "dispute: the check of the kill alone failed without a refusal",
                { channelId: this.channelId, error: errorMessage(error) }
            );
            return "unknown";
        }
    }

    /**
     * The custom error a failed send of `delivery` was refused with. A
     * mined multicall with the kill that failed has no revert data in its
     * error: it is re-executed (not sent again) to name the refusal.
     */
    private async multicallRefusal(
        error: unknown,
        delivery: DisputeDelivery,
        attempt: DisputeAttempt
    ): Promise<CustomEvmError | null> {
        const custom = tryDecodeCustomError(error);
        if (
            custom ||
            !delivery.isKillInMulticall ||
            !attempt.txResponse ||
            !isProvenSubmissionFailure(error, null)
        )
            return custom;
        const reExecuted = await reExecuteTransaction(
            attempt.txResponse,
            attempt.replayGasLimit
        );
        return reExecuted ? tryDecodeCustomError(reExecuted.callError) : null;
    }

    /**
     * Sends the upload once: the best-effort multicall of `delivery`, else
     * the upload alone, with its auditing data when the dispute posts it.
     */
    private async sendUpload(
        constructed: ConstructDisputeResult,
        killProof: DisputeFraudProofStruct | undefined,
        delivery: DisputeDelivery,
        attempt: DisputeAttempt
    ): Promise<ethers.ContractTransactionResponse> {
        const {
            dispute,
            disputeConfirmation,
            auditingData,
            fraudProofsToApply
        } = constructed;
        if (delivery.bestEffort) {
            const estimate = this.estimateBestEffortMulticall(delivery.calls);
            const replays =
                (delivery.isKillInMulticall &&
                    replaysStateTransition(killProof!)) ||
                fraudProofsToApply.some(replaysStateTransition);
            const gasLimit = await this.fraudProofGasLimit(
                estimate.then(({ gas }) => gas),
                replays
            );
            if (replays) attempt.replayGasLimit = gasLimit;
            attempt.estimatedUploadRefusal = (await estimate).refusal;
            return await this.stateChannelManagerContract.multicallBestEffortLast(
                delivery.calls,
                { gasLimit }
            );
        }
        if (dispute.postedAuditingData) {
            // TODO - revisit postedAuditingData under early finalization
            return await this.stateChannelManagerContract.uploadDisputeWithCalldata(
                disputeConfirmation,
                auditingData
            );
        }
        return await this.stateChannelManagerContract.uploadDispute(
            disputeConfirmation
        );
    }

    /**
     * The failure step of `dispute`: a failed or refused upload. Each known
     * chain refusal sets what `dispute` does next in `attempt`; an unhandled
     * failure is rethrown. The dispute marker rolls back.
     */
    private async handleUploadFailure(
        error: unknown,
        forkId: ForkId,
        refusedInboundHead: Hash | undefined,
        attempt: DisputeAttempt
    ): Promise<void> {
        attempt.uploadFailed = true;
        const success = await tryHandleEvmError(error, {
            // a mined multicall is never resent: its kill already landed
            tx: attempt.uploadRefusedInMulticall
                ? undefined
                : attempt.txResponse,
            gasLimit: attempt.replayGasLimit,
            logger: this.logger,
            forkId,
            signer: this.signer,
            handlers: {
                RaceConditionDisputeWindowNotOpen: () => {
                    attempt.refreshSlashes = true;
                },
                ErrorCantParticipateInDispute: () => {
                    this.logger.warn(
                        "dispute: signer cannot participate in dispute",
                        { forkId, channelId: this.channelId }
                    );
                },
                RaceConditionDisputeTimeoutNotMinTimestamp: (error) => {
                    const [minimum, current] = error.errorDescription.args;
                    attempt.timeoutRetry = {
                        delayMs: Math.max(
                            TIMEOUT_RECHECK_DELAY_MS,
                            (Number(minimum) - Number(current)) * 1000
                        ),
                        reason: EARLY_TIMEOUT_RECHECK_REASON
                    };
                },
                // the predecessor's posting state moved the deadline ->
                // drop the refused claim so later disputes on the fork do
                // not carry it; the recheck rebuilds it from current evidence
                RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch:
                    () => {
                        if (attempt.submittedTimeout)
                            this.storage.timeout.deleteTimeout(
                                forkId,
                                attempt.submittedTimeout
                            );
                        attempt.timeoutRetry = {
                            delayMs: TIMEOUT_RECHECK_DELAY_MS,
                            reason: MISMATCH_TIMEOUT_RECHECK_REASON
                        };
                    },
                // the writer posted first -> drop the refused timeout so
                // later disputes on the fork do not carry it
                RaceConditionDisputeTimeoutCalldataPosted: () => {
                    attempt.postedTimeout = attempt.submittedTimeout;
                    if (attempt.postedTimeout)
                        this.storage.timeout.deleteTimeout(
                            forkId,
                            attempt.postedTimeout
                        );
                },
                RaceConditionDisputeTimeoutWindowCreatedTooEarly: () => {
                    this.logger.info(
                        "dispute no-op: existing window predates timeout deadline",
                        { forkId, channelId: this.channelId }
                    );
                },
                // the snapshot passed a stored forged-inbound proof's height, or moved its fork past
                // the genesis a WrongGenesis proof needs -> rebuild: construction reads the chain and leaves it out
                RaceConditionBlockHeightTooOld: () => {
                    this.logger.info(
                        "dispute retry: a fraud proof the chain no longer judges",
                        { forkId, channelId: this.channelId }
                    );
                    attempt.retryWithoutStaleProof = true;
                },
                // the chain snapshot moved after a conflicting-final-histories
                // proof was built on it -> rebuild: construction builds the
                // proof again on the current snapshot, or leaves it out when
                // the chain no longer accepts it there
                RaceConditionAnchorSnapshotMoved: () => {
                    this.logger.info(
                        "dispute retry: a conflicting-final-histories proof built on another chain snapshot",
                        { forkId, channelId: this.channelId }
                    );
                    attempt.retryWithoutStaleProof = true;
                },
                // the chain inbound head moved past our anchor (a join landed
                // after construction, or our inbound store lags): the marker
                // rolls back below and we retry from the chain's head
                RaceConditionDisputeInboundNotLatest: (customError) => {
                    const [chainHead, anchor] =
                        customError.errorDescription.args;
                    if (
                        chainHead === anchor ||
                        chainHead === refusedInboundHead
                    )
                        attempt.rethrow = customError;
                    else attempt.inboundRetry = { chainHead, anchor };
                },
                // a late kill in the multicall is fatal, as in killDispute
                RaceConditionDisputeKillPeriodExpired: (customError) => {
                    this.logger.error(
                        "dispute: kill period expired before the kill and dispute landed",
                        { forkId, channelId: this.channelId }
                    );
                    attempt.rethrow = customError;
                },
                // Another participant's evidence closed the evidence
                // period first. The marker below rolls back and the
                // refusal is returned to the caller.
                // TODO(OQ-SPEC-EVIDENCE-RACE-1-TKNWBJ): revisit how a lost evidence race is interpreted
                RaceConditionDisputeEvidencePeriodExpired: (customError) => {
                    this.logger.info(
                        "dispute no-op: the evidence period closed before our evidence landed",
                        { forkId, channelId: this.channelId }
                    );
                    attempt.lostEvidenceRace = customError;
                }
            }
        });
        if (!success) {
            this.logger.error("Error uploading dispute", {
                forkId,
                channelId: this.channelId,
                signerAddress: this.signerAddress,
                error: errorMessage(error),
                customErrorHandles: success
            });
            // an unhandled failure, a contract verdict included, is fatal
            attempt.rethrow ??= error;
        }

        this.storage.disputes.storeDisputedFork(forkId, false);
    }

    /** A timeout the chain refused for its timing is checked again after the delay it asked for. */
    private scheduleTimeoutRecheck(
        forkId: ForkId,
        { timeoutRetry, submittedTimeout }: DisputeAttempt
    ): void {
        if (
            timeoutRetry &&
            submittedTimeout &&
            submittedTimeout.participant !== ethers.ZeroAddress
        ) {
            this.stateManager.participantTimeoutService.scheduleCheck(
                forkId,
                Number(submittedTimeout.blockHeight),
                submittedTimeout.participant,
                timeoutRetry.delayMs,
                timeoutRetry.reason
            );
        }
    }

    /**
     * Ingests again the posted block the dispute marker dropped: the one the
     * refused timeout named when it was posted, else the next block's.
     */
    private async handBackPostedBlock(
        forkId: ForkId,
        postedTimeout: TimeoutStruct | undefined
    ): Promise<void> {
        const posted = postedTimeout
            ? this.storage.blockCalldata.getBlockCalldata(
                  forkId,
                  Number(postedTimeout.blockHeight),
                  postedTimeout.participant
              )
            : await this.stateManager.withMutex(
                  async () =>
                      this.storage.blockCalldata.getBlockCalldata(
                          forkId,
                          this.stateManager.stateProofModule.nextHeight(forkId),
                          await this.stateManager.diamondStateMachine.getNextToWrite()
                      ),
                  { taskName: "dispute posted block hand-back" }
              );
        if (posted)
            await this.stateManager.blockQueueManager.ingestPostedBlock(posted);
    }

    /**
     * Disputes `forkId` again when the refusal asked for it and the fork is
     * still active: after the on-chain slashes changed, from the chain's
     * inbound head, or without a fraud proof the chain no longer judges.
     */
    private async retryDispute(
        forkId: ForkId,
        attempt: DisputeAttempt
    ): Promise<{ lostEvidenceRace?: CustomEvmError }> {
        if (attempt.refreshSlashes && this.stateManager.forkId === forkId) {
            const changed = await this.eventSyncService.recoverOnChainSlashes(
                this.channelId,
                attempt.observedOnChainSlashes
            );
            if (changed) return this.dispute(forkId);
        }
        const { inboundRetry } = attempt;
        if (inboundRetry && this.stateManager.forkId === forkId) {
            const run = await this.eventSyncService.loadSynchronizedInboundRun(
                inboundRetry.chainHead,
                inboundRetry.anchor,
                attempt.latestStateTimestamp,
                this.channelId
            );
            if (!run)
                throw new Error(
                    "dispute - the inbound run up to the chain's head is unavailable"
                );
            return this.dispute(forkId, {
                refusedInboundHead: inboundRetry.chainHead
            });
        }
        if (
            attempt.retryWithoutStaleProof &&
            this.stateManager.forkId === forkId
        )
            return this.dispute(forkId);
        return { lostEvidenceRace: attempt.lostEvidenceRace };
    }

    /**
     * Gas limit for a fraud-proof transaction from its estimate without
     * headroom. A transaction whose proofs replay no transition gets the
     * chain signer's headroom, as any other send. A replaying one gets the
     * manager's replay requirement instead: the state machine refuses a
     * replay unless its full budget is available when the replay starts, but
     * an estimator that reports the gas a run spends (the peer3 hardhat fork)
     * counts only what the transition used, never the unused budget that
     * must be free, and the work before the replay (proof checks, setting the
     * machine's state) can exceed any fixed margin. Adding the requirement
     * covers both, and covers the concurrent-dispute race the headroom is
     * for. A searching estimator (Frontier, geth) already includes the
     * requirement, so there the limit asks for more than needed. The limit is
     * capped at MAX_TRANSACTION_GAS and at the block gas limit: a larger one
     * is never included.
     */
    private async fraudProofGasLimit(
        estimate: Promise<bigint>,
        replays: boolean
    ): Promise<bigint> {
        if (!replays) return withGasHeadroom(await estimate);
        const [estimated, required, latestBlock] = await Promise.all([
            estimate,
            this.readStateTransitionReplayGas(),
            // a failed read leaves the limit capped only by MAX_TRANSACTION_GAS
            this.stateChannelManagerContract.runner?.provider
                ?.getBlock("latest")
                .catch(() => null)
        ]);
        let limit = estimated + required;
        const transactionCap = BigInt(config.MAX_TRANSACTION_GAS);
        if (transactionCap < limit) limit = transactionCap;
        const blockGasLimit = latestBlock?.gasLimit;
        if (blockGasLimit !== undefined && blockGasLimit < limit)
            limit = blockGasLimit;
        return limit;
    }

    /**
     * The chain's estimate for this peer calling the manager with `data`,
     * without the chain signer's headroom.
     */
    private async estimateGas(data: string): Promise<bigint> {
        const contract = this.stateChannelManagerContract;
        return contract.runner!.provider!.estimateGas({
            to: await contract.getAddress(),
            from: this.signerAddress,
            data
        });
    }

    /** The calldata bytes of `calls` sent as one best-effort multicall. */
    private multicallBytes(calls: string[]): number {
        return ethers.dataLength(
            this.stateChannelManagerContract.interface.encodeFunctionData(
                "multicallBestEffortLast",
                [calls]
            )
        );
    }

    /**
     * Estimate for a best-effort multicall. A searching estimator funds a call
     * only up to the least gas at which it succeeds, and the best-effort call
     * succeeds even when its last call runs out of gas. The all-or-nothing
     * estimate funds the last call too; only a last call that already fails
     * is estimated best effort, so the earlier calls still land. That
     * estimate can leave the last call too little gas to revert with its
     * reason, so `refusal` keeps the custom error the all-or-nothing estimate
     * reverted with. Both estimates start together, so a refused upload
     * costs one round trip, not two.
     */
    private async estimateBestEffortMulticall(
        calls: string[]
    ): Promise<{ gas: bigint; refusal?: CustomEvmError }> {
        const { interface: manager } = this.stateChannelManagerContract;
        const allOrNothing = this.estimateGas(
            manager.encodeFunctionData("multicall", [calls])
        );
        const bestEffort = this.estimateGas(
            manager.encodeFunctionData("multicallBestEffortLast", [calls])
        );
        // goes unused when the all-or-nothing estimate succeeds
        bestEffort.catch(() => undefined);
        try {
            return { gas: await allOrNothing };
        } catch (error) {
            return {
                gas: await bestEffort,
                refusal: tryDecodeCustomError(error) ?? undefined
            };
        }
    }

    /**
     * The refusal of a mined best-effort multicall's last call, decoded as its
     * revert would be, or undefined when the last call landed. A refusal
     * that names no reason (no revert data, or the proxy's revert for a facet
     * that reverted without data, see isReasonlessRevert) is
     * `estimatedRefusal` when its estimate decoded one: the last call ran out
     * of the gas the best-effort estimate left it. Otherwise it is fatal.
     */
    private async lastCallRefusal(
        receipt: ethers.TransactionReceipt,
        estimatedRefusal: CustomEvmError | undefined
    ): Promise<Error | undefined> {
        const revertData = await multicallLastCallRevertData(
            this.stateChannelManagerContract,
            receipt.logs
        );
        if (revertData === undefined) return undefined;
        if (isReasonlessRevert(revertData))
            return (
                estimatedRefusal ??
                new Error(`dispute upload reverted: ${revertData}`)
            );
        return (
            tryDecodeCustomError({ data: revertData }) ??
            new Error(`dispute upload reverted: ${revertData}`)
        );
    }

    private getStoredDisputeFraudProof(dispute: DisputeStruct) {
        const disputeFraudProof =
            this.storage.disputeFraudProofs.getDisputeFraudProofForDispute(
                dispute
            );
        if (!disputeFraudProof)
            throw new Error("No dispute fraud proof found for dispute");
        return disputeFraudProof;
    }
}

export default DisputeManager;
