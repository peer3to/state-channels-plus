// @spec-test-coverage-ignore: RPC fixture support exercised by owning E2E declarations.
import { failedChainRead } from "../chainReads/ChainReadsService";
import type {
    EvidenceComparisonFault,
    HeldEvidenceComparisonRelease,
    RecordedEvidenceAudit,
    RecordedEvidenceComparison
} from "./node/EvidenceComparisonRecorder";
import type { RecordedLiveBlockDelivery } from "./node/LiveBlockRetentionRecorder";
import {
    BLOCK_READ_STUB_FAILURE,
    INITIAL_SYNC_DEADLINE_TASK,
    REDUCTION_ATTEMPT_STUB_FAILURE,
    REDUCTION_GENESIS_READ_FAILURE,
    UNEXPECTED_SNAPSHOT_POST_FAILURE
} from "./StubService";
import type {
    PlayedTransactionRecord,
    DisputeSubmissionFailureSpec,
    PausedConstructDisputeState,
    PausedConstructDisputeStatus,
    PausedReductionStatus,
    RecordedChainFollow,
    RecordedDisputeSubmission,
    RefusedUploadKind,
    RecordedFraudProofApply,
    RecordedGasEstimate,
    RecordedMembershipReplay,
    RecordedReplayGasRead,
    ReductionSimulationErrorName,
    ReplayGasEstimateMethod,
    HeldLobbyReplyKind,
    HeldNegotiationReplyKind,
    HeldMembershipReceiptKind,
    MembershipReceiptFailure,
    HeldOpenedStatusRead,
    ParticipantCheckAnswer,
    ReductionApplicationControl,
    ReductionAttemptHoldPoint,
    ReductionAttemptResume,
    DetachedCallOutcome,
    BlockWorkHoldPoint,
    ReductionNodeFailure,
    RetainedSlashCheck,
    StubService,
    SnapshotPostHoldPoint,
    SpectateSyncSettle,
    StateMutexStateHold,
    FinalSnapshotPostRecord,
    SyncEmissionRecords,
    StoredMergeRecord,
    SyncApplication,
    SyncObservation,
    SyncView,
    StagedSyncReplayRecord,
    FailedRestoreRecord,
    SyncApplicationFailure
} from "./StubService";

import { Block, BlockCoordinates } from "@/models";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import { HandshakeCompletedGuard } from "@/rpc/network/guards";
import type DisputeAgreementService from "@/rpc/network/services/disputeAgreement/DisputeAgreementService";
import InitHandshakeRpcMethods from "@/rpc/network/services/initHandshake/InitHandshakeRpcMethods";
import type IsForkDisputedRpcMethods from "@/rpc/network/services/isForkDisputedService/IsForkDisputedRpcMethods";
import type JoinChannelRpcMethods from "@/rpc/network/services/joinChannel/JoinChannelRpcMethods";
import type { JoinCountersignature } from "@/rpc/network/services/joinChannel/JoinChannelService";
import {
    OPEN_CHANNEL_DEADLINE_SECONDS,
    OPEN_CHANNEL_MIN_REMAINING_SECONDS
} from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationHelpers";
import type SpectateServiceRpcMethods from "@/rpc/network/services/spectate/SpectateRpcMethods";
import {
    isResponderSyncingResponse,
    type SyncRequest
} from "@/rpc/network/services/spectate/syncMessages";
import {
    suspect,
    SyncVerdict,
    verified
} from "@/rpc/network/services/spectate/syncVerdict";
import {
    ProofScope,
    type StateProofModule
} from "@/stateProof/StateProofModule";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { Status } from "@/types";
import type {
    Address,
    BlockHeight,
    ChannelId,
    ForkId,
    Hash,
    Timestamp
} from "@/types/types";
import {
    Codec,
    DetachedPromises,
    hash,
    sleep,
    tryDecodeCustomError,
    Type
} from "@/utils";
import { config } from "@/utils/config";
import { encodedCustomErrorRevert } from "@test/factory";
import { protocolEventTimeoutMs } from "@test/harness/core/testTimeConfig";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { type ContractTransactionResponse, makeError } from "ethers";

/** Marks a snapshot service whose posts `stubPostStateSnapshot` suppressed, the harness's included. */
export const HARNESS_POST_SUPPRESSED = "isHarnessPostSuppressed";

/** The ingest `stubKeepOnlyAuthorSignatures` replaced: its first stripped block and the real members. */
type AuthorOnlySignaturesStub = {
    from: BlockCoordinates;
} & Pick<StateProofModule, "append" | "mergeSignatures" | "mergeProof">;

/**
 * Concrete method stub/restore sites. Each `stubX` saves the live original in
 * the service registry (once) and installs a fault behavior; each `restoreX`
 * reinstalls the saved original. Returns `false` from `restoreX` when nothing
 * was stubbed.
 *
 * The registry holds heterogeneous originals as `unknown`, so `restoreX` casts
 * each back to its concrete member type — the only casts here.
 */
export class StubRpcMethods extends ANetworkRpcMethods<StubService> {
    constructor(transport: NetworkTransport, service: StubService) {
        super(transport, service);
    }

    public observeDoubleSignatureLogs(): boolean {
        this.service.observeDoubleSignatureLogs();
        return true;
    }
    public getDoubleSignatureLogs() {
        return this.service.getDoubleSignatureLogs();
    }
    public restoreDoubleSignatureLogs(): boolean {
        this.service.restoreDoubleSignatureLogs();
        return true;
    }
    public stubBlacklistWriteFailure(): boolean {
        this.service.stubBlacklistWriteFailure();
        return true;
    }
    public restoreBlacklistWriteFailure(): boolean {
        this.service.restoreBlacklistWriteFailure();
        return true;
    }

    public observeParticipantTimeoutWarnings(): boolean {
        this.service.observeParticipantTimeoutWarnings();
        return true;
    }

    public getParticipantTimeoutWarnings() {
        return this.service.getParticipantTimeoutWarnings();
    }

    public restoreParticipantTimeoutWarnings(): boolean {
        this.service.restoreParticipantTimeoutWarnings();
        return true;
    }

    public observeDisputeParticipation(): boolean {
        this.service.observeDisputeParticipation();
        return true;
    }
    public getDisputeParticipationObservation() {
        return this.service.getDisputeParticipationObservation();
    }
    public restoreDisputeParticipationObservation(): boolean {
        this.service.restoreDisputeParticipationObservation();
        return true;
    }

    public observeAdmission(
        options?: Parameters<StubService["observeAdmission"]>[0]
    ): boolean {
        this.service.observeAdmission(options);
        return true;
    }
    public getAdmissionObservation() {
        return this.service.getAdmissionObservation();
    }
    public releaseAdmissionMembership(): boolean {
        this.service.releaseAdmissionMembership();
        return true;
    }
    public releaseAdmissionGossip(): boolean {
        this.service.releaseAdmissionGossip();
        return true;
    }
    public restoreAdmissionObservation(): boolean {
        this.service.restoreAdmissionObservation();
        return true;
    }

    public scheduleProbe(taskName: string): Promise<boolean> {
        return this.service.scheduleProbe(taskName);
    }

    public holdBlockWork(point: BlockWorkHoldPoint): boolean {
        if (
            ![
                "queueDequeue",
                "queue",
                "authoring",
                "authoringStart",
                "commit",
                "signature",
                "confirmation",
                "confirmationValidation",
                "proofConfirmationValidation",
                "storedMerge",
                "stateApplicationInspection"
            ].includes(point)
        )
            throw new Error("Invalid block-work hold point");
        this.service.installBlockWorkHold(point);
        return true;
    }

    public getBlockWorkHoldEntered(): number {
        return this.service.blockWorkEntered;
    }

    public releaseBlockWorkHold(): boolean {
        this.service.releaseBlockWorkHold();
        return true;
    }

    /** Hold the signer's nonce mutex until released. */
    public holdNonceMutex(): boolean {
        this.service.holdNonceMutex();
        return true;
    }

    public releaseNonceMutex(): boolean {
        this.service.releaseNonceMutex();
        return true;
    }

    public getNonceMutexWaiterCount(): number {
        return this.service.getNonceMutexWaiterCount();
    }

    public getStateMutexWaiterCount(): number {
        const queue = Reflect.get(this.service.sm.mutex, "queue");
        if (!Array.isArray(queue))
            throw new Error("Expected a mutex waiter queue");
        return queue.length;
    }

    /** Suppress all outbound block-confirmation broadcasts from this peer. */
    public stubBroadcast(): boolean {
        const service = this.p2pManager.remoteRpc.stateTransitionService;
        if (!this.service.stubOriginals.has("broadcast")) {
            this.service.stubOriginals.set(
                "broadcast",
                service.onBlockConfirmation
            );
        }
        // No-op delivery handler (test double for the real RpcHandler).
        service.onBlockConfirmation = (() => ({
            broadcast: () => {},
            sendOne: () => {},
            sendMultiple: () => {}
        })) as unknown as typeof service.onBlockConfirmation;
        return true;
    }

    public restoreBroadcast(): boolean {
        const original = this.service.stubOriginals.get("broadcast");
        if (original === undefined) return false;
        const service = this.p2pManager.remoteRpc.stateTransitionService;
        service.onBlockConfirmation =
            original as typeof service.onBlockConfirmation;
        this.service.stubOriginals.delete("broadcast");
        return true;
    }

    /** Prevent this peer from acting on on-chain calldata-posted events. */
    public stubCalldataPosting(): boolean {
        const eventHandler = this.service.sm.eventHandler;
        if (!this.service.stubOriginals.has("calldataPosting")) {
            this.service.stubOriginals.set(
                "calldataPosting",
                eventHandler.onBlockCalldataPosted
            );
        }
        eventHandler.onBlockCalldataPosted = async () => {};
        return true;
    }

    public restoreCalldataPosting(): boolean {
        const original = this.service.stubOriginals.get("calldataPosting");
        if (original === undefined) return false;
        const eventHandler = this.service.sm.eventHandler;
        eventHandler.onBlockCalldataPosted =
            original as typeof eventHandler.onBlockCalldataPosted;
        this.service.stubOriginals.delete("calldataPosting");
        return true;
    }

    /** Make authored blocks omit pending inbound messages. */
    public stubPendingInboundInclusion(): boolean {
        // This is deliberately scoped to block authoring. Stubbing the inbound
        // storage head also corrupts disputes constructed while the stub is
        // active.
        const production = this.service.sm.blockProductionService;
        if (!this.service.stubOriginals.has("pendingInboundInclusion")) {
            this.service.stubOriginals.set(
                "pendingInboundInclusion",
                production["getPendingInboundMessageBlocks"]
            );
        }
        production["getPendingInboundMessageBlocks"] = () => [];
        return true;
    }

    public restorePendingInboundInclusion(): boolean {
        const original = this.service.stubOriginals.get(
            "pendingInboundInclusion"
        );
        if (original === undefined) return false;
        const production = this.service.sm.blockProductionService;
        production["getPendingInboundMessageBlocks"] =
            original as (typeof production)["getPendingInboundMessageBlocks"];
        this.service.stubOriginals.delete("pendingInboundInclusion");
        return true;
    }

    /**
     * Make this peer's state machine refuse every inbound message: its
     * `processInboundMessage` answers false, as a state machine that rejects
     * the message would.
     */
    public stubRefuseInboundMessages(): boolean {
        const stateMachine = this.service.sm.diamondStateMachine;
        if (!this.service.stubOriginals.has("inboundMessageRefusal")) {
            this.service.stubOriginals.set(
                "inboundMessageRefusal",
                stateMachine.processInboundMessage
            );
        }
        stateMachine.processInboundMessage = async () => ({
            success: false,
            successCallback: () => undefined
        });
        return true;
    }

    /**
     * Make this peer's state machine refuse every inbound message and abort
     * the runtime while it refuses, as a shutdown that overtakes an assembly
     * in flight. No restore: the runtime is aborting and dies with the peer.
     */
    public stubRefuseInboundAndAbort(): boolean {
        const sm = this.service.sm;
        sm.diamondStateMachine.processInboundMessage = async () => {
            sm.abort();
            return { success: false, successCallback: () => undefined };
        };
        return true;
    }

    /**
     * Fail this peer's next local state write, as a VM that cannot be
     * restored, and hold the runtime abort it triggers so the record stays
     * readable. Records the snapshot assembly's error logs. Release the abort
     * with `releaseHeldAbort`.
     */
    public stubFailNextRestoreAndHoldAbort(): boolean {
        const sm = this.service.sm;
        const stateMachine = sm.diamondStateMachine;
        const record: FailedRestoreRecord = {
            restoreErrors: [],
            heldAborts: 0
        };
        this.service.failedRestore = record;
        const setState = stateMachine.setState;
        stateMachine.setState = async () => {
            stateMachine.setState = setState;
            throw new Error("stubbed local state restore failure");
        };
        const logger = sm.snapshotAssemblyService["logger"];
        const logError = logger.error.bind(logger);
        logger.error = (message, meta) => {
            record.restoreErrors.push(String(message));
            return logError(message, meta);
        };
        // One-shot by flag, not by reassigning `sm.abort`: another wrapper
        // (the validation probe's) may reinstall this one when it restores.
        const abort = sm.abort.bind(sm);
        let held = false;
        sm.abort = () => {
            if (held) return abort();
            held = true;
            record.heldAborts += 1;
            this.service.heldAbort = abort;
        };
        return true;
    }

    /**
     * Make this peer's next `membershipService.publishOffChainEligibility` throw once,
     * as a post-commit side effect that fails after the block is stored. The
     * real method is back in place before the throw.
     */
    public stubThrowOnceAfterBlockCommit(): boolean {
        const membership = this.service.sm.membershipService;
        const publish = membership.publishOffChainEligibility;
        membership.publishOffChainEligibility = () => {
            membership.publishOffChainEligibility = publish;
            throw new Error("stubbed post-commit failure");
        };
        return true;
    }

    public getFailedRestore(): FailedRestoreRecord | null {
        const record = this.service.failedRestore;
        return record
            ? { ...record, restoreErrors: [...record.restoreErrors] }
            : null;
    }

    /** Run the held runtime abort on the next tick so this request answers. */
    public releaseHeldAbort(): boolean {
        const abort = this.service.heldAbort;
        if (abort === undefined) return false;
        this.service.heldAbort = undefined;
        setTimeout(abort, 0);
        return true;
    }

    public restoreInboundMessageProcessing(): boolean {
        const original = this.service.stubOriginals.get(
            "inboundMessageRefusal"
        );
        if (original === undefined) return false;
        const stateMachine = this.service.sm.diamondStateMachine;
        stateMachine.processInboundMessage =
            original as typeof stateMachine.processInboundMessage;
        this.service.stubOriginals.delete("inboundMessageRefusal");
        return true;
    }

    /**
     * Suppress this peer's `disconnectAndBlacklistPeerByEvmAddress` for a single
     * allowed address (the peer won't disconnect/blacklist `allowedAddress`).
     * Used to keep a fake-dispute requester connected while others react.
     */
    public stubSelectiveDisconnect(allowedAddress: Address): boolean {
        const pm = this.p2pManager;
        if (!this.service.stubOriginals.has("selectiveDisconnect")) {
            this.service.stubOriginals.set(
                "selectiveDisconnect",
                pm.disconnectAndBlacklistPeerByEvmAddress
            );
        }
        const original = this.service.stubOriginals.get(
            "selectiveDisconnect"
        ) as typeof pm.disconnectAndBlacklistPeerByEvmAddress;
        const allowed = String(allowedAddress).toLowerCase();
        pm.disconnectAndBlacklistPeerByEvmAddress = (addr) => {
            if (String(addr).toLowerCase() === allowed) return;
            return original.call(pm, addr);
        };
        return true;
    }

    /**
     * Suppress this peer posting its own block on-chain (forces the on-chain
     * calldata path).
     */
    public stubSuppressMaybePostBlockOnChain(): boolean {
        const posting = this.service.sm.calldataPostingService;
        if (!this.service.stubOriginals.has("maybePostBlockOnChain")) {
            this.service.stubOriginals.set(
                "maybePostBlockOnChain",
                posting.maybePostBlockOnChain
            );
        }
        posting.maybePostBlockOnChain = async () => {};
        return true;
    }

    public restoreSuppressMaybePostBlockOnChain(): boolean {
        const original = this.service.stubOriginals.get(
            "maybePostBlockOnChain"
        );
        if (original === undefined) return false;
        const posting = this.service.sm.calldataPostingService;
        posting.maybePostBlockOnChain =
            original as typeof posting.maybePostBlockOnChain;
        this.service.stubOriginals.delete("maybePostBlockOnChain");
        return true;
    }

    /**
     * Stop this peer running the participant-timeout check, so a staged
     * scenario is not cut short by a real timeout dispute.
     */
    public stubSuppressTimeoutCheck(): boolean {
        this.service.suppressTimeoutCheck();
        return true;
    }

    public restoreSuppressTimeoutCheck(): boolean {
        return this.service.restoreSuppressTimeoutCheck();
    }

    /**
     * Make this peer reject every ingested block confirmation, as if the
     * queue refused it.
     */
    public stubRejectIngestedConfirmations(): boolean {
        const queue = this.service.sm.blockQueueManager;
        if (!this.service.stubOriginals.has("ingestConfirmations")) {
            this.service.stubOriginals.set(
                "ingestConfirmations",
                queue.ingestBlockConfirmation
            );
        }
        queue.ingestBlockConfirmation = async () => false;
        return true;
    }

    public restoreRejectIngestedConfirmations(): boolean {
        const original = this.service.stubOriginals.get("ingestConfirmations");
        if (original === undefined) return false;
        const queue = this.service.sm.blockQueueManager;
        queue.ingestBlockConfirmation =
            original as typeof queue.ingestBlockConfirmation;
        this.service.stubOriginals.delete("ingestConfirmations");
        return true;
    }

    /**
     * Drop every block confirmation the network delivers to this peer while
     * the harness control port still ingests. The peer stays blind to gossip
     * with every transport live, so a sync probe toward a source can run.
     */
    public stubDropNetworkConfirmations(): boolean {
        const queue = this.service.sm.blockQueueManager;
        if (this.service.stubOriginals.has("networkConfirmations")) return true;
        const original = queue.ingestBlockConfirmation;
        this.service.stubOriginals.set("networkConfirmations", original);
        const context = this.service.controlIngestContext;
        queue.ingestBlockConfirmation = async (blockConfirmation, options) =>
            context.getStore()
                ? await Reflect.apply(original, queue, [
                      blockConfirmation,
                      options
                  ])
                : true;
        return true;
    }

    /**
     * Hold this peer's own sync once its answer arrived, before the payload's
     * first check, so the sync stays in flight toward its responder. With
     * `responderAddress`, only the answers of that responder are held. With
     * `fail`, a held sync fails at release without checking or applying
     * anything. With `holdAfterApply`, the payload is checked, dry-run and
     * merged first and the result is held before the sync acts on it. Whether
     * each held sync succeeded is recorded. The initial-sync deadline of this
     * peer is held too and never runs: a hold can take longer.
     */
    public stubHoldSpectateSyncApplication(
        responderAddress?: Address,
        fail = false,
        holdAfterApply = false
    ): boolean {
        this.restoreHoldSpectateSyncApplication();
        this.service.stubHoldScheduledTasks(INITIAL_SYNC_DEADLINE_TASK);
        const gate = this.service.createGate();
        this.service.spectateSyncApplicationGate = gate;
        const results: boolean[] = [];
        this.service.spectateSyncApplicationResults = results;
        // the hook outlives the release: it records the results of the syncs
        // held before it
        let isReleased = false;
        const heldSyncs = new Set<SyncApplication>();
        const hold = async (sync: SyncApplication) => {
            heldSyncs.add(sync);
            gate.entered += 1;
            await gate.gate;
        };
        const shouldHold = (sync: SyncApplication) =>
            !isReleased &&
            (!responderAddress || sync.peerAddress === responderAddress);
        this.service.addSyncHook({
            beforeApplication: async (sync) => {
                if (holdAfterApply || !shouldHold(sync)) return undefined;
                await hold(sync);
                return fail ? suspect("stubbed sync failure") : undefined;
            },
            afterApplication: async (sync, { verdict }) => {
                if (holdAfterApply && shouldHold(sync)) await hold(sync);
                if (heldSyncs.has(sync))
                    results.push(verdict === SyncVerdict.Verified);
            }
        });
        this.service.stubOriginals.set("spectateSyncApplication", () => {
            isReleased = true;
        });
        return true;
    }

    public getHeldSpectateSyncApplicationCount(): number {
        return this.service.spectateSyncApplicationGate?.entered ?? 0;
    }

    /** Results of the held applications that finished after their release. */
    public getHeldSpectateSyncApplicationResults(): boolean[] {
        return this.service.spectateSyncApplicationResults;
    }

    public restoreHoldSpectateSyncApplication(): boolean {
        const release = this.service.stubOriginals.get(
            "spectateSyncApplication"
        ) as (() => void) | undefined;
        this.service.stubOriginals.delete("spectateSyncApplication");
        release?.();
        this.service.spectateSyncApplicationGate?.release();
        this.service.spectateSyncApplicationGate = undefined;
        if (release)
            this.service.restoreHeldScheduledTasks(
                INITIAL_SYNC_DEADLINE_TASK,
                false
            );
        return release !== undefined;
    }

    public restoreDropNetworkConfirmations(): boolean {
        const original = this.service.stubOriginals.get("networkConfirmations");
        if (original === undefined) return false;
        const queue = this.service.sm.blockQueueManager;
        queue.ingestBlockConfirmation =
            original as typeof queue.ingestBlockConfirmation;
        this.service.stubOriginals.delete("networkConfirmations");
        return true;
    }

    /**
     * Record the label and delay of every scheduled task; tasks whose label
     * starts with `suppressPrefix` are recorded and never run.
     */
    public stubRecordScheduledTasks(suppressPrefix?: string): boolean {
        const timeoutManager = this.service.sm.timeoutManager;
        if (!this.service.stubOriginals.has("scheduledTasks")) {
            this.service.stubOriginals.set(
                "scheduledTasks",
                timeoutManager.scheduleTask.bind(timeoutManager)
            );
        }
        const original = this.service.stubOriginals.get(
            "scheduledTasks"
        ) as typeof timeoutManager.scheduleTask;
        this.service.recordedScheduledTasks.length = 0;
        timeoutManager.scheduleTask = (task, delayMs, taskName = "unnamed") => {
            this.service.recordedScheduledTasks.push({ taskName, delayMs });
            if (suppressPrefix && taskName.startsWith(suppressPrefix)) {
                return {} as ReturnType<typeof setTimeout>;
            }
            return original(task, delayMs, taskName);
        };
        return true;
    }

    public getRecordedScheduledTasks(): {
        tasks: { taskName: string; delayMs: number }[];
    } {
        return {
            tasks: this.service.recordedScheduledTasks.map((entry) => ({
                ...entry
            }))
        };
    }

    public restoreRecordScheduledTasks(): boolean {
        const original = this.service.stubOriginals.get("scheduledTasks");
        if (original === undefined) return false;
        const timeoutManager = this.service.sm.timeoutManager;
        timeoutManager.scheduleTask =
            original as typeof timeoutManager.scheduleTask;
        this.service.stubOriginals.delete("scheduledTasks");
        return true;
    }

    /**
     * Suppress this peer's snapshot posting (it stays dispute-eligible
     * on-chain): its runtime posts and the harness's posts from it send
     * nothing, as if nothing could be posted yet. A reduction's adoption
     * post still runs.
     */
    public stubPostStateSnapshot(): boolean {
        const snapshotUpdateService = this.service.sm.snapshotUpdateService;
        const original = snapshotUpdateService.postStateSnapshotWait;
        if (!this.service.stubOriginals.has("postStateSnapshotWait"))
            this.service.stubOriginals.set("postStateSnapshotWait", original);
        snapshotUpdateService.postStateSnapshotWait = async (
            forkId,
            options
        ) =>
            options?.forkAdoptionOnly
                ? original.call(snapshotUpdateService, forkId, options)
                : undefined;
        Reflect.set(snapshotUpdateService, HARNESS_POST_SUPPRESSED, true);
        return true;
    }

    public restorePostStateSnapshot(): boolean {
        Reflect.deleteProperty(
            this.service.sm.snapshotUpdateService,
            HARNESS_POST_SUPPRESSED
        );
        return this.restoreStateSnapshotPost();
    }

    /**
     * Every state snapshot post of this peer is refused and lands nothing;
     * with `failure: "error"` each post instead fails with
     * `UNEXPECTED_SNAPSHOT_POST_FAILURE`, an error that is no chain refusal.
     */
    public failStateSnapshotPost(
        failure: "refusal" | "error" = "refusal"
    ): boolean {
        const snapshotUpdateService = this.service.sm.snapshotUpdateService;
        if (!this.service.stubOriginals.has("postStateSnapshotWait")) {
            this.service.stubOriginals.set(
                "postStateSnapshotWait",
                snapshotUpdateService.postStateSnapshotWait
            );
        }
        // the chain refuses every runtime post with a real refusal: it lands
        // nothing; a reduction's adoption post sends nothing. The harness's
        // own post (transition.postStateSnapshot) is not stubbed.
        snapshotUpdateService.postStateSnapshotWait = async (_, options) => {
            if (options?.forkAdoptionOnly) return undefined;
            if (failure === "error")
                throw new Error(UNEXPECTED_SNAPSHOT_POST_FAILURE);
            // a chain refusal the exit post expects: it lands nothing
            throw makeError("execution reverted", "CALL_EXCEPTION", {
                action: "estimateGas",
                data: String(
                    encodedCustomErrorRevert(
                        "RaceConditionPendingInboundNotConsumed"
                    )
                ),
                reason: null,
                transaction: { to: null, data: "0x" },
                invocation: null,
                revert: null
            });
        };
        return true;
    }

    public restoreStateSnapshotPost(): boolean {
        const original = this.service.stubOriginals.get(
            "postStateSnapshotWait"
        );
        if (original === undefined) return false;
        const snapshotUpdateService = this.service.sm.snapshotUpdateService;
        snapshotUpdateService.postStateSnapshotWait =
            original as typeof snapshotUpdateService.postStateSnapshotWait;
        this.service.stubOriginals.delete("postStateSnapshotWait");
        return true;
    }

    /**
     * Record whether a state install (`installLatestState`) runs from now on
     * (`wasUnsafeSetLatestStateCalled`); each still runs.
     */
    public stubRecordUnsafeSetLatestState(): boolean {
        const stateApplication = this.service.sm.stateApplicationService;
        if (!this.service.stubOriginals.has("unsafeSetLatestState")) {
            this.service.stubOriginals.set(
                "unsafeSetLatestState",
                stateApplication.installLatestState
            );
        }
        this.service.unsafeSetLatestStateCalled = false;
        const original = this.service.stubOriginals.get(
            "unsafeSetLatestState"
        ) as typeof stateApplication.installLatestState;
        stateApplication.installLatestState = async (install) => {
            this.service.unsafeSetLatestStateCalled = true;
            return original.call(stateApplication, install);
        };
        return true;
    }

    public wasUnsafeSetLatestStateCalled(): boolean {
        return this.service.unsafeSetLatestStateCalled;
    }

    public restoreUnsafeSetLatestState(): boolean {
        const original = this.service.stubOriginals.get("unsafeSetLatestState");
        if (original === undefined) return false;
        const stateApplication = this.service.sm.stateApplicationService;
        stateApplication.installLatestState =
            original as typeof stateApplication.installLatestState;
        this.service.stubOriginals.delete("unsafeSetLatestState");
        return true;
    }

    // ===== RPC-method stubs (wrap a service's createRPCMethods) =====

    /**
     * Make `spectateService.onSpectateRequest` always answer with a proof at
     * `staleBlockHeight`, regardless of what was requested (stale-proof guard).
     */
    public async stubSpectateStaleProof(
        staleBlockHeight: number
    ): Promise<boolean> {
        const service = this.p2pManager.localRpc.spectateService;
        const syncPayload = await service.generateSyncPayload({
            channelId: this.p2pManager.stateManager.channelId,
            blockHeight: staleBlockHeight
        });
        if (!syncPayload || isResponderSyncingResponse(syncPayload))
            throw new Error("stubSpectateStaleProof - no payload");
        const snapshot =
            syncPayload.milestoneSnapshots.at(-1) ??
            syncPayload.latestForkGenesisSnapshot;
        if (Number(snapshot.blockHeight) !== staleBlockHeight) {
            throw new Error(
                "Capture the stale proof before advancing beyond its height"
            );
        }
        // Capture a real proof now; later chain progress makes it stale.
        return this.stubSpectatePayload(
            Codec.encode(syncPayload, Type.SyncPayload) as string
        );
    }

    /**
     * Make `spectateService.onSpectateRequest` always answer with
     * `encodedSyncPayload` (a crafted proof); restore with restoreSpectateStaleProof.
     */
    public stubSpectatePayload(encodedSyncPayload: string): boolean {
        const service = this.p2pManager.localRpc.spectateService;
        if (!this.service.stubOriginals.has("spectateCreateRpcMethods")) {
            this.service.stubOriginals.set(
                "spectateCreateRpcMethods",
                service.createRPCMethods.bind(service)
            );
        }
        const original = this.service.stubOriginals.get(
            "spectateCreateRpcMethods"
        ) as typeof service.createRPCMethods;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            methods.onSpectateRequest = async () => ({ encodedSyncPayload });
            return methods;
        };
        return true;
    }

    public restoreSpectateStaleProof(): boolean {
        const original = this.service.stubOriginals.get(
            "spectateCreateRpcMethods"
        );
        if (original === undefined) return false;
        const service = this.p2pManager.localRpc.spectateService;
        service.createRPCMethods = original as typeof service.createRPCMethods;
        this.service.stubOriginals.delete("spectateCreateRpcMethods");
        return true;
    }

    /**
     * Make `spectateService.onSpectateRequest` answer with bytes that are NOT a
     * valid `Codec.encode(SyncPayload)`, so the spectator's decode throws and it
     * must abort/disconnect (junk-payload handling).
     */
    public stubSpectateJunkPayload(): boolean {
        const service = this.p2pManager.localRpc.spectateService;
        if (!this.service.stubOriginals.has("spectateCreateRpcMethods")) {
            this.service.stubOriginals.set(
                "spectateCreateRpcMethods",
                service.createRPCMethods.bind(service)
            );
        }
        const original = this.service.stubOriginals.get(
            "spectateCreateRpcMethods"
        ) as typeof service.createRPCMethods;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            methods.onSpectateRequest = async function (
                this: SpectateServiceRpcMethods
            ) {
                return { encodedSyncPayload: "0xdeadbeef" };
            };
            return methods;
        };
        return true;
    }

    public restoreSpectateJunkPayload(): boolean {
        return this.restoreSpectateStaleProof();
    }

    /**
     * Count incoming `onSpectateRequest` calls (still running the real handler),
     * resetting the counter on install. Lets a test assert that two concurrent
     * `sync()` calls for the same peer collapse to a single on-the-wire request.
     */
    public stubCountSpectateRequests(): boolean {
        const service = this.p2pManager.localRpc.spectateService;
        if (!this.service.stubOriginals.has("spectateCreateRpcMethods")) {
            this.service.stubOriginals.set(
                "spectateCreateRpcMethods",
                service.createRPCMethods.bind(service)
            );
        }
        this.service.spectateRequestCount = 0;
        this.service.spectateRequestedHeights = [];
        // Count the installed response behavior, including a staged invalid response.
        const original = service.createRPCMethods.bind(service);
        const stubService = this.service;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            const realOnSpectateRequest =
                methods.onSpectateRequest.bind(methods);
            methods.onSpectateRequest = (syncRequest: SyncRequest) => {
                stubService.spectateRequestCount++;
                stubService.spectateRequestedHeights.push(
                    syncRequest.blockHeight ?? null
                );
                return realOnSpectateRequest(syncRequest);
            };
            return methods;
        };
        return true;
    }

    public getSpectateRequestCount(): number {
        return this.service.spectateRequestCount;
    }

    /** The height each counted request named, in order; null: open-ended. */
    public getSpectateRequestedHeights(): (number | null)[] {
        return this.service.spectateRequestedHeights;
    }

    /**
     * Record every address this peer blacklists (still blacklisting it),
     * clearing the record on install.
     */
    public stubRecordBlacklists(): boolean {
        const pm = this.p2pManager;
        if (!this.service.stubOriginals.has("recordBlacklists"))
            this.service.stubOriginals.set(
                "recordBlacklists",
                pm.disconnectAndBlacklistPeerByEvmAddress
            );
        const original = this.service.stubOriginals.get(
            "recordBlacklists"
        ) as typeof pm.disconnectAndBlacklistPeerByEvmAddress;
        this.service.recordedBlacklists = [];
        const stubService = this.service;
        pm.disconnectAndBlacklistPeerByEvmAddress = (...args) => {
            stubService.recordedBlacklists.push(args[0]);
            return original.apply(pm, args);
        };
        return true;
    }

    public getRecordedBlacklists(): Address[] {
        return this.service.recordedBlacklists;
    }

    public restoreRecordBlacklists(): boolean {
        const original = this.service.stubOriginals.get("recordBlacklists");
        if (original === undefined) return false;
        const pm = this.p2pManager;
        pm.disconnectAndBlacklistPeerByEvmAddress =
            original as typeof pm.disconnectAndBlacklistPeerByEvmAddress;
        this.service.stubOriginals.delete("recordBlacklists");
        return true;
    }

    public restoreCountSpectateRequests(): boolean {
        return this.restoreSpectateStaleProof();
    }

    /** Make join-signature requests fail at the responder. */
    public stubFailJoinSignatureRequests(): boolean {
        const service = this.p2pManager.localRpc.joinChannelService;
        if (!this.service.stubOriginals.has("joinSignatureCreateRpcMethods")) {
            this.service.stubOriginals.set(
                "joinSignatureCreateRpcMethods",
                service.createRPCMethods.bind(service)
            );
        }
        const original = this.service.stubOriginals.get(
            "joinSignatureCreateRpcMethods"
        ) as typeof service.createRPCMethods;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            methods.requestJoinSignature = async function (
                this: JoinChannelRpcMethods
            ) {
                throw new Error("stubbed join-signature failure");
            };
            return methods;
        };
        return true;
    }

    /** Return the joiner's signature instead of the responder's signature. */
    public stubWrongJoinSignatureSigner(): boolean {
        const service = this.p2pManager.localRpc.joinChannelService;
        if (!this.service.stubOriginals.has("joinSignatureCreateRpcMethods")) {
            this.service.stubOriginals.set(
                "joinSignatureCreateRpcMethods",
                service.createRPCMethods.bind(service)
            );
        }
        const original = this.service.stubOriginals.get(
            "joinSignatureCreateRpcMethods"
        ) as typeof service.createRPCMethods;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            const realRequest = methods.requestJoinSignature.bind(methods);
            methods.requestJoinSignature = async (
                encodedSignedJoinChannel: string
            ) => {
                const { snapshotHash } = await realRequest(
                    encodedSignedJoinChannel
                );
                const signedJoinChannel = Codec.decode(
                    encodedSignedJoinChannel,
                    Type.SignedJoinChannel
                );
                return {
                    signature: String(signedJoinChannel.signature),
                    snapshotHash
                };
            };
            return methods;
        };
        return true;
    }

    /** Answer every join-signature request with `null` instead of a signature. */
    public stubEmptyJoinSignatureAnswer(): boolean {
        const service = this.p2pManager.localRpc.joinChannelService;
        if (!this.service.stubOriginals.has("joinSignatureCreateRpcMethods")) {
            this.service.stubOriginals.set(
                "joinSignatureCreateRpcMethods",
                service.createRPCMethods.bind(service)
            );
        }
        const original = this.service.stubOriginals.get(
            "joinSignatureCreateRpcMethods"
        ) as typeof service.createRPCMethods;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            methods.requestJoinSignature = async () =>
                null as unknown as JoinCountersignature;
            return methods;
        };
        return true;
    }

    /** Count join-signature requests while still running the real handler. */
    public stubCountJoinSignatureRequests(): boolean {
        const service = this.p2pManager.localRpc.joinChannelService;
        if (!this.service.stubOriginals.has("joinSignatureCreateRpcMethods")) {
            this.service.stubOriginals.set(
                "joinSignatureCreateRpcMethods",
                service.createRPCMethods.bind(service)
            );
        }
        this.service.joinSignatureRequestCount = 0;
        const original = this.service.stubOriginals.get(
            "joinSignatureCreateRpcMethods"
        ) as typeof service.createRPCMethods;
        const stubService = this.service;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            const realRequest = methods.requestJoinSignature.bind(methods);
            methods.requestJoinSignature = (...args) => {
                stubService.joinSignatureRequestCount++;
                return realRequest(...args);
            };
            return methods;
        };
        return true;
    }

    public getJoinSignatureRequestCount(): number {
        return this.service.joinSignatureRequestCount;
    }

    public restoreJoinSignatureRequests(): boolean {
        const original = this.service.stubOriginals.get(
            "joinSignatureCreateRpcMethods"
        );
        if (original === undefined) return false;
        const service = this.p2pManager.localRpc.joinChannelService;
        service.createRPCMethods = original as typeof service.createRPCMethods;
        this.service.stubOriginals.delete("joinSignatureCreateRpcMethods");
        return true;
    }

    /**
     * Replace `isForkDisputedService.onDisputeAcknowledgmentRequest` with a
     * no-op that records it was called (queried via `wasDisputeAckRequestCalled`).
     */
    public stubRecordDisputeAckRequest(): boolean {
        const service = this.p2pManager.localRpc.isForkDisputedService;
        if (!this.service.stubOriginals.has("disputeAckCreateRpcMethods")) {
            this.service.stubOriginals.set(
                "disputeAckCreateRpcMethods",
                service.createRPCMethods.bind(service)
            );
        }
        this.service.disputeAckRequestCalled = false;
        const original = this.service.stubOriginals.get(
            "disputeAckCreateRpcMethods"
        ) as typeof service.createRPCMethods;
        const stubService = this.service;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            methods.onDisputeAcknowledgmentRequest = async function (
                this: IsForkDisputedRpcMethods
            ): Promise<boolean> {
                stubService.disputeAckRequestCalled = true;
                return false;
            };
            return methods;
        };
        return true;
    }

    public wasDisputeAckRequestCalled(): boolean {
        return this.service.disputeAckRequestCalled;
    }

    public restoreRecordDisputeAckRequest(): boolean {
        const original = this.service.stubOriginals.get(
            "disputeAckCreateRpcMethods"
        );
        if (original === undefined) return false;
        const service = this.p2pManager.localRpc.isForkDisputedService;
        service.createRPCMethods = original as typeof service.createRPCMethods;
        this.service.stubOriginals.delete("disputeAckCreateRpcMethods");
        return true;
    }

    /**
     * Make handshake never complete, and install a recording
     * `HandshakeCompletedGuard` on this peer's `spectateService` so an incoming
     * spectate RPC is blocked (queried via `wasSpectateGuardBlocked`).
     */
    public stubBlockHandshakeAndRecordSpectateGuard(): boolean {
        const initHandshakeService =
            this.p2pManager.localRpc.initHandshakeService;
        if (!this.service.stubOriginals.has("blockedInitHandshake")) {
            this.service.stubOriginals.set(
                "blockedInitHandshake",
                initHandshakeService.initHandshake
            );
        }
        initHandshakeService.initHandshake = () => {};

        const spectateService = this.p2pManager.localRpc.spectateService;
        this.service.spectateGuardBlocked = false;
        const stubService = this.service;
        // `guards` is protected on ANetworkRpcService; cast to install a test guard.
        (spectateService as unknown as { guards: unknown[] }).guards = [
            new HandshakeCompletedGuard(spectateService, {
                onFailure: () => {
                    stubService.spectateGuardBlocked = true;
                }
            })
        ];
        return true;
    }

    public wasSpectateGuardBlocked(): boolean {
        return this.service.spectateGuardBlocked;
    }

    public async sendSpectateRequestOverCapturedHandshakeTransport(
        channelId: string,
        initTime: number
    ): Promise<string> {
        const transport = this.service.capturedInitHandshakeTransport;
        if (!transport) throw new Error("no captured handshake transport");
        try {
            await this.p2pManager.rpcRouter.sendRpcRequest(
                {
                    service: "spectateService",
                    method: "onSpectateRequest",
                    params: [{ channelId, initTime }]
                },
                transport,
                {
                    timeoutMs: protocolEventTimeoutMs(
                        this.p2pManager.stateManager.timeConfig
                    )
                }
            );
            return "resolved";
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    }

    public restoreBlockedHandshake(): boolean {
        const original = this.service.stubOriginals.get("blockedInitHandshake");
        if (original === undefined) return false;
        const service = this.p2pManager.localRpc.initHandshakeService;
        service.initHandshake = original as typeof service.initHandshake;
        this.service.stubOriginals.delete("blockedInitHandshake");
        return true;
    }

    /** Record calls to the runtime abort owner while preserving its behavior. */
    public stubRecordAbort(): boolean {
        const stateManager = this.p2pManager.stateManager;
        if (!this.service.stubOriginals.has("stateManagerAbort")) {
            this.service.stubOriginals.set(
                "stateManagerAbort",
                stateManager.abort.bind(stateManager)
            );
        }
        this.service.abortCalled = false;
        const original = this.service.stubOriginals.get(
            "stateManagerAbort"
        ) as typeof stateManager.abort;
        const stubService = this.service;
        stateManager.abort = () => {
            stubService.abortCalled = true;
            return original();
        };
        return true;
    }

    public wasAbortCalled(): boolean {
        return this.service.abortCalled;
    }

    /**
     * Hold this peer's next runtime abort so its host stays readable; the
     * abort runs on `releaseHeldAbort`. An abort while one is held adds
     * nothing, as after a real abort; one after the release runs at once.
     */
    public stubHoldNextAbort(): boolean {
        const sm = this.service.sm;
        const abort = sm.abort.bind(sm);
        let held = false;
        sm.abort = () => {
            if (this.isAbortHeld()) return;
            if (held) return abort();
            held = true;
            this.service.heldAbort = abort;
        };
        return true;
    }

    public isAbortHeld(): boolean {
        return this.service.heldAbort !== undefined;
    }

    /**
     * Capture the transport this peer initiates a handshake over (its outbound
     * `initHandshake`), recording it on the service so a test can send an RPC
     * over a pre-handshake transport (read via `execOnHost`). Runs the original.
     */
    public stubCaptureInitHandshakeTransport(): boolean {
        const service = this.p2pManager.localRpc.initHandshakeService;
        if (!this.service.stubOriginals.has("captureInitHandshake")) {
            this.service.stubOriginals.set(
                "captureInitHandshake",
                service.initHandshake
            );
        }
        const original = this.service.stubOriginals.get(
            "captureInitHandshake"
        ) as typeof service.initHandshake;
        const stubService = this.service;
        service.initHandshake = (transport) => {
            stubService.capturedInitHandshakeTransport = transport;
            return original.call(service, transport);
        };
        return true;
    }

    /**
     * Make this peer answer handshake challenges (`onInitHandshakeRequest`) with
     * a faulty response so the *initiator* rejects it:
     * - `responseTimeOffsetSeconds` skews the returned `responseTime` so the
     *   initiator's response-timestamp check fails.
     * - `delayMs` delays the reply; only a delay that exceeds the initiator's
     *   request window (agreementTime) makes its `.request(...)` time out — a
     *   small delay just slows a still-successful response.
     * - `corruptSignature` replaces the signature with undecodable bytes so the
     *   initiator's `ethers.verifyMessage` throws.
     * The real handler still runs first (validates + signs), so only the reply
     * is corrupted.
     */
    public stubHandshakeResponse(
        delayMs: number,
        responseTimeOffsetSeconds: number,
        corruptSignature: boolean
    ): boolean {
        const service = this.p2pManager.localRpc.initHandshakeService;
        if (!this.service.stubOriginals.has("initHandshakeCreateRpcMethods")) {
            this.service.stubOriginals.set(
                "initHandshakeCreateRpcMethods",
                service.createRPCMethods.bind(service)
            );
        }
        const original = this.service.stubOriginals.get(
            "initHandshakeCreateRpcMethods"
        ) as typeof service.createRPCMethods;
        const realRequest =
            InitHandshakeRpcMethods.prototype.onInitHandshakeRequest;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            methods.onInitHandshakeRequest = async function (
                this: InitHandshakeRpcMethods,
                challengeHash: Hash,
                time: Timestamp
            ) {
                const response = await realRequest.call(
                    this,
                    challengeHash,
                    time
                );
                if (responseTimeOffsetSeconds) {
                    response.responseTime += responseTimeOffsetSeconds;
                }
                if (corruptSignature) {
                    response.signature = "0x00";
                }
                if (delayMs > 0) {
                    await sleep(delayMs);
                }
                return response;
            };
            return methods;
        };
        return true;
    }

    /**
     * Skew the request time this peer sends in its own handshake challenges by
     * `offsetSeconds`, as a peer with a wrong clock would. Only the outgoing
     * request is touched; the local clock stays correct.
     */
    public stubHandshakeRequestSkew(offsetSeconds: number): boolean {
        const p2pManager = this.p2pManager;
        if (!this.service.stubOriginals.has("handshakeRequestSkew")) {
            this.service.stubOriginals.set(
                "handshakeRequestSkew",
                p2pManager.remoteRpc
            );
        }
        const original = this.service.stubOriginals.get(
            "handshakeRequestSkew"
        ) as typeof p2pManager.remoteRpc;
        // Own-property overrides over the real proxy: every other service and
        // endpoint still resolves through the original.
        const handshake = original.initHandshakeService;
        const skewedHandshake = Object.create(handshake, {
            onInitHandshakeRequest: {
                value: (challengeHash: Hash, time: Timestamp) =>
                    handshake.onInitHandshakeRequest(
                        challengeHash,
                        time + offsetSeconds
                    )
            }
        }) as typeof handshake;
        p2pManager.remoteRpc = Object.create(original, {
            initHandshakeService: { value: skewedHandshake }
        }) as typeof original;
        return true;
    }

    public restoreHandshakeRequestSkew(): boolean {
        const original = this.service.stubOriginals.get("handshakeRequestSkew");
        if (original === undefined) return false;
        this.p2pManager.remoteRpc =
            original as typeof this.p2pManager.remoteRpc;
        this.service.stubOriginals.delete("handshakeRequestSkew");
        return true;
    }

    /**
     * Ignore every handshake acknowledgement this peer receives, so its own
     * acknowledgement timeout fires for each handshake it verified.
     */
    public stubDropHandshakeAcks(): boolean {
        const service = this.p2pManager.localRpc.initHandshakeService;
        if (!this.service.stubOriginals.has("dropHandshakeAcks")) {
            this.service.stubOriginals.set(
                "dropHandshakeAcks",
                service.createRPCMethods.bind(service)
            );
        }
        const original = this.service.stubOriginals.get(
            "dropHandshakeAcks"
        ) as typeof service.createRPCMethods;
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original(transport);
            methods.onInitHandshakeAck = async () => {};
            return methods;
        };
        return true;
    }

    public restoreDropHandshakeAcks(): boolean {
        const original = this.service.stubOriginals.get("dropHandshakeAcks");
        if (original === undefined) return false;
        const service = this.p2pManager.localRpc.initHandshakeService;
        service.createRPCMethods = original as typeof service.createRPCMethods;
        this.service.stubOriginals.delete("dropHandshakeAcks");
        return true;
    }

    /**
     * Park this peer's opening after it signed it, so a signed attempt can be
     * aborted before the channel lands on chain. `send` parks the transaction
     * after its simulation passed; `simulate` parks the simulation, so the
     * chain can move before it runs. Every step is recorded and every sent
     * opening counted from this call until `restoreOpeningSubmission`.
     */
    public stubHoldOpeningSubmission(
        step: "send" | "simulate" = "send"
    ): boolean {
        const service = this.p2pManager.localRpc.openChannelNegotiationService;
        // Both steps are private on the service; the stub patches them by name.
        const target = service as unknown as Record<
            "submitOpening" | "simulateOpening",
            (...parameters: unknown[]) => Promise<unknown>
        >;
        const stubService = this.service;
        stubService.openingHoldStep = step;
        stubService.openingSubmissionRejections = [];
        stubService.openingTransactionHashes = [];
        const recordRejection = (error: unknown) =>
            stubService.openingSubmissionRejections.push(
                tryDecodeCustomError(error)?.name ?? "undecoded"
            );
        const patch = (
            name: "submitOpening" | "simulateOpening",
            patchStep: "send" | "simulate",
            onResult: (result: unknown) => void
        ) => {
            const key =
                name === "submitOpening"
                    ? "openingSubmission"
                    : "openingSimulation";
            if (!stubService.stubOriginals.has(key)) {
                stubService.stubOriginals.set(key, target[name]);
            }
            const original = stubService.stubOriginals.get(
                key
            ) as (typeof target)[typeof name];
            target[name] = async (...parameters: unknown[]) => {
                if (stubService.openingHoldStep === patchStep) {
                    await new Promise<void>((resolve) => {
                        stubService.heldOpeningSubmissions.push(resolve);
                    });
                }
                // Record-only: the real step and its outcome still reach the
                // service unchanged.
                try {
                    const result = await original.apply(service, parameters);
                    onResult(result);
                    return result;
                } catch (error) {
                    recordRejection(error);
                    throw error;
                }
            };
        };
        // the simulation returns the revert it met; one after the send only
        // reads the reason of a mined failure, which is recorded below
        patch("simulateOpening", "simulate", (revert) => {
            if (
                revert !== undefined &&
                stubService.openingTransactionHashes.length === 0
            )
                recordRejection(revert);
        });
        patch("submitOpening", "send", (tx) => {
            const { hash } = tx as ContractTransactionResponse;
            stubService.openingTransactionHashes.push(hash);
            DetachedPromises.collect(
                stubService.recordMinedOpeningRejection(hash)
            );
        });
        return true;
    }

    public getOpeningTransactionsSent(): number {
        return this.service.openingTransactionHashes.length;
    }

    public getOpeningTransactionHashes(): string[] {
        return [...this.service.openingTransactionHashes];
    }

    public getHeldOpeningSubmissionCount(): number {
        return this.service.heldOpeningSubmissions.length;
    }

    public getShortOpeningDeadline(): Timestamp | null {
        return this.service.shortOpeningDeadline;
    }

    public getOpeningSubmissionRejections(): string[] {
        return [...this.service.openingSubmissionRejections];
    }

    /**
     * Make this proposer's next opening terms expire `remainingSeconds` from
     * now instead of the full opening window. The clock read that derives the
     * deadline directly follows `buildOpeningData`, so the offset applies to
     * that one read only; the peer's expiry observation runs on the real clock.
     */
    public stubShortOpeningDeadline(remainingSeconds: number): boolean {
        const stubService = this.service;
        this.service.shiftClockReadAfterOpeningData(
            remainingSeconds - OPEN_CHANNEL_DEADLINE_SECONDS,
            (shiftedNow) => {
                stubService.shortOpeningDeadline =
                    shiftedNow + OPEN_CHANNEL_DEADLINE_SECONDS;
            }
        );
        return true;
    }

    /**
     * Make this receiver accept, for its next opening proposal only, a
     * deadline that leaves `minimumSeconds` instead of the protocol minimum.
     * The clock read that sets the deadline bounds directly follows
     * `buildOpeningData`, so the offset applies to that one read only; the
     * peer's expiry observation runs on the real clock.
     */
    public stubLowerOpeningMinimumWindow(minimumSeconds: number): boolean {
        this.service.shiftClockReadAfterOpeningData(
            minimumSeconds - OPEN_CHANNEL_MIN_REMAINING_SECONDS
        );
        return true;
    }

    /**
     * Stop holding and let the parked opening steps proceed. The record
     * wrappers stay until `restoreOpeningSubmission`, so later steps are
     * still recorded and counted.
     */
    public releaseOpeningSubmission(): number {
        this.service.openingHoldStep = undefined;
        const held = this.service.heldOpeningSubmissions.splice(0);
        for (const release of held) release();
        return held.length;
    }

    /** Release any parked step and restore the real opening steps. */
    public restoreOpeningSubmission(): number {
        const released = this.releaseOpeningSubmission();
        const service = this.p2pManager.localRpc.openChannelNegotiationService;
        for (const [name, key] of [
            ["submitOpening", "openingSubmission"],
            ["simulateOpening", "openingSimulation"]
        ] as const) {
            const original = this.service.stubOriginals.get(key);
            if (original === undefined) continue;
            Reflect.set(service, name, original);
            this.service.stubOriginals.delete(key);
        }
        return released;
    }

    public restoreHandshakeResponse(): boolean {
        const original = this.service.stubOriginals.get(
            "initHandshakeCreateRpcMethods"
        );
        if (original === undefined) return false;
        const service = this.p2pManager.localRpc.initHandshakeService;
        service.createRPCMethods = original as typeof service.createRPCMethods;
        this.service.stubOriginals.delete("initHandshakeCreateRpcMethods");
        return true;
    }

    // Reduction-race staging (hold / release / record).
    // Staging for tests that must outrun a peer's own fork transition: hold
    // all three reduction entry points (the reduction-* timers, the
    // StateSnapshotUpdated handler, and the DisputeReducedResultCommitted
    // handler — the latter reduces on the spot once the challenge period has
    // expired), then release/replay once the race is staged.

    /**
     * Capture timer tasks whose name starts with `prefix` instead of
     * scheduling them. Holds for different prefixes chain; each is released
     * by its own restore call.
     */
    public stubHoldScheduledTasks(prefix: string): boolean {
        return this.service.stubHoldScheduledTasks(prefix);
    }

    /** Held task count for `prefix` so far. */
    public getHeldScheduledTaskCount(prefix: string): number {
        return this.service.getHeldScheduledTaskCount(prefix);
    }

    /** Held tasks for `prefix` their owner cancelled so far. */
    public getCancelledHeldScheduledTaskCount(prefix: string): number {
        return this.service.getCancelledHeldScheduledTaskCount(prefix);
    }

    /**
     * Restore scheduling for `prefix`; optionally run the held tasks
     * (fire-and-forget).
     */
    public restoreHeldScheduledTasks(
        prefix: string,
        runHeld: boolean
    ): boolean {
        return this.service.restoreHeldScheduledTasks(prefix, runHeld);
    }

    /**
     * Restore scheduling for `prefix`, run its held tasks and wait for each to
     * finish. Like TimeoutManager.scheduleTask, a failing task does not reject
     * the call; its error is returned so the caller can require a clean run.
     */
    public async runHeldScheduledTasks(
        prefix: string
    ): Promise<{ ran: number; errors: string[] }> {
        return this.service.runHeldScheduledTasks(prefix);
    }

    /**
     * Run the oldest held task for `prefix` its owner has not cancelled, wait
     * for it to finish and remove it; the hold stays, so later tasks of the
     * prefix stay held. Like `runHeldScheduledTasks`, a failing task does not
     * reject the call: its error is returned.
     */
    public async runNextHeldScheduledTask(
        prefix: string
    ): Promise<{ ran: number; errors: string[] }> {
        return this.service.runNextHeldScheduledTask(prefix);
    }
    /**
     * Count this runtime's streamed chain logs and arm one timer task due
     * after `timerDelayMs`; read with `getRuntimeCallbacks`.
     */
    public observeRuntimeCallbacks(timerDelayMs: number): boolean {
        this.service.observeRuntimeCallbacks(timerDelayMs);
        return true;
    }

    public getRuntimeCallbacks(): { timer: number; chainLogs: number } {
        return { ...this.service.runtimeCallbacks! };
    }

    /** Collect one detached promise that rejects on `rejectHeldDetachedWork`. */
    public collectHeldDetachedWork(): boolean {
        this.service.collectHeldDetachedWork();
        return true;
    }

    public rejectHeldDetachedWork(message: string): boolean {
        this.service.heldDetachedWorkReject?.(new Error(message));
        return true;
    }

    /** Report one double signature in this runtime's realm. */
    public recoverDoubleSignature(): boolean {
        this.service.recoverDoubleSignature();
        return true;
    }

    /** Hold one running timeout-manager task until that manager's dispose starts. */
    public holdScheduledTaskUntilDispose(): boolean {
        this.service.holdScheduledTaskUntilDispose();
        return true;
    }

    public getDisposeWaitTask(): { entered: number } {
        return this.service.getDisposeWaitTask();
    }

    public holdJoinThresholdRead(): boolean {
        this.service.holdJoinThresholdRead();
        return true;
    }
    public getJoinThresholdReadEntered(): number {
        return this.service.getJoinThresholdReadEntered();
    }
    public failNextJoinThresholdRead(): boolean {
        this.service.failNextJoinThresholdRead();
        return true;
    }

    public holdJoinSignatureResponses(): boolean {
        this.service.holdJoinSignatureResponses();
        return true;
    }
    public getJoinSignatureResponsesEntered(): number {
        return this.service.getJoinSignatureResponsesEntered();
    }
    public releaseJoinSignatureResponses(): boolean {
        this.service.releaseJoinSignatureResponses();
        return true;
    }
    public releaseJoinThresholdRead(): boolean {
        this.service.releaseJoinThresholdRead();
        return true;
    }

    public recordCollectAndJoinEntries(): boolean {
        this.service.recordCollectAndJoinEntries();
        return true;
    }
    public getCollectAndJoinEntered(): number {
        return this.service.getCollectAndJoinEntered();
    }

    public holdJoinRetryEligibilityRead(): boolean {
        this.service.holdJoinRetryEligibilityRead();
        return true;
    }

    public holdJoinCollectionResult(): boolean {
        this.service.holdJoinCollectionResult();
        return true;
    }
    public getJoinCollectionResultEntered(): number {
        return this.service.getJoinCollectionResultEntered();
    }
    /**
     * Abort the runtime after this request answers, then release the held
     * join collection result into the disposed runtime; the teardown waits
     * for the recorded top-up to settle.
     */
    public abortReleasingJoinCollectionResult(): boolean {
        this.service.abortReleasingJoinCollectionResult();
        return true;
    }
    public getJoinRetryEligibilityReadEntered(): number {
        return this.service.getJoinRetryEligibilityReadEntered();
    }
    public releaseJoinRetryEligibilityRead(): boolean {
        this.service.releaseJoinRetryEligibilityRead();
        return true;
    }

    public holdJoinRetryDecision(): boolean {
        this.service.holdJoinRetryDecision();
        return true;
    }
    public getJoinRetryDecisionRefusals(): (string | null)[] {
        return this.service.getJoinRetryDecisionRefusals();
    }
    public releaseJoinRetryDecision(): boolean {
        this.service.releaseJoinRetryDecision();
        return true;
    }

    public recordPublishedSnapshots(): boolean {
        this.service.recordPublishedSnapshots();
        return true;
    }
    public getLastPublishedSnapshotHash(): Hash | null {
        return this.service.getLastPublishedSnapshotHash();
    }
    public restorePublishedSnapshots(): boolean {
        this.service.restorePublishedSnapshots();
        return true;
    }

    public holdClockOffset(seconds: number): boolean {
        this.service.holdClockOffset(seconds);
        return true;
    }

    public releaseClockOffset(): boolean {
        this.service.releaseClockOffset();
        return true;
    }

    public recordSyncRejections(): boolean {
        this.service.recordSyncRejections();
        return true;
    }

    public restoreRecordedSyncRejections(): string[] {
        return this.service.restoreRecordedSyncRejections();
    }

    public recordSyncFinalityReads(): boolean {
        this.service.recordSyncFinalityReads();
        return true;
    }

    public restoreSyncFinalityReads(): boolean {
        this.service.restoreSyncFinalityReads();
        return true;
    }

    public getSyncFinalityReadWidths(): number[] {
        return this.service.getSyncFinalityReadWidths();
    }

    public recordChainCalls(): boolean {
        this.service.recordChainCalls();
        return true;
    }

    public getRecordedChainCalls(): string[] {
        return this.service.getRecordedChainCalls();
    }

    public restoreChainCalls(): boolean {
        this.service.restoreChainCalls();
        return true;
    }

    public recordChainFollows(): boolean {
        this.service.recordChainFollows();
        return true;
    }

    public getRecordedChainFollows(): RecordedChainFollow[] {
        return this.service.getRecordedChainFollows();
    }

    public restoreChainFollows(): boolean {
        this.service.restoreChainFollows();
        return true;
    }

    public recordChainMembershipReads(hold = false): boolean {
        this.service.recordChainMembershipReads(hold);
        return true;
    }

    public getChainMembershipReadCount(): number {
        return this.service.getChainMembershipReadCount();
    }

    public restoreChainMembershipReads(): boolean {
        this.service.restoreChainMembershipReads();
        return true;
    }

    /** Record each `isSignerOnChain` answer and each `dropMembership` call; both still run. */
    public recordMembershipEndChecks(): boolean {
        this.service.recordMembershipEndChecks();
        return true;
    }

    /** The next `times` `isSignerOnChain` reads get no answer (or, with `isOtherError`, a refusal of the chain access, which is no read failure); the reads after them run. */
    public failNextSignerOnChainReads(
        times: number,
        isOtherError = false
    ): boolean {
        this.service.failNextSignerOnChainReads(times, isOtherError);
        return true;
    }

    public getMembershipEndChecks(): {
        signerOnChainAnswers: boolean[];
        failedSignerOnChainReads: number;
        dropCount: number;
    } {
        return this.service.getMembershipEndChecks();
    }

    /** Hold this responder's next sync answer at its window computation, after its finality read. */
    public holdServedWindowComputation(): boolean {
        this.service.holdServedWindowComputation();
        return true;
    }

    public getServedWindowComputationEntered(): number {
        return this.service.getServedWindowComputationEntered();
    }

    public releaseServedWindowComputation(): boolean {
        this.service.releaseServedWindowComputation();
        return true;
    }

    public holdSyncInstall(isHeldAfterInstall = false): boolean {
        this.service.holdSyncInstall(isHeldAfterInstall);
        return true;
    }

    /** Hold the signing and relay of the first block a sync's install made canonical. */
    public holdStagedCommitEffects(): boolean {
        this.service.holdStagedCommitEffects();
        return true;
    }

    public getStagedCommitEffectEntered(): number {
        return this.service.getStagedCommitEffectEntered();
    }

    public releaseStagedCommitEffects(): boolean {
        this.service.releaseStagedCommitEffects();
        return true;
    }

    public restoreStagedCommitEffectHold(): boolean {
        this.service.restoreStagedCommitEffectHold();
        return true;
    }

    public recordFinalSnapshotPosts(): boolean {
        this.service.recordFinalSnapshotPosts();
        return true;
    }

    public getFinalSnapshotPostRecords(): FinalSnapshotPostRecord[] {
        return this.service.getFinalSnapshotPostRecords();
    }

    public restoreFinalSnapshotPostRecording(): boolean {
        this.service.restoreFinalSnapshotPostRecording();
        return true;
    }

    /**
     * Hold the next final snapshot post at its preparation's first chain
     * read; with `releaseFailure`, the released read fails with it.
     */
    public holdFinalSnapshotPostPreparation(
        releaseFailure: string | null = null
    ): boolean {
        this.service.holdFinalSnapshotPostPreparation(releaseFailure);
        return true;
    }

    public getFinalSnapshotPostPreparationEntered(): number {
        return this.service.getFinalSnapshotPostPreparationEntered();
    }

    public restoreFinalSnapshotPostPreparationHold(): boolean {
        this.service.restoreFinalSnapshotPostPreparationHold();
        return true;
    }

    /** Hold the next final snapshot post's result after the post ran to its end. */
    public holdFinalSnapshotPostSettlement(): boolean {
        this.service.holdFinalSnapshotPostSettlement();
        return true;
    }

    public getFinalSnapshotPostSettlementEntered(): number {
        return this.service.getFinalSnapshotPostSettlementEntered();
    }

    public restoreFinalSnapshotPostSettlementHold(): boolean {
        this.service.restoreFinalSnapshotPostSettlementHold();
        return true;
    }

    public getSyncInstallEntered(): number {
        return this.service.getSyncInstallEntered();
    }

    public releaseSyncInstall(): boolean {
        this.service.releaseSyncInstall();
        return true;
    }

    public recordSyncReductionWindows(): boolean {
        this.service.recordSyncReductionWindows();
        return true;
    }

    public getSyncReductionWindows() {
        return this.service.getSyncReductionWindows();
    }

    public restoreSyncReductionWindows(): boolean {
        this.service.restoreSyncReductionWindows();
        return true;
    }

    /** Capture `reduction-*` timer tasks instead of scheduling them. */
    public stubHoldReductionTasks(): boolean {
        return this.stubHoldScheduledTasks("reduction-");
    }

    /** Restore scheduling; optionally run the held tasks (fire-and-forget). */
    public restoreReductionTasks(runHeld: boolean): boolean {
        return this.restoreHeldScheduledTasks("reduction-", runHeld);
    }

    // Reduction genesis application control: pause or fail one VM call made by
    // the real reduction-specific application. The wrapped application raises
    // an "active" flag for its duration so the general application path stays
    // untouched; every other collaborator is real.

    public holdReductionGenesisApplication(
        control: ReductionApplicationControl
    ): boolean {
        // The control arrives as JSON over the RPC port; the discriminants
        // are checked here, before any wrapper is restored or installed.
        const keys =
            typeof control === "object" && control !== null
                ? Object.keys(control).sort()
                : [];
        const validAt =
            control?.outcome === "hold"
                ? ["setState", "getParticipants", "getNextToWrite"]
                : control?.outcome === "reject"
                  ? ["getParticipants", "getNextToWrite"]
                  : [];
        if (keys.join(",") !== "at,outcome" || !validAt.includes(control.at)) {
            throw new Error(
                `Invalid reduction application control: ${JSON.stringify(control)}`
            );
        }
        this.service.restoreReductionApplication();
        const sm = this.service.sm;
        const application = sm.stateApplicationService;
        const diamond = sm.diamondStateMachine;
        const gate = this.service.createGate();
        this.service.reductionApplicationGate = gate;
        this.service.reductionApplicationControl = control;
        this.service.reductionApplicationEntered = 0;

        const originalApplication =
            application.installReductionGenesis.bind(application);
        this.service.stubOriginals.set(
            "reductionApplication",
            originalApplication
        );
        const context = this.service.reductionApplicationContext;
        application.installReductionGenesis = (...parameters) =>
            context.run(true, () => originalApplication(...parameters));

        const intercept = async (at: ReductionApplicationControl["at"]) => {
            const active = this.service.reductionApplicationControl;
            if (!context.getStore() || !active || active.at !== at) {
                return;
            }
            gate.entered += 1;
            this.service.reductionApplicationEntered += 1;
            if (active.outcome === "reject") {
                // One-shot: the next call of the same read runs for real.
                this.service.reductionApplicationControl = undefined;
                throw new Error(REDUCTION_GENESIS_READ_FAILURE);
            }
            await gate.gate;
        };

        const originalSetState = diamond.setState.bind(diamond);
        this.service.stubOriginals.set(
            "reductionApplicationSetState",
            originalSetState
        );
        diamond.setState = async (...parameters) => {
            const result = await originalSetState(...parameters);
            await intercept("setState");
            return result;
        };
        const originalGetParticipants = diamond.getParticipants.bind(diamond);
        this.service.stubOriginals.set(
            "reductionApplicationGetParticipants",
            originalGetParticipants
        );
        diamond.getParticipants = async () => {
            await intercept("getParticipants");
            return originalGetParticipants();
        };
        const originalGetNextToWrite = diamond.getNextToWrite.bind(diamond);
        this.service.stubOriginals.set(
            "reductionApplicationGetNextToWrite",
            originalGetNextToWrite
        );
        diamond.getNextToWrite = async () => {
            await intercept("getNextToWrite");
            return originalGetNextToWrite();
        };
        return true;
    }

    public getHeldReductionGenesisApplicationCount(): number {
        return this.service.reductionApplicationEntered;
    }

    /** Whether the reduction application wrappers are currently installed. */
    public isReductionGenesisApplicationHeld(): boolean {
        return this.service.stubOriginals.has("reductionApplication");
    }

    public restoreReductionGenesisApplication(): boolean {
        this.service.restoreReductionApplication();
        return true;
    }

    /**
     * Pause one reduction attempt after its completion exists: at the
     * executor attempt (before any executor work) or at candidate computation
     * (before the terminal outbound block is persisted).
     */
    public holdReductionAttempt(
        at: ReductionAttemptHoldPoint,
        resumeWith: ReductionAttemptResume = "original"
    ): boolean {
        this.service.restoreReductionAttempt();
        const manager = this.service.sm.reductionManager;
        const executor = manager["reductionExecutor"];
        const observed = executor.tryReduce;
        this.service.stubOriginals.set("reductionObservedAttempt", observed);
        executor.tryReduce = async (...args) => {
            this.service.reductionAttemptsInFlight += 1;
            try {
                return await observed.apply(executor, args);
            } finally {
                this.service.reductionAttemptsInFlight -= 1;
            }
        };
        const gate = this.service.createGate();
        this.service.reductionAttemptGate = gate;
        const resume = async <T>(original: () => Promise<T>) => {
            gate.entered += 1;
            await gate.gate;
            if (resumeWith === "throw") {
                throw new Error(REDUCTION_ATTEMPT_STUB_FAILURE);
            }
            if (resumeWith === "undefined") return undefined as T;
            return original();
        };
        if (at === "admission") {
            const contract = this.service.sm.stateChannelManagerContract;
            const original = contract.isForkDisputed;
            const tryReduce = manager.tryReduce;
            this.service.stubOriginals.set("reductionAdmission", original);
            this.service.stubOriginals.set(
                "reductionAdmissionCaller",
                tryReduce
            );
            // the admission read is the reduction's first call, made before
            // its first await: it is the read made while this flag is set
            let isAdmitting = false;
            manager.tryReduce = (...args) => {
                isAdmitting = true;
                try {
                    return tryReduce.apply(manager, args);
                } finally {
                    isAdmitting = false;
                }
            };
            Reflect.set(
                contract,
                "isForkDisputed",
                async (...args: unknown[]) => {
                    // only the reduction's own admission read is held: a
                    // queue or sync read of the same method passes
                    const isAdmission = isAdmitting;
                    const result = await Reflect.apply(
                        original,
                        contract,
                        args
                    );
                    if (!isAdmission) return result;
                    // One pending caller is enough; sync verification retains real reads.
                    Reflect.set(contract, "isForkDisputed", original);
                    gate.entered += 1;
                    await gate.gate;
                    return result;
                }
            );
            return true;
        }
        if (at === "attempt") {
            const original = executor.tryReduce.bind(executor);
            this.service.stubOriginals.set("reductionAttempt", original);
            executor.tryReduce = (forkId) => resume(() => original(forkId));
            return true;
        }
        if (at === "disputes") {
            const original = executor.getSyncedForkDisputes.bind(executor);
            this.service.stubOriginals.set("reductionDisputes", original);
            executor.getSyncedForkDisputes = (forkId) =>
                resume(() => original(forkId));
            return true;
        }
        if (at === "submit") {
            const contract = this.service.sm.stateChannelManagerContract;
            const multicall = contract.multicall;
            this.service.stubOriginals.set(
                "reductionSubmitMulticall",
                multicall
            );
            this.service.reductionSubmitCalls = 0;
            // Hold the reduce's chain write (a multicall carrying
            // `reduceAndFinalize`) and count every chain write, keeping the
            // method's static-call and estimation faces for the simulation.
            const held = async (...parameters: unknown[]) => {
                const calls = parameters[0] as string[];
                const isReduce = calls.some(
                    (data) =>
                        contract.interface.parseTransaction({ data })?.name ===
                        "reduceAndFinalize"
                );
                const send = () => {
                    this.service.reductionSubmitCalls += 1;
                    return Reflect.apply(multicall, contract, parameters);
                };
                if (!isReduce) return send();
                // The send has no result to replace: anything but "throw"
                // releases it as is.
                gate.entered += 1;
                await gate.gate;
                if (resumeWith === "throw") {
                    throw new Error(REDUCTION_ATTEMPT_STUB_FAILURE);
                }
                return send();
            };
            for (const key of Object.getOwnPropertyNames(multicall)) {
                if (key in held) continue;
                Object.defineProperty(
                    held,
                    key,
                    Object.getOwnPropertyDescriptor(multicall, key)!
                );
            }
            Reflect.set(contract, "multicall", held);
            return true;
        }
        const computation = manager["reductionComputationService"];
        const original = computation.compute.bind(computation);
        this.service.stubOriginals.set("reductionCompute", original);
        computation.compute = (...parameters) =>
            resume(() => original(...parameters));
        return true;
    }

    /** Make this host deny its writer turn (`query.isMyTurn`) until restored (harness helper staging). */
    public stubDenyTurn(): boolean {
        this.restoreDenyTurn();
        const { query } = this.p2pManager.localRpc;
        const original = query.createRPCMethods;
        this.service.stubOriginals.set("denyTurn", original);
        query.createRPCMethods = (transport) => {
            const methods = original.call(query, transport);
            methods.isMyTurn = async () => false;
            return methods;
        };
        return true;
    }

    public restoreDenyTurn(): boolean {
        const { query } = this.p2pManager.localRpc;
        const original = this.service.stubOriginals.get("denyTurn");
        if (original) {
            query.createRPCMethods = original as typeof query.createRPCMethods;
            this.service.stubOriginals.delete("denyTurn");
        }
        return true;
    }

    public stubRecordForkLeave(forkId: ForkId): boolean {
        this.service.recordForkLeave(forkId);
        return true;
    }

    public getForkLeaveObservation(): {
        scheduled: number;
        cancelled: number;
    } {
        return { ...this.service.forkLeaveObservation };
    }

    public restoreForkLeave(): boolean {
        this.service.restoreForkLeave();
        return true;
    }

    public getCollectedDetachedPromiseCount(): number {
        return DetachedPromises.size();
    }

    public getReductionAttemptsInFlight(): number {
        return this.service.reductionAttemptsInFlight;
    }

    public getHeldReductionAttemptCount(): number {
        return this.service.reductionAttemptGate?.entered ?? 0;
    }

    /** Chain writes attempted by a reduction submission since the submit hold was installed. */
    public getReductionSubmitCallCount(): number {
        return this.service.reductionSubmitCalls;
    }

    public restoreReductionAttempt(): boolean {
        this.service.restoreReductionAttempt();
        return true;
    }

    /** Start a real reduction attempt host-side and keep its outcome. */
    public startTryReduce(forkId: ForkId): boolean {
        const outcome: DetachedCallOutcome = {
            settled: false,
            result: null,
            rejected: null
        };
        this.service.tryReduceOutcome = outcome;
        void this.service.sm.reductionManager.tryReduce(forkId).then(
            (reduction) => {
                outcome.settled = true;
                outcome.result = reduction
                    ? String(reduction.reducedForkId)
                    : null;
            },
            (error) => {
                outcome.settled = true;
                outcome.rejected =
                    error instanceof Error ? error.message : String(error);
            }
        );
        return true;
    }

    public getTryReduceOutcome(): DetachedCallOutcome | null {
        const outcome = this.service.tryReduceOutcome;
        return outcome ? { ...outcome } : null;
    }

    /** Hold the state-manager mutex until released. */
    public holdStateMutex(): boolean {
        this.service.releaseStateMutex();
        const gate = this.service.createGate();
        this.service.stateMutexGate = gate;
        void this.service.sm.withMutex(
            async () => {
                gate.entered += 1;
                await gate.gate;
            },
            { taskName: "stub.holdStateMutex" }
        );
        return true;
    }

    /** Hold the state mutex with the fork's state at `height` installed. */
    public async holdStateMutexOnState(
        height: number,
        encodedState?: string
    ): Promise<boolean> {
        await this.service.holdStateMutexOnState(height, encodedState);
        return true;
    }

    /** The installed state's next writer and the overwritten writes, while held. */
    public getStateMutexStateHold(): StateMutexStateHold | null {
        const hold = this.service.stateMutexStateHold;
        return hold ? { ...hold } : null;
    }

    public getStateMutexHeldCount(): number {
        return this.service.stateMutexGate?.entered ?? 0;
    }

    public releaseStateMutex(): boolean {
        this.service.releaseStateMutex();
        return true;
    }

    /** Tasks parked on the state mutex behind its current holder. */
    public getStateMutexWaitingCount(): number {
        return this.service.sm.mutex["queue"].length;
    }

    /**
     * Hold the runtime disposal that a real abort or dispose starts right
     * after its cut, so the control RPC stays reachable after it. At
     * `release` it holds before the runtime's releases run (the spectate
     * release is the first); at `providerRelease` it holds once the
     * listeners are off the runtime's provider: after the children for a
     * provider the Clock keeps, inside its `close` before the drain
     * otherwise, where the destroy after it enters a second time.
     * Release with `releaseRuntimeDisposal`.
     */
    public stubHoldRuntimeDisposal(
        point: "release" | "providerRelease" = "release"
    ): boolean {
        const gate = this.service.createGate();
        this.service.runtimeDisposalGate = gate;
        if (point === "providerRelease") {
            const provider =
                this.service.sm.stateChannelManagerContract.runner!.provider!;
            const removeAllListeners =
                provider.removeAllListeners.bind(provider);
            provider.removeAllListeners = async (...args) => {
                const removed = await removeAllListeners(...args);
                gate.entered += 1;
                await gate.gate;
                return removed;
            };
            return true;
        }
        const spectate = this.service.sm.p2pManager.localRpc.spectateService;
        const dispose = spectate.dispose.bind(spectate);
        spectate.dispose = async () => {
            gate.entered += 1;
            await gate.gate;
            return dispose();
        };
        return true;
    }

    /** Disposals that reached the `stubHoldRuntimeDisposal` hold. */
    public getRuntimeDisposalHoldEntered(): number {
        return this.service.runtimeDisposalGate?.entered ?? 0;
    }

    public releaseRuntimeDisposal(): boolean {
        const gate = this.service.runtimeDisposalGate;
        if (gate === undefined) return false;
        this.service.runtimeDisposalGate = undefined;
        // next tick, so this request answers before the disposal runs
        setTimeout(gate.release, 0);
        return true;
    }

    /**
     * Start a direct `completeWithGenesis` for the current fork host-side,
     * using the fork's latest final point and its full state as the reduced
     * genesis (the genesis full state itself is pruned once a later point is
     * final), and keep its outcome.
     */
    public async startCompleteWithGenesis(
        reducedForkId: ForkId
    ): Promise<boolean> {
        const sm = this.service.sm;
        const finalPoint = sm.stateProof.getFinalPoint(sm.forkId);
        if (!finalPoint) {
            throw new Error("No final point for the current fork");
        }
        const snapshot = finalPoint.snapshot.toStruct();
        const encodedState = finalPoint.state;
        const outcome: DetachedCallOutcome = {
            settled: false,
            result: null,
            rejected: null
        };
        this.service.completeWithGenesisOutcome = outcome;
        void sm.reductionManager
            .completeWithGenesis(sm.forkId, reducedForkId, {
                genesisSnapshot: snapshot,
                encodedState
            })
            .then(
                (installed) => {
                    outcome.settled = true;
                    outcome.result = String(installed);
                },
                (error) => {
                    outcome.settled = true;
                    outcome.rejected =
                        error instanceof Error ? error.message : String(error);
                }
            );
        return true;
    }

    public getCompleteWithGenesisOutcome(): DetachedCallOutcome | null {
        const outcome = this.service.completeWithGenesisOutcome;
        return outcome ? { ...outcome } : null;
    }

    /** Abort the runtime on the next tick so this request still answers. */
    public abortDetached(repeat = false): boolean {
        const sm = this.service.sm;
        setTimeout(() => {
            sm.abort();
            if (repeat) sm.abort();
        }, 0);
        return true;
    }

    /** Park this peer's audit proof walks before the walk and its persistence. */
    public stubHoldProofWalks(): boolean {
        this.service.installProofWalkHold();
        return true;
    }

    /** Latest block hashes of the proofs whose walks are parked. */
    public getHeldProofWalkBlockHashes(): string[] {
        return this.service.heldProofWalks.map((walk) => walk.latestBlockHash);
    }

    /** Release the parked walk of the proof ending at `latestBlockHash`. */
    public releaseHeldProofWalk(latestBlockHash: string): boolean {
        return this.service.releaseHeldProofWalk(latestBlockHash);
    }

    /** Release every parked walk and restore the real walk. */
    public restoreProofWalks(): boolean {
        return this.service.restoreProofWalkHold();
    }

    public stubHoldAuditingDataRebuild(
        at: "output" | "auditingData" = "output"
    ): boolean {
        this.service.installAuditingDataRebuildHold(at);
        return true;
    }

    /** Release parked rebuilds and restore the real method. */
    public restoreAuditingDataRebuild(): boolean {
        return this.service.releaseAuditingDataRebuildHold();
    }

    /** Resolves once a rebuild is parked at the hold; parked count. */
    public waitForHeldAuditingDataRebuild(): Promise<number> {
        return this.service.waitForHeldAuditingDataRebuild();
    }

    /** Hold the discovery join until `afterCutMs` after the network cut. */
    public stubHoldDiscoveryJoin(afterCutMs: number): boolean {
        this.service.installDiscoveryJoinHold(afterCutMs);
        return true;
    }

    public async joinAndLeavePendingLocalDiscovery(
        topic: string
    ): Promise<boolean> {
        await this.service.joinAndLeavePendingLocalDiscovery(topic);
        return true;
    }

    public async leaveAllLocalDiscovery(): Promise<boolean> {
        await this.service.leaveAllLocalDiscovery();
        return true;
    }

    public leaveAllDuringFailingLocalDiscoveryJoin(
        topic: string
    ): Promise<string> {
        return this.service.leaveAllDuringFailingLocalDiscoveryJoin(topic);
    }

    public async configureExecutorCallGas(
        callGasLimit: string,
        dedicatedThread: boolean
    ): Promise<boolean> {
        await this.service.configureExecutorCallGas(
            callGasLimit,
            dedicatedThread
        );
        return true;
    }

    public getLocalDiscoveryListenerCount(): number {
        return this.service.getLocalDiscoveryListenerCount();
    }

    public getLocalDiscoveryListenerPorts(): number[] {
        return this.service.getLocalDiscoveryListenerPorts();
    }

    public holdAcceptedSocketReads(): number {
        return this.service.holdAcceptedSocketReads();
    }

    public releaseAcceptedSocketReads(): boolean {
        this.service.releaseAcceptedSocketReads();
        return true;
    }

    public getClosingLocalDialCount(listenerPorts: number[]): number {
        return this.service.getClosingLocalDialCount(listenerPorts);
    }

    public hasPendingLocalDial(): boolean {
        return this.service.hasPendingLocalDial();
    }

    public observeLocalDiscoveryAnnouncements(peerAddress: string): boolean {
        this.service.observeLocalDiscoveryAnnouncements(peerAddress);
        return true;
    }

    public getLocalDiscoveryAnnouncedPorts(): number[] {
        return this.service.getLocalDiscoveryAnnouncedPorts();
    }

    public restoreLocalDiscoveryAnnouncements(): boolean {
        this.service.restoreLocalDiscoveryAnnouncements();
        return true;
    }

    public terminateLocalDiscoveryListenerClients(port: number): boolean {
        this.service.terminateLocalDiscoveryListenerClients(port);
        return true;
    }

    /** Broadcast a real calldata post whose posting window has ended; its receipt reverts. */
    public stubExpireCalldataPost(): boolean {
        this.service.expireCalldataPost();
        return true;
    }

    public restoreCalldataPost(): boolean {
        return this.service.restoreCalldataPost();
    }

    /** Park this peer's snapshot post at its contract send (or, with `at: "broadcast"`, after its estimate) until restored. */
    public stubHoldSnapshotPostSend(
        adoptionOnly?: boolean,
        at?: SnapshotPostHoldPoint
    ): boolean {
        this.service.installSnapshotPostSendHold(adoptionOnly, at);
        return true;
    }

    /** Release the parked send and restore the real contract method; the first released send's revert name, or null. */
    public async restoreSnapshotPostSend(): Promise<string | null> {
        const outcome = this.service.snapshotPostSendOutcome;
        this.service.releaseSnapshotPostSendHold();
        return (await outcome) ?? null;
    }

    /** Fail this peer's first `failures` adopt-only snapshot posts at their send; record every multicall's call names. */
    public stubFailFirstAdoptionPost(failures: number = 1): boolean {
        this.service.installAdoptionPostFailure(failures);
        return true;
    }

    /** Send the first reduce underfunded, so it is mined and reverts out of gas. */
    public stubUnderfundFirstReducePost(): boolean {
        this.service.installUnderfundedReducePost();
        return true;
    }

    public restoreUnderfundedReducePost(): boolean {
        this.service.restoreUnderfundedReducePost();
        return true;
    }

    /** Mined status of each reduce send recorded by the underfunded-reduce stub, in send order. */
    public getReduceSendStatuses(): Promise<(number | null)[]> {
        return this.service.getReduceSendStatuses();
    }

    /** The multicall call names recorded so far by the adoption-post failure stub. */
    public getRecordedMulticallNames(): string[][] {
        return this.service.recordedMulticallNames;
    }

    /** Restore the real send; the recorded multicall call names. */
    public restoreAdoptionPost(): string[][] {
        return this.service.restoreAdoptionPostFailure();
    }

    /** Resolves once a post is parked at its send; parked count. */
    public waitForHeldSnapshotPostSend(): Promise<number> {
        return this.service.waitForHeldSnapshotPostSend();
    }

    /**
     * The next execution of the block at `forkId:height` throws a genuine
     * internal error (one-shot; see `StubService.failBlockReplayAt`).
     */
    public stubFailBlockReplayAt(forkId: ForkId, height: BlockHeight): boolean {
        this.service.failBlockReplayAt(forkId, height);
        return true;
    }

    /** Record instead of start this peer's force-join disputes. */
    public stubSuppressForceJoinDispute(): boolean {
        this.service.suppressForceJoinDispute();
        return true;
    }

    public getSuppressedForceJoinTriggers(): string[] {
        return this.service.getSuppressedForceJoinTriggers();
    }

    public didBlockReplayFaultFire(): boolean {
        return this.service.didBlockReplayFaultFire();
    }

    public restoreBlockReplayFault(): boolean {
        return this.service.restoreBlockReplayFault();
    }

    /**
     * Remove one stored state snapshot by hash (test-harness pruning of a
     * required snapshot). Irreversible: the session teardown discards the peer.
     */
    public deleteStoredSnapshot(snapshotHash: Hash): boolean {
        this.service.deleteStoredSnapshot(snapshotHash);
        return true;
    }

    public deleteStoredState(stateHash: Hash): boolean {
        return this.service.deleteStoredState(stateHash);
    }

    public stubHoldLatestStateAudit(): boolean {
        this.service.installLatestStateAuditHold();
        return true;
    }

    /** Release parked audits and restore the real checks. */
    public restoreLatestStateAudit(): boolean {
        return this.service.releaseLatestStateAuditHold();
    }

    /** Resolves once a caller is parked at the hold; parked count. */
    public waitForHeldLatestStateAudit(): Promise<number> {
        return this.service.waitForHeldLatestStateAudit();
    }

    public getHeldReductionTaskCount(): number {
        return this.getHeldScheduledTaskCount("reduction-");
    }

    public dropHeldReductionTasks(): boolean {
        this.service.heldScheduledTasks.get("reduction-")?.splice(0);
        return true;
    }

    public cancelScheduledReductions(): boolean {
        const reductionManager = this.service.sm.reductionManager;
        for (const forkId of [...reductionManager["timeouts"].keys()])
            reductionManager.settleForkLeft(forkId);
        return true;
    }

    /** Pause a real reduction once it enters its kill-period lookup. */
    public stubPauseReductionAtKillPeriod(forkId: ForkId): boolean {
        const reductionManager = this.service.sm.reductionManager;
        const contract = this.service.sm.stateChannelManagerContract;

        if (!this.service.stubOriginals.has("pausedReduction")) {
            this.service.stubOriginals.set(
                "pausedReduction",
                reductionManager.tryReduce.bind(reductionManager)
            );
        }
        if (!this.service.stubOriginals.has("pausedReductionKillPeriod")) {
            this.service.stubOriginals.set(
                "pausedReductionKillPeriod",
                contract.isKillPeriodExpired.bind(contract)
            );
        }

        const prior = this.service.pausedReduction;
        if (prior && prior.entered && !prior.settled) prior.release?.();

        this.service.pausedReduction = {
            targetForkId: forkId,
            entered: false,
            released: false,
            settled: false,
            inside: false
        };

        const originalReduce = this.service.stubOriginals.get(
            "pausedReduction"
        ) as typeof reductionManager.tryReduce;
        const originalKillPeriod = this.service.stubOriginals.get(
            "pausedReductionKillPeriod"
        ) as typeof contract.isKillPeriodExpired;

        reductionManager.tryReduce = ((requestedForkId: ForkId) => {
            const state = this.service.pausedReduction;
            if (!state || requestedForkId !== state.targetForkId) {
                return originalReduce(requestedForkId);
            }

            state.inside = true;
            const promise = originalReduce(requestedForkId).finally(() => {
                state.inside = false;
            });
            state.promise = promise;
            void promise.then(
                () => {
                    state.settled = true;
                },
                (error: unknown) => {
                    state.settled = true;
                    state.error =
                        error instanceof Error ? error.message : String(error);
                }
            );
            return promise;
        }) as typeof reductionManager.tryReduce;

        contract.isKillPeriodExpired = (async (channelId, requestedForkId) => {
            const state = this.service.pausedReduction;
            if (
                state &&
                state.inside &&
                !state.entered &&
                !state.released &&
                requestedForkId === state.targetForkId
            ) {
                state.entered = true;
                await new Promise<void>((resolve) => {
                    state.release = resolve;
                });
            }
            return originalKillPeriod(channelId, requestedForkId);
        }) as typeof contract.isKillPeriodExpired;
        return true;
    }

    public releasePausedReduction(): boolean {
        const state = this.service.pausedReduction;
        if (!state) return false;
        state.released = true;
        state.release?.();
        return true;
    }

    public getPausedReductionStatus(): PausedReductionStatus {
        const state = this.service.pausedReduction;
        const status: PausedReductionStatus = {
            entered: state?.entered ?? false,
            released: state?.released ?? false,
            settled: state?.settled ?? false
        };
        if (state?.error !== undefined) status.error = state.error;
        return status;
    }

    public restorePausedReduction(): boolean {
        this.releasePausedReduction();
        const reductionManager = this.service.sm.reductionManager;
        const contract = this.service.sm.stateChannelManagerContract;
        let restored = false;

        const originalReduce =
            this.service.stubOriginals.get("pausedReduction");
        if (originalReduce !== undefined) {
            reductionManager.tryReduce =
                originalReduce as typeof reductionManager.tryReduce;
            this.service.stubOriginals.delete("pausedReduction");
            restored = true;
        }

        const originalKillPeriod = this.service.stubOriginals.get(
            "pausedReductionKillPeriod"
        );
        if (originalKillPeriod !== undefined) {
            contract.isKillPeriodExpired =
                originalKillPeriod as typeof contract.isKillPeriodExpired;
            this.service.stubOriginals.delete("pausedReductionKillPeriod");
            restored = true;
        }

        this.service.pausedReduction = undefined;
        return restored;
    }
    public recordLeaveWatchdog(): boolean {
        this.service.recordLeaveWatchdog();
        return true;
    }

    public getLeaveWatchdogObservation() {
        return { ...this.service.leaveWatchdogObservation };
    }

    public restoreLeaveWatchdog(): boolean {
        this.service.restoreLeaveWatchdog();
        return true;
    }

    public recordSlashRecoveries(): boolean {
        this.service.recordSlashRecoveries();
        return true;
    }

    public getSlashRecoveryCount(): number {
        return this.service.getSlashRecoveryCount();
    }

    public restoreSlashRecoveries(): boolean {
        this.service.restoreSlashRecoveries();
        return true;
    }

    /**
     * Record `dispute()`'s upload without sending it. `holdSubmissions` parks
     * each recorded send until `releaseDisputeSubmissions`; `failure` makes the
     * send (or its `wait()`) fail with a real custom-error revert.
     */
    public stubRecordDisputeSubmissions(
        holdSubmissions: boolean,
        failure?: DisputeSubmissionFailureSpec,
        forward = false,
        refuseUpload?: RefusedUploadKind
    ): boolean {
        this.service.installDisputeSubmissionRecorder(
            holdSubmissions,
            failure,
            forward,
            refuseUpload
        );
        return true;
    }

    public getRecordedDisputeSubmissions(): {
        submissions: RecordedDisputeSubmission[];
        held: number;
    } {
        return {
            submissions: this.service.recordedDisputeSubmissions.map(
                (submission) => ({ ...submission })
            ),
            held: this.service.disputeSubmissionHold?.held ?? 0
        };
    }

    public releaseDisputeSubmissions(): boolean {
        const hold = this.service.disputeSubmissionHold;
        if (!hold) return false;
        this.service.disputeSubmissionHold = undefined;
        hold.release();
        return true;
    }

    public restoreDisputeSubmissions(): boolean {
        return this.service.restoreDisputeSubmissions();
    }

    /**
     * Record each kill sent without our dispute and how it settled (the real
     * transaction still runs). `holdApplies` parks each send until
     * `releaseDisputeFraudProofApplies`.
     */
    public stubRecordDisputeFraudProofApplies(
        holdApplies: boolean,
        failure?: DisputeSubmissionFailureSpec
    ): boolean {
        this.service.installDisputeFraudProofApplyRecorder(
            holdApplies,
            failure
        );
        return true;
    }

    public getRecordedDisputeFraudProofApplies(): {
        applies: RecordedFraudProofApply[];
        held: number;
    } {
        return {
            applies: this.service.recordedFraudProofApplies.map((apply) => ({
                ...apply
            })),
            held: this.service.fraudProofApplyHold?.held ?? 0
        };
    }

    public releaseDisputeFraudProofApplies(): boolean {
        const hold = this.service.fraudProofApplyHold;
        if (!hold) return false;
        this.service.fraudProofApplyHold = undefined;
        hold.release();
        return true;
    }

    public restoreDisputeFraudProofApplies(): boolean {
        return this.service.restoreDisputeFraudProofApplies();
    }

    /**
     * Answer this peer's chain-signer estimates for `methods` scaled by
     * `numerator / denominator` (only the first `times`, when given),
     * recording each real estimate.
     */
    public stubScaleReplayGasEstimates(
        methods: ReplayGasEstimateMethod[],
        numerator: number,
        denominator: number,
        times?: number
    ): boolean {
        this.service.installReplayGasEstimateScale(
            methods,
            numerator,
            denominator,
            times
        );
        return true;
    }

    /** Pass this peer's next replay preflight at a caller gas limit. */
    public stubPassReplayPreflight(): boolean {
        this.service.installPassedReplayPreflight();
        return true;
    }

    public getPassedReplayPreflights(): number {
        return this.service.replayPreflightsPassed;
    }

    public getRecordedReplayGasEstimates(): RecordedGasEstimate[] {
        return this.service.recordedGasEstimates.map((estimate) => ({
            ...estimate
        }));
    }

    public restoreScaleReplayGasEstimates(): boolean {
        return this.service.restoreReplayGasEstimateScale();
    }

    /** Count, hold or fault the local outbound-run verdict of a dispute audit. */
    public stubOutboundRunVerification(
        holdFirst: boolean,
        answerInvalid: boolean
    ): boolean {
        this.service.installOutboundRunVerificationProbe(
            holdFirst,
            answerInvalid
        );
        return true;
    }

    public getOutboundRunVerificationCount(): number {
        return this.service.outboundRunVerificationProbe?.calls ?? 0;
    }

    public releaseOutboundRunVerification(): boolean {
        this.service.outboundRunVerificationProbe?.release();
        return true;
    }

    public restoreOutboundRunVerification(): boolean {
        return this.service.restoreOutboundRunVerificationProbe();
    }

    /**
     * Record the manager's replay-requirement reads (forwarded); the first
     * `failFirst` reads reject instead. `hold` parks each read until
     * `releaseReplayGasReads`.
     */
    public stubRecordReplayGasReads(failFirst: number, hold: boolean): boolean {
        this.service.installReplayGasReadRecorder(failFirst, hold);
        return true;
    }

    /** Reads parked at the replay-gas read hold so far. */
    public getHeldReplayGasReadCount(): number {
        return this.service.replayGasReadHold?.held ?? 0;
    }

    public releaseReplayGasReads(): boolean {
        return this.service.releaseReplayGasReads();
    }

    public getRecordedReplayGasReads(): RecordedReplayGasRead[] {
        return this.service.recordedReplayGasReads.map((read) => ({
            ...read
        }));
    }

    public restoreReplayGasReads(): boolean {
        return this.service.restoreReplayGasReads();
    }

    /**
     * Keep this peer out of a kill race (counts the kills it skipped): a kill
     * is skipped whole, alone or with this peer's own dispute. A dispute the
     * kill would have removed is not asked for evidence either.
     */
    public stubSuppressDisputeKill(): boolean {
        const disputeManager = this.service.sm.disputeManager;
        if (!this.service.stubOriginals.has("disputeKill"))
            this.service.stubOriginals.set(
                "disputeKill",
                disputeManager.dispute
            );
        const dispute = this.service.stubOriginals.get(
            "disputeKill"
        ) as typeof disputeManager.dispute;
        this.service.suppressedDisputeKillCount = 0;
        const spared = new Set<Hash>();
        const hashOf = (target: DisputeStruct) =>
            hash(Codec.encode(target, Type.Dispute));
        disputeManager.dispute = async (forkId, options) => {
            if (options?.kill) {
                this.service.suppressedDisputeKillCount += 1;
                spared.add(hashOf(options.kill.dispute));
                return;
            }
            if (options?.standing && spared.has(hashOf(options.standing)))
                return;
            return dispute.call(disputeManager, forkId, options);
        };
        return true;
    }

    public getSuppressedDisputeKillCount(): number {
        return this.service.suppressedDisputeKillCount;
    }

    /**
     * Record-only: count this peer's reads of its state proof through the
     * tip, for a dispute or a sync answer (final-point-only reads are not
     * counted). `failFirst` rejects the first counted read.
     */
    public stubCountStateProofBuilds(options: { failFirst: boolean }): boolean {
        const stateProof = this.service.sm.stateProof;
        if (!this.service.stubOriginals.has("stateProofBuilds"))
            this.service.stubOriginals.set(
                "stateProofBuilds",
                stateProof.getProof
            );
        const getProof = this.service.stubOriginals.get(
            "stateProofBuilds"
        ) as typeof stateProof.getProof;
        this.service.stateProofBuildCount = 0;
        stateProof.getProof = (forkId, scope = ProofScope.Tip) => {
            if (scope !== ProofScope.Final) {
                this.service.stateProofBuildCount += 1;
                if (
                    options.failFirst &&
                    this.service.stateProofBuildCount === 1
                )
                    throw new Error("stubbed state proof build failure");
            }
            return getProof.call(stateProof, forkId, scope);
        };
        return true;
    }

    /**
     * From now on this peer's state proof keeps only the author's signature
     * on every block of `forkId` at or above `fromHeight`: appended blocks,
     * late merged signatures and received proofs. Their finality then comes
     * only from the authors of the blocks linked after them (virtual
     * voting), and the blocks stay held while no later block proves them.
     * The peer still signs and gossips its own confirmations. A repeat
     * call with the same arguments is a no-op and one with other arguments
     * throws; `restoreKeepOnlyAuthorSignatures` puts the real ingest back.
     */
    public stubKeepOnlyAuthorSignatures(
        forkId: ForkId,
        fromHeight: BlockHeight
    ): boolean {
        const stateProof = this.service.sm.stateProof;
        const installed = this.service.stubOriginals.get(
            "authorOnlySignatures"
        ) as AuthorOnlySignaturesStub | undefined;
        if (installed) {
            const { from } = installed;
            if (from.forkId !== forkId || from.height !== fromHeight)
                throw new Error(
                    `stubKeepOnlyAuthorSignatures: already installed for ${from.forkId} from height ${from.height}`
                );
            return true;
        }
        const { append, mergeSignatures, mergeProof } = stateProof;
        this.service.stubOriginals.set("authorOnlySignatures", {
            from: { forkId, height: fromHeight },
            append,
            mergeSignatures,
            mergeProof
        } satisfies AuthorOnlySignaturesStub);
        const isStripped = (block: Block) =>
            block.forkId === forkId && block.height >= fromHeight;
        const strip = (block: Block) =>
            isStripped(block) ? block.authorSignedCopy() : block;
        stateProof.append = (block, snapshot, state) =>
            Reflect.apply(append, stateProof, [strip(block), snapshot, state]);
        stateProof.mergeSignatures = (block) =>
            Reflect.apply(mergeSignatures, stateProof, [strip(block)]);
        stateProof.mergeProof = (proof) =>
            Reflect.apply(mergeProof, stateProof, [
                {
                    milestones: proof.milestones.map((milestone) => ({
                        blockConfirmations: milestone.blockConfirmations.map(
                            (confirmation) => {
                                const block =
                                    Block.tryFromBlockConfirmation(
                                        confirmation
                                    );
                                return block && isStripped(block)
                                    ? { ...confirmation, signatures: [] }
                                    : confirmation;
                            }
                        )
                    }))
                }
            ]);
        return true;
    }

    /** Put back the real ingest `stubKeepOnlyAuthorSignatures` replaced; whether it was installed. */
    public restoreKeepOnlyAuthorSignatures(): boolean {
        const installed = this.service.stubOriginals.get(
            "authorOnlySignatures"
        ) as AuthorOnlySignaturesStub | undefined;
        if (!installed) return false;
        const stateProof = this.service.sm.stateProof;
        stateProof.append = installed.append;
        stateProof.mergeSignatures = installed.mergeSignatures;
        stateProof.mergeProof = installed.mergeProof;
        this.service.stubOriginals.delete("authorOnlySignatures");
        return true;
    }

    public getStateProofBuildCount(): number {
        return this.service.stateProofBuildCount;
    }

    /** Record-only: count `reductionManager.completeWithGenesis` calls, each forwarded. */
    public stubCountCompleteWithGenesis(): boolean {
        const reductionManager = this.service.sm.reductionManager;
        if (!this.service.stubOriginals.has("completeWithGenesis"))
            this.service.stubOriginals.set(
                "completeWithGenesis",
                reductionManager.completeWithGenesis.bind(reductionManager)
            );
        const complete = this.service.stubOriginals.get(
            "completeWithGenesis"
        ) as typeof reductionManager.completeWithGenesis;
        this.service.completeWithGenesisCount = 0;
        reductionManager.completeWithGenesis = (...args) => {
            this.service.completeWithGenesisCount += 1;
            return complete(...args);
        };
        return true;
    }

    public getCompleteWithGenesisCount(): number {
        return this.service.completeWithGenesisCount;
    }

    public getStubbedReplayGasBlockReads(): number {
        return this.service.replayGasBlockReadsStubbed;
    }

    /**
     * Answer the next latest-block read made by the dispute manager's gas
     * limit (`gasLimitFor`) with the block's gas limit set to `gasLimit`
     * (decimal), or reject it when `gasLimit` is null; every other read of
     * the shared provider passes.
     */
    public stubReplayGasBlockRead(gasLimit: string | null): boolean {
        const provider =
            this.service.sm.stateChannelManagerContract.runner?.provider;
        if (!provider) throw new Error("the manager contract has no provider");
        const getBlock = provider.getBlock.bind(provider);
        let stubbed = false;
        Reflect.set(
            provider,
            "getBlock",
            async (...args: Parameters<typeof getBlock>) => {
                if (stubbed || !new Error().stack?.includes("gasLimitFor"))
                    return getBlock(...args);
                stubbed = true;
                this.service.replayGasBlockReadsStubbed += 1;
                if (gasLimit === null)
                    throw failedChainRead(new Error(BLOCK_READ_STUB_FAILURE));
                const block = await getBlock(...args);
                return block === null
                    ? null
                    : Object.create(block, {
                          gasLimit: { value: BigInt(gasLimit) }
                      });
            }
        );
        return true;
    }

    public restoreDisputeKill(): boolean {
        const original = this.service.stubOriginals.get("disputeKill");
        if (original === undefined) return false;
        const disputeManager = this.service.sm.disputeManager;
        disputeManager.dispute = original as typeof disputeManager.dispute;
        this.service.stubOriginals.delete("disputeKill");
        return true;
    }

    /**
     * No `dispute()` holds or waits on the dispute mutex and no dispute event
     * is still being handled.
     */
    public isDisputeMutexIdle(): boolean {
        const mutex = this.service.sm.disputeManager["mutex"];
        return (
            !mutex["isLocked"] &&
            mutex["queue"].length === 0 &&
            this.service.sm.eventHandler["disputeHandlingPromises"].size === 0
        );
    }

    /** Callers queued behind the dispute mutex. */
    public getDisputeMutexWaiterCount(): number {
        return this.service.sm.disputeManager["mutex"]["queue"].length;
    }

    /**
     * Park `constructDispute` for `forkId` at its on-chain slash read - the
     * first async boundary inside it, so a construction parked there has
     * built its proof but has not yet read the stored fraud proofs. The park
     * is scoped to a running `constructDispute`, so an unrelated slash read
     * can never take it instead and leave the test's race unstaged.
     */
    public stubPauseConstructDisputeAtStateProof(forkId: ForkId): boolean {
        const builder = this.service.sm.disputeManager["disputeBuilder"];
        const contract = this.service.sm.stateChannelManagerContract;
        if (!this.service.stubOriginals.has("constructDisputeSlashRead")) {
            this.service.stubOriginals.set(
                "constructDisputeSlashRead",
                contract.getOnChainSlashedParticipants
            );
        }
        if (!this.service.stubOriginals.has("constructDisputeEntry")) {
            this.service.stubOriginals.set(
                "constructDisputeEntry",
                builder.constructDispute.bind(builder)
            );
        }
        const originalSlashRead = this.service.stubOriginals.get(
            "constructDisputeSlashRead"
        ) as typeof contract.getOnChainSlashedParticipants;
        const originalConstruct = this.service.stubOriginals.get(
            "constructDisputeEntry"
        ) as typeof builder.constructDispute;

        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const state: PausedConstructDisputeState = {
            targetForkId: forkId,
            entered: 0,
            released: false,
            inside: false,
            gate,
            release
        };
        this.service.pausedConstructDispute = state;

        builder.constructDispute = (requestedForkId, options) => {
            if (requestedForkId !== state.targetForkId) {
                return originalConstruct(requestedForkId, options);
            }
            state.inside = true;
            return originalConstruct(requestedForkId, options).finally(() => {
                state.inside = false;
            });
        };

        contract.getOnChainSlashedParticipants = (async (
            channelId: ChannelId
        ) => {
            if (state.inside && !state.released) {
                state.entered += 1;
                await state.gate;
            }
            return originalSlashRead(channelId);
        }) as typeof contract.getOnChainSlashedParticipants;
        return true;
    }

    public releasePausedConstructDispute(): boolean {
        const state = this.service.pausedConstructDispute;
        if (!state) return false;
        state.released = true;
        state.release();
        return true;
    }

    public getPausedConstructDisputeStatus(): PausedConstructDisputeStatus {
        const state = this.service.pausedConstructDispute;
        return {
            entered: state?.entered ?? 0,
            released: state?.released ?? false
        };
    }

    public restorePausedConstructDispute(): boolean {
        this.releasePausedConstructDispute();
        const originalSlashRead = this.service.stubOriginals.get(
            "constructDisputeSlashRead"
        );
        if (originalSlashRead === undefined) return false;
        const contract = this.service.sm.stateChannelManagerContract;
        contract.getOnChainSlashedParticipants =
            originalSlashRead as typeof contract.getOnChainSlashedParticipants;
        this.service.stubOriginals.delete("constructDisputeSlashRead");

        const originalConstruct = this.service.stubOriginals.get(
            "constructDisputeEntry"
        );
        if (originalConstruct !== undefined) {
            const builder = this.service.sm.disputeManager["disputeBuilder"];
            builder.constructDispute =
                originalConstruct as typeof builder.constructDispute;
            this.service.stubOriginals.delete("constructDisputeEntry");
        }
        this.service.pausedConstructDispute = undefined;
        return true;
    }

    /** Hold StateSnapshotUpdated events instead of handling them. */
    public stubHoldSnapshotUpdatedEvents(): boolean {
        const eventHandler = this.service.sm.eventHandler;
        if (!this.service.stubOriginals.has("snapshotUpdatedEvents")) {
            this.service.stubOriginals.set(
                "snapshotUpdatedEvents",
                eventHandler.onStateSnapshotUpdated.bind(eventHandler)
            );
        }
        eventHandler.onStateSnapshotUpdated = (async (...args: unknown[]) => {
            this.service.heldSnapshotUpdatedArgs.push(args);
        }) as typeof eventHandler.onStateSnapshotUpdated;
        return true;
    }

    /** Restore the handler; optionally replay the held events through it. */
    public restoreSnapshotUpdatedEvents(replay: boolean): boolean {
        const eventHandler = this.service.sm.eventHandler;
        const original = this.service.stubOriginals.get(
            "snapshotUpdatedEvents"
        );
        if (original === undefined) return false;
        const restored = original as typeof eventHandler.onStateSnapshotUpdated;
        eventHandler.onStateSnapshotUpdated = restored;
        this.service.stubOriginals.delete("snapshotUpdatedEvents");
        const held = this.service.heldSnapshotUpdatedArgs.splice(0);
        if (replay) {
            for (const args of held) {
                void (restored as (...a: unknown[]) => Promise<void>)(...args);
            }
        }
        return true;
    }

    public getHeldSnapshotUpdatedCount(): number {
        return this.service.heldSnapshotUpdatedArgs.length;
    }

    /** Hold InboundMessagesProcessed events instead of handling them. */
    public stubHoldInboundMessageEvents(): boolean {
        const eventHandler = this.service.sm.eventHandler;
        if (!this.service.stubOriginals.has("inboundMessageEvents")) {
            this.service.stubOriginals.set(
                "inboundMessageEvents",
                eventHandler.onInboundMessagesProcessed.bind(eventHandler)
            );
        }
        eventHandler.onInboundMessagesProcessed = (async (
            ...args: unknown[]
        ) => {
            this.service.heldInboundMessageArgs.push(args);
        }) as typeof eventHandler.onInboundMessagesProcessed;
        return true;
    }

    /** Restore the handler; optionally replay the held events through it. */
    public restoreInboundMessageEvents(replay: boolean): boolean {
        const eventHandler = this.service.sm.eventHandler;
        const original = this.service.stubOriginals.get("inboundMessageEvents");
        if (original === undefined) return false;
        const restored =
            original as typeof eventHandler.onInboundMessagesProcessed;
        eventHandler.onInboundMessagesProcessed = restored;
        this.service.stubOriginals.delete("inboundMessageEvents");
        const held = this.service.heldInboundMessageArgs.splice(0);
        if (replay) {
            for (const args of held) {
                void (restored as (...a: unknown[]) => Promise<void>)(...args);
            }
        }
        return true;
    }

    public getHeldInboundMessageCount(): number {
        return this.service.heldInboundMessageArgs.length;
    }

    /**
     * Hold only the inbound storage write of InboundMessagesProcessed: the
     * local diamond still applies the event, while inbound storage lags it.
     */
    public stubHoldInboundMessageStorage(): boolean {
        const sm = this.service.sm;
        if (!this.service.stubOriginals.has("inboundMessageStorage")) {
            this.service.stubOriginals.set(
                "inboundMessageStorage",
                sm.onInboundMessage.bind(sm)
            );
        }
        sm.onInboundMessage = (async (
            ...args: Parameters<typeof sm.onInboundMessage>
        ) => {
            this.service.heldInboundStorageArgs.push(args);
        }) as typeof sm.onInboundMessage;
        return true;
    }

    /** Restore the storage write; optionally replay the held writes through it. */
    public async restoreInboundMessageStorage(
        replay: boolean
    ): Promise<boolean> {
        const sm = this.service.sm;
        const original = this.service.stubOriginals.get(
            "inboundMessageStorage"
        );
        if (original === undefined) return false;
        const restored = original as typeof sm.onInboundMessage;
        sm.onInboundMessage = restored;
        this.service.stubOriginals.delete("inboundMessageStorage");
        const held = this.service.heldInboundStorageArgs.splice(0);
        if (replay) for (const args of held) await restored(...args);
        return true;
    }

    /**
     * Drop selected subscribed logs before the scheduler records their key.
     * Unlike `stubHoldInboundMessageEvents`, which replaces the handler, this
     * only loses the delivery - an explicit query of the same log still reaches
     * the real scheduler, so recovery can heal it. `dropCount` caps how many
     * distinct keys are lost (default: all).
     */
    public stubDropEventLogs(
        eventNames: (
            | "InboundMessagesProcessed"
            | "ChainSlashed"
            | "DisputeKilled"
        )[],
        dropCount?: number
    ): boolean {
        if (
            !Array.isArray(eventNames) ||
            eventNames.some(
                (name) =>
                    ![
                        "InboundMessagesProcessed",
                        "ChainSlashed",
                        "DisputeKilled"
                    ].includes(name)
            )
        )
            throw new Error("Invalid event log drop selection");
        const eventSyncService = this.service.sm.eventSyncService;
        // an omitted arg crosses the port as null -> normalize to "no limit"
        this.service.eventLogDropLimit = dropCount ?? undefined;
        if (!this.service.stubOriginals.has("eventLogs")) {
            this.service.stubOriginals.set(
                "eventLogs",
                eventSyncService.scheduleLog.bind(eventSyncService)
            );
        }
        const original = this.service.stubOriginals.get(
            "eventLogs"
        ) as typeof eventSyncService.scheduleLog;
        eventSyncService.scheduleLog = async (...args) => {
            const parsed =
                this.service.sm.stateChannelManagerContract.interface.parseLog({
                    topics: args[0].topics,
                    data: args[0].data
                });
            if (parsed && eventNames.some((name) => name === parsed.name)) {
                const eventKey = `${args[0].transactionHash}:${args[0].index}`;
                const limit = this.service.eventLogDropLimit;
                const dropped = this.service.droppedEventLogKeys;
                if (
                    !dropped.has(eventKey) &&
                    (limit === undefined || dropped.size < limit)
                ) {
                    dropped.add(eventKey);
                    return;
                }
            }
            return original(...args);
        };
        return true;
    }

    /** Restore scheduling. Dropped subscription payloads are recovered by query. */
    public restoreEventLogs(): boolean {
        const eventSyncService = this.service.sm.eventSyncService;
        const original = this.service.stubOriginals.get("eventLogs");
        if (original === undefined) return false;
        eventSyncService.scheduleLog =
            original as typeof eventSyncService.scheduleLog;
        this.service.stubOriginals.delete("eventLogs");
        this.service.droppedEventLogKeys.clear();
        this.service.eventLogDropLimit = undefined;
        return true;
    }

    public getDroppedEventLogCount(): number {
        return this.service.droppedEventLogKeys.size;
    }

    public stubFailOnChainSlashesRead(): boolean {
        this.service.failOnChainSlashesRead();
        return true;
    }

    public restoreOnChainSlashesRead(): boolean {
        return this.service.restoreOnChainSlashesRead();
    }

    /** Make the local genesis hook fail with `message`, as a local EVM revert or an executor failure. */
    public stubFailGenesisHook(
        message: string,
        failure: "revert" | "executor"
    ): boolean {
        this.service.failGenesisHook(message, failure);
        return true;
    }

    /** Make every provider getLogs answer no logs, so no recovery query finds a missing log. */
    public stubHideChainLogs(): boolean {
        this.service.hideChainLogs();
        return true;
    }

    /** Record every provider getLogs span and forward it. */
    public stubCountChainLogQueries(): boolean {
        this.service.countChainLogQueries();
        return true;
    }

    public getChainLogQueryCount(): number {
        return this.service.chainLogQueries.length;
    }

    public restoreChainLogQueries(): boolean {
        return this.service.restoreChainLogQueries();
    }

    /** Make onDisputeCommitted throw for every dispatched dispute log. */
    public stubFailDisputeCommittedHandler(): boolean {
        this.service.failDisputeCommittedHandler();
        return true;
    }

    /** Make onInboundMessagesProcessed throw for every dispatched inbound log. */
    public stubFailInboundMessagesProcessedHandler(): boolean {
        this.service.failInboundMessagesProcessedHandler();
        return true;
    }

    /** Make onChainSlashed and onDisputeKilled throw for every dispatched slash or kill log. */
    public stubFailSlashHandlers(): boolean {
        this.service.failSlashHandlers();
        return true;
    }

    public restoreSlashHandlers(): boolean {
        return this.service.restoreSlashHandlers();
    }

    public restoreInboundMessagesProcessedHandler(): boolean {
        return this.service.restoreInboundMessagesProcessedHandler();
    }

    public restoreDisputeCommittedHandler(): boolean {
        return this.service.restoreDisputeCommittedHandler();
    }

    public getFailedDisputeCommittedHandlerCallCount(): number {
        return this.service.failedDisputeCommittedHandlerCalls;
    }

    /** Hold onDisputeCommitted until the next dispute log query answered. */
    public stubHoldDisputeCommittedHandlingUntilLogQuery(): boolean {
        this.service.holdDisputeCommittedHandlingUntilLogQuery();
        return true;
    }

    /** The held dispute handlings fail instead of running the real handler. */
    public failHeldDisputeCommittedHandling(): boolean {
        this.service.failHeldDisputeCommittedHandling();
        return true;
    }

    public releaseDisputeCommittedHandling(): boolean {
        return this.service.releaseDisputeCommittedHandling();
    }

    public getHeldDisputeCommittedHandlingCount(): number {
        return this.service.disputeCommittedHandlingGate?.entered ?? 0;
    }

    /** Drop subscribed dispute logs before the scheduler records their key. */
    public stubHoldDisputeCommittedEvents(passFirst = true): boolean {
        const eventSyncService = this.service.sm.eventSyncService;
        this.service.passFirstDisputeCommittedEvent = passFirst;
        if (!this.service.stubOriginals.has("disputeCommittedEvents")) {
            this.service.stubOriginals.set(
                "disputeCommittedEvents",
                eventSyncService.scheduleLog.bind(eventSyncService)
            );
        }
        const original = this.service.stubOriginals.get(
            "disputeCommittedEvents"
        ) as typeof eventSyncService.scheduleLog;
        eventSyncService.scheduleLog = async (...args) => {
            const parsed =
                this.service.sm.stateChannelManagerContract.interface.parseLog({
                    topics: args[0].topics,
                    data: args[0].data
                });
            if (
                parsed?.name === "DisputeCommitted" ||
                parsed?.name === "DisputeCommittedWithAuditingData"
            ) {
                const eventKey = `${args[0].transactionHash}:${args[0].index}`;
                if (
                    this.service.passFirstDisputeCommittedEvent &&
                    this.service.passedDisputeCommittedEventKeys.size === 0
                ) {
                    // Let the dispute under validation arrive, then model a
                    // missed subscription delivery for replacement evidence.
                    this.service.passedDisputeCommittedEventKeys.add(eventKey);
                    return original(...args);
                }
                const wasAlreadyDropped =
                    this.service.heldDisputeCommittedArgs.some(
                        ([heldKey]) => heldKey === eventKey
                    );
                if (!wasAlreadyDropped) {
                    // Lose the subscribed delivery once. A later explicit
                    // query of the same log must reach the real scheduler so
                    // this stub accurately models missed subscription data.
                    this.service.heldDisputeCommittedArgs.push([eventKey]);
                    return;
                }
            }
            return original(...args);
        };
        return true;
    }

    /** Restore scheduling. Dropped subscription payloads are recovered by query. */
    public restoreDisputeCommittedEvents(replay: boolean): boolean {
        const eventSyncService = this.service.sm.eventSyncService;
        const original = this.service.stubOriginals.get(
            "disputeCommittedEvents"
        );
        if (original === undefined) return false;
        eventSyncService.scheduleLog =
            original as typeof eventSyncService.scheduleLog;
        this.service.stubOriginals.delete("disputeCommittedEvents");
        this.service.heldDisputeCommittedArgs.splice(0);
        this.service.passedDisputeCommittedEventKeys.clear();
        this.service.passFirstDisputeCommittedEvent = true;
        void replay;
        return true;
    }

    public getHeldDisputeCommittedCount(): number {
        return this.service.heldDisputeCommittedArgs.length;
    }

    /** Hold subscribed calldata logs before the scheduler records their key. */
    public stubHoldCalldataPostedEvents(): boolean {
        this.service.holdCalldataPostedEvents();
        return true;
    }

    public restoreCalldataPostedEvents(): boolean {
        return this.service.restoreCalldataPostedEvents();
    }

    /** Hold every contract log, as a paused runtime. */
    public stubHoldContractLogs(): boolean {
        this.service.holdContractLogs();
        return true;
    }

    /**
     * Dispatch the held contract logs in order, only those of `events` when
     * given; the failed dispatches' messages.
     */
    public releaseContractLogs(events?: string[]): Promise<string[]> {
        return this.service.releaseContractLogs(events);
    }

    /**
     * Pin this peer's chain view at `atBlock` (default: the current block).
     * Returns that block.
     */
    public stubLagChainView(
        holdLogs: boolean,
        atBlock?: number
    ): Promise<number> {
        return this.service.lagChainView(holdLogs, atBlock);
    }

    public getLaggedHeadReads(): number {
        return this.service.laggedHeadReads;
    }

    public getChainHeadWaitsEntered(): number {
        return this.service.chainHeadWaitsEntered;
    }

    public getChainHeadWaitsSettled(): number {
        return this.service.chainHeadWaitsSettled;
    }

    public restoreChainView(): boolean {
        return this.service.releaseChainView();
    }

    /** Resolves once a subscribed calldata log has been held. */
    public waitForHeldCalldataPostedEvent(): Promise<boolean> {
        return this.service.waitForHeldCalldataPostedEvent();
    }

    /** Reserve this participant as a later evidence author. */
    public stubSuppressDisputeInitiation(): boolean {
        const disputeManager = this.service.sm.disputeManager;
        if (!this.service.stubOriginals.has("disputeInitiation")) {
            this.service.stubOriginals.set(
                "disputeInitiation",
                disputeManager["attempt"].bind(disputeManager)
            );
        }
        // our upload is suppressed; a kill it would carry still lands alone
        disputeManager["attempt"] = (
            forkId,
            { kill, killProof, refusedCalls }
        ) =>
            kill
                ? disputeManager["sendKillAlone"](
                      forkId,
                      killProof,
                      refusedCalls
                  )
                : Promise.resolve(undefined);
        return this.stubSilentDisputeAgreement();
    }

    /** The peer answers no view and signs no merged dispute: the others run the on-chain process. */
    public stubSilentDisputeAgreement(): boolean {
        const agreement =
            this.service.p2pManager.localRpc.disputeAgreementService;
        agreement.takeView = async () => undefined;
        agreement.takeSignature = async () => undefined;
        return true;
    }

    /**
     * The audits of the views this peer receives do not find the fork's
     * genesis; its other audits do.
     */
    public stubLoseGenesisInViewAudits(): boolean {
        const agreement =
            this.service.p2pManager.localRpc.disputeAgreementService;
        const { stateProof } = this.service.sm;
        const viewAudit = this.service.viewAuditContext;
        const judge = agreement["isViewValid"].bind(agreement);
        agreement["isViewValid"] = (...args) =>
            viewAudit.run(true, () => judge(...args));
        const getGenesis = stateProof.getGenesis.bind(stateProof);
        stateProof.getGenesis = (forkId) =>
            viewAudit.getStore() ? undefined : getGenesis(forkId);
        return true;
    }

    /** This peer takes no part in dispute rounds and waits for none: its disputes go straight to the window. */
    public stubSkipDisputeAgreement(): boolean {
        const agreement =
            this.service.p2pManager.localRpc.disputeAgreementService;
        agreement.share = async () => undefined;
        agreement.negotiate = async () => false;
        this.service.skipsDisputeAgreement = true;
        return this.stubSilentDisputeAgreement();
    }

    public restoreDisputeInitiation(): boolean {
        const disputeManager = this.service.sm.disputeManager;
        const original = this.service.stubOriginals.get("disputeInitiation");
        if (original === undefined) return false;
        disputeManager["attempt"] =
            original as (typeof disputeManager)["attempt"];
        this.service.stubOriginals.delete("disputeInitiation");
        if (this.service.skipsDisputeAgreement) return true;
        const agreement: Partial<DisputeAgreementService> =
            this.service.p2pManager.localRpc.disputeAgreementService;
        delete agreement.takeView;
        delete agreement.takeSignature;
        return true;
    }

    /**
     * Record-only: count this peer's dispute audits instead of running them.
     * Each answers valid, so the window persists without the audit's replay.
     */
    public stubRecordDisputeAudits(): boolean {
        const validation = this.service.sm.disputeValidationService;
        if (!this.service.stubOriginals.has("disputeAudits"))
            this.service.stubOriginals.set(
                "disputeAudits",
                validation.audit.bind(validation)
            );
        this.service.recordedDisputeAuditCount = 0;
        validation.audit = (async () => {
            this.service.recordedDisputeAuditCount += 1;
            return true;
        }) as typeof validation.audit;
        return true;
    }

    /**
     * Record-only: the disputer of every dispute this peer audits; each
     * audit runs. `restoreDisputeAudits` restores it.
     */
    public stubRecordAuditedDisputers(): boolean {
        const validation = this.service.sm.disputeValidationService;
        if (!this.service.stubOriginals.has("disputeAudits"))
            this.service.stubOriginals.set(
                "disputeAudits",
                validation.audit.bind(validation)
            );
        const audit = this.service.stubOriginals.get(
            "disputeAudits"
        ) as typeof validation.audit;
        this.service.auditedDisputers = [];
        validation.audit = (dispute, auditingData) => {
            this.service.auditedDisputers.push(
                dispute.input.disputer as string
            );
            return audit(dispute, auditingData);
        };
        return true;
    }

    public getAuditedDisputers(): string[] {
        return [...this.service.auditedDisputers];
    }

    public getRecordedDisputeAuditCount(): number {
        return this.service.recordedDisputeAuditCount;
    }

    public restoreDisputeAudits(): boolean {
        const validation = this.service.sm.disputeValidationService;
        const original = this.service.stubOriginals.get("disputeAudits");
        if (original === undefined) return false;
        validation.audit = original as typeof validation.audit;
        this.service.stubOriginals.delete("disputeAudits");
        return true;
    }

    /** Fail the next final-dispute output preparation, then restore immediately. */
    public stubFailNextFinalDisputePreparation(): boolean {
        const agreementManager = this.service.sm.agreementManager;
        if (!this.service.stubOriginals.has("finalDisputePreparation")) {
            this.service.stubOriginals.set(
                "finalDisputePreparation",
                agreementManager.getLatestSnapshotFromStateProof.bind(
                    agreementManager
                )
            );
        }
        const original = this.service.stubOriginals.get(
            "finalDisputePreparation"
        ) as typeof agreementManager.getLatestSnapshotFromStateProof;
        agreementManager.getLatestSnapshotFromStateProof = ((...args) => {
            agreementManager.getLatestSnapshotFromStateProof = original;
            this.service.stubOriginals.delete("finalDisputePreparation");
            void args;
            throw new Error("Forced final-dispute output preparation failure");
        }) as typeof agreementManager.getLatestSnapshotFromStateProof;
        return true;
    }

    public restoreFinalDisputePreparation(): boolean {
        const agreementManager = this.service.sm.agreementManager;
        const original = this.service.stubOriginals.get(
            "finalDisputePreparation"
        );
        if (original === undefined) return false;
        agreementManager.getLatestSnapshotFromStateProof =
            original as typeof agreementManager.getLatestSnapshotFromStateProof;
        this.service.stubOriginals.delete("finalDisputePreparation");
        return true;
    }

    /** Hold DisputeReducedResultCommitted events instead of handling them. */
    public stubHoldReducedCommitEvents(): boolean {
        const eventHandler = this.service.sm.eventHandler;
        if (!this.service.stubOriginals.has("reducedCommitEvents")) {
            this.service.stubOriginals.set(
                "reducedCommitEvents",
                eventHandler.onDisputeReducedResultCommitted.bind(eventHandler)
            );
        }
        eventHandler.onDisputeReducedResultCommitted = (async (
            ...args: unknown[]
        ) => {
            this.service.heldReducedCommitArgs.push(args);
        }) as typeof eventHandler.onDisputeReducedResultCommitted;
        return true;
    }

    public restoreReducedCommitEvents(replay: boolean): boolean {
        const eventHandler = this.service.sm.eventHandler;
        const original = this.service.stubOriginals.get("reducedCommitEvents");
        if (original === undefined) return false;
        const restored =
            original as typeof eventHandler.onDisputeReducedResultCommitted;
        eventHandler.onDisputeReducedResultCommitted = restored;
        this.service.stubOriginals.delete("reducedCommitEvents");
        const held = this.service.heldReducedCommitArgs.splice(0);
        if (replay) {
            for (const args of held) {
                void (restored as (...a: unknown[]) => Promise<void>)(...args);
            }
        }
        return true;
    }

    /**
     * Hold this peer's threshold-final dispute events: the handler records
     * each one and returns, so the event stream moves on while the peer
     * stays on the disputed fork. Other dispute events run.
     */
    public stubHoldFinalDisputeCommittedEvents(): boolean {
        const eventHandler = this.service.sm.eventHandler;
        if (!this.service.stubOriginals.has("finalDisputeEvents"))
            this.service.stubOriginals.set(
                "finalDisputeEvents",
                eventHandler.onDisputeCommitted.bind(eventHandler)
            );
        const original = this.service.stubOriginals.get(
            "finalDisputeEvents"
        ) as typeof eventHandler.onDisputeCommitted;
        eventHandler.onDisputeCommitted = (async (...args) => {
            const [, , , isFinal] = args;
            if (!isFinal) return original(...args);
            this.service.heldFinalDisputeArgs.push(args);
        }) as typeof eventHandler.onDisputeCommitted;
        return true;
    }

    public getHeldFinalDisputeCommittedCount(): number {
        return this.service.heldFinalDisputeArgs.length;
    }

    /** Restore the handler; with `replay`, the held events run through it in order (not awaited). */
    public restoreFinalDisputeCommittedEvents(replay: boolean): boolean {
        const eventHandler = this.service.sm.eventHandler;
        const original = this.service.stubOriginals.get("finalDisputeEvents");
        if (original === undefined) return false;
        const restored = original as typeof eventHandler.onDisputeCommitted;
        eventHandler.onDisputeCommitted = restored;
        this.service.stubOriginals.delete("finalDisputeEvents");
        const held = this.service.heldFinalDisputeArgs.splice(0);
        if (replay)
            for (const args of held)
                void (restored as (...a: unknown[]) => Promise<void>)(...args);
        return true;
    }

    /** `ReductionManager.tryReduce` counts calls and resolves as a no-op. */
    public stubReduceNoop(): boolean {
        const reductionManager = this.service.sm.reductionManager;
        if (!this.service.stubOriginals.has("reduce")) {
            this.service.stubOriginals.set(
                "reduce",
                reductionManager.tryReduce.bind(reductionManager)
            );
        }
        this.service.reduceCallCount = 0;
        reductionManager.tryReduce = (async () => {
            this.service.reduceCallCount += 1;
            return undefined;
        }) as typeof reductionManager.tryReduce;
        return true;
    }

    /** `ReductionManager.tryReduce` counts calls and forwards to the real method. */
    public stubRecordReduce(): boolean {
        const reductionManager = this.service.sm.reductionManager;
        if (!this.service.stubOriginals.has("reduce")) {
            this.service.stubOriginals.set(
                "reduce",
                reductionManager.tryReduce.bind(reductionManager)
            );
        }
        this.service.reduceCallCount = 0;
        const original = this.service.stubOriginals.get(
            "reduce"
        ) as typeof reductionManager.tryReduce;
        reductionManager.tryReduce = ((forkId) => {
            this.service.reduceCallCount += 1;
            return original(forkId);
        }) as typeof reductionManager.tryReduce;
        return true;
    }

    public restoreReduce(): boolean {
        const reductionManager = this.service.sm.reductionManager;
        const original = this.service.stubOriginals.get("reduce");
        if (original === undefined) return false;
        reductionManager.tryReduce =
            original as typeof reductionManager.tryReduce;
        this.service.stubOriginals.delete("reduce");
        return true;
    }

    public getReduceCallCount(): number {
        return this.service.reduceCallCount;
    }

    /** Make the next reduction simulation fail with a selected contract error. */
    public stubNextReductionSimulationError(
        errorName: ReductionSimulationErrorName
    ): boolean {
        const contract = this.service.sm.stateChannelManagerContract;
        const runner = contract.runner;
        if (!runner?.call) {
            throw new Error(
                "Reduction simulation runner does not support call"
            );
        }
        if (!this.service.stubOriginals.has("reductionSimulation")) {
            this.service.stubOriginals.set(
                "reductionSimulation",
                runner.call.bind(runner)
            );
        }
        const original = this.service.stubOriginals.get(
            "reductionSimulation"
        ) as NonNullable<typeof runner.call>;
        const multicallSelector =
            contract.interface.getFunction("multicall")!.selector;
        // Built from the error's own ABI fragment, so an error that takes
        // arguments still yields revert data the client can decode. A
        // hand-hashed `Name()` selector decodes to nothing once the error
        // gains a parameter.
        const encodedRevert = encodedCustomErrorRevert(errorName);
        runner.call = async (transaction) => {
            if (!String(transaction.data).startsWith(multicallSelector)) {
                return await original(transaction);
            }
            runner.call = original;
            this.service.stubOriginals.delete("reductionSimulation");
            throw { data: encodedRevert };
        };
        return true;
    }

    /**
     * Record each `spectateService.requestSync` call and its selected peer. A
     * forwarded call also records its start, settle time, result and the
     * timeout of the request it started; with
     * `holdResults`, its result is parked after that record until
     * `restoreSpectateSync`.
     */
    public stubRecordSpectateSync(
        forward: boolean,
        holdResults = false
    ): boolean {
        const spectate = this.p2pManager.localRpc.spectateService;
        if (!this.service.stubOriginals.has("spectateSync")) {
            this.service.stubOriginals.set(
                "spectateSync",
                spectate.requestSync.bind(spectate)
            );
        }
        this.service.spectateSyncCallCount = 0;
        this.service.spectateSyncTargets.length = 0;
        this.service.spectateSyncSettles.length = 0;
        this.service.spectateSyncResultGate?.release();
        const resultGate = holdResults ? this.service.createGate() : undefined;
        this.service.spectateSyncResultGate = resultGate;
        const original = this.service.stubOriginals.get(
            "spectateSync"
        ) as typeof spectate.requestSync;
        // a call starts its request before its first await: the hook reads
        // the timeout that request got
        let requestTimeoutMs: number | undefined;
        this.service.removeSyncStartHook?.();
        this.service.removeSyncStartHook = this.service.addSyncHook({
            onStart: (timeoutMs) => {
                requestTimeoutMs = timeoutMs;
            }
        });
        spectate.requestSync = (
            ...args: Parameters<typeof spectate.requestSync>
        ) => {
            this.service.recordSpectateSyncCall(String(args[0]));
            if (!forward)
                return Promise.resolve(verified(this.service.sm.forkId));
            const callNumber = this.service.spectateSyncCallCount;
            const startedAt = Date.now();
            requestTimeoutMs = undefined;
            const pending = original(...args);
            const startedRequestTimeoutMs = requestTimeoutMs;
            return pending.then(async (result) => {
                this.service.spectateSyncSettles.push({
                    callNumber,
                    startedAt,
                    settledAt: Date.now(),
                    result,
                    ...(startedRequestTimeoutMs !== undefined && {
                        requestTimeoutMs: startedRequestTimeoutMs
                    })
                });
                if (resultGate) {
                    resultGate.entered += 1;
                    await resultGate.gate;
                }
                return result;
            });
        };
        return true;
    }

    public getSpectateSyncSettles(): SpectateSyncSettle[] {
        return this.service.spectateSyncSettles;
    }

    public restoreSpectateSync(): boolean {
        const spectate = this.p2pManager.localRpc.spectateService;
        this.service.spectateSyncResultGate?.release();
        this.service.spectateSyncResultGate = undefined;
        this.service.removeSyncStartHook?.();
        this.service.removeSyncStartHook = undefined;
        const original = this.service.stubOriginals.get("spectateSync");
        if (original === undefined) return false;
        spectate.requestSync = original as typeof spectate.requestSync;
        this.service.stubOriginals.delete("spectateSync");
        return true;
    }

    public getSpectateSyncCallCount(): number {
        return this.service.spectateSyncCallCount;
    }

    /** Resolves with the sync targets once `count` sync calls have been made. */
    public waitForSpectateSyncCalls(count: number): Promise<string[]> {
        return this.service.waitForSpectateSyncCalls(count);
    }

    /** Staging: force this peer's session status (fault injection). */
    public setPeerStatus(status: Status): boolean {
        this.service.sm.setStatus(status);
        return true;
    }

    public holdLobbyReply(
        kind: HeldLobbyReplyKind,
        rejectOnRelease = false
    ): boolean {
        this.service.holdLobbyReply(kind, rejectOnRelease);
        return true;
    }

    public releaseLobbyReply(): number {
        return this.service.releaseLobbyReply();
    }

    public delayCommitReplyUntilNegotiation(): boolean {
        this.service.delayCommitReplyUntilNegotiation();
        return true;
    }

    public holdNegotiationReply(kind: HeldNegotiationReplyKind): boolean {
        this.service.holdNegotiationReply(kind);
        return true;
    }

    public releaseNegotiationReply(): number {
        return this.service.releaseNegotiationReply();
    }

    public getHeldNegotiationReplyCount(): number {
        return this.service.getHeldNegotiationReplyCount();
    }

    public holdMatchedNegotiation(fail = false): boolean {
        this.service.holdMatchedNegotiation(fail);
        return true;
    }

    public releaseMatchedNegotiation(): number {
        return this.service.releaseMatchedNegotiation();
    }

    public getHeldMatchedNegotiationCount(): number {
        return this.service.getHeldMatchedNegotiationCount();
    }

    public holdLobbyCompletion(): boolean {
        this.service.holdLobbyCompletion();
        return true;
    }

    public releaseLobbyCompletion(): number {
        return this.service.releaseLobbyCompletion();
    }

    public failNextMatchedNegotiation(): boolean {
        this.service.failNextMatchedNegotiation();
        return true;
    }

    public holdSpectateResponses(fail = false, beforeAnswer = false): boolean {
        this.service.holdSpectateResponses(fail, beforeAnswer);
        return true;
    }

    public releaseSpectateResponses(): number {
        return this.service.releaseSpectateResponses();
    }

    public getHeldSpectateResponseCount(): number {
        return this.service.getHeldSpectateResponseCount();
    }

    public holdOpenedStatusRefresh(
        heldRead: HeldOpenedStatusRead,
        autoReleaseMs?: number
    ): boolean {
        this.service.holdOpenedStatusRefresh(heldRead, autoReleaseMs);
        return true;
    }

    public releaseOpenedStatusRefresh(): number {
        return this.service.releaseOpenedStatusRefresh();
    }

    public holdParticipantCheck(): boolean {
        this.service.holdParticipantCheck();
        return true;
    }

    public releaseParticipantCheck(answer: ParticipantCheckAnswer): number {
        return this.service.releaseParticipantCheck(answer);
    }

    public releaseOneParticipantCheck(answer: ParticipantCheckAnswer): boolean {
        return this.service.releaseOneParticipantCheck(answer);
    }

    public getHeldParticipantCheckCount(): number {
        return this.service.getHeldParticipantCheckCount();
    }

    public getHeldOpenedStatusRefreshCount(): number {
        return this.service.getHeldOpenedStatusRefreshCount();
    }

    public holdMembershipReceipt(
        kind: HeldMembershipReceiptKind,
        fail = false
    ): boolean {
        this.service.holdMembershipReceipt(kind, fail);
        return true;
    }

    public holdMembershipSubmission(kind: HeldMembershipReceiptKind): boolean {
        this.service.holdMembershipSubmission(kind);
        return true;
    }

    public holdFirstJoinSendAfterEstimate(
        kind?: HeldMembershipReceiptKind
    ): boolean {
        this.service.holdFirstJoinSendAfterEstimate(kind);
        return true;
    }

    public getHeldJoinSendAfterEstimateCount(): number {
        return this.service.getHeldJoinSendAfterEstimateCount();
    }

    public releaseJoinSendAfterEstimate(): number {
        return this.service.releaseJoinSendAfterEstimate();
    }

    /** Releases the submissions held so far and keeps holding later ones. */
    public releaseOneMembershipSubmission(): number {
        return this.service.releaseOneMembershipSubmission();
    }

    /**
     * Abort the runtime after this request answers, then release the held
     * submissions into the disposed runtime; the teardown waits for their outcome.
     */
    public abortReleasingMembershipSubmission(): boolean {
        this.service.abortReleasingMembershipSubmission();
        return true;
    }

    public holdQueueProbe(): boolean {
        this.service.holdQueueProbe();
        return true;
    }
    public getQueueProbeObservation() {
        return this.service.getQueueProbeObservation();
    }
    public releaseQueueProbe(): boolean {
        this.service.releaseQueueProbe();
        return true;
    }

    public async startTimeoutConstruction(
        writer: string,
        height?: BlockHeight
    ): Promise<boolean> {
        return this.service.startTimeoutConstruction(writer, height);
    }

    public holdTimeoutBuild(
        seam: "predecessor" | "slot" = "predecessor"
    ): boolean {
        this.service.holdTimeoutBuild(seam);
        return true;
    }

    public getTimeoutBuildObservation(): { entered: number; stored: number } {
        return this.service.getTimeoutBuildObservation();
    }

    public releaseTimeoutBuild(): boolean {
        this.service.releaseTimeoutBuild();
        return true;
    }

    public restoreTimeoutBuildRecording(): boolean {
        this.service.restoreTimeoutBuildRecording();
        return true;
    }

    public stubFailChainReads(
        method:
            | "getBlockCallDataCommitment"
            | "getDisputeWindowCreationTimestamp"
            | "getPendingParticipants"
            | "getReducedResult"
            | "getStateSnapshot",
        times: number
    ): boolean {
        this.service.stubFailChainReads(method, times);
        return true;
    }

    public getChainReadObservation(): { failed: number; passed: number } {
        return this.service.getChainReadObservation();
    }

    public restoreChainReadFailures(): boolean {
        this.service.restoreChainReadFailures();
        return true;
    }

    public stubRecordPendingReadRechecks(): boolean {
        this.service.stubRecordPendingReadRechecks();
        return true;
    }

    public getPendingReadRecheckDelays(): number[] {
        return this.service.getPendingReadRecheckDelays();
    }

    public restorePendingReadRecheckRecording(): boolean {
        this.service.restorePendingReadRecheckRecording();
        return true;
    }

    /** Record each dispute request's fork; forwarded to the real request unless `shouldForward` is false. */
    public stubRecordDisputeRequests(shouldForward = true): boolean {
        this.service.stubRecordDisputeRequests(shouldForward);
        return true;
    }

    public getRecordedDisputeRequests(): string[] {
        return this.service.getRecordedDisputeRequests();
    }

    public restoreDisputeRequestRecording(): boolean {
        this.service.restoreDisputeRequestRecording();
        return true;
    }

    /** Record-only: each retained-slash check this peer runs, its fork and whether it settled. */
    public stubRecordRetainedSlashChecks(): boolean {
        this.service.stubRecordRetainedSlashChecks();
        return true;
    }

    public getRecordedRetainedSlashChecks(): RetainedSlashCheck[] {
        return this.service.getRecordedRetainedSlashChecks();
    }

    public stubNodeFailureOnReductionCalls(
        failure: ReductionNodeFailure
    ): boolean {
        this.service.stubNodeFailureOnReductionCalls(failure);
        return true;
    }

    public stubRecordChainCallBlocks(
        functionNames: ("getBlockCallDataCommitment" | "hasInvalidTimestamp")[]
    ): boolean {
        this.service.stubRecordChainCallBlocks(functionNames);
        return true;
    }

    public getChainCallBlocks(): [string, unknown, number | null][] {
        return this.service.getChainCallBlocks();
    }

    public restoreChainCallBlocks(): boolean {
        this.service.restoreChainCallBlocks();
        return true;
    }

    public getReductionCallObservation(): { failed: number } {
        return this.service.getReductionCallObservation();
    }

    public restoreNodeFailureOnReductionCalls(): boolean {
        this.service.restoreNodeFailureOnReductionCalls();
        return true;
    }

    public stubFailDisputedForkChecks(times: number): boolean {
        this.service.stubFailDisputedForkChecks(times);
        return true;
    }

    public getDisputedForkCheckObservation(): {
        failed: number;
        passed: number;
    } {
        return this.service.getDisputedForkCheckObservation();
    }

    public restoreDisputedForkCheckFailures(): boolean {
        this.service.restoreDisputedForkCheckFailures();
        return true;
    }

    /** Record each transaction handed to block production: its stamped fork and height. */
    public recordPlayedTransactions(): boolean {
        this.service.recordPlayedTransactions();
        return true;
    }

    public getPlayedTransactions(): PlayedTransactionRecord[] {
        return this.service.getPlayedTransactions();
    }

    public restorePlayedTransactionRecording(): boolean {
        this.service.restorePlayedTransactionRecording();
        return true;
    }

    public stubFailKillPeriodReads(times: number): boolean {
        this.service.stubFailKillPeriodReads(times);
        return true;
    }

    public getKillPeriodReadObservation(): {
        failed: number;
        passed: number;
    } {
        return this.service.getKillPeriodReadObservation();
    }

    public restoreKillPeriodReadFailures(): boolean {
        this.service.restoreKillPeriodReadFailures();
        return true;
    }

    public recordIngestOutcomes(): boolean {
        this.service.recordIngestOutcomes();
        return true;
    }

    public recordSyncEmissions(): boolean {
        this.service.recordSyncEmissions();
        return true;
    }

    public getSyncEmissionRecords(): SyncEmissionRecords {
        return this.service.getSyncEmissionRecords();
    }

    public restoreSyncEmissionRecording(): boolean {
        this.service.restoreSyncEmissionRecording();
        return true;
    }

    /** Hold this peer's next verified sync at its atomic step's entry; each persistence outcome recorded. */
    public holdSyncAtomicEntry(): boolean {
        this.service.holdSyncAtomicEntry();
        return true;
    }

    public getSyncAtomicEntryEntered(): number {
        return this.service.getSyncAtomicEntryEntered();
    }

    public getSyncPersistenceRecords(): string[] {
        return this.service.getSyncPersistenceRecords();
    }

    public releaseSyncAtomicEntry(): boolean {
        this.service.releaseSyncAtomicEntry();
        return true;
    }

    /** Record the tail blocks this node's syncs dry-run, unchanged. */
    public recordStagedSyncReplay(): boolean {
        this.service.recordStagedSyncReplay();
        return true;
    }

    public getStagedSyncReplayRecords(): StagedSyncReplayRecord[] {
        return this.service.getStagedSyncReplayRecords();
    }

    /** Record-only: the view this peer holds at each abort event. */
    public recordAbortViews(forkId: ForkId): boolean {
        this.service.recordAbortViews(forkId);
        return true;
    }

    public getAbortViews(): Promise<SyncView[]> {
        return this.service.getAbortViews();
    }

    public restoreAbortViewRecording(): boolean {
        this.service.restoreAbortViewRecording();
        return true;
    }

    /** Delivers the chain's reduced result logs of `forkId` to this peer's event pipeline, not awaiting their handling. */
    public async deliverReducedResultEvents(forkId: ForkId): Promise<number> {
        return await this.service.deliverReducedResultEvents(forkId);
    }

    public async awaitDeliveredReducedResultEvents(): Promise<number> {
        return await this.service.awaitDeliveredReducedResultEvents();
    }

    public restoreSyncAtomicEntryHold(): boolean {
        this.service.restoreSyncAtomicEntryHold();
        return true;
    }

    /** Lowers this peer's snapshot post byte threshold to one byte above its tracked proof bytes of `forkId`. */
    public stubSnapshotPostProofBytesAboveOwnGrowth(forkId: ForkId): {
        proofBytes: number;
        snapshotPostProofBytes: number;
    } {
        return this.service.stubSnapshotPostProofBytesAboveOwnGrowth(forkId);
    }

    public stubSyncProofBytesBelowOwnProof(forkId: ForkId): {
        proofBytes: number;
        syncProofBytes: number;
    } {
        return this.service.stubSyncProofBytesBelowOwnProof(forkId);
    }

    public restoreSyncProofBytes(): boolean {
        this.service.restoreSyncProofBytes();
        return true;
    }

    /** Sets `MAX_SYNC_DISPUTE_WINDOWS` (inline peers share it); returns the value it had, to restore. */
    public setMaxSyncDisputeWindows(limit: number): number {
        const previous = config.MAX_SYNC_DISPUTE_WINDOWS;
        config.MAX_SYNC_DISPUTE_WINDOWS = limit;
        return previous;
    }

    /** Sets `MAX_SYNC_ANSWER_BYTES` (inline peers share it); returns the value it had, to restore. */
    public setMaxSyncAnswerBytes(limit: number): number {
        const previous = config.MAX_SYNC_ANSWER_BYTES;
        config.MAX_SYNC_ANSWER_BYTES = limit;
        return previous;
    }

    public observeSync(
        responderAddress: string,
        forkId: ForkId,
        blockHeight: number | null
    ): Promise<SyncObservation> {
        return this.service.observeSync(responderAddress, forkId, blockHeight);
    }

    /** Puts back a dequeued network copy whose queue window elapsed. */
    public async putBackExpiredNetworkEntry(
        encodedConfirmation: string,
        senderAddress: Address
    ): Promise<Hash> {
        return this.service.putBackExpiredNetworkEntry(
            encodedConfirmation,
            senderAddress
        );
    }

    public async runPipelineCountingSignerRecoveries(
        encodedConfirmation: string
    ): Promise<{
        keepConnection: boolean;
        recoveries: number;
        tipHeight: number | null;
    }> {
        return this.service.runPipelineCountingSignerRecoveries(
            encodedConfirmation
        );
    }

    public getIngestOutcomeRecords(): {
        senderAddress: string;
        blockHash: string;
        outcome: string;
    }[] {
        return this.service.getIngestOutcomeRecords();
    }

    public restoreIngestOutcomeRecording(): boolean {
        this.service.restoreIngestOutcomeRecording();
        return true;
    }

    public recordStoredMerges(): boolean {
        this.service.recordStoredMerges();
        return true;
    }

    public getStoredMergeRecords(): StoredMergeRecord[] {
        return this.service.getStoredMergeRecords();
    }

    public restoreStoredMergeRecording(): boolean {
        this.service.restoreStoredMergeRecording();
        return true;
    }

    public stubThrowSyncApplication(failure?: SyncApplicationFailure): boolean {
        this.service.stubThrowSyncApplication(failure);
        return true;
    }

    public getSyncApplicationObservation(): { thrown: number } {
        return this.service.getSyncApplicationObservation();
    }

    public restoreSyncApplicationStub(): boolean {
        this.service.restoreSyncApplicationStub();
        return true;
    }

    public holdInitHandshakes(): boolean {
        this.service.holdInitHandshakes();
        return true;
    }

    public getHeldHandshakeCount(): number {
        return this.service.getHeldHandshakeCount();
    }

    public releaseInitHandshakes(): boolean {
        this.service.releaseInitHandshakes();
        return true;
    }

    public holdInitHandshakesAndCompletionWaits(): boolean {
        this.service.holdInitHandshakesAndCompletionWaits();
        return true;
    }

    public releaseInitHandshakesAndCompletionWaits(): boolean {
        this.service.releaseInitHandshakesAndCompletionWaits();
        return true;
    }

    public recordConfirmationOperations(): boolean {
        this.service.recordConfirmationOperations();
        return true;
    }

    public async settleConfirmationOperations(
        blockHashes?: Hash[]
    ): Promise<boolean> {
        await this.service.settleConfirmationOperations(blockHashes);
        return true;
    }

    /** Drop a proven peer's profile; its open transports keep their address. */
    public stubUnregisterPeerProfile(peerAddress: Address): boolean {
        return this.service.unregisterPeerProfile(peerAddress);
    }

    /** Drop the profile of every transport the handshake hold parked. */
    public stubUnregisterHeldHandshakeProfiles(): number {
        return this.service.unregisterHeldHandshakeProfiles();
    }

    public restoreUnregisteredProfiles(): number {
        return this.service.restoreUnregisteredProfiles();
    }

    /**
     * Record inbound request frames for `service`, or every frame from
     * `senderAddress`, with their connection.
     */
    public stubCaptureInboundRequestFrames(
        filter: { service: string } | { senderAddress: string }
    ): boolean {
        this.service.captureInboundRequestFrames(filter);
        return true;
    }

    public getCapturedFrameCount(): number {
        return this.service.capturedRequestFrames.length;
    }

    /** Deliver a captured frame again on the connection it arrived on. */
    public injectCapturedRequestFrame(
        index: number
    ): Promise<{ transportClosed: boolean }> {
        return this.service.injectCapturedRequestFrame(index);
    }

    public restoreInboundRequestFrames(): boolean {
        this.service.restoreInboundRequestFrames();
        return true;
    }

    public countInitHandshakeCalls(): boolean {
        this.service.countInitHandshakeCalls();
        return true;
    }

    public getInitHandshakeCallCount(): number {
        return this.service.getInitHandshakeCallCount();
    }

    /** Fail `kind` submissions with a failed receipt (only the first with `once`; a passing replay with `isReplayPassing`); counted, never held. */
    public failMembershipReceipt(
        kind: HeldMembershipReceiptKind,
        failure?: MembershipReceiptFailure
    ): boolean {
        this.service.failMembershipReceipt(kind, failure);
        return true;
    }

    public getMembershipReplays(): RecordedMembershipReplay[] {
        return this.service.getMembershipReplays();
    }

    public landMembershipSubmissionThenFail(
        kind: HeldMembershipReceiptKind
    ): boolean {
        this.service.landMembershipSubmissionThenFail(kind);
        return true;
    }

    public failMembershipSubmissionUncertain(
        kind: HeldMembershipReceiptKind
    ): boolean {
        this.service.failMembershipSubmissionUncertain(kind);
        return true;
    }

    public releaseMembershipReceipt(): number {
        return this.service.releaseMembershipReceipt();
    }

    public getHeldMembershipReceiptCount(): number {
        return this.service.getHeldMembershipReceiptCount();
    }

    public holdSetChannelId(): boolean {
        this.service.holdSetChannelId();
        return true;
    }

    public releaseSetChannelId(): number {
        return this.service.releaseSetChannelId();
    }

    public getHeldSetChannelIdCount(): number {
        return this.service.getHeldSetChannelIdCount();
    }

    public holdEventListenerRemoval(): boolean {
        this.service.holdEventListenerRemoval();
        return true;
    }

    public releaseEventListenerRemoval(): number {
        return this.service.releaseEventListenerRemoval();
    }

    public getHeldEventListenerRemovalCount(): number {
        return this.service.getHeldEventListenerRemovalCount();
    }

    public overrideLobbyRoleDuration(durationMs: number): boolean {
        this.service.overrideLobbyRoleDuration(durationMs);
        return true;
    }

    public restoreLobbyRoleDuration(): boolean {
        return this.service.restoreLobbyRoleDuration();
    }

    /**
     * Record every `shouldAddOwnEvidence` audit and the evidence comparison
     * `constructDispute` call inside it, count the other `constructDispute`
     * calls, and forward all. `fault` applies only to the next comparison.
     */
    public stubRecordEvidenceComparisons(
        fault?: EvidenceComparisonFault
    ): boolean {
        this.service.evidenceComparisons.install(this.service.sm, fault);
        return true;
    }

    public getRecordedEvidenceComparisons(): {
        comparisons: RecordedEvidenceComparison[];
        audits: RecordedEvidenceAudit[];
        disputeBuilds: number;
        isHolding: boolean;
    } {
        const recorder = this.service.evidenceComparisons;
        return {
            comparisons: recorder.comparisons.map((comparison) => ({
                ...comparison
            })),
            audits: recorder.audits.map((audit) => ({ ...audit })),
            disputeBuilds: recorder.disputeBuilds,
            isHolding: recorder.isHolding
        };
    }

    public releaseHeldEvidenceComparison(
        release: HeldEvidenceComparisonRelease
    ): boolean {
        return this.service.evidenceComparisons.releaseHeldComparison(release);
    }

    /** Ask `shouldAddOwnEvidence` again with the last audited dispute. */
    public repeatLastEvidenceAudit(): Promise<RecordedEvidenceAudit> {
        return this.service.evidenceComparisons.repeatLastAudit();
    }

    public restoreEvidenceComparisons(): boolean {
        return this.service.evidenceComparisons.restore();
    }

    /**
     * Record every live `onBlockConfirmation` RPC run (arrival and guard
     * re-runs), the queue intake each run reaches and each response sent
     * for it; forward all.
     */
    public stubRecordLiveBlockRetention(): boolean {
        this.service.liveBlockRetention.install(this.service.sm);
        return true;
    }

    public getRecordedLiveBlockRetention(): {
        deliveries: RecordedLiveBlockDelivery[];
        retainedCount: number;
    } {
        const recorder = this.service.liveBlockRetention;
        return {
            deliveries: recorder.deliveries.map((delivery) => ({
                ...delivery,
                intakes: delivery.intakes.map((intake) => ({ ...intake })),
                responses: delivery.responses.map((response) => ({
                    ...response
                }))
            })),
            retainedCount: recorder.retainedCount
        };
    }

    public restoreLiveBlockRetention(): boolean {
        return this.service.liveBlockRetention.restore();
    }
}

export default StubRpcMethods;
