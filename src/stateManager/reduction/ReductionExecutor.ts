import type ReductionComputationService from "./ReductionComputationService";
import type { ReductionComputation } from "./ReductionComputationService";
import type StateManager from "../StateManager";
import Clock from "@/Clock";
import { StateSnapshot } from "@/models";
import type { KillPeriod } from "@/types/disputes";
import { isCommittedParticipantStatus } from "@/types/flags";
import type { ForkId, Timestamp } from "@/types/types";
import { DetachedPromises, Logger, Mutex } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import {
    type ContractErrorName,
    type CustomEvmError,
    type EvmErrorHandlers,
    isRefusedSubmission,
    tryDecodeCustomError,
    tryHandleEvmError
} from "@/utils/evmErrorHandler";
import { LoggerUtils } from "@/utils/LoggerUtils";

import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { TransactionResponse } from "ethers";

type LocalReductionCandidate = ReductionComputation & {
    disputes: DisputeStruct[];
    reducedGenesisSnapshot: StateSnapshot;
};

type ReductionCacheKey = string;
type ReductionSubmissionStatus = "submit" | "already-reduced" | "superseded";
// Which call site is reporting the failure. "simulation" has installed nothing
// yet; "detached" already installed the candidate before submitting.
type ReductionSubmissionPath = "simulation" | "detached";

const REDUCTION_RACE_ERRORS = [
    "RaceConditionDisputeAlreadyReduced",
    "RaceConditionBlockHeightTooOld",
    "RaceConditionReductionExpectationDoesntMatch"
] as const;
type ReductionRaceErrorName = (typeof REDUCTION_RACE_ERRORS)[number];

function isReductionRaceErrorName(
    errorName: ContractErrorName | undefined
): errorName is ReductionRaceErrorName {
    return REDUCTION_RACE_ERRORS.some((candidate) => candidate === errorName);
}

/**
 * Reverts of a fork adoption post (`updateStateSnapshotFork`) that leave
 * nothing to adopt: a later reduction is already final (the next post adopts
 * it), the target fork is disputed, or another post of a fork with no
 * participant already closed the channel. Another post that adopted the fork
 * first and left the channel open is no revert: the call returns on the
 * adopted fork.
 */
const SETTLED_ADOPTION_ERRORS = [
    "RaceConditionSnapshotUpdateNotLatestFork",
    "RaceConditionSnapshotUpdateDisputedFork",
    "RaceConditionGenesisTimestampNotAvailable"
] as const;

function isSettledAdoptionError(error: unknown): boolean {
    const name = tryDecodeCustomError(error)?.name;
    return SETTLED_ADOPTION_ERRORS.some((candidate) => candidate === name);
}

export default class ReductionExecutor {
    // Every ordinary trigger enters through tryReduce, including timers and
    // reschedules. Serialize the attempt itself, then release this mutex before
    // callers resume waiting on ReductionManager's shared completion promise.
    private readonly attemptMutex: Mutex;
    // Memoized `isKillPeriodExpired` per (channel, fork). A junk-fork flood then
    // costs O(1) chain reads per window instead of one per block: a "not expired
    // until killPeriodEnd" answer is reused until that time; an "expired" answer
    // is terminal.
    private readonly killPeriodExpiryCache = new Map<
        ReductionCacheKey,
        KillPeriod
    >();
    // the forks whose adoption post or its retry is pending
    private readonly adoptingForks = new Set<ForkId>();
    private readonly logger: Logger;

    constructor(
        private readonly stateManager: StateManager,
        private readonly reductionComputationService: ReductionComputationService,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "ReductionExecutor" });
        this.attemptMutex = new Mutex(
            this.logger.child({ component: "ReductionAttemptMutex" })
        );
    }

    public async getSyncedForkDisputes(
        forkId: ForkId
    ): Promise<DisputeStruct[] | undefined> {
        const window =
            await this.stateManager.eventSyncService.loadSynchronizedWindow(
                this.stateManager.channelId,
                forkId
            );
        if (!window) return undefined;
        return this.stateManager.agreementManager.getForkDisputes(
            window.commitments
        );
    }

    public async isKillPeriodExpiredCached(
        forkId: ForkId
    ): Promise<KillPeriod> {
        const key = `${this.stateManager.channelId}:${forkId}`;
        const cached = this.killPeriodExpiryCache.get(key);
        if (
            cached &&
            (cached.isExpired ||
                Clock.getTimeInSeconds() < Number(cached.killPeriodEnd))
        ) {
            return cached;
        }
        return this.readKillPeriod(forkId);
    }

    public async tryReduce(forkId: ForkId): Promise<void> {
        await this.attemptMutex.lock({
            taskName: `ReductionExecutor.tryReduce-${forkId}`
        });
        try {
            await this.tryReduceLocked(forkId);
        } finally {
            this.attemptMutex.unlock();
        }
    }

    /**
     * Posts the snapshot of the reduced fork `forkId`, detached. A call
     * while that post or its retry is pending starts no other.
     */
    public adoptReducedFork(forkId: ForkId): void {
        if (this.adoptingForks.has(forkId)) return;
        this.adoptingForks.add(forkId);
        this.postAdoption(forkId, 1);
    }

    private async tryReduceLocked(forkId: ForkId): Promise<void> {
        if (this.isStale(forkId)) return;

        const { windowExists, isExpired, killPeriodEnd } =
            await this.isKillPeriodExpiredCached(forkId);
        if (this.isStale(forkId)) return;
        if (!windowExists) return this.endWithoutWindow(forkId);
        if (!isExpired) {
            this.stateManager.reductionManager.schedule(
                forkId,
                Number(killPeriodEnd),
                true
            );
            return;
        }

        const disputes = await this.getSyncedForkDisputes(forkId);
        if (this.isStale(forkId)) return;
        if (!disputes) {
            // the window's disputes are on-chain but not locally readable yet ->
            // retry, never abort: the peer would lose its turns and be slashed
            this.logger.warn("Reduction deferred: dispute window unavailable", {
                forkId
            });
            this.stateManager.reductionManager.schedule(
                forkId,
                Clock.getTimeInSeconds() +
                    this.stateManager.timeConfig.chainFallbackTime,
                true
            );
            return;
        }
        const freshObservation = await this.readKillPeriod(forkId);
        if (this.isStale(forkId)) return;
        if (!freshObservation.windowExists)
            return this.endWithoutWindow(forkId);
        if (!freshObservation.isExpired) {
            this.stateManager.reductionManager.schedule(
                forkId,
                Number(freshObservation.killPeriodEnd),
                true
            );
            return;
        }

        if (disputes.length === 0) {
            this.logger.warn(
                `No disputes found while reducing disputed fork ${forkId}; initiating local dispute`
            );
            await this.stateManager.disputeManager.dispute(forkId);
            return;
        }

        const candidate = await this.prepareLocalCandidate(
            forkId,
            Number(freshObservation.killPeriodEnd),
            disputes
        );
        if (this.isStale(forkId)) return;
        if (!candidate) {
            // this node cannot back the chain's reduced head (its state or inbound run).
            // a non-participant has no stake here -> abort, it can resync later
            const status = this.stateManager.status;
            if (!isCommittedParticipantStatus(status)) {
                this.logger.warn(
                    "Unable to reduce as a non-participant behind the reduced head; aborting",
                    { forkId, status }
                );
                this.stateManager.abort();
                return;
            }
            // a member must hold what the chain selected: its view ranks or it
            // audited the winner. Missing data is a bug, never waited out
            throw new Error(
                `Reduction of fork ${forkId}: the reduced head's state or inbound run is missing`
            );
        }
        const submission = this.prepareSubmission(candidate);
        // A full-threshold final dispute records the window's reduced fork at
        // upload. An ordinary attempt that computed the same result converges
        // on it: the local install stands, and the chain write is redundant.
        const reducedForkId = await this.readReducedForkOnChain(forkId);
        if (this.isStale(forkId)) return;
        const submissionStatus =
            String(reducedForkId) === candidate.reducedForkId
                ? "already-reduced"
                : await this.simulateSubmission(forkId, candidate, submission);
        if (submissionStatus === "superseded") return;

        await this.complete(forkId, candidate, submission, submissionStatus);
    }

    /**
     * One guard for every stage of an attempt: the fork moved on (a final
     * dispute or another reduction completed first). The attempt stands
     * down without writing anything.
     */
    private isStale(forkId: ForkId): boolean {
        return !this.stateManager.isActiveFork(forkId);
    }

    /**
     * The chain cleared the window of the current fork `forkId`: a
     * successor's snapshot was adopted. This node has nothing to reduce:
     * the shared completion settles with nothing installed, and the
     * successor's snapshot event decides whether this node follows it.
     */
    private endWithoutWindow(forkId: ForkId): void {
        this.logger.warn("Reduction ended: the chain cleared the window", {
            forkId
        });
        this.stateManager.reductionManager.settleForkLeft(forkId);
    }

    /** Reads the kill period of `forkId` at `latest` and caches it. */
    private async readKillPeriod(forkId: ForkId): Promise<KillPeriod> {
        const channelId = this.stateManager.channelId;
        const killPeriod =
            await this.stateManager.stateChannelManagerContract.isKillPeriodExpired(
                channelId,
                forkId
            );
        this.killPeriodExpiryCache.set(`${channelId}:${forkId}`, killPeriod);
        return killPeriod;
    }

    private async complete(
        forkId: ForkId,
        candidate: LocalReductionCandidate,
        submission: { calldata: string[] },
        submissionStatus: ReductionSubmissionStatus
    ): Promise<void> {
        const installed =
            await this.stateManager.reductionManager.completeWithGenesis(
                forkId,
                candidate.reducedForkId,
                {
                    genesisSnapshot:
                        candidate.reducedGenesisSnapshot.toStruct(),
                    encodedState: candidate.reducedEncodedStateMachineState,
                    outboundMessageBlock: candidate.reducedOutboundMessageBlock
                }
            );
        // After an install the active fork is the reduced one. Only a
        // participant or pending participant submits: a spectator, and a
        // member the install dropped to SYNCED (it left), submit nothing.
        if (
            installed &&
            submissionStatus === "submit" &&
            isCommittedParticipantStatus(this.stateManager.status)
        ) {
            this.submitDetached(forkId, candidate, submission);
        }
    }

    private async prepareLocalCandidate(
        forkId: ForkId,
        genesisTimestamp: Timestamp,
        disputes: DisputeStruct[]
    ): Promise<LocalReductionCandidate | undefined> {
        this.logger.debug(
            `Performing local reduction on disputes for fork ${LoggerUtils.formatHash(forkId)}`,
            {
                disputes: disputes.map((dispute) =>
                    LoggerUtils.getDisputeMetadata(dispute)
                )
            }
        );
        try {
            const computation = await this.reductionComputationService.compute(
                forkId,
                disputes
            );
            // The terminal outbound write below is reduction-owned: a fork
            // change or disposal during the computation cancels it here,
            // before anything is persisted.
            if (this.isStale(forkId)) return undefined;
            if (!computation) return undefined;
            const reducedGenesisSnapshot =
                this.stateManager.reductionManager.prepareReducedGenesis(
                    computation,
                    genesisTimestamp
                );

            return {
                ...computation,
                disputes,
                reducedGenesisSnapshot
            };
        } catch (error) {
            this.logger.error("Error computing reduced snapshot data", {
                customError: LoggerUtils.getCustomEvmErrorMetadata(
                    tryDecodeCustomError(error)
                ),
                error: errorMessage(error)
            });
            throw error;
        }
    }

    // the reduce lands alone; adopting the reduced fork is a separate post
    private prepareSubmission(candidate: LocalReductionCandidate) {
        const reduceCalldata =
            this.reductionComputationService.buildReduceAndFinalizeCalldata(
                candidate.disputes,
                candidate.reduceData.latestStateSnapshot,
                candidate.reduceData.encodedStateMachineState,
                candidate.reduceData.inboundMessageBlocks,
                candidate.reducedForkId
            );
        return { calldata: [reduceCalldata] };
    }

    /**
     * A failed post is retried once; a settled one is final. One the node
     * refuses at submission (e.g. the reduce spent the sender's last funds)
     * is sent again on the next block, keeping the retry.
     */
    private postAdoption(forkId: ForkId, retries: number): void {
        DetachedPromises.collect(
            this.stateManager.snapshotUpdateService
                .postStateSnapshotWait(forkId, { forkAdoptionOnly: true })
                .then(() => this.adoptingForks.delete(forkId))
                .catch((error) => {
                    // the fork stays in adoptingForks across the resend
                    if (isRefusedSubmission(error)) {
                        this.logger.info(
                            "The node refused the fork adoption post at submission",
                            { forkId, error: errorMessage(error) }
                        );
                        this.stateManager.timeoutManager.scheduleTask(
                            () => this.postAdoption(forkId, retries),
                            Clock.getBlockSpanMs(1),
                            `adoptReducedFork-${forkId}`
                        );
                        return;
                    }
                    const isSettled = isSettledAdoptionError(error);
                    if (isSettled || retries === 0)
                        this.adoptingForks.delete(forkId);
                    if (isSettled) {
                        this.logger.info("Fork adoption post settled", {
                            forkId,
                            error: errorMessage(error)
                        });
                        return;
                    }
                    if (retries === 0) throw error;
                    this.logger.warn(
                        "Fork adoption post failed, retrying once",
                        {
                            forkId,
                            error: errorMessage(error)
                        }
                    );
                    this.stateManager.timeoutManager.scheduleTask(
                        () => this.postAdoption(forkId, retries - 1),
                        this.stateManager.timeConfig.chainFallbackTime * 1000,
                        `adoptReducedFork-${forkId}`
                    );
                })
        );
    }

    private async simulateSubmission(
        forkId: ForkId,
        candidate: LocalReductionCandidate,
        submission: { calldata: string[] }
    ): Promise<ReductionSubmissionStatus> {
        try {
            await this.stateManager.stateChannelManagerContract.multicall.staticCall(
                submission.calldata
            );
            return "submit";
        } catch (error) {
            const customError = tryDecodeCustomError(error);
            const status = await this.classifyReductionRace(
                customError?.name,
                forkId,
                candidate.disputes
            );
            if (status) return status;
            this.logUnclassifiedSubmissionFailure(
                customError,
                forkId,
                candidate,
                "simulation"
            );
            throw customError ?? error;
        }
    }

    private submitDetached(
        forkId: ForkId,
        candidate: LocalReductionCandidate,
        submission: { calldata: string[] }
    ): void {
        this.logger.info("Reduction transaction submit", {
            forkId,
            channelId: this.stateManager.channelId
        });
        let txResponse: TransactionResponse | undefined;
        // the reduce is mined -> adopt the latest undisputed fork
        const onMined = () => this.adoptReducedFork(candidate.reducedForkId);
        // Gas comes from the signer's estimate: the dispute execution limit
        // bounds one dispute computation, not the reduce transaction, whose
        // calldata and on-chain checks grow with the disputes it carries.
        // A disposal freezes the send at the signer's cut.
        const transaction = this.stateManager.stateChannelManagerContract
            .multicall(submission.calldata)
            .then(async (tx) => {
                txResponse = tx;
                await tx.wait();
                onMined();
            })
            .catch(async (error) => {
                // the first send, or tryHandleEvmError's resend, refused
                let refused = false;
                const onRefusedSubmission = (refusal: unknown) => {
                    refused = true;
                    this.logger.info(
                        "The node refused the reduction at submission",
                        { forkId, error: errorMessage(refusal) }
                    );
                    this.resubmitLater(forkId, candidate, submission);
                };
                if (isRefusedSubmission(error)) {
                    onRefusedSubmission(error);
                    return;
                }
                let raceErrorName: ReductionRaceErrorName | undefined;
                const handlers: EvmErrorHandlers = {};
                for (const errorName of REDUCTION_RACE_ERRORS) {
                    handlers[errorName] = () => {
                        raceErrorName = errorName;
                    };
                }
                const handled = await tryHandleEvmError(error, {
                    tx: txResponse,
                    forkId,
                    logger: this.logger,
                    signer: this.stateManager.signer,
                    handlers,
                    onRefusedSubmission
                });
                if (refused) return;
                // handled without a race: its resend of the reduce was mined
                if (handled && !raceErrorName) {
                    onMined();
                    return;
                }
                if (handled && raceErrorName) {
                    const status = await this.classifyReductionRace(
                        raceErrorName,
                        forkId,
                        candidate.disputes
                    );
                    if (status) return;
                }
                const customError = tryDecodeCustomError(error);
                this.logUnclassifiedSubmissionFailure(
                    customError,
                    forkId,
                    candidate,
                    "detached"
                );
                throw customError ?? error;
            });
        DetachedPromises.collect(transaction);
    }

    /**
     * The node refused the reduce at submission (e.g. the sender cannot pay
     * its fee): nothing landed, so the same reduce is sent again on the next
     * block, unless the chain records this result by then. Not after
     * `chainFallbackTime`: a challenge of another reduction would miss its
     * challenge period, which is as long by default.
     */
    private resubmitLater(
        forkId: ForkId,
        candidate: LocalReductionCandidate,
        submission: { calldata: string[] }
    ): void {
        this.stateManager.timeoutManager.scheduleTaskOnce(
            () => {
                const resend = this.readReducedForkOnChain(forkId).then(
                    (reducedForkId) => {
                        if (reducedForkId !== candidate.reducedForkId)
                            this.submitDetached(forkId, candidate, submission);
                    }
                );
                DetachedPromises.collect(resend);
            },
            Clock.getBlockSpanMs(1),
            `resubmitReduction-${forkId}`
        );
    }

    /**
     * A reduction submission failed with something we do not classify as a
     * race, so it is about to be rethrown. Record what the failing call
     * carried before it goes: whatever the revert itself reported, next to the
     * inbound chain this candidate submitted.
     */
    private logUnclassifiedSubmissionFailure(
        customError: CustomEvmError | null,
        forkId: ForkId,
        candidate: LocalReductionCandidate,
        submissionPath: ReductionSubmissionPath
    ): void {
        this.logger.warn("Reduction submission failed unclassified", {
            customError: LoggerUtils.getCustomEvmErrorMetadata(customError),
            forkId,
            candidateForkId: candidate.reducedForkId,
            channelId: this.stateManager.channelId,
            submissionPath,
            inboundChain: LoggerUtils.getReductionInboundMetadata(
                candidate.reduceData
            )
        });
    }

    private async classifyReductionRace(
        errorName: ContractErrorName | undefined,
        forkId: ForkId,
        disputes: DisputeStruct[]
    ): Promise<ReductionSubmissionStatus | undefined> {
        if (!isReductionRaceErrorName(errorName)) return undefined;
        if (
            errorName === "RaceConditionDisputeAlreadyReduced" ||
            errorName === "RaceConditionBlockHeightTooOld"
        ) {
            // These races happen only once the evidence period is over, when no
            // new final dispute can be submitted. Reduction is deterministic,
            // so another successful reducer necessarily installed the same
            // result; querying it again would not add a meaningful check.
            return "already-reduced";
        }

        const reducedForkId = await this.readReducedForkOnChain(forkId);
        const finalDispute = disputes.find(
            (dispute) =>
                String(dispute.outputSnapshotDataHash) === String(reducedForkId)
        );
        if (!finalDispute) return undefined;

        this.logger.info("Ordinary reduction superseded by a final dispute", {
            forkId,
            reducedForkId,
            disputer: finalDispute.input.disputer
        });
        return "superseded";
    }

    /** The reduced fork the chain records for `forkId`, or the zero hash. */
    private async readReducedForkOnChain(forkId: ForkId): Promise<ForkId> {
        const reducedResult =
            await this.stateManager.stateChannelManagerContract.getReducedResult(
                this.stateManager.channelId,
                forkId
            );
        return String(reducedResult.reducedForkId);
    }
}
