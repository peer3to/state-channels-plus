import ReductionComputationService, {
    type ReductionComputation
} from "./ReductionComputationService";
import ReductionExecutor from "./ReductionExecutor";
import type StateManager from "../StateManager";
import Clock from "@/Clock";
import { StateSnapshot } from "@/models";
import type { ReduceData } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import type { Bytes, ChannelId, ForkId, Hash, Timestamp } from "@/types/types";
import { DetachedPromises, Logger } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";

import type {
    MessageBlockStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ZeroHash } from "ethers";

type ReductionTimeout = {
    handle: ReturnType<typeof setTimeout>;
    triggerTimestamp: Timestamp;
};

export type ReductionGenesis = {
    genesisSnapshot: StateSnapshotStruct;
    encodedState: Bytes;
    outboundMessageBlock?: MessageBlockStruct;
};

export type CompletedReduction = {
    reducedForkId: ForkId;
};

// `undefined` is the settled outcome of a reduction that was cancelled by an
// abort or by synchronization leaving the fork: this operation installed nothing.
type ReductionCompletion = {
    promise: Promise<CompletedReduction | undefined>;
    resolve: (result: CompletedReduction | undefined) => void;
    reject: (error: unknown) => void;
    settled: boolean;
};

export default class ReductionManager {
    private readonly completions = new Map<ForkId, ReductionCompletion>();
    // Reduction timers are independent triggers. They do not own completion
    // state and only start another attempt when they fire.
    private readonly timeouts = new Map<ForkId, ReductionTimeout>();
    /** forks deleted at their on-chain cleanup boundary: the chain keeps its anchor on one until the successor posts */
    private readonly deletedReducedForks = new Set<ForkId>();
    private readonly reductionComputationService: ReductionComputationService;
    private readonly reductionExecutor: ReductionExecutor;
    private readonly logger: Logger;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "ReductionManager" });
        this.reductionComputationService = new ReductionComputationService(
            stateManager
        );
        this.reductionExecutor = new ReductionExecutor(
            stateManager,
            this.reductionComputationService,
            logger
        );
    }

    public settleForkLeft(forkId: ForkId): void {
        const timeout = this.timeouts.get(forkId);
        if (timeout) {
            this.stateManager.timeoutManager.cancelTask(timeout.handle);
            this.timeouts.delete(forkId);
        }
        const completion = this.completions.get(forkId);
        // Completed reductions keep their actual result, including mismatch checks.
        if (!completion || completion.settled) return;
        completion.settled = true;
        completion.resolve(undefined);
        this.completions.delete(forkId);
    }

    /**
     * The on-chain cleanup boundary of a left fork: its reduction is final on
     * chain, so its frozen proof with the audit results and its per-fork
     * state go. The dispute fraud proofs stay: an audit still running when
     * the fork settled reads its verdict from them. A settled completion of its
     * reduction is released. Local completion of the reduction is no such
     * boundary.
     */
    public deleteReducedFork(forkId: ForkId): void {
        const sm = this.stateManager;
        if (sm.isActiveFork(forkId)) return;
        this.deletedReducedForks.add(forkId);
        if (this.completions.get(forkId)?.settled)
            this.completions.delete(forkId);
        sm.stateProof.deleteFork(forkId);
        sm.storage.timeout.removeTimeout(forkId);
        sm.storage.disputes.deleteFork(forkId);
        sm.disputeManager.clearCache(forkId);
        sm.p2pManager.localRpc.disputeAgreementService.dropRound(forkId);
    }

    /** Whether `forkId` was deleted at its on-chain cleanup boundary: its reduction is final on chain. */
    public isDeletedReducedFork(forkId: ForkId): boolean {
        return this.deletedReducedForks.has(forkId);
    }

    /** The fork `forkId`'s reduction resolved to once it is final on chain; undefined before. */
    public async readFinalReducedForkId(
        channelId: ChannelId,
        forkId: ForkId
    ): Promise<Hash | undefined> {
        const contract = this.stateManager.stateChannelManagerContract;
        // one call: finality and the result are read at the same block
        const [encodedFinality, encodedResult] =
            await contract.multicall.staticCall([
                contract.interface.encodeFunctionData(
                    "isReduceChallengePeriodExpired",
                    [channelId, forkId]
                ),
                contract.interface.encodeFunctionData("getReducedResult", [
                    channelId,
                    forkId
                ])
            ]);
        const [isFinal] = contract.interface.decodeFunctionResult(
            "isReduceChallengePeriodExpired",
            encodedFinality
        );
        const [reducedForkId] = contract.interface.decodeFunctionResult(
            "getReducedResult",
            encodedResult
        );
        return isFinal && reducedForkId !== ZeroHash
            ? (reducedForkId as Hash)
            : undefined;
    }

    public schedule(
        forkId: ForkId,
        localTriggerTimestamp: Timestamp,
        isRescheduled = false
    ): void {
        if (!this.stateManager.isActiveFork(forkId)) return;
        const now = Clock.getTimeInSeconds();
        this.logger.debug(
            `setReductionTimeout called for fork ${forkId} at ${localTriggerTimestamp} (in ${localTriggerTimestamp - now}s)`
        );

        // If existing timeout exists, only replace if new timeout is further in the future or if it's reschduled (fix a bug where the rescheduled timeout isn't replaced and doesn't fire)
        // TODO - probably has an edge-case related to the timestamp (think)
        const existing = this.timeouts.get(forkId);
        if (existing) {
            if (
                !isRescheduled &&
                existing.triggerTimestamp >= localTriggerTimestamp
            ) {
                return;
            }
            this.stateManager.timeoutManager.cancelTask(existing.handle);
        }

        // Schedule new reduction attempt
        const handle = this.stateManager.timeoutManager.scheduleTask(
            () => {
                if (this.timeouts.get(forkId)?.handle === handle) {
                    this.timeouts.delete(forkId);
                }
                DetachedPromises.collect(this.tryReduce(forkId));
            },
            Math.max(1, localTriggerTimestamp - now) * 1000,
            `reduction-${forkId}`
        );

        this.timeouts.set(forkId, {
            handle,
            triggerTimestamp: localTriggerTimestamp
        });
        this.logger.info(
            `Scheduled reduction timeout for fork ${forkId} at ${localTriggerTimestamp} (in ${localTriggerTimestamp - now}s)`
        );
    }

    public async tryReduce(
        forkId: ForkId
    ): Promise<CompletedReduction | undefined> {
        if (forkId !== this.stateManager.forkId) {
            this.logger.debug("Ignoring reduction attempt for an old fork", {
                forkId,
                currentForkId: this.stateManager.forkId
            });
            return (
                this.completions.get(forkId)?.promise ??
                Promise.resolve(undefined)
            );
        }

        const isDisputed =
            await this.stateManager.stateChannelManagerContract.isForkDisputed(
                this.stateManager.channelId,
                forkId
            );
        if (forkId !== this.stateManager.forkId)
            return this.completions.get(forkId)?.promise;
        if (!isDisputed) {
            // The chain cleared the window: an earlier attempt's completion
            // settles with nothing installed, as in the executor's attempt.
            this.settleForkLeft(forkId);
            return undefined;
        }

        const completion = this.getOrCreateCompletion(forkId);
        // The shared completion is the caller boundary. A fatal attempt
        // error rejects it exactly once; the attempt itself runs as
        // observed detached work behind it.
        if (!completion.settled) this.driveAttempt(forkId, completion);
        return completion.promise;
    }

    public computeReduction(
        forkId: ForkId,
        disputes: DisputeStruct[]
    ): Promise<ReductionComputation | undefined> {
        return this.reductionComputationService.compute(forkId, disputes);
    }

    /** The reduced genesis snapshot of `computation`; stores its terminal outbound block first. */
    public prepareReducedGenesis(
        computation: ReductionComputation,
        genesisTimestamp: Timestamp
    ): StateSnapshot {
        const outboundBlock = computation.reducedOutboundMessageBlock;
        // The fork-update calldata walks the outbound-message chain from
        // the current on-chain snapshot through the newly reduced output.
        // Persist the deterministic terminal block before building that
        // range; setGenesisState will persist the same block idempotently.
        if (outboundBlock) {
            this.stateManager.storage.outboundMessages.store(outboundBlock, {
                justPersist: true
            });
        }
        return StateSnapshot.from({
            forkId: computation.reducedForkId,
            blockHeight: 0,
            timestamp: genesisTimestamp,
            snapshotData: computation.reducedSnapshotData
        });
    }

    public buildReduceAndFinalizeCalldata(
        disputes: DisputeStruct[],
        latestStateSnapshot: ReduceData["latestStateSnapshot"],
        encodedStateMachineState: ReduceData["encodedStateMachineState"],
        inboundMessageBlocks: ReduceData["inboundMessageBlocks"],
        reducedForkId: ForkId
    ): string {
        return this.reductionComputationService.buildReduceAndFinalizeCalldata(
            disputes,
            latestStateSnapshot,
            encodedStateMachineState,
            inboundMessageBlocks,
            reducedForkId
        );
    }

    /** Installs the reduced genesis of `forkId` and settles its reduction. */
    public async completeWithGenesis(
        forkId: ForkId,
        reducedForkId: ForkId,
        genesis: ReductionGenesis
    ): Promise<boolean> {
        if (
            forkId !== this.stateManager.forkId &&
            !this.completions.has(forkId)
        )
            return false;
        const completion = this.getOrCreateCompletion(forkId);
        let installed = false;
        try {
            installed = await this.stateManager.withMutex(
                async () => {
                    if (completion.settled) return false;
                    if (this.stateManager.forkId !== forkId) {
                        this.logger.debug(
                            "Reduction completion skipped because the fork already changed",
                            {
                                forkId,
                                currentForkId: this.stateManager.forkId,
                                reducedForkId
                            }
                        );
                        this.settleForkLeft(forkId);
                        return false;
                    }
                    await this.stateManager.stateApplicationService.installReductionGenesis(
                        {
                            genesis: StateSnapshot.from(
                                genesis.genesisSnapshot
                            ),
                            finalState: genesis.encodedState
                        },
                        genesis.outboundMessageBlock
                    );
                    completion.settled = true;
                    completion.resolve({ reducedForkId });
                    return true;
                },
                { taskName: `ReductionManager.complete-${forkId}` }
            );
        } catch (error) {
            this.failCompletion(completion, error);
            await completion.promise;
        }

        const result = await completion.promise;
        // A reduction cancelled by sync settles as undefined: nothing was
        // installed and there is no result to compare.
        if (!result) return installed;
        if (result.reducedForkId !== reducedForkId) {
            const error = new Error(
                `Final reduction expected fork ${reducedForkId}, but completed with ${result.reducedForkId}`
            );
            this.logger.error("Final reduction result mismatch", {
                forkId,
                expectedReducedForkId: reducedForkId,
                completedReducedForkId: result.reducedForkId
            });
            this.stateManager.abort();
            throw error;
        }
        return installed;
    }

    public hasOperation(forkId: ForkId): boolean {
        return this.completions.has(forkId);
    }

    public getSyncedForkDisputes(
        forkId: ForkId
    ): Promise<DisputeStruct[] | undefined> {
        return this.reductionExecutor.getSyncedForkDisputes(forkId);
    }

    /**
     * Posts the snapshot of the active fork `forkId` when the chain's is
     * still on an earlier one. Only a committed participant posts.
     */
    public adoptActiveFork(forkId: ForkId): void {
        if (
            this.stateManager.isActiveFork(forkId) &&
            isCommittedParticipantStatus(this.stateManager.status)
        )
            this.reductionExecutor.adoptReducedFork(forkId);
    }

    public isKillPeriodExpiredCached(forkId: ForkId) {
        return this.reductionExecutor.isKillPeriodExpiredCached(forkId);
    }

    private getOrCreateCompletion(forkId: ForkId): ReductionCompletion {
        const existing = this.completions.get(forkId);
        if (existing) return existing;

        let resolve!: (result: CompletedReduction | undefined) => void;
        let reject!: (error: unknown) => void;
        const promise = new Promise<CompletedReduction | undefined>(
            (resolvePromise, rejectPromise) => {
                resolve = resolvePromise;
                reject = rejectPromise;
            }
        );
        // A fatal attempt rejects this promise for whoever awaits it; the
        // handled branch keeps a rejection nobody awaits from surfacing as an
        // orphan on top of the abort it already caused.
        promise.catch(() => undefined);
        const completion = {
            promise,
            resolve,
            reject,
            settled: false
        };
        this.completions.set(forkId, completion);
        return completion;
    }

    private driveAttempt(
        forkId: ForkId,
        completion: ReductionCompletion
    ): void {
        DetachedPromises.collect(
            this.reductionExecutor.tryReduce(forkId).then(
                () => {
                    // an attempt that aborted the runtime (a spectator behind
                    // the reduced head) ends the reduction with nothing
                    // installed. A deferred attempt
                    // stays pending for its scheduled retry
                    if (this.stateManager.abortFlush !== undefined)
                        this.settleForkLeft(forkId);
                },
                (error) => this.failCompletion(completion, error)
            )
        );
    }

    private failCompletion(
        completion: ReductionCompletion,
        error: unknown
    ): void {
        if (completion.settled) return;
        completion.settled = true;
        this.logger.error("Fatal reduction error", {
            error: errorMessage(error)
        });
        completion.reject(error);
        this.stateManager.abort();
    }
}
