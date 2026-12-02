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
    hash,
    Codec,
    CustomEvmError,
    Type,
    Mutex,
    isReasonlessRevert,
    Logger,
    multicallLastCallRevertData,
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
            this.logger
        );
        return this.self;
    }

    /**
     * Uploads this peer's dispute of `forkId`. With `kill`, the dispute fraud
     * proof against that invalid dispute runs first in the same multicall.
     * Our dispute lists none of the kill's slashes (the chain admits a subset
     * of its slashes), so it does not depend on the kill landing: when the
     * kill and the upload together exceed the transaction calldata limit, the
     * kill goes alone first and the upload follows, and a kill too large to
     * send alone is not sent (`killDispute`). In a multicall the upload is best
     * effort: the kill and fraud proofs land even when the upload is refused,
     * and that refusal is handled as a refused lone upload. A kill that
     * reverts reverts the whole multicall: the upload is then sent again
     * without it, and the kill goes alone after it. A refusal because
     * the chain's inbound head is newer than our anchor loads the missing
     * inbound run and disputes again; `refusedInboundHead` is that head, so a
     * retry refused at the same head made no progress and is fatal. Without
     * an error, `lostEvidenceRace` is the refusal of an upload whose evidence
     * period had already closed: a no-op, reported to the caller.
     */
    public async dispute(
        forkId: ForkId,
        options?: {
            kill?: DisputeStruct;
            refusedInboundHead?: Hash;
            latestStateProof?: Promise<BuiltStateProof | undefined>;
        }
    ): Promise<{ lostEvidenceRace?: CustomEvmError }> {
        let txResponse;
        // a replaying multicall's capped limit, kept by a retry of its revert
        let replayGasLimit: bigint | undefined;
        let rethrow: unknown;
        let refreshSlashes = false;
        let retryWithoutStaleProof = false;
        let submittedTimeout: TimeoutStruct | undefined;
        let timeoutRetry: { delayMs: number; reason: string } | undefined;
        let postedTimeout: TimeoutStruct | undefined;
        let uploadFailed = false;
        let observedOnChainSlashes: Address[] = [];
        // the kill went out: in our mined multicall, or alone ahead of the
        // upload (no second kill after it)
        let killSent = false;
        let latestStateTimestamp = 0;
        let inboundRetry: { chainHead: Hash; anchor: Hash } | undefined;
        // the mined multicall reported the upload's refusal
        let uploadRefusedInMulticall = false;
        // the refusal the multicall's all-or-nothing estimate reverted with
        let estimatedUploadRefusal: CustomEvmError | undefined;
        let lostEvidenceRace: CustomEvmError | undefined;
        // the kill sent alone threw: rethrown once our upload was handled
        let killAloneFailure: { error: unknown } | undefined;
        try {
            await this.mutex.lock({ taskName: "dispute" });
            if (this.storage.disputes.didIDispute(forkId)) {
                this.logger.info(
                    `Already initiated dispute for forkId ${forkId}, skipping dispute attempt.`
                );
                return {};
            }

            // Drain admitted block work before closing admission. Construction
            // and submission run outside the state mutex; the marker keeps
            // this peer from signing newer state until upload fails or settles.
            const admitted = await this.stateManager.withMutex(
                () => {
                    if (!this.stateManager.isActiveFork(forkId)) return false;
                    this.storage.disputes.storeDisputedFork(forkId, true);
                    return true;
                },
                { taskName: "dispute signing barrier" }
            );
            if (!admitted) return {};

            const killProof = options?.kill
                ? this.getStoredDisputeFraudProof(options.kill)
                : undefined;
            const constructed = await this.constructDispute(forkId, {
                latestStateProof: options?.latestStateProof
            });
            if (!constructed) {
                this.storage.disputes.storeDisputedFork(forkId, false);
                this.logger.info(
                    "no dispute: this view is behind the chain's anchor, a synced run is not replayed to its end, or no valid dispute fits the upload cap",
                    { forkId, channelId: this.channelId }
                );
                return {};
            }
            const {
                dispute,
                disputeConfirmation,
                auditingData,
                fraudProofsToApply
            } = constructed;
            observedOnChainSlashes = constructed.observedOnChainSlashes;
            submittedTimeout = dispute.input.timeout;
            latestStateTimestamp = Number(
                auditingData.latestStateSnapshot.timestamp
            );

            const shouldPostAuditingData = dispute.postedAuditingData;

            LoggerUtils.logDisputeInitiated(
                this.logger,
                dispute,
                fraudProofsToApply
            );

            // Without fraud proofs no gas limit is passed: the chain signer
            // sends each upload with its estimate plus headroom (see
            // GAS_ESTIMATE_HEADROOM_PERCENT for the concurrent-dispute race
            // this protects against). A fraud-proof replay must also be
            // funded upfront (see fraudProofGasLimit).

            const { uploadCalldata: uploadDisputeCalldata } = this.encodeUpload(
                dispute,
                disputeConfirmation,
                auditingData
            );
            const calls: string[] = [];
            if (fraudProofsToApply.length > 0)
                calls.push(
                    (
                        await this.stateChannelManagerContract.applyFraudProofs.populateTransaction(
                            fraudProofsToApply,
                            { channelId: this.channelId }
                        )
                    ).data
                );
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
            let isKillInMulticall = killDelivery === KillDelivery.InMulticall;
            if (isKillInMulticall) calls.unshift(kill!.killCalldata);
            if (killDelivery === KillDelivery.Alone) {
                // the kill and our upload do not fit one transaction: the
                // kill goes alone first, then the upload without it
                killSent = true;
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
                    killAloneFailure = { error };
                }
            }
            // a kill too large to send alone stays out: `killDispute` in the
            // finally below logs it and sends nothing
            let bestEffort = calls.length > 0;
            // the kill and fraud proofs land before the upload (which counts
            // the fraud proofs' slashes, not the kill's), and stay landed when
            // the upload is refused
            if (bestEffort) calls.push(uploadDisputeCalldata);
            let receipt: ethers.TransactionReceipt | null;
            // a resend without the kill is the same dispute: its initiation is reported once
            let isInitiationReported = false;
            for (;;) {
                try {
                    if (bestEffort) {
                        const estimate =
                            this.estimateBestEffortMulticall(calls);
                        const replays =
                            (isKillInMulticall &&
                                replaysStateTransition(killProof!)) ||
                            fraudProofsToApply.some(replaysStateTransition);
                        const gasLimit = await this.fraudProofGasLimit(
                            estimate.then(({ gas }) => gas),
                            replays
                        );
                        if (replays) replayGasLimit = gasLimit;
                        estimatedUploadRefusal = (await estimate).refusal;
                        txResponse =
                            await this.stateChannelManagerContract.multicallBestEffortLast(
                                calls,
                                { gasLimit }
                            );
                    } else if (shouldPostAuditingData) {
                        // TODO - revisit postedAuditingData under early finalization
                        txResponse =
                            await this.stateChannelManagerContract.uploadDisputeWithCalldata(
                                disputeConfirmation,
                                auditingData
                            );
                    } else {
                        txResponse =
                            await this.stateChannelManagerContract.uploadDispute(
                                disputeConfirmation
                            );
                    }

                    if (!isInitiationReported)
                        this.p2pEventHooks.onInitiatingDispute?.(
                            hash(Codec.encode(dispute, Type.Dispute)),
                            dispute
                        );
                    isInitiationReported = true;
                    receipt = await txResponse.wait();
                    break;
                } catch (error) {
                    // only an earlier call reverts the best-effort multicall:
                    // our upload does not depend on the kill, so it is sent
                    // again without it, and the kill goes alone in the
                    // finally below. A failure the kill did not cause fails
                    // the resend too and is handled there.
                    if (!isKillInMulticall) throw error;
                    this.logger.warn(
                        "dispute: the multicall with the kill failed, our dispute is sent again without the kill",
                        {
                            forkId,
                            channelId: this.channelId,
                            error: errorMessage(error)
                        }
                    );
                    isKillInMulticall = false;
                    calls.shift();
                    bestEffort = calls.length > 1;
                    if (!bestEffort) calls.length = 0;
                    replayGasLimit = undefined;
                    estimatedUploadRefusal = undefined;
                    txResponse = undefined;
                }
            }
            if (isKillInMulticall) killSent = true;
            const refusal = bestEffort
                ? await this.lastCallRefusal(receipt!, estimatedUploadRefusal)
                : undefined;
            if (refusal) {
                uploadRefusedInMulticall = true;
                throw refusal;
            }
        } catch (error) {
            uploadFailed = true;
            const success = await tryHandleEvmError(error, {
                // a mined multicall is never resent: its kill already landed
                tx: uploadRefusedInMulticall ? undefined : txResponse,
                gasLimit: replayGasLimit,
                logger: this.logger,
                forkId,
                signer: this.signer,
                handlers: {
                    RaceConditionDisputeWindowNotOpen: () => {
                        refreshSlashes = true;
                    },
                    ErrorCantParticipateInDispute: () => {
                        this.logger.warn(
                            "dispute: signer cannot participate in dispute",
                            { forkId, channelId: this.channelId }
                        );
                    },
                    RaceConditionDisputeTimeoutNotMinTimestamp: (error) => {
                        const [minimum, current] = error.errorDescription.args;
                        timeoutRetry = {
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
                            if (submittedTimeout)
                                this.storage.timeout.deleteTimeout(
                                    forkId,
                                    submittedTimeout
                                );
                            timeoutRetry = {
                                delayMs: TIMEOUT_RECHECK_DELAY_MS,
                                reason: MISMATCH_TIMEOUT_RECHECK_REASON
                            };
                        },
                    // the writer posted first -> drop the refused timeout so
                    // later disputes on the fork do not carry it
                    RaceConditionDisputeTimeoutCalldataPosted: () => {
                        postedTimeout = submittedTimeout;
                        if (postedTimeout)
                            this.storage.timeout.deleteTimeout(
                                forkId,
                                postedTimeout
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
                        retryWithoutStaleProof = true;
                    },
                    // the chain inbound head moved past our anchor (a join landed
                    // after construction, or our inbound store lags): the marker
                    // rolls back below and we retry from the chain's head
                    RaceConditionDisputeInboundNotLatest: (customError) => {
                        const [chainHead, anchor] =
                            customError.errorDescription.args;
                        if (
                            chainHead === anchor ||
                            chainHead === options?.refusedInboundHead
                        )
                            rethrow = customError;
                        else inboundRetry = { chainHead, anchor };
                    },
                    // a late kill in the multicall is fatal, as in killDispute
                    RaceConditionDisputeKillPeriodExpired: (customError) => {
                        this.logger.error(
                            "dispute: kill period expired before the kill and dispute landed",
                            { forkId, channelId: this.channelId }
                        );
                        rethrow = customError;
                    },
                    // Another participant's evidence closed the evidence
                    // period first. The marker below rolls back and the
                    // refusal is returned to the caller.
                    // TODO(OQ-SPEC-EVIDENCE-RACE-1-TKNWBJ): revisit how a lost evidence race is interpreted
                    RaceConditionDisputeEvidencePeriodExpired: (
                        customError
                    ) => {
                        this.logger.info(
                            "dispute no-op: the evidence period closed before our evidence landed",
                            { forkId, channelId: this.channelId }
                        );
                        lostEvidenceRace = customError;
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
                rethrow ??= error;
            }

            this.storage.disputes.storeDisputedFork(forkId, false);
        } finally {
            this.mutex.unlock();
            // no upload carried the kill (we already disputed, the fork moved,
            // or the upload failed): the invalid dispute is still killed alone
            if (options?.kill && !killSent)
                await this.killDispute(options.kill);
        }
        // The failed upload has released both the signing marker and dispute
        // mutex. Recheck the timeout through its owner instead of resending it.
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
        // our marker dropped any posted block at ingest -> hand it back once
        if (uploadFailed) {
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
                              this.stateManager.stateProofModule.nextHeight(
                                  forkId
                              ),
                              await this.stateManager.diamondStateMachine.getNextToWrite()
                          ),
                      { taskName: "dispute posted block hand-back" }
                  );
            if (posted)
                await this.stateManager.blockQueueManager.ingestPostedBlock(
                    posted
                );
        }
        if (rethrow !== undefined) throw rethrow;
        if (killAloneFailure) throw killAloneFailure.error;
        if (refreshSlashes && this.stateManager.forkId === forkId) {
            const changed = await this.eventSyncService.recoverOnChainSlashes(
                this.channelId,
                observedOnChainSlashes
            );
            if (changed) return this.dispute(forkId);
        }
        if (inboundRetry && this.stateManager.forkId === forkId) {
            const run = await this.eventSyncService.loadSynchronizedInboundRun(
                inboundRetry.chainHead,
                inboundRetry.anchor,
                latestStateTimestamp,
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
        if (retryWithoutStaleProof && this.stateManager.forkId === forkId)
            return this.dispute(forkId);
        return { lostEvidenceRace };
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
     */
    public constructDispute(
        forkId: ForkId,
        options?: {
            latestStateProof?: Promise<BuiltStateProof | undefined>;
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
