// @spec-test-coverage-ignore: RPC fixture support exercised by owning E2E declarations.
import { EvidenceComparisonRecorder } from "./node/EvidenceComparisonRecorder";
import { LiveBlockRetentionRecorder } from "./node/LiveBlockRetentionRecorder";
import StubRpcMethods from "./StubRpcMethods";
import type { HarnessControlRpcShape } from "../../HarnessControlRpc";
import { localExecutorConnection } from "../mirror/MirrorService";
import { recoverSigner } from "@/cache";
import Clock from "@/Clock";
import type DisputeBuilder from "@/disputeManager/DisputeBuilder";
import { Block } from "@/models";
import StateSnapshot from "@/models/StateSnapshot";
import type P2PManager from "@/P2PManager";
import type PeerProfile from "@/PeerProfile";
import type { BannablePeerInfo } from "@/PeerProfile";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import type InitHandshakeService from "@/rpc/network/services/initHandshake/InitHandshakeService";
import type LobbyMatchingRpcMethods from "@/rpc/network/services/lobbyMatching/LobbyMatchingRpcMethods";
import type { LobbyMatch } from "@/rpc/network/services/lobbyMatching/LobbyMatchingTypes";
import type OpenChannelNegotiationRpcMethods from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationRpcMethods";
import type {
    MatchedNegotiationOptions,
    NegotiationOutcome
} from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationService";
import type SpectateService from "@/rpc/network/services/spectate/SpectateService";
import type { SyncResult } from "@/rpc/network/services/spectate/SpectateService";
import { deserializeRpcFrame } from "@/rpc/Rpc";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import type MembershipService from "@/stateManager/membership/MembershipService";
import type StateManager from "@/stateManager/StateManager";
import type AValidationStrategy from "@/stateManager/validationStrategy/AValidationStrategy";
import { toProvenHistory, toStoredProof } from "@/stateProof/storedTail";
import {
    type AnchorInput,
    type ProofInput,
    ReRootVerdict,
    type WithStateMutex
} from "@/stateProof/types";
import type { JoinRecord } from "@/storage/ForceJoinStorage";
import { BlockOrigin, type QueuedBlockEntry } from "@/storage/QueueStorage";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { ProvenHistory } from "@/types/disputes";
import { Status } from "@/types/flags";
import {
    DisputeFraudProofType,
    toSolidityDisputeFraudProofType
} from "@/types/sol-enums";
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
    getChecksumAddress,
    LocalDiscoveryServer,
    multicallLastCallRevertData,
    sleep,
    tryDecodeCustomError,
    Type
} from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import type { RaceConditionErrorName } from "@/utils/evmErrorHandler";
import { Mutex } from "@/utils/Mutex";
import type { TimeoutManager } from "@/utils/TimeoutManager";
import * as factory from "@test/factory";
import { signBlockVariant } from "@test/fixtures/QueueAdmissionFixture";
import { deferred } from "@test/utils/deferred";
import type { StateChannelManagerInterface } from "@typechain-types";
import type { StateSnapshotStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type {
    DisputeAuditingDataStruct,
    DisputeConfirmationStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import type { DisputeFraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import {
    AbiCoder,
    type AddressLike,
    type BigNumberish,
    type CallExceptionAction,
    type ContractTransactionResponse,
    type FunctionFragment,
    dataLength,
    getBytes,
    hexlify,
    id,
    type Interface,
    JsonRpcApiProvider,
    type Log,
    resolveAddress,
    toQuantity,
    type TransactionRequest,
    Wallet,
    ZeroAddress
} from "ethers";
import { AsyncLocalStorage } from "node:async_hooks";
import WebSocket, { WebSocketServer } from "ws";

// `NetworkTransport` is used both for `createRPCMethods` and the captured transport.

export type BlockWorkHoldPoint =
    | "queueDequeue"
    | "queue"
    | "authoring"
    | "authoringStart"
    | "commit"
    | "signature"
    | "confirmation"
    | "confirmationValidation"
    | "proofConfirmationValidation"
    | "storedMerge"
    | "stateApplicationInspection";

/**
 * Where a held snapshot post parks: `send` before the contract method (it is
 * prepared, not estimated); `broadcast` in the signer after its gas estimate
 * passed, before it is signed and broadcast.
 */
export type SnapshotPostHoldPoint = "send" | "broadcast";

export type SignatureBlockMatch = {
    forkId: ForkId;
    participant: Address;
    transactionSelector: string;
};

type DisputeCommittedEventKey = string;
type CalldataPostedEventKey = string;
type InboundMessageLogKey = string;
type ContractLogKey = string;

/** The manager contract runner's gas estimate, as the estimate stubs wrap it. */
type EstimateGas = (tx: TransactionRequest) => Promise<bigint>;

/** Fixed identifiers for the stub-original registry (never caller-supplied). */
export type StubKey =
    | "chainViewSend"
    | "chainViewStream"
    | "chainViewWait"
    | "proofWalkHold"
    | "reRootVerdict"
    | "auditingDataBuild"
    | "disputeKillMulticall"
    | "stateProofBuilds"
    | "completeWithGenesis"
    | "discoveryJoinHold"
    | "auditingDataRebuild"
    | "snapshotPostSend"
    | "adoptionPostFailure"
    | "underfundedReducePost"
    | "underfundedReduceSends"
    | "expiredCalldataPost"
    | "broadcast"
    | "calldataPosting"
    | "undecodableUnfinalizedBlock"
    | "invalidBlockStructurePredicate"
    | "pendingInboundInclusion"
    | "inboundMessageRefusal"
    | "selectiveDisconnect"
    | "spectateCreateRpcMethods"
    | "heldSpectateCreateRpcMethods"
    | "joinSignatureCreateRpcMethods"
    | "disputeAckCreateRpcMethods"
    | "postStateSnapshotWait"
    | "requestSizeTriggeredPost"
    | "unsafeSetLatestState"
    | "blockedInitHandshake"
    | "captureInitHandshake"
    | "initHandshakeCreateRpcMethods"
    | "maybePostBlockOnChain"
    | "stateManagerAbort"
    | "snapshotUpdatedEvents"
    | "channelStorageClearedEvents"
    | "inboundMessageEvents"
    | "inboundMessageStorage"
    | "inboundRunLoads"
    | "inboundRunHolds"
    | "disputeCommittedEvents"
    | "calldataPostedEvents"
    | "contractLogs"
    | "disputeInitiation"
    | "disputeAudits"
    | "reducedCommitEvents"
    | "reduce"
    | "reductionSimulation"
    | "finalDisputePreparation"
    | "spectateSync"
    | "spectateRunSync"
    | "spectateExactRecoverySync"
    | "pausedReduction"
    | "pausedReductionKillPeriod"
    | "constructDisputeStateProof"
    | "constructDisputeEntry"
    | "disputeSubmissions"
    | "disputeFraudProofApplies"
    | "fraudProofsAlone"
    | "undecodableDisputeFraudProofs"
    | "killEstimateFailures"
    | "reRootVerdictHold"
    | "reRootArrival"
    | "removalSnapshotHold"
    | "replayGasEstimates"
    | "bestEffortEstimates"
    | "outboundRunVerification"
    | "replayGasReads"
    | "disputeKill"
    | "timeoutCheck"
    | "scheduledTasks"
    | "reductionApplication"
    | "reductionApplicationSetState"
    | "reductionApplicationGetParticipants"
    | "reductionApplicationGetNextToWrite"
    | "reductionAttempt"
    | "reductionCompute"
    | "reductionDisputes"
    | "reductionAdmission"
    | "reductionObservedAttempt"
    | "reductionSubmitMulticall"
    | "denyTurn"
    | "ingestConfirmations"
    | "networkConfirmations"
    | "spectateSyncApplication"
    | "onChainSlashesQuery"
    | "localDiamondInboundMessages"
    | "eventLogs"
    | "chainLogQueries"
    | "onChainSlashesRead"
    | "disputeCommittedHandler"
    | "disputeCommittedHandling"
    | "disputeLogQueries"
    | "unprovableFinalPoint"
    | "lobbyCreateRpcMethods"
    | "negotiationCreateRpcMethods"
    | "matchedNegotiation"
    | "lobbyCompletion"
    | "failMatchedNegotiation"
    | "setChannelId"
    | "eventListenerRemoval"
    | "openedStatusRefresh"
    | "membershipJoinReceipt"
    | "joinSendAfterEstimate"
    | "membershipTopUpReceipt"
    | "countInitHandshake"
    | "lobbyRoleDuration"
    | "handshakeRequestSkew"
    | "dropHandshakeAcks"
    | "openingSubmission";

export type HeldLobbyReplyKind = "pick" | "commit";
export type HeldNegotiationReplyKind = "exchangeTerms" | "openProposal";
export type HeldMembershipReceiptKind = "joinChannel" | "topUpBalance";
/** Which of a connect's opened-status reads a hold parks. */
export type HeldOpenedStatusRead = "first" | "second";

/**
 * The anchor whose re-root verdict `holdReRootVerdict` holds: the first of
 * the fork the node follows when it arrives, the first of another fork, or
 * the first that does not list this signer.
 */
export type ReRootHoldTarget = "ownFork" | "otherFork" | "withoutSigner";

/** What the node had when the held anchor arrived, and whether its re-root is held. */
export type HeldReRootVerdict = {
    /** The re-root itself ran; only its verdict waits for the release. */
    isHeld: boolean;
    anchorForkId: ForkId;
    forkIdAtAnchor: ForkId;
    statusAtAnchor: Status;
    /** The node's status when the anchor's re-root started. */
    statusAtReRoot: Status;
};

/**
 * Where the reduction genesis application is paused (`hold`) or made to fail
 * (`reject`). Only the two reads after the canonical `setState` can reject.
 */
export type ReductionApplicationControl =
    | {
          outcome: "hold";
          at: "setState" | "getParticipants" | "getNextToWrite";
      }
    | { outcome: "reject"; at: "getParticipants" | "getNextToWrite" };

/** Which stage of a reduction attempt the attempt hold pauses. */
/**
 * Where a reduction attempt pauses: before any executor work, at the synced
 * dispute read, at candidate computation, or at the reduce's chain write
 * (after the local install, before the send).
 */
export type ReductionAttemptHoldPoint =
    | "attempt"
    | "admission"
    | "disputes"
    | "compute"
    | "submit";
/**
 * What the paused call does once released: continue with the real call,
 * return `undefined` (the executor's "data unavailable" branch), or throw
 * (a fatal attempt error).
 */
export type ReductionAttemptResume = "original" | "undefined" | "throw";
/**
 * What a released handshake participant check answers: the real chain read,
 * "not a participant" without a read, or a read that rejects with
 * `PARTICIPANT_CHECK_STUB_FAILURE`.
 */
export type ParticipantCheckAnswer = "chain" | "notParticipant" | "throw";
export const PARTICIPANT_CHECK_STUB_FAILURE =
    "Stubbed participant check failure";
/** One forwarded `spectateService.requestSync`, timed inside the runtime that made it. */
export type SpectateSyncSettle = {
    /** 1 for the first call recorded, in call order. */
    callNumber: number;
    startedAt: number;
    settledAt: number;
    result: SyncResult;
    /** The timeout of the request this call started; absent when it joined one in flight. */
    requestTimeoutMs?: number;
};
/** One timer task the hold-scheduled-tasks stub captured instead of scheduling. */
export type HeldScheduledTask = {
    taskName: string;
    task: () => void | Promise<void>;
    /** The handle its scheduler got back; a cancel of it is recorded. */
    handle: ReturnType<typeof setTimeout>;
    isCancelled: boolean;
};
export const REDUCTION_ATTEMPT_STUB_FAILURE =
    "Stubbed reduction attempt failure";
/** The error of a stubbed snapshot post that fails with no chain refusal. */
export const UNEXPECTED_SNAPSHOT_POST_FAILURE =
    "Stubbed snapshot post failure with no chain refusal";

/** One pausable host call: counts entries and releases them together. */
export type StubGate = {
    entered: number;
    gate: Promise<void>;
    release: () => void;
};

/** Settled projection of a detached host call started by a stub. */
export type DetachedCallOutcome = {
    settled: boolean;
    /** `reducedForkId` for tryReduce, `installed` as a string for completeWithGenesis. */
    result: string | null;
    rejected: string | null;
};

type HeldRpcReply = {
    kind:
        | HeldLobbyReplyKind
        | HeldNegotiationReplyKind
        | "spectate"
        | "timeoutBuild"
        | "eventListenerRemoval"
        | "joinThresholdRead"
        | "joinSignatureResponse"
        | "joinRetryEligibilityRead"
        | "joinRetryDecision"
        | "joinCollectionResult"
        | "joinSendAfterEstimate";
    entered: number;
    gate: Promise<void>;
    release: () => void;
};

export type ReductionSimulationErrorName =
    | "RaceConditionDisputeAlreadyReduced"
    | "RaceConditionBlockHeightTooOld"
    | "RaceConditionReductionExpectationDoesntMatch";

export type PausedReductionStatus = {
    entered: boolean;
    released: boolean;
    settled: boolean;
    error?: string;
};

export type PausedReductionState = PausedReductionStatus & {
    targetForkId: ForkId;
    inside: boolean;
    release?: () => void;
    promise?: Promise<unknown>;
};

export type RecordedDisputeSubmission = {
    /** Contract method `dispute()` sent. */
    method: string;
    /** Inner call names when `method` is `multicallBestEffortLast`, in order. */
    innerMethods: string[];
    /** `encodedDispute` carried by the uploaded dispute confirmation. */
    encodedDispute: string;
    /** Auditing data uploaded alongside the dispute, encoded, or null. */
    encodedAuditingData: string | null;
    /** Participants of the fraud proofs bundled by `applyFraudProofs`. */
    fraudProofParticipants: string[];
    /** `gasLimit` override sent with the transaction, or null. */
    gasLimit: string | null;
    /** Set once `dispute()` awaited the returned transaction. */
    waited: boolean;
    /**
     * Custom error a forwarded send or its `wait()` reverted with, or the one
     * its mined best-effort multicall reported for the upload, or null.
     */
    revert: RecordedRevert | null;
    /**
     * Raw revert data its mined best-effort multicall reported for the
     * upload, or null when the upload landed.
     */
    lastCallRevertData: string | null;
};

/**
 * How the recorder rewrites a forwarded best-effort multicall's upload so the
 * chain refuses it: `unhandledCustomError` names another disputer, refused
 * with ErrorDisputerNotMsgSender, a custom error no dispute handler takes;
 * `emptyRevert` is the manager's own `multicall` selector without arguments,
 * whose argument decoding reverts without data; `emptyFacetRevert` is the
 * facet's `uploadDispute` selector without arguments, whose empty revert the
 * proxy turns into its "Delegatecall failed" Error(string).
 */
export type RefusedUploadKind =
    | "unhandledCustomError"
    | "emptyRevert"
    | "emptyFacetRevert";

/** A decoded custom-error revert: its name and its arguments as strings. */
export type RecordedRevert = { name: string; args: string[] };

/** A real private socket registry of this realm's discovery server; read only. */
export function localDiscoverySockets<
    K extends "peerServers" | "activeClientConnections"
>(field: K): Set<K extends "peerServers" ? WebSocketServer : WebSocket> {
    const sockets: unknown = Reflect.get(LocalDiscoveryServer, field);
    if (!(sockets instanceof Set))
        throw new Error(`LocalDiscoveryServer.${field} is not a Set`);
    return sockets as Set<
        K extends "peerServers" ? WebSocketServer : WebSocket
    >;
}

function recordedRevert(error: unknown): RecordedRevert | null {
    const decoded = tryDecodeCustomError(error);
    return (
        decoded && {
            name: decoded.name,
            args: decoded.errorDescription.args.map(String)
        }
    );
}

/**
 * The error that carries the revert data of a failed `wait()`. A mined revert
 * carries none: replay the same call on the state it was mined on.
 */
async function withRevertData(
    tx: ContractTransactionResponse,
    error: unknown
): Promise<unknown> {
    if (tryDecodeCustomError(error)) return error;
    const blockNumber = (error as { receipt?: { blockNumber?: number } })
        .receipt?.blockNumber;
    if (!blockNumber) return error;
    try {
        await tx.provider.call({
            from: tx.from,
            to: tx.to,
            data: tx.data,
            value: tx.value,
            blockTag: blockNumber - 1
        });
    } catch (replayError) {
        return replayError;
    }
    return error;
}

export type DisputeSubmissionFailureSpec = {
    /** Solidity custom error to revert with (its selector is the revert data). */
    customError?: RaceConditionErrorName;
    customErrorArgs?: factory.CustomErrorArg[];
    /** Fail only this many submissions; later submissions follow `forward`. */
    times?: number;
    /** Failure message when the failure is not a decodable custom error. */
    message?: string;
    /** Whether the failure surfaces from the send or from `tx.wait()`. */
    at: "send" | "wait";
    /**
     * A `wait` failure of a lone fraud-proof send whose replay of the same
     * call passes on the real chain, so the sender sends it again for real.
     */
    isReplayPassing?: boolean;
};

/** Where the lone fraud-proof probe parks a send until released. */
export type FraudProofsAloneHoldPoint = "beforeSend" | "afterLanding";

export type DisputeSubmissionOriginals = {
    multicallBestEffortLast: StateChannelManagerInterface["multicallBestEffortLast"];
    uploadDispute: StateChannelManagerInterface["uploadDispute"];
    uploadDisputeWithCalldata: StateChannelManagerInterface["uploadDisputeWithCalldata"];
};

export type DisputeSubmissionHold = {
    gate: Promise<void>;
    release: () => void;
    /** Sends parked at the hold so far. */
    held: number;
};

/** What `stubFailNextRestoreAndHoldAbort` saw until its abort is released. */
export type FailedRestoreRecord = {
    /** Error logs of the snapshot assembly. */
    restoreErrors: string[];
    /** Runtime aborts held so far. */
    heldAborts: number;
};

/** A state-mutex hold that keeps an earlier state on the shared state machine. */
export type StateMutexStateHold = {
    /** Next writer of the state the hold installed. */
    nextToWrite: string;
    /** Writes by other tasks that the hold overwrote with its state. */
    overwrittenWrites: number;
};

export type HeldOnChainSlashesQueryState = {
    /** Callers parked at the hold so far. */
    entered: number;
    released: boolean;
    gate: Promise<void>;
    release: () => void;
};

export type RecordedFraudProofApply = {
    /** Participants named by the applied (dispute) fraud proofs. */
    participants: string[];
    /** Solidity proof type of each applied proof, in call order. */
    proofTypes: number[];
    /** `gasLimit` override sent with the transaction, or null. */
    gasLimit: string | null;
    /** Failure message from the send or from `wait()`, or null when it landed. */
    error: string | null;
    /**
     * Custom-error name decoded from that failure, when there was one; for a
     * mined revert, from the replay of the same call.
     */
    customError: string | null;
    /** Set once the sender (`killDispute`, or `dispute` for lone fraud proofs) awaited the returned transaction. */
    waited: boolean;
};

/** Manager methods whose sends carry a fraud-proof replay. */
export type ReplayGasEstimateMethod = "multicall" | "applyDisputeFraudProofs";

/** One chain estimate taken by the replay-gas estimate probe. */
export type RecordedGasEstimate = {
    /** Manager method the estimated transaction calls. */
    method: ReplayGasEstimateMethod;
    /** The chain's real estimate, without the signer's headroom, decimal. */
    estimate: string;
    /** What the probe answered the caller, decimal. */
    answer: string;
};

/** One `getStateTransitionReplayGas` read seen by the read probe. */
/** One estimate of a best-effort dispute multicall seen by the minimum-estimate probe. */
export type RecordedBestEffortEstimate = {
    /** `multicall` is the all-or-nothing estimate the dispute takes first. */
    method: "multicall" | "multicallBestEffortLast";
    /** Custom error the estimate reverted with, or null. */
    refusal: string | null;
    /** What the probe answered, decimal, or null when the estimate reverted. */
    answer: string | null;
};

/** State of the probe on the local outbound-run verdict. */
export type OutboundRunVerificationProbe = {
    /** Verdicts asked so far, the parked one included. */
    calls: number;
    release: () => void;
};

export type RecordedReplayGasRead = {
    outcome: "pending" | "resolved" | "rejected";
    /** The manager's answer, decimal, once resolved. */
    replayGas: string | null;
};

/** Message of the internal error `failBlockReplayAt` throws. */
export const BLOCK_REPLAY_FAULT_MESSAGE = "stubbed block replay failure";

/** Message of the read failure the replay-gas read probe injects. */
export const REPLAY_GAS_READ_STUB_FAILURE =
    "stubbed getStateTransitionReplayGas failure";

export type PausedConstructDisputeStatus = {
    /** Calls parked at the held boundary so far. */
    entered: number;
    /**
     * Constructions for the target fork that `dispute()` started, held or
     * not. It is the only caller of the manager's `constructDispute` (the
     * evidence comparison calls the builder), so an evidence comparison is
     * not counted.
     */
    uploadConstructions: number;
    released: boolean;
};

export type PausedConstructDisputeState = PausedConstructDisputeStatus & {
    targetForkId: ForkId;
    /** True only while a `constructDispute` for the target fork is running. */
    inside: boolean;
    gate: Promise<void>;
    release: () => void;
};

/** The block range one recorded `provider.getLogs` call asked for. */
export type ChainLogQuerySpan = {
    fromBlock: number | null;
    toBlock: number | null;
};

/** One recorded double-signature handler log entry. */
export type DoubleSignatureLogEntry = {
    level: "debug" | "warn" | "error";
    message: string;
    metadata: Record<string, string>;
};

/** One recorded failed stored-proof update: the error message it logged. */
export type StoredProofUpdateFailure = { error: string };

// the unpatched clock read, captured once so a held offset never restores another patch
const realClockTimeInSeconds = Clock.getTimeInSeconds;

/**
 * Method stub/restore for Byzantine and fault-injection scenarios. Each stub is
 * a concrete method (not a free-form path) so an SDK rename breaks compilation
 * here rather than failing silently at runtime. Originals are held per service
 * instance so they survive across RPC method invocations.
 *
 * `p2pManager` is typed as `P2PManager<HarnessControlRpcShape>`, so `localRpc` (the
 * SDK's own services included) is fully typed. Prefer targeting real members
 * directly; private internals use explicit local structural host types at the
 * stub site.
 */
export class StubService extends ANetworkRpcService<
    StubRpcMethods,
    P2PManager<HarnessControlRpcShape>
> {
    private nextSignatureHold?: HeldRpcReply;
    private restoreNextSignature?: () => void;
    private syncReductionHold?: HeldRpcReply;
    private restoreSyncReduction?: () => void;
    private restoreFinalityReads?: () => void;
    private restoreSyncRejections?: () => void;
    private restoreClockOffset?: () => void;
    private restoreTransactionBytes?: () => void;
    private restoreUploadCap?: () => void;
    /** Reasons passed to the real sync rejection handler. */
    private syncRejectionReasons: string[] = [];
    private restoreDisputeRequests?: () => void;
    /** The fork id of each `disputeManager.requestDispute` call since `recordDisputeRequests`. */
    private disputeRequestForkIds: ForkId[] = [];
    /** Record of `stubFailNextRestoreAndHoldAbort`, once installed. */
    public failedRestore?: FailedRestoreRecord;
    /** The real runtime abort that `stubFailNextRestoreAndHoldAbort` held. */
    public heldAbort?: () => void;
    /** Number of finality predicates in each recorded provider call. */
    private finalityReadWidths: number[] = [];
    /**
     * Manager function names of the recorded provider calls, in call order.
     * A multicall adds "multicall", then "multicall:<name>" per inner call.
     */
    private chainCallNames: string[] = [];
    private restoreChainCallRecording?: () => void;
    private chainMembershipReadCount = 0;
    private restoreChainMembership?: () => void;
    /** Answers of the recorded `isSignerOnChain` reads, in settle order. */
    private signerOnChainAnswers: boolean[] = [];
    private membershipDropCount = 0;
    private heldParticipantChecks?: {
        entered: number;
        /** One answer resolver per parked check, oldest first. */
        parked: ((answer: ParticipantCheckAnswer) => void)[];
    };
    private restoreParticipantCheck?: () => void;
    private syncWindowHold?: HeldRpcReply;
    private restoreSyncWindow?: () => void;
    private syncInstallHold?: HeldRpcReply;
    // the sync persistence parked at its entry (`holdSyncPersist`)
    private syncPersistHold?: HeldRpcReply;
    // the received proof's merge parked after its staging, before the state
    // mutex (`holdReceivedProofMerge`)
    private receivedProofMergeHold?: HeldRpcReply;
    // the held stored-proof walk (`holdStoredProofWalkFrom`): calls that
    // entered it, and the release of the parked one
    private storedProofWalkHold?: {
        entered: number;
        release: () => void;
        restore: () => void;
    };
    // the release of the write parked at the front of the stored-proof
    // write queue (`holdStoredProofWrites`)
    private storedProofWritesRelease?: () => void;
    // accepted discovery sockets this realm's listeners stopped reading
    private heldAcceptedSockets: WebSocket[] = [];
    // listener port -> the listener read at that port; a closed listener
    // has no address left to match
    private readonly listenersByPort = new Map<number, WebSocketServer>();
    // listener ports one peer's registry announcements carried while observed
    private discoveryAnnouncements?: { ports: number[]; restore: () => void };
    private restoreSyncInstall?: () => void;
    private restoreSyncPersist?: () => void;
    private restoreReceivedProofMerge?: () => void;
    private restoreSyncReductionRecorder?: () => void;
    private syncReductionWindows: {
        responder: string;
        latestForkId: ForkId;
        milestoneCount: number;
        synced: boolean;
        suppliedForks: ForkId[];
        reductionForks: ForkId[];
    }[] = [];
    private blockWorkRelease?: () => void;
    private blockWorkRestore?: () => void;
    // Double-signature handler log entries recorded while forwarding them.
    private doubleSignatureLogObservation?: {
        entries: DoubleSignatureLogEntry[];
        restore: () => void;
    };
    // Failed stored-proof updates the state proof module logged, recorded while forwarding them.
    private storedProofUpdateFailureObservation?: {
        failures: StoredProofUpdateFailure[];
        restore: () => void;
    };
    // Warnings of conflicting-final-histories proofs the dispute builder did not build again, counted while forwarding them.
    private finalHistoryRebuildWarningObservation?: {
        count: number;
        restore: () => void;
    };
    // Restores the real blacklist write after an injected failure.
    private restoreBlacklistWrite?: () => void;
    private disputeParticipationObservation?: {
        attempts: number;
        warnings: number;
        restore: () => void;
    };
    private admissionObservation?: {
        completedIntakes: number;
        completedSyncs: number;
        successfulSyncs: number;
        networkEntries: number;
        calldataEntries: number;
        proofEntries: number;
        proofSources: number;
        chainReads: number;
        localMembershipReads: number;
        syncRequests: number;
        broadcasts: number;
        holdGossip: boolean;
        heldGossip: (() => void)[];
        releaseMembership: () => void;
        restore: () => void;
    };

    public blockWorkEntered = 0;
    private leaveWatchdogRestore?: () => void;
    public leaveWatchdogObservation = {
        delayMs: 0,
        scheduled: 0,
        cancelled: 0
    };
    private slashRecoveryCount = 0;
    private restoreSlashRecovery?: () => void;
    readonly stubOriginals = new Map<StubKey, unknown>();
    /** Heights the unprovable-final-point stub refuses to prove. */
    private readonly unprovableFinalHeights = new Set<BlockHeight>();
    /** Set by the record-dispute-ack stub when its method fires. */
    disputeAckRequestCalled = false;
    /** Set by the record-unsafe-set-latest-state stub when it fires. */
    unsafeSetLatestStateCalled = false;
    /** Set by the recording spectate guard when it blocks an RPC. */
    spectateGuardBlocked = false;
    /** Transport captured by the init-handshake capture stub (pre-handshake). */
    capturedInitHandshakeTransport?: NetworkTransport;
    /** Opening submissions parked by the hold stub, released together. */
    heldOpeningSubmissions: (() => void)[] = [];
    /** Decoded contract error names of opening submissions the chain rejected. */
    openingSubmissionRejections: string[] = [];
    /** Deadline the short-opening-deadline stub gave this proposer's terms. */
    shortOpeningDeadline: Timestamp | null = null;
    /** Real init-handshake calls observed by the counting wrapper. */
    private queueProbeHold?: HeldRpcReply & {
        completed: number;
        succeeded: number;
    };
    private originalQueueProbe?: SpectateService["syncBlockSource"];
    private timeoutBuildHold?: HeldRpcReply;
    // resolve on the held timeout build's first entry and first stored claim
    private timeoutBuildSignals?: {
        entered: Promise<void>;
        stored: Promise<void>;
    };
    private restoreTimeoutBuild?: () => void;
    private restoreChainReads?: () => void;
    private restoreDisputedForkChecks?: () => void;
    private restoreKillPeriodReads?: () => void;
    // reads of the stubbed kill-period method: rejected, then passed through
    private killPeriodReadObservation = { failed: 0, passed: 0 };
    // disputed-fork checks through the validation service: rejected, then passed through
    private disputedForkCheckObservation = { failed: 0, passed: 0 };
    private ingestOutcomeRecords: {
        senderAddress: string;
        blockHash: string;
        outcome: string;
    }[] = [];
    private restoreIngestOutcomeRecorder?: () => void;
    private syncApplicationObservation = { thrown: 0 };
    private restoreSyncApplication?: () => void;
    // reads of the stubbed chain method: rejected, then passed through
    private chainReadObservation = { failed: 0, passed: 0 };
    private timeoutStoreCalls = 0;
    private heldHandshakeTransports: NetworkTransport[] = [];
    private releaseHandshakes?: () => void;
    // Confirmation operations admitted since `recordConfirmationOperations`:
    // each pending operation with the hash of the block a stored-block merge
    // runs for, or undefined for an ingest call.
    private confirmationOperations?: Map<Promise<unknown>, Hash | undefined>;
    // Per entry with a scheduled stored-block merge: one open gate per
    // scheduled merge that has not finished its run, in scheduling order.
    private scheduledMergeGates = new Map<QueuedBlockEntry, StubGate[]>();
    // The completion-wait hold of `holdInitHandshakesAndCompletionWaits`:
    // its gate and the service's own wait and dispose.
    private handshakeCompletionHold?: {
        gate: StubGate;
        wait: InitHandshakeService["waitForHandshakeCompleted"];
        dispose: InitHandshakeService["dispose"];
    };
    // the one-shot block replay fault: its restore, and whether it fired
    private restoreBlockReplay?: () => void;
    private blockReplayFaultFired = false;
    // the force-join dispute triggers suppressed so far, in order
    private readonly suppressedForceJoinTriggers: string[] = [];
    initHandshakeCallCount = 0;
    /** Set by the record-spectate-abort stub when `abort` fires. */
    abortCalled = false;
    /** Incremented by the count-spectate-requests stub per onSpectateRequest. */
    spectateRequestCount = 0;
    /** Incremented per join-signature request by the recording wrapper. */
    joinSignatureRequestCount = 0;
    /** The held threshold read of a join collection, and the restore of the real read. */
    private joinThresholdReadHold?: HeldRpcReply;
    private restoreJoinThresholdRead?: () => void;
    /** The held join-signature answers of this responder, and the restore of the real handler. */
    private joinSignatureResponseHold?: HeldRpcReply;
    private restoreJoinSignatureResponses?: () => void;
    /** The held chain snapshot read of a join or top-up retry-eligibility check, and the restore of the real read. */
    private joinRetryEligibilityReadHold?: HeldRpcReply;
    private restoreJoinRetryEligibilityRead?: () => void;
    /** The held retry decision of a join or top-up refusal, and the restore of the real decision. */
    private joinRetryDecisionHold?: HeldRpcReply;
    private restoreJoinRetryDecision?: () => void;
    // the custom error name of each refusal that entered the held retry
    // decision, in order; null for a refusal with no decoded error
    private joinRetryDecisionRefusals: (string | null)[] = [];
    /** The held result of a join collection, and the restore of the real collection. */
    private joinCollectionResultHold?: HeldRpcReply;
    private restoreJoinCollectionResult?: () => void;
    /** The top-up recorded while a join collection result is held, and the restore of the real top-up. */
    private recordedTopUp?: Promise<boolean>;
    private restoreTopUpRecording?: () => void;
    /** Calls that entered the recorded collect-and-join, and the restore of the real one. */
    private collectAndJoinEntered = 0;
    private restoreCollectAndJoinRecording?: () => void;
    /** The last snapshot membership published while recorded, and the restore of the real publication. */
    private lastPublishedSnapshotHash?: Hash;
    private originalPublishOnChainSnapshot?: MembershipService["publishOnChainSnapshot"];
    /**
     * Timer tasks captured by the hold-scheduled-tasks stub, keyed by the task
     * name prefix that holds them (for example `reduction-`).
     */
    readonly heldScheduledTasks = new Map<string, HeldScheduledTask[]>();
    /**
     * The real `scheduleTask`, kept while any prefix is held. One dispatcher
     * serves every active prefix, so prefixes are released in any order and
     * the real scheduler comes back only when the last one goes.
     */
    heldScheduledTaskBase?: TimeoutManager["scheduleTask"];
    /** The real `cancelTask`, kept while `heldScheduledTaskBase` is. */
    heldScheduledTaskCancelBase?: TimeoutManager["cancelTask"];
    /** The scheduled task held in flight until the timeout manager's dispose. */
    disposeWaitTaskGate?: StubGate;
    /** Chain writes attempted by a reduction submission while the submit hold is installed. */
    reductionSubmitCalls = 0;
    /** Label + delay of every scheduled task, captured by the record stub. */
    readonly recordedScheduledTasks: {
        taskName: string;
        delayMs: number;
    }[] = [];
    /** Event arg-tuples captured by the hold-event stubs. */
    readonly heldSnapshotUpdatedArgs: unknown[][] = [];
    readonly heldChannelStorageClearedArgs: unknown[][] = [];
    readonly heldDisputeCommittedArgs: unknown[][] = [];
    readonly heldInboundMessageArgs: unknown[][] = [];
    /** onInboundMessage arg-tuples held by the inbound-storage hold stub. */
    readonly heldInboundStorageArgs: Parameters<
        StateManager["onInboundMessage"]
    >[] = [];
    /** Inbound blocks the forget stub dropped from inbound storage, by block hash. */
    readonly forgottenInboundMessageBlocks = new Map<
        Hash,
        Parameters<StateManager["onInboundMessage"]>[0]
    >();
    /**
     * The state-mutex task held at each inbound-run load the recording stub
     * saw (null: the mutex was free).
     */
    readonly inboundRunLoadMutexTasks: (string | null)[] = [];
    /**
     * The state-mutex task held at each inbound-run load the recording stub
     * saw whose run local storage lacked, so the load read the chain (null:
     * the mutex was free).
     */
    readonly inboundRunChainLoadMutexTasks: (string | null)[] = [];
    /** Hash of the block of each entry the recording stub saw held for an inbound run. */
    readonly inboundRunHolds: Hash[] = [];
    readonly passedDisputeCommittedEventKeys =
        new Set<DisputeCommittedEventKey>();
    /** Subscribed inbound logs the drop stub has already lost once. */
    readonly droppedEventLogKeys = new Set<InboundMessageLogKey>();
    /** Reduction genesis application control staged by its hold/reject stub. */
    reductionApplicationControl?: ReductionApplicationControl;
    /**
     * Async context of the wrapped reduction application: set only on the
     * application's own call chain, so a concurrent reader of the same
     * state-machine calls (a timeout probe, block validation) never consumes
     * the staged hold or rejection.
     */
    readonly reductionApplicationContext = new AsyncLocalStorage<true>();
    /**
     * Marks a block confirmation ingested through the harness control port,
     * so a stub that drops network-delivered confirmations lets it through.
     */
    readonly controlIngestContext = new AsyncLocalStorage<true>();
    /** Gate holding this peer's own sync at its application step. */
    spectateSyncApplicationGate?: StubGate;
    /** Results of the held sync applications, in finishing order. */
    spectateSyncApplicationResults: boolean[] = [];
    reductionApplicationGate?: StubGate;
    /** Calls that reached the control; survives the restore that an abort triggers. */
    reductionApplicationEntered = 0;
    /** Pause of one reduction attempt stage (executor attempt or computation). */
    reductionAttemptGate?: StubGate;
    public reductionAttemptsInFlight = 0;
    public forkLeaveObservation = { scheduled: 0, cancelled: 0 };
    private restoreForkLeaveObservation?: () => void;
    /** Detached host calls started by stubs, read back as projections. */
    tryReduceOutcome?: DetachedCallOutcome;
    completeWithGenesisOutcome?: DetachedCallOutcome;
    /** State-manager mutex held by the stub until released. */
    stateMutexGate?: StubGate;
    /** Unlocks the chain-send nonce mutex the stub holds. */
    private unlockNonceMutex?: () => void;
    /** The runtime disposal that `stubHoldRuntimeDisposal` holds. */
    runtimeDisposalGate?: StubGate;
    /** Timer runs and streamed chain logs that `observeRuntimeCallbacks` counts. */
    runtimeCallbacks?: { timer: number; chainLogs: number };
    /** Rejects the detached work `collectHeldDetachedWork` collected. */
    heldDetachedWorkReject?: (error: Error) => void;
    /** How many distinct inbound logs may be dropped (undefined = all). */
    eventLogDropLimit?: number;
    /** Subscribed calldata logs the hold stub has already lost once. */
    readonly heldCalldataPostedEventKeys = new Set<CalldataPostedEventKey>();
    /** Head reads the lagging chain view answered with its pinned block. */
    laggedHeadReads = 0;
    /** `waitForChainHead` calls entered while the chain view lags. */
    chainHeadWaitsEntered = 0;
    /** Those calls that returned, either way. */
    chainHeadWaitsSettled = 0;
    /** Streamed logs above the lagging chain view's block, with their channel. */
    private readonly heldChainViewLogs: [Log, ChannelId][] = [];
    /** getLogs spans recorded by the current chain-log-query patch. */
    private chainLogQuerySpans: ChainLogQuerySpan[] = [];
    /** Dispatches that reached the failing onDisputeCommitted stub. */
    private failedDisputeCommittedCalls = 0;
    /** Dispute-log handlings held in flight until a dispute log query answered. */
    disputeCommittedHandlingGate?: StubGate;
    /** Resolvers waiting for the first held calldata log. */
    private readonly heldCalldataPostedWaiters: (() => void)[] = [];
    /** Every contract log held by `holdContractLogs`, first delivery each, in arrival order. */
    private readonly heldContractLogs = new Map<
        ContractLogKey,
        Parameters<StateManager["eventSyncService"]["scheduleLog"]>
    >();
    /** Whether the dispute-event hold stub should pass its first new log. */
    passFirstDisputeCommittedEvent = true;
    readonly heldReducedCommitArgs: unknown[][] = [];
    /** Incremented per `ReductionManager.tryReduce` call by the noop/record stubs. */
    reduceCallCount = 0;
    /** Incremented per `spectateService.requestSync` by the record stub. */
    spectateSyncCallCount = 0;
    /** Addresses `spectateService.requestSync` was asked to sync from, newest last. */
    readonly spectateSyncTargets: string[] = [];
    /** Forwarded `spectateService.requestSync` calls that settled, in settle order. */
    readonly spectateSyncSettles: SpectateSyncSettle[] = [];
    /** Parks each forwarded sync's result after its settle is recorded. */
    spectateSyncResultGate?: StubGate;
    /** Resolvers waiting for a given number of `spectateService.requestSync` calls. */
    private readonly spectateSyncWaiters: {
        target: number;
        resolve: () => void;
    }[] = [];
    /** State for the already-entered old-fork reduction race stub. */
    pausedReduction?: PausedReductionState;
    /** State for the constructDispute state-proof hold. */
    pausedConstructDispute?: PausedConstructDisputeState;
    /** Uploads seen by the record-only dispute-submission probe (newest last). */
    readonly recordedDisputeSubmissions: RecordedDisputeSubmission[] = [];
    /** Gate the dispute-submission probe parks uploads on, when installed. */
    disputeSubmissionHold?: DisputeSubmissionHold;
    /** Failure the dispute-submission probe injects, when installed. */
    disputeSubmissionFailure?: DisputeSubmissionFailureSpec;
    /** Applies seen by the dispute-fraud-proof apply probe (newest last). */
    readonly recordedFraudProofApplies: RecordedFraudProofApply[] = [];
    /** Gate the apply probe parks sends on, when installed. */
    fraudProofApplyHold?: DisputeSubmissionHold;
    /** Failure the apply probe injects, when installed. */
    fraudProofApplyFailure?: DisputeSubmissionFailureSpec;
    /** Lone `applyFraudProofs` sends seen by their probe (newest last). */
    readonly recordedFraudProofsAlone: RecordedFraudProofApply[] = [];
    /** Gate the lone fraud-proof probe parks a send on, and where, when installed. */
    fraudProofsAloneHold?: {
        point: FraudProofsAloneHoldPoint;
        hold: DisputeSubmissionHold;
    };
    /** Kill estimates seen by the kill-estimate failure stub. */
    killEstimateCount = 0;
    /** The anchor `holdReRootVerdict` holds, from its arrival to the release. */
    heldReRootVerdict?: HeldReRootVerdict;
    /** Releases the held re-root verdict. */
    releaseHeldReRootVerdict?: () => void;
    /** Estimates seen by the replay-gas estimate probe (newest last). */
    readonly recordedGasEstimates: RecordedGasEstimate[] = [];
    /** Estimates seen by the minimum best-effort estimate probe (newest last). */
    readonly recordedBestEffortEstimates: RecordedBestEffortEstimate[] = [];
    /** The local outbound-run verdict probe, when installed. */
    outboundRunVerificationProbe?: OutboundRunVerificationProbe;
    /** Reads seen by the replay-gas read probe (newest last). */
    readonly recordedReplayGasReads: RecordedReplayGasRead[] = [];
    /** Gate the replay-gas read probe parks reads on, when installed. */
    replayGasReadHold?: DisputeSubmissionHold;
    /** Incremented per `killDispute` skipped by the suppress-kill stub. */
    suppressedDisputeKillCount = 0;
    // dispute audits recorded (not run) by stubRecordDisputeAudits
    recordedDisputeAuditCount = 0;
    // full state-proof builds counted by stubCountStateProofBuilds
    stateProofBuildCount = 0;
    // reductionManager.completeWithGenesis calls counted by stubCountCompleteWithGenesis
    completeWithGenesisCount = 0;
    // fraudProofGasLimit block reads answered by stubReplayGasBlockRead
    replayGasBlockReadsStubbed = 0;
    // replay preflights answered as passed by stubPassReplayPreflight
    replayPreflightsPassed = 0;
    /** The state the state-mutex hold installed, while it is held. */
    stateMutexStateHold?: StateMutexStateHold;
    /** State for the dispute-audit hold at the on-chain-slashes query. */
    heldOnChainSlashesQuery?: HeldOnChainSlashesQueryState;
    heldAuditingDataRebuild?: HeldOnChainSlashesQueryState;
    /** Audit proof walks parked by the proof-walk hold, by their proof's latest block hash. */
    readonly heldProofWalks: {
        latestBlockHash: string;
        release: () => void;
    }[] = [];
    /** State for the hold on this peer's snapshot post at its send. */
    heldSnapshotPostSend?: HeldOnChainSlashesQueryState;
    /** The first parked send's custom revert name once released, or null when it was mined. */
    snapshotPostSendOutcome?: Promise<string | null>;
    /** Call names of every multicall this peer sent while the adoption-post failure stub was installed. */
    recordedMulticallNames: string[][] = [];
    /** Hashes of this peer's reduce transactions while the underfunded-reduce stub was installed. */
    reduceSendHashes: string[] = [];
    /** Resolvers waiting for the first parked slashes query. */
    private readonly heldOnChainSlashesQueryWaiters: (() => void)[] = [];
    private readonly heldAuditingDataRebuildWaiters: (() => void)[] = [];
    private readonly heldSnapshotPostSendWaiters: (() => void)[] = [];
    /** Restores the signer patched by a snapshot post hold at its broadcast. */
    private restoreSnapshotPostBroadcast?: () => void;
    private heldLobbyReply?: HeldRpcReply;
    private heldNegotiationReply?: HeldRpcReply;
    private heldMatchedNegotiation?: HeldRpcReply;
    private heldLobbyCompletion?: HeldRpcReply;
    private heldSetChannelId?: HeldRpcReply;
    private heldEventListenerRemoval?: HeldRpcReply;
    private heldSpectateResponse?: HeldRpcReply;
    private heldOpenedStatusRefresh?: HeldRpcReply;
    private openedStatusRefreshCallCount = 0;
    private heldMembershipReceipt?: HeldRpcReply;
    private heldMembershipReceiptKind?: HeldMembershipReceiptKind;
    /** The latest call a membership submission hold let through. */
    private releasedMembershipSubmission?: Promise<unknown>;
    private heldJoinSendAfterEstimate?: HeldRpcReply;
    /** Record-only probe on the post-audit evidence comparison. */
    readonly evidenceComparisons = new EvidenceComparisonRecorder();
    /** Record-only probe on live block RPCs and their sync-wait retention. */
    readonly liveBlockRetention = new LiveBlockRetentionRecorder();
    /** Profiles the unregister stubs took out of the profile maps, with their peer info. */
    private readonly unregisteredProfiles: {
        profile: PeerProfile;
        peerInfo: BannablePeerInfo | undefined;
    }[] = [];
    /** Inbound frames recorded by the capture stub, oldest first. */
    public capturedRequestFrames: {
        serializedRpc: string;
        transport: NetworkTransport;
    }[] = [];
    private restoreRequestFrameCapture?: () => void;

    /**
     * Shift the clock read that directly follows this peer's next
     * `buildOpeningData` call by `offsetSeconds`. The offset applies to that
     * one read only; every later read uses the real clock.
     */
    public shiftClockReadAfterOpeningData(
        offsetSeconds: number,
        onShiftedRead?: (shiftedNow: Timestamp) => void
    ): void {
        const service = this.p2pManager.localRpc.openChannelNegotiationService;
        // `buildOpeningData` is protected on the service; the stub patches it by name.
        const target = service as unknown as {
            buildOpeningData: (...parameters: unknown[]) => Promise<unknown>;
        };
        const original = target.buildOpeningData;
        target.buildOpeningData = async (...parameters: unknown[]) => {
            const data = await original.apply(service, parameters);
            target.buildOpeningData = original;
            const realClock = Clock.getTimeInSeconds;
            const restore = () => {
                Clock.getTimeInSeconds = realClock;
            };
            Clock.getTimeInSeconds = () => {
                restore();
                const shiftedNow = realClock.call(Clock) + offsetSeconds;
                onShiftedRead?.(shiftedNow);
                return shiftedNow;
            };
            // Never leave the offset behind if the deadline read did not come.
            setTimeout(restore, 0);
            return data;
        };
    }

    public recordLeaveWatchdog(): void {
        this.leaveWatchdogRestore?.();
        const timers = this.sm.timeoutManager;
        const schedule = timers.scheduleTask.bind(timers);
        const cancel = timers.cancelTask.bind(timers);
        const observation = { delayMs: 0, scheduled: 0, cancelled: 0 };
        this.leaveWatchdogObservation = observation;
        let held: ReturnType<typeof setTimeout> | undefined;
        timers.scheduleTask = (task, delayMs, name) => {
            if (name !== "channel leave watchdog")
                return schedule(task, delayMs, name);
            observation.delayMs = delayMs;
            observation.scheduled += 1;
            // Record-only timing seam: the exit can be authored without racing a 50 ms timer.
            held = {} as ReturnType<typeof setTimeout>;
            return held;
        };
        timers.cancelTask = (handle) => {
            if (held === handle) {
                observation.cancelled += 1;
                held = undefined;
            }
            cancel(handle);
        };
        this.leaveWatchdogRestore = () => {
            timers.scheduleTask = schedule;
            timers.cancelTask = cancel;
        };
    }

    public restoreLeaveWatchdog(): void {
        this.leaveWatchdogRestore?.();
        this.leaveWatchdogRestore = undefined;
    }

    public recordSlashRecoveries(): void {
        this.restoreSlashRecoveries();
        this.slashRecoveryCount = 0;
        const service = this.sm.eventSyncService;
        const original = service.recoverOnChainSlashes.bind(service);
        service.recoverOnChainSlashes = async (...parameters) => {
            this.slashRecoveryCount += 1;
            return original(...parameters);
        };
        this.restoreSlashRecovery = () => {
            service.recoverOnChainSlashes = original;
        };
    }

    public getSlashRecoveryCount(): number {
        return this.slashRecoveryCount;
    }

    public restoreSlashRecoveries(): void {
        this.restoreSlashRecovery?.();
        this.restoreSlashRecovery = undefined;
    }

    constructor(p2pManager: P2PManager<HarnessControlRpcShape>) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "HarnessStubService"
            })
        );
    }

    public observeDisputeParticipation(): void {
        this.restoreDisputeParticipationObservation();
        const manager = this.sm.disputeManager;
        const dispute = manager.dispute.bind(manager);
        // Observe the private logger while forwarding every real message.
        const logger = manager["logger"];
        const warn = logger.warn.bind(logger);
        const observation = {
            attempts: 0,
            warnings: 0,
            restore: () => {
                manager.dispute = dispute;
                logger.warn = warn;
            }
        };
        manager.dispute = async (...args) => {
            observation.attempts++;
            return dispute(...args);
        };
        logger.warn = (...args) => {
            if (args[0] === "dispute: signer cannot participate in dispute")
                observation.warnings++;
            return warn(...args);
        };
        this.disputeParticipationObservation = observation;
    }

    /** Record the P2PManager double-signature log entries, forwarding each. */
    public observeDoubleSignatureLogs(): void {
        this.restoreDoubleSignatureLogs();
        const logger = this.sm.p2pManager.logger;
        const levels = ["debug", "warn", "error"] as const;
        const originals = levels.map((level) => logger[level]);
        const entries: DoubleSignatureLogEntry[] = [];
        levels.forEach((level, index) => {
            const original = originals[index].bind(logger);
            logger[level] = (message, ...rest) => {
                if (
                    typeof message === "string" &&
                    message.includes("ouble signature")
                ) {
                    entries.push({
                        level,
                        message,
                        metadata: { ...(rest[0] as Record<string, string>) }
                    });
                }
                return original(message, ...rest);
            };
        });
        this.doubleSignatureLogObservation = {
            entries,
            restore: () =>
                levels.forEach((level, index) => {
                    logger[level] = originals[index];
                })
        };
    }

    public getDoubleSignatureLogs(): DoubleSignatureLogEntry[] {
        return this.doubleSignatureLogObservation?.entries ?? [];
    }

    public restoreDoubleSignatureLogs(): void {
        this.doubleSignatureLogObservation?.restore();
        this.doubleSignatureLogObservation = undefined;
    }

    /** Record each failed stored-proof update the state proof module logs, forwarding each. */
    public observeStoredProofUpdateFailures(): void {
        this.restoreStoredProofUpdateFailures();
        // Observe the private logger while forwarding every real message.
        const logger = this.sm.stateProofModule["logger"];
        const warn = logger.warn;
        const failures: StoredProofUpdateFailure[] = [];
        logger.warn = (message, ...rest) => {
            if (message === "Stored proof update failed; it is kept")
                failures.push({
                    error: String((rest[0] as StoredProofUpdateFailure).error)
                });
            return warn.call(logger, message, ...rest);
        };
        this.storedProofUpdateFailureObservation = {
            failures,
            restore: () => {
                logger.warn = warn;
            }
        };
    }

    public getStoredProofUpdateFailures(): StoredProofUpdateFailure[] {
        return this.storedProofUpdateFailureObservation?.failures ?? [];
    }

    public restoreStoredProofUpdateFailures(): void {
        this.storedProofUpdateFailureObservation?.restore();
        this.storedProofUpdateFailureObservation = undefined;
    }

    /**
     * Count each warning the dispute builder logs for a stored
     * conflicting-final-histories proof it does not build again on the
     * current chain snapshot, forwarding each.
     */
    public observeFinalHistoryRebuildWarnings(): void {
        this.restoreFinalHistoryRebuildWarnings();
        // Observe the private logger while forwarding every real message.
        const logger = this.sm.disputeManager["disputeBuilder"]["logger"];
        const warn = logger.warn;
        const observation = {
            count: 0,
            restore: () => {
                logger.warn = warn;
            }
        };
        logger.warn = (message, ...rest) => {
            if (
                typeof message === "string" &&
                message.startsWith(
                    "dispute: a conflicting-final-histories proof built on an earlier chain snapshot is not accepted"
                )
            )
                observation.count += 1;
            return warn.call(logger, message, ...rest);
        };
        this.finalHistoryRebuildWarningObservation = observation;
    }

    public getFinalHistoryRebuildWarningCount(): number {
        return this.finalHistoryRebuildWarningObservation?.count ?? 0;
    }

    public restoreFinalHistoryRebuildWarnings(): void {
        this.finalHistoryRebuildWarningObservation?.restore();
        this.finalHistoryRebuildWarningObservation = undefined;
    }

    /** Make every blacklist write fail until restored. */
    public stubBlacklistWriteFailure(): void {
        this.restoreBlacklistWriteFailure();
        const profiles = this.sm.p2pManager.profileManager;
        const blacklistPeer = profiles.blacklistPeer;
        profiles.blacklistPeer = () => {
            throw new Error("injected blacklist write failure");
        };
        this.restoreBlacklistWrite = () => {
            profiles.blacklistPeer = blacklistPeer;
        };
    }

    public restoreBlacklistWriteFailure(): void {
        this.restoreBlacklistWrite?.();
        this.restoreBlacklistWrite = undefined;
    }

    public getDisputeParticipationObservation() {
        return {
            attempts: this.disputeParticipationObservation?.attempts ?? 0,
            warnings: this.disputeParticipationObservation?.warnings ?? 0,
            status: this.sm.status,
            disposed: this.sm.isDisposed,
            didDispute: this.sm.storage.disputes.didIDispute(this.sm.forkId)
        };
    }

    public restoreDisputeParticipationObservation(): void {
        this.disputeParticipationObservation?.restore();
        this.disputeParticipationObservation = undefined;
    }

    public observeAdmission(
        options: {
            source?: Address;
            holdGossip?: boolean;
            holdMembership?: boolean;
            failMembership?: boolean;
        } = {}
    ): void {
        this.restoreAdmissionObservation();
        const queue = this.sm.blockQueueManager;
        const intake = queue.ingestBlockConfirmation.bind(queue);
        const queues = this.sm.storage.queues;
        const createEntry = queues.createEntry.bind(queues);
        const chain = this.sm.eventSyncService;
        const machine = this.sm.diamondStateMachine;
        const router = this.p2pManager.rpcRouter;
        const read = chain.readPinnedChainMembership.bind(chain);
        const participants = machine.getParticipants.bind(machine);
        const broadcast = router.broadcastRpc.bind(router);
        const request = router.sendRpcRequest.bind(router);
        const spectate = this.p2pManager.localRpc.spectateService;
        const sync = spectate.syncBlockSource.bind(spectate);
        let releaseMembership: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            releaseMembership = resolve;
        });
        if (!options.holdMembership) releaseMembership();
        const observation = {
            completedIntakes: 0,
            completedSyncs: 0,
            successfulSyncs: 0,
            networkEntries: 0,
            calldataEntries: 0,
            proofEntries: 0,
            proofSources: 0,
            chainReads: 0,
            localMembershipReads: 0,
            syncRequests: 0,
            broadcasts: 0,
            holdGossip: options.holdGossip ?? false,
            heldGossip: [] as (() => void)[],
            releaseMembership,
            restore: () => {
                queue.ingestBlockConfirmation = intake;
                spectate.syncBlockSource = sync;
                queues.createEntry = createEntry;
                chain.readPinnedChainMembership = read;
                machine.getParticipants = participants;
                router.broadcastRpc = broadcast;
                router.sendRpcRequest = request;
            }
        };
        this.admissionObservation = observation;
        spectate.syncBlockSource = async (...args) => {
            try {
                const result = await sync(...args);
                if (result) observation.successfulSyncs++;
                return result;
            } finally {
                observation.completedSyncs++;
            }
        };
        queues.createEntry = (...args) => {
            const entry = createEntry(...args);
            // Like completedIntakes, a source filter counts only that sender's
            // entries: concurrent copies from honest participants are not
            // the observed source's admission.
            if (
                entry.origin === BlockOrigin.NETWORK &&
                (!options.source ||
                    (args[1].origin === BlockOrigin.NETWORK &&
                        args[1].senderAddress === options.source))
            )
                observation.networkEntries++;
            if (entry.origin === BlockOrigin.CALLDATA)
                observation.calldataEntries++;
            if (entry.origin === BlockOrigin.PROOF) {
                observation.proofEntries++;
                observation.proofSources += entry.sourcesToSignatures.size;
            }
            return entry;
        };
        queue.ingestBlockConfirmation = async (...args) => {
            try {
                return await intake(...args);
            } finally {
                if (
                    !options.source ||
                    (args[1].origin === BlockOrigin.NETWORK &&
                        args[1].senderAddress === options.source)
                )
                    observation.completedIntakes++;
            }
        };
        chain.readPinnedChainMembership = async (...args) => {
            observation.chainReads++;
            if (options.failMembership)
                throw new Error("Injected membership provider failure");
            const result = await read(...args);
            await gate;
            return result;
        };
        machine.getParticipants = async () => {
            observation.localMembershipReads++;
            return participants();
        };
        router.broadcastRpc = (rpc) => {
            if (
                rpc.service === "stateTransitionService" &&
                rpc.method === "onBlockConfirmation"
            ) {
                observation.broadcasts++;
                if (observation.holdGossip) {
                    observation.heldGossip.push(() => broadcast(rpc));
                    return;
                }
            }
            return broadcast(rpc);
        };
        router.sendRpcRequest = <T>(
            ...args: Parameters<typeof request>
        ): Promise<T> => {
            if (
                args[0].service === "spectateService" &&
                args[0].method === "onSpectateRequest"
            )
                observation.syncRequests++;
            return request<T>(...args);
        };
    }

    public getAdmissionObservation() {
        const observation = this.admissionObservation;
        return {
            completedIntakes: observation?.completedIntakes ?? 0,
            completedSyncs: observation?.completedSyncs ?? 0,
            successfulSyncs: observation?.successfulSyncs ?? 0,
            networkEntries: observation?.networkEntries ?? 0,
            calldataEntries: observation?.calldataEntries ?? 0,
            proofEntries: observation?.proofEntries ?? 0,
            proofSources: observation?.proofSources ?? 0,
            chainReads: observation?.chainReads ?? 0,
            localMembershipReads: observation?.localMembershipReads ?? 0,
            syncRequests: observation?.syncRequests ?? 0,
            broadcasts: observation?.broadcasts ?? 0,
            heldGossip: observation?.heldGossip.length ?? 0
        };
    }

    public releaseAdmissionMembership(): void {
        this.admissionObservation?.releaseMembership();
    }

    public releaseAdmissionGossip(): void {
        const observation = this.admissionObservation;
        if (!observation) return;
        observation.holdGossip = false;
        for (const send of observation.heldGossip.splice(0)) send();
    }

    public restoreAdmissionObservation(): void {
        this.releaseAdmissionMembership();
        this.releaseAdmissionGossip();
        this.admissionObservation?.restore();
        this.admissionObservation = undefined;
    }

    /**
     * Run the host process clock `seconds` ahead of real time until `releaseClockOffset`.
     * Per peer only in worker mode (`RUN_SDK_IN_THREAD`); inline hosts share one process.
     */
    public holdClockOffset(seconds: number): void {
        if (this.restoreClockOffset)
            throw new Error("holdClockOffset - an offset is already held");
        Clock.getTimeInSeconds = () =>
            realClockTimeInSeconds.call(Clock) + seconds;
        this.restoreClockOffset = () => {
            Clock.getTimeInSeconds = realClockTimeInSeconds;
        };
    }

    public releaseClockOffset(): void {
        this.restoreClockOffset?.();
        this.restoreClockOffset = undefined;
    }

    /**
     * Lower the per-transaction calldata limit this host's dispute manager
     * sends against to `maxTransactionBytes`, until
     * `restoreMaxTransactionBytes`.
     */
    public limitTransactionBytes(maxTransactionBytes: number): void {
        if (this.restoreTransactionBytes)
            throw new Error("limitTransactionBytes - a limit is already set");
        const disputeManager = this.sm.disputeManager;
        const original = disputeManager.maxTransactionBytes;
        disputeManager.maxTransactionBytes = maxTransactionBytes;
        this.restoreTransactionBytes = () => {
            disputeManager.maxTransactionBytes = original;
        };
    }

    public restoreMaxTransactionBytes(): void {
        this.restoreTransactionBytes?.();
        this.restoreTransactionBytes = undefined;
    }

    /**
     * Raise the upload cap this host's dispute builder fits its disputes
     * against to `maxDisputeUploadBytes`, until `restoreDisputeUploadCap`.
     * The chain keeps its own cap: an upload above it is still refused.
     */
    public raiseDisputeUploadCap(maxDisputeUploadBytes: number): void {
        if (this.restoreUploadCap)
            throw new Error("raiseDisputeUploadCap - a cap is already raised");
        // the builder and its memoized cap read are private SDK members
        const builder: object = Reflect.get(
            this.sm.disputeManager,
            "disputeBuilder"
        );
        const original: unknown = Reflect.get(
            builder,
            "readMaxDisputeUploadBytes"
        );
        Reflect.set(builder, "readMaxDisputeUploadBytes", async () =>
            BigInt(maxDisputeUploadBytes)
        );
        this.restoreUploadCap = () => {
            Reflect.set(builder, "readMaxDisputeUploadBytes", original);
        };
    }

    public restoreDisputeUploadCap(): void {
        this.restoreUploadCap?.();
        this.restoreUploadCap = undefined;
    }

    /** Scoped clock read for deadline tests; the action must be synchronous. */
    public withQueueClockOffset<T>(seconds: number, action: () => T): T {
        const original = Clock.getTimeInSeconds;
        Clock.getTimeInSeconds = () => original.call(Clock) + seconds;
        try {
            return action();
        } finally {
            Clock.getTimeInSeconds = original;
        }
    }

    /** Schedule one zero-delay task host-side and report whether it ran. */
    public async scheduleProbe(taskName: string): Promise<boolean> {
        let ran = false;
        this.sm.timeoutManager.scheduleTask(
            () => {
                ran = true;
            },
            0,
            taskName
        );
        // The delay is the probe input, giving a zero-delay task one turn to run.
        await new Promise((resolve) => setTimeout(resolve, 20));
        return ran;
    }

    get sm() {
        return this.p2pManager.stateManager;
    }
    get executedHistory() {
        return this.p2pManager.localRpc.query.executedHistory;
    }

    /** Record one `spectateService.requestSync` call and release anyone waiting on it. */
    public recordSpectateSyncCall(peerAddress: string): void {
        this.spectateSyncCallCount += 1;
        this.spectateSyncTargets.push(peerAddress);
        for (const waiter of this.spectateSyncWaiters.splice(0)) {
            if (this.spectateSyncCallCount >= waiter.target) waiter.resolve();
            else this.spectateSyncWaiters.push(waiter);
        }
    }

    /**
     * Resolve with the recorded targets once `spectateService.requestSync` has been
     * called `count` times. Signal, not a poll - the record stub releases it.
     */
    public waitForSpectateSyncCalls(count: number): Promise<string[]> {
        if (this.spectateSyncCallCount >= count) {
            return Promise.resolve([...this.spectateSyncTargets]);
        }
        return new Promise((resolve) =>
            this.spectateSyncWaiters.push({
                target: count,
                resolve: () => resolve([...this.spectateSyncTargets])
            })
        );
    }

    private holdRpcMethod<
        K extends PropertyKey,
        M extends Record<K, (...args: any[]) => any>
    >(
        original: (transport: NetworkTransport) => M,
        kind: K,
        hold: HeldRpcReply,
        releasedReply?: Awaited<ReturnType<M[K]>>
    ): (transport: NetworkTransport) => M {
        return (transport) => {
            const methods = original(transport);
            const endpoint = methods[kind].bind(methods);
            Reflect.set(methods, kind, async (...parameters: unknown[]) => {
                hold.entered += 1;
                await hold.gate;
                if (releasedReply !== undefined) return releasedReply;
                return Reflect.apply(endpoint, methods, parameters);
            });
            return methods;
        };
    }

    /**
     * Parks the `kind` lobby reply until `releaseLobbyReply`. With
     * `rejectOnRelease` the released call skips the endpoint and replies
     * `rejected`, so the reservation stays as it was.
     */
    public holdLobbyReply(
        kind: HeldLobbyReplyKind,
        rejectOnRelease = false
    ): void {
        this.restoreLobbyReply();
        const service = this.p2pManager.localRpc.lobbyMatchingService;
        const original = service.createRPCMethods.bind(service);
        this.stubOriginals.set("lobbyCreateRpcMethods", original);
        const hold = this.createRpcHold(kind);
        this.heldLobbyReply = hold;
        service.createRPCMethods = this.holdRpcMethod(
            original,
            kind,
            hold,
            rejectOnRelease ? { status: "rejected" } : undefined
        );
    }

    public releaseLobbyReply(): number {
        const entered = this.heldLobbyReply?.entered ?? 0;
        this.heldLobbyReply?.release();
        this.restoreLobbyReply();
        return entered;
    }

    /**
     * The advertiser's commit acknowledgement leaves only after its matched
     * negotiation armed its attempt, which sends its first negotiation
     * request: the selector gets that request while its commit is in flight.
     * `releaseLobbyReply` restores it.
     */
    public delayCommitReplyUntilNegotiation(): void {
        this.restoreLobbyReply();
        const service = this.p2pManager.localRpc.lobbyMatchingService;
        const negotiation =
            this.p2pManager.localRpc.openChannelNegotiationService;
        const original = service.createRPCMethods.bind(service);
        this.stubOriginals.set("lobbyCreateRpcMethods", original);
        service.createRPCMethods = (transport) => {
            const methods = original(transport);
            const commit = methods.commit.bind(methods);
            Reflect.set(
                methods,
                "commit",
                async (...parameters: Parameters<typeof commit>) => {
                    const result = commit(...parameters);
                    await negotiation["readiness"].waitFor(
                        () => negotiation.state.attempt !== undefined,
                        {
                            timeoutMs: this.sm.timeConfig.agreementTime * 1000,
                            label: "delayed lobby commit reply"
                        }
                    );
                    // the request leaves in the turn that armed the attempt
                    await new Promise((resolve) => setImmediate(resolve));
                    return result;
                }
            );
            return methods;
        };
    }

    public holdNegotiationReply(kind: HeldNegotiationReplyKind): void {
        this.restoreNegotiationReply();
        const service = this.p2pManager.localRpc.openChannelNegotiationService;
        const original = service.createRPCMethods.bind(service);
        this.stubOriginals.set("negotiationCreateRpcMethods", original);
        const hold = this.createRpcHold(kind);
        this.heldNegotiationReply = hold;
        service.createRPCMethods = this.holdRpcMethod(original, kind, hold);
    }

    public releaseNegotiationReply(): number {
        const entered = this.heldNegotiationReply?.entered ?? 0;
        this.heldNegotiationReply?.release();
        this.restoreNegotiationReply();
        return entered;
    }

    public getHeldNegotiationReplyCount(): number {
        return this.heldNegotiationReply?.entered ?? 0;
    }

    public holdMatchedNegotiation(fail = false): void {
        this.releaseMatchedNegotiation();
        const service = this.p2pManager.localRpc.openChannelNegotiationService;
        const original = service.initMatchedNegotiation.bind(service);
        this.stubOriginals.set("matchedNegotiation", original);
        const hold = this.createRpcHold("exchangeTerms");
        this.heldMatchedNegotiation = hold;
        service.initMatchedNegotiation = async (
            match: LobbyMatch,
            options: MatchedNegotiationOptions = {}
        ) => {
            hold.entered += 1;
            await hold.gate;
            if (fail) return { status: "targeted-failed" } as const;
            return original(match, options);
        };
    }

    public releaseMatchedNegotiation(): number {
        const entered = this.heldMatchedNegotiation?.entered ?? 0;
        this.heldMatchedNegotiation?.release();
        const original = this.stubOriginals.get("matchedNegotiation");
        if (original) {
            this.p2pManager.localRpc.openChannelNegotiationService.initMatchedNegotiation =
                original as (
                    match: LobbyMatch,
                    options?: MatchedNegotiationOptions
                ) => Promise<NegotiationOutcome>;
            this.stubOriginals.delete("matchedNegotiation");
        }
        this.heldMatchedNegotiation = undefined;
        return entered;
    }

    public getHeldMatchedNegotiationCount(): number {
        return this.heldMatchedNegotiation?.entered ?? 0;
    }

    /**
     * Holds `completeLobby` after negotiation reported the open: the channel
     * runs while the lobby session has not ended yet.
     */
    public holdLobbyCompletion(): void {
        this.releaseLobbyCompletion();
        const service = this.p2pManager.localRpc.lobbyMatchingService;
        const original = service.completeLobby.bind(service);
        this.stubOriginals.set("lobbyCompletion", original);
        const hold = this.createRpcHold("exchangeTerms");
        this.heldLobbyCompletion = hold;
        service.completeLobby = async (topic: string) => {
            hold.entered += 1;
            await hold.gate;
            return original(topic);
        };
    }

    public releaseLobbyCompletion(): number {
        const entered = this.heldLobbyCompletion?.entered ?? 0;
        this.heldLobbyCompletion?.release();
        const original = this.stubOriginals.get("lobbyCompletion");
        if (original) {
            this.p2pManager.localRpc.lobbyMatchingService.completeLobby =
                original as (topic: string) => Promise<void>;
            this.stubOriginals.delete("lobbyCompletion");
        }
        this.heldLobbyCompletion = undefined;
        return entered;
    }

    public failNextMatchedNegotiation(): void {
        this.restoreFailedMatchedNegotiation();
        const service = this.p2pManager.localRpc.openChannelNegotiationService;
        const original = service.initMatchedNegotiation.bind(service);
        this.stubOriginals.set("failMatchedNegotiation", original);
        service.initMatchedNegotiation = async () => {
            this.restoreFailedMatchedNegotiation();
            return { status: "targeted-failed" };
        };
    }

    private restoreFailedMatchedNegotiation(): void {
        const original = this.stubOriginals.get("failMatchedNegotiation");
        if (!original) return;
        this.p2pManager.localRpc.openChannelNegotiationService.initMatchedNegotiation =
            original as (
                match: LobbyMatch,
                options?: MatchedNegotiationOptions
            ) => Promise<NegotiationOutcome>;
        this.stubOriginals.delete("failMatchedNegotiation");
    }

    /**
     * Hold this peer's spectate answers. `beforeAnswer` holds each request
     * before the payload is built, so the payload is the head at release;
     * otherwise the built answer is held. `fail` fails the answer at release.
     */
    public holdSpectateResponses(fail = false, beforeAnswer = false): void {
        this.releaseSpectateResponses();
        const service = this.p2pManager.localRpc.spectateService;
        const original = service.createRPCMethods.bind(service);
        this.stubOriginals.set("heldSpectateCreateRpcMethods", original);
        const hold = this.createRpcHold("spectate");
        this.heldSpectateResponse = hold;
        service.createRPCMethods = (transport) => {
            const methods = original(transport);
            const endpoint = methods.onSpectateRequest.bind(methods);
            methods.onSpectateRequest = async (request) => {
                if (beforeAnswer) {
                    hold.entered += 1;
                    await hold.gate;
                }
                const response = await endpoint(request);
                if (!beforeAnswer) {
                    hold.entered += 1;
                    await hold.gate;
                }
                if (fail) {
                    throw new Error("injected spectate response failure");
                }
                return response;
            };
            return methods;
        };
    }

    public releaseSpectateResponses(): number {
        const entered = this.heldSpectateResponse?.entered ?? 0;
        this.heldSpectateResponse?.release();
        const original = this.stubOriginals.get("heldSpectateCreateRpcMethods");
        if (original) {
            this.p2pManager.localRpc.spectateService.createRPCMethods =
                original as typeof this.p2pManager.localRpc.spectateService.createRPCMethods;
            this.stubOriginals.delete("heldSpectateCreateRpcMethods");
        }
        this.heldSpectateResponse = undefined;
        return entered;
    }

    public getHeldSpectateResponseCount(): number {
        return this.heldSpectateResponse?.entered ?? 0;
    }

    /** Park the `heldRead` opened-status refresh; `autoReleaseMs` frees it by timer. */
    public holdOpenedStatusRefresh(
        heldRead: HeldOpenedStatusRead,
        autoReleaseMs?: number
    ): void {
        this.releaseOpenedStatusRefresh();
        const original = this.sm.refreshOpenedStatusFromChain.bind(this.sm);
        this.stubOriginals.set("openedStatusRefresh", original);
        const hold = this.createRpcHold("exchangeTerms");
        this.heldOpenedStatusRefresh = hold;
        this.openedStatusRefreshCallCount = 0;
        const heldCallCount = heldRead === "first" ? 1 : 2;
        if (autoReleaseMs !== undefined)
            setTimeout(() => hold.release(), autoReleaseMs).unref();
        this.sm.refreshOpenedStatusFromChain = async () => {
            this.openedStatusRefreshCallCount += 1;
            if (this.openedStatusRefreshCallCount === heldCallCount) {
                hold.entered += 1;
                await hold.gate;
            }
            return original();
        };
    }

    public releaseOpenedStatusRefresh(): number {
        const entered = this.heldOpenedStatusRefresh?.entered ?? 0;
        this.heldOpenedStatusRefresh?.release();
        const original = this.stubOriginals.get("openedStatusRefresh");
        if (original) {
            this.sm.refreshOpenedStatusFromChain =
                original as typeof this.sm.refreshOpenedStatusFromChain;
            this.stubOriginals.delete("openedStatusRefresh");
        }
        this.heldOpenedStatusRefresh = undefined;
        return entered;
    }

    public getHeldOpenedStatusRefreshCount(): number {
        return this.heldOpenedStatusRefresh?.entered ?? 0;
    }

    private membershipStubKey(kind: HeldMembershipReceiptKind): StubKey {
        return kind === "joinChannel"
            ? "membershipJoinReceipt"
            : "membershipTopUpReceipt";
    }

    private captureMembershipMethod(kind: HeldMembershipReceiptKind) {
        this.releaseMembershipReceipt();
        const contract = this.sm.stateChannelManagerContract;
        const original = contract[kind].bind(contract);
        this.stubOriginals.set(this.membershipStubKey(kind), original);
        return { contract, original };
    }

    public holdMembershipReceipt(
        kind: HeldMembershipReceiptKind,
        fail = false
    ): void {
        const { contract, original } = this.captureMembershipMethod(kind);
        const hold = this.createRpcHold("exchangeTerms");
        this.heldMembershipReceipt = hold;
        this.heldMembershipReceiptKind = kind;
        Reflect.set(contract, kind, async (...parameters: unknown[]) => {
            if (fail) {
                return {
                    // the replay of a reverting call reverts too
                    provider: {
                        call: async () => {
                            throw this.injectedReceiptFailure(kind);
                        }
                    },
                    wait: async () => {
                        hold.entered += 1;
                        await hold.gate;
                        throw this.injectedReceiptFailure(kind);
                    }
                };
            }
            const tx = await Reflect.apply(original, contract, parameters);
            const originalWait = tx.wait.bind(tx);
            tx.wait = async (...waitParameters: unknown[]) => {
                hold.entered += 1;
                await hold.gate;
                return Reflect.apply(originalWait, tx, waitParameters);
            };
            return tx;
        });
    }

    public holdMembershipSubmission(kind: HeldMembershipReceiptKind): void {
        const { contract, original } = this.captureMembershipMethod(kind);
        this.heldMembershipReceipt = this.createRpcHold("exchangeTerms");
        this.heldMembershipReceiptKind = kind;
        Reflect.set(contract, kind, async (...parameters: unknown[]) => {
            // The gate in place when the call arrives holds it, so a hold
            // released once still holds the next submission.
            const hold = this.heldMembershipReceipt;
            if (hold) {
                hold.entered += 1;
                await hold.gate;
            }
            const submission = Reflect.apply(
                original,
                contract,
                parameters
            ) as Promise<unknown>;
            this.releasedMembershipSubmission = submission;
            return submission;
        });
    }

    /**
     * Holds this peer's first `joinChannel` send between its gas estimate and
     * its broadcast: the estimate runs against the chain as it is now, and
     * the transaction is mined against the chain as it is at the release.
     * Later join sends run unheld.
     */
    public holdFirstJoinSendAfterEstimate(
        kind: HeldMembershipReceiptKind = "joinChannel"
    ): void {
        this.releaseJoinSendAfterEstimate();
        const selector =
            this.sm.stateChannelManagerContract.interface.getFunction(
                kind
            ).selector;
        const hold = this.createRpcHold("joinSendAfterEstimate");
        this.heldJoinSendAfterEstimate = hold;
        this.wrapManagerEstimateGas(
            "joinSendAfterEstimate",
            (estimateGas) => async (tx) => {
                const estimate = await estimateGas(tx);
                if (
                    String(tx.data).slice(0, 10) !== selector ||
                    hold.entered > 0
                )
                    return estimate;
                hold.entered += 1;
                await hold.gate;
                return estimate;
            }
        );
    }

    public getHeldJoinSendAfterEstimateCount(): number {
        return this.heldJoinSendAfterEstimate?.entered ?? 0;
    }

    /** Lets the held join send broadcast; later join sends run unheld. */
    public releaseJoinSendAfterEstimate(): number {
        const entered = this.heldJoinSendAfterEstimate?.entered ?? 0;
        this.heldJoinSendAfterEstimate?.release();
        this.heldJoinSendAfterEstimate = undefined;
        this.restoreManagerEstimateGas("joinSendAfterEstimate");
        return entered;
    }

    /**
     * Wraps the chain provider's `estimateGas` under `key` until
     * `restoreManagerEstimateGas(key)`. Every estimate of a manager call goes
     * through it: the signer's, before its headroom, and a fraud-proof send's.
     */
    private wrapManagerEstimateGas(
        key: StubKey,
        wrap: (estimateGas: EstimateGas) => EstimateGas
    ): void {
        const provider = this.chainProvider;
        this.stubOriginals.set(
            key,
            Object.getOwnPropertyDescriptor(provider, "estimateGas") ?? null
        );
        Reflect.set(
            provider,
            "estimateGas",
            wrap(provider.estimateGas.bind(provider))
        );
    }

    private restoreManagerEstimateGas(key: StubKey): boolean {
        if (!this.stubOriginals.has(key)) return false;
        const original = this.stubOriginals.get(
            key
        ) as PropertyDescriptor | null;
        const provider = this.chainProvider;
        if (original) Object.defineProperty(provider, "estimateGas", original);
        else Reflect.deleteProperty(provider, "estimateGas");
        this.stubOriginals.delete(key);
        return true;
    }

    /**
     * Abort the runtime, then release the held membership submissions into
     * the disposed runtime. Both run in one timeout-manager task, which the
     * teardown drains until the released submission settled and its caller
     * handled the outcome: that handling meets a disposed runtime that is not
     * torn down yet.
     */
    public abortReleasingMembershipSubmission(): void {
        const nextTick = () =>
            new Promise<void>((resolve) => setTimeout(resolve, 0));
        this.sm.timeoutManager.scheduleTask(
            async () => {
                this.sm.abort();
                this.releaseOneMembershipSubmission();
                // the released call starts after the gate's continuation
                await nextTick();
                await this.releasedMembershipSubmission?.catch(() => undefined);
                // the caller's handling of the outcome runs in microtasks
                await nextTick();
            },
            0,
            "harness abort releasing a held membership submission"
        );
    }

    /**
     * Lets the submissions held so far run and keeps holding later ones;
     * returns how many submissions have entered the hold in total.
     */
    public releaseOneMembershipSubmission(): number {
        const held = this.heldMembershipReceipt;
        if (!held) return 0;
        const next = this.createRpcHold(held.kind);
        next.entered = held.entered;
        this.heldMembershipReceipt = next;
        held.release();
        return held.entered;
    }

    public holdNextSignature(match?: SignatureBlockMatch): void {
        const signer = this.sm.signer;
        const original = signer.signMessage.bind(signer);
        const hold = this.createRpcHold("spectate");
        this.nextSignatureHold = hold;
        const commit = this.sm.blockCommitService;
        const originalCommit = commit.success.bind(commit);
        let expectedPayload: string | undefined;
        if (match) {
            // Observe the block before its real commit signs it; the signer only receives its hash.
            commit.success = async (block, ...args) => {
                if (
                    block.forkId === match.forkId &&
                    (
                        await resolveAddress(block.signerAddress)
                    ).toLowerCase() ===
                        (
                            await resolveAddress(match.participant)
                        ).toLowerCase() &&
                    hexlify(block.tx.body.data).startsWith(
                        match.transactionSelector
                    )
                )
                    expectedPayload = hexlify(block.hash);
                return originalCommit(block, ...args);
            };
        }
        this.restoreNextSignature = () => {
            signer.signMessage = original;
            commit.success = originalCommit;
        };
        signer.signMessage = async (...args) => {
            const payload =
                typeof args[0] === "string" ? args[0] : hexlify(args[0]);
            if (match && payload !== expectedPayload) return original(...args);
            this.restoreNextSignature?.();
            hold.entered += 1;
            await hold.gate;
            return original(...args);
        };
    }

    public getNextSignatureEntered(): number {
        return this.nextSignatureHold?.entered ?? 0;
    }

    public releaseNextSignature(): void {
        this.restoreNextSignature?.();
        this.restoreNextSignature = undefined;
        this.nextSignatureHold?.release();
    }

    /**
     * Hold this runtime's next on-chain threshold read. A join collection
     * makes it right after it pins the snapshot and before it sends any
     * countersignature request.
     */
    public holdJoinThresholdRead(): void {
        this.releaseJoinThresholdRead();
        const membership = this.sm.membershipService;
        const original = membership.getOnChainThresholdSet.bind(membership);
        const hold = this.createRpcHold("joinThresholdRead");
        this.joinThresholdReadHold = hold;
        this.restoreJoinThresholdRead = () => {
            membership.getOnChainThresholdSet = original;
        };
        membership.getOnChainThresholdSet = async (...args) => {
            this.restoreJoinThresholdRead?.();
            hold.entered += 1;
            await hold.gate;
            return original(...args);
        };
    }

    /** Fail this runtime's next on-chain threshold read once; later reads are real. */
    public failNextJoinThresholdRead(): void {
        this.releaseJoinThresholdRead();
        const membership = this.sm.membershipService;
        const original = membership.getOnChainThresholdSet.bind(membership);
        this.restoreJoinThresholdRead = () => {
            membership.getOnChainThresholdSet = original;
        };
        membership.getOnChainThresholdSet = async () => {
            this.releaseJoinThresholdRead();
            throw new Error("stubbed threshold set read failure");
        };
    }

    /**
     * Hold every join-signature request this responder gets. Each held
     * request runs the real handler once released.
     */
    public holdJoinSignatureResponses(): void {
        this.releaseJoinSignatureResponses();
        const service = this.p2pManager.localRpc.joinChannelService;
        const original = service.createRPCMethods;
        const hold = this.createRpcHold("joinSignatureResponse");
        this.joinSignatureResponseHold = hold;
        this.restoreJoinSignatureResponses = () => {
            service.createRPCMethods = original;
        };
        service.createRPCMethods = (transport: NetworkTransport) => {
            const methods = original.call(service, transport);
            const realRequest = methods.requestJoinSignature.bind(methods);
            methods.requestJoinSignature = async (...args) => {
                hold.entered += 1;
                await hold.gate;
                return realRequest(...args);
            };
            return methods;
        };
    }

    public getJoinSignatureResponsesEntered(): number {
        return this.joinSignatureResponseHold?.entered ?? 0;
    }

    /** Restore the real handler, then run every held request. */
    public releaseJoinSignatureResponses(): void {
        this.restoreJoinSignatureResponses?.();
        this.restoreJoinSignatureResponses = undefined;
        this.joinSignatureResponseHold?.release();
        this.joinSignatureResponseHold = undefined;
    }

    public getJoinThresholdReadEntered(): number {
        return this.joinThresholdReadHold?.entered ?? 0;
    }

    public releaseJoinThresholdRead(): void {
        this.restoreJoinThresholdRead?.();
        this.restoreJoinThresholdRead = undefined;
        this.joinThresholdReadHold?.release();
        this.joinThresholdReadHold = undefined;
    }

    /** Record-only: count each call that enters this runtime's collect-and-join, then run it. */
    public recordCollectAndJoinEntries(): void {
        this.restoreCollectAndJoinEntries();
        const joinService = this.sm.channelJoinService;
        const original = joinService.collectAndJoinChannel;
        this.restoreCollectAndJoinRecording = () => {
            joinService.collectAndJoinChannel = original;
        };
        joinService.collectAndJoinChannel = (...args) => {
            this.collectAndJoinEntered += 1;
            return original.apply(joinService, args);
        };
    }

    public getCollectAndJoinEntered(): number {
        return this.collectAndJoinEntered;
    }

    public restoreCollectAndJoinEntries(): void {
        this.restoreCollectAndJoinRecording?.();
        this.restoreCollectAndJoinRecording = undefined;
        this.collectAndJoinEntered = 0;
    }

    /**
     * Hold the chain snapshot read of this runtime's next join or top-up
     * retry-eligibility check (`ChannelJoinService.hasSnapshotMovedToStoredOne`)
     * after it answered: the retry is decided once released.
     */
    public holdJoinRetryEligibilityRead(): void {
        this.releaseJoinRetryEligibilityRead();
        const joinService = this.sm.channelJoinService;
        const contract = this.sm.stateChannelManagerContract;
        const originalRead = contract.getStateSnapshot;
        const isMoved = Reflect.get(
            joinService,
            "hasSnapshotMovedToStoredOne"
        ) as (pinnedHash: Hash) => Promise<boolean>;
        const hold = this.createRpcHold("joinRetryEligibilityRead");
        this.joinRetryEligibilityReadHold = hold;
        this.restoreJoinRetryEligibilityRead = () => {
            Reflect.deleteProperty(joinService, "hasSnapshotMovedToStoredOne");
            contract.getStateSnapshot = originalRead;
        };
        const heldRead = new Proxy(originalRead, {
            apply: async (target, receiver, parameters) => {
                const snapshot = await Reflect.apply(
                    target,
                    receiver,
                    parameters
                );
                hold.entered += 1;
                await hold.gate;
                return snapshot;
            }
        });
        Reflect.set(
            joinService,
            "hasSnapshotMovedToStoredOne",
            (pinnedHash: Hash) => {
                // the check reads the chain snapshot synchronously at its start
                contract.getStateSnapshot = heldRead;
                try {
                    return isMoved.call(joinService, pinnedHash);
                } finally {
                    this.restoreJoinRetryEligibilityRead?.();
                }
            }
        );
    }

    public getJoinRetryEligibilityReadEntered(): number {
        return this.joinRetryEligibilityReadHold?.entered ?? 0;
    }

    public releaseJoinRetryEligibilityRead(): void {
        this.restoreJoinRetryEligibilityRead?.();
        this.restoreJoinRetryEligibilityRead = undefined;
        this.joinRetryEligibilityReadHold?.release();
        this.joinRetryEligibilityReadHold = undefined;
    }

    /**
     * Hold this runtime's next join or top-up retry decision
     * (`ChannelJoinService.shouldRetryWithFreshConfirmation`) at its entry,
     * before it reads anything, and record the refusal it decides on: the
     * retry is decided once released.
     */
    public holdJoinRetryDecision(): void {
        this.releaseJoinRetryDecision();
        this.joinRetryDecisionRefusals = [];
        const joinService = this.sm.channelJoinService;
        const decide = Reflect.get(
            joinService,
            "shouldRetryWithFreshConfirmation"
        ) as (
            prepared: unknown,
            refusal: { custom: { name: string } | null }
        ) => Promise<boolean>;
        const hold = this.createRpcHold("joinRetryDecision");
        this.joinRetryDecisionHold = hold;
        this.restoreJoinRetryDecision = () => {
            Reflect.deleteProperty(
                joinService,
                "shouldRetryWithFreshConfirmation"
            );
        };
        Reflect.set(
            joinService,
            "shouldRetryWithFreshConfirmation",
            async (
                prepared: unknown,
                refusal: { custom: { name: string } | null }
            ) => {
                this.restoreJoinRetryDecision?.();
                this.joinRetryDecisionRefusals.push(
                    refusal.custom?.name ?? null
                );
                hold.entered += 1;
                await hold.gate;
                return decide.call(joinService, prepared, refusal);
            }
        );
    }

    public getJoinRetryDecisionRefusals(): (string | null)[] {
        return this.joinRetryDecisionRefusals;
    }

    public releaseJoinRetryDecision(): void {
        this.restoreJoinRetryDecision?.();
        this.restoreJoinRetryDecision = undefined;
        this.joinRetryDecisionHold?.release();
        this.joinRetryDecisionHold = undefined;
    }

    /**
     * Hold this runtime's next join confirmation collection once it has
     * collected, before the confirmation reaches its caller, and record the
     * next top-up this runtime runs.
     */
    public holdJoinCollectionResult(): void {
        this.releaseJoinCollectionResult();
        this.recordedTopUp = undefined;
        const channelJoin = this.sm.channelJoinService;
        const originalTopUp = channelJoin.topUpBalance;
        this.restoreTopUpRecording = () => {
            channelJoin.topUpBalance = originalTopUp;
        };
        channelJoin.topUpBalance = (...args) => {
            this.restoreTopUpRecording?.();
            this.recordedTopUp = originalTopUp.apply(channelJoin, args);
            return this.recordedTopUp;
        };
        const joinService = this.p2pManager.localRpc.joinChannelService;
        const original = joinService.prepareJoinChannelConfirmation;
        const hold = this.createRpcHold("joinCollectionResult");
        this.joinCollectionResultHold = hold;
        this.restoreJoinCollectionResult = () => {
            joinService.prepareJoinChannelConfirmation = original;
        };
        joinService.prepareJoinChannelConfirmation = async (...args) => {
            this.restoreJoinCollectionResult?.();
            const prepared = await original.apply(joinService, args);
            hold.entered += 1;
            await hold.gate;
            return prepared;
        };
    }

    public getJoinCollectionResultEntered(): number {
        return this.joinCollectionResultHold?.entered ?? 0;
    }

    public releaseJoinCollectionResult(): void {
        this.restoreTopUpRecording?.();
        this.restoreTopUpRecording = undefined;
        this.restoreJoinCollectionResult?.();
        this.restoreJoinCollectionResult = undefined;
        this.joinCollectionResultHold?.release();
        this.joinCollectionResultHold = undefined;
    }

    /**
     * Abort the runtime, then release the held join collection result into
     * the disposed runtime. Both run in one timeout-manager task, which the
     * teardown drains until the recorded top-up settled: its caller meets a
     * disposed runtime that is not torn down yet.
     */
    public abortReleasingJoinCollectionResult(): void {
        this.sm.timeoutManager.scheduleTask(
            async () => {
                this.sm.abort();
                this.releaseJoinCollectionResult();
                const topUp = this.recordedTopUp;
                this.recordedTopUp = undefined;
                await topUp?.catch(() => undefined);
            },
            0,
            "harness abort releasing a held join collection result"
        );
    }

    /** Record-only: record each snapshot membership publishes, then publish it. */
    public recordPublishedSnapshots(): void {
        this.restorePublishedSnapshots();
        const membership = this.sm.membershipService;
        const original = membership.publishOnChainSnapshot;
        this.originalPublishOnChainSnapshot = original;
        membership.publishOnChainSnapshot = (snapshot) => {
            this.lastPublishedSnapshotHash = StateSnapshot.from(snapshot).hash;
            original.call(membership, snapshot);
        };
    }

    public getLastPublishedSnapshotHash(): Hash | null {
        return this.lastPublishedSnapshotHash ?? null;
    }

    public restorePublishedSnapshots(): void {
        if (this.originalPublishOnChainSnapshot)
            this.sm.membershipService.publishOnChainSnapshot =
                this.originalPublishOnChainSnapshot;
        this.originalPublishOnChainSnapshot = undefined;
        this.lastPublishedSnapshotHash = undefined;
    }

    public holdSyncReductionResult(): void {
        const diamondStateMachine = this.sm.diamondStateMachine;
        const original =
            diamondStateMachine.reduceAndFinalizeLocally.bind(
                diamondStateMachine
            );
        const hold = this.createRpcHold("spectate");
        this.syncReductionHold = hold;
        this.restoreSyncReduction = () => {
            diamondStateMachine.reduceAndFinalizeLocally = original;
        };
        diamondStateMachine.reduceAndFinalizeLocally = async (...args) => {
            const result = await original(...args);
            this.restoreSyncReduction?.();
            hold.entered += 1;
            await hold.gate;
            return result;
        };
    }

    public getSyncReductionEntered(): number {
        return this.syncReductionHold?.entered ?? 0;
    }

    public releaseSyncReductionResult(): void {
        this.restoreSyncReduction?.();
        this.restoreSyncReduction = undefined;
        this.syncReductionHold?.release();
    }

    /**
     * Stop this peer running the participant-timeout check, so a staged
     * scenario is not cut short by a real timeout dispute.
     */
    public suppressTimeoutCheck(): void {
        const timeouts = this.sm.participantTimeoutService;
        if (!this.stubOriginals.has("timeoutCheck")) {
            this.stubOriginals.set(
                "timeoutCheck",
                timeouts["tryTimeoutParticipant"]
            );
        }
        timeouts["tryTimeoutParticipant"] = async () => undefined;
    }

    /** Undo {@link suppressTimeoutCheck}; false when it was not installed. */
    public restoreSuppressTimeoutCheck(): boolean {
        const original = this.stubOriginals.get("timeoutCheck");
        if (original === undefined) return false;
        const timeouts = this.sm.participantTimeoutService;
        timeouts["tryTimeoutParticipant"] =
            original as (typeof timeouts)["tryTimeoutParticipant"];
        this.stubOriginals.delete("timeoutCheck");
        return true;
    }

    public recordSyncRejections(): void {
        // Private handler observed only at the host-side test seam.
        const service = this.sm.p2pManager.localRpc
            .spectateService as unknown as {
            rejectSync(peerAddress: string, reason: string): false;
        };
        const original = service.rejectSync.bind(service);
        this.syncRejectionReasons = [];
        this.restoreSyncRejections = () => {
            service.rejectSync = original;
        };
        service.rejectSync = (peerAddress, reason) => {
            this.syncRejectionReasons.push(reason);
            return original(peerAddress, reason);
        };
    }

    public restoreRecordedSyncRejections(): string[] {
        this.restoreSyncRejections?.();
        this.restoreSyncRejections = undefined;
        return [...this.syncRejectionReasons];
    }

    /**
     * Record each `disputeManager.requestDispute` call and forward it:
     * record-only, the real dispute still runs.
     */
    public recordDisputeRequests(): void {
        this.restoreDisputeRequests?.();
        const disputeManager = this.sm.disputeManager;
        const original = disputeManager.requestDispute;
        this.disputeRequestForkIds = [];
        this.restoreDisputeRequests = () => {
            disputeManager.requestDispute = original;
        };
        disputeManager.requestDispute = (forkId) => {
            this.disputeRequestForkIds.push(forkId);
            original.call(disputeManager, forkId);
        };
    }

    /** Undo {@link recordDisputeRequests}; returns the recorded fork ids. */
    public restoreRecordedDisputeRequests(): ForkId[] {
        this.restoreDisputeRequests?.();
        this.restoreDisputeRequests = undefined;
        return [...this.disputeRequestForkIds];
    }

    public recordSyncFinalityReads(): void {
        const contract = this.sm.stateChannelManagerContract;
        const provider = contract.runner!.provider!;
        const original = provider.call.bind(provider);
        const finalitySelector = contract.interface.getFunction(
            "isReduceChallengePeriodExpired"
        )!.selector;
        const multicallSelector =
            contract.interface.getFunction("multicall")!.selector;
        this.finalityReadWidths = [];
        this.restoreFinalityReads = () => {
            provider.call = original;
        };
        provider.call = async (transaction) => {
            if (typeof transaction.data === "string") {
                const data = transaction.data;
                if (data.startsWith(finalitySelector))
                    this.finalityReadWidths.push(1);
                if (data.startsWith(multicallSelector)) {
                    const [calls] = contract.interface.decodeFunctionData(
                        "multicall",
                        data
                    );
                    const width = Array.from(calls as string[]).filter((call) =>
                        call.startsWith(finalitySelector)
                    ).length;
                    if (width > 0) this.finalityReadWidths.push(width);
                }
            }
            return original(transaction);
        };
    }

    public getSyncFinalityReadWidths(): number[] {
        return this.finalityReadWidths;
    }

    /** Record the manager function of every provider call and forward it. */
    public recordChainCalls(): void {
        this.restoreChainCalls();
        const contract = this.sm.stateChannelManagerContract;
        const provider = this.chainProvider;
        const original = provider.call.bind(provider);
        this.chainCallNames = [];
        this.restoreChainCallRecording = () => {
            provider.call = original;
        };
        const nameOf = (data: string) =>
            contract.interface.parseTransaction({ data })?.name ?? "unknown";
        provider.call = async (transaction) => {
            const data = String(transaction.data ?? "0x");
            const name = nameOf(data);
            this.chainCallNames.push(name);
            if (name === "multicall") {
                const [calls] = contract.interface.decodeFunctionData(
                    "multicall",
                    data
                );
                for (const call of calls as string[])
                    this.chainCallNames.push(`multicall:${nameOf(call)}`);
            }
            return original(transaction);
        };
    }

    public getRecordedChainCalls(): string[] {
        return [...this.chainCallNames];
    }

    /**
     * Fault: this peer cannot prove the final point at `blockHeight` (the
     * `proveAt` of `StateProofModule.getOwnFinalHistory` answers undefined
     * there), as when the stored proof's prefix to that point does not
     * verify. Each call adds one height; other heights build as usual.
     */
    public stubUnprovableFinalPointAt(blockHeight: BlockHeight): void {
        const stateProofModule = this.sm.stateProofModule;
        this.unprovableFinalHeights.add(blockHeight);
        if (this.stubOriginals.has("unprovableFinalPoint")) return;
        const getHistory =
            stateProofModule.getOwnFinalHistory.bind(stateProofModule);
        this.stubOriginals.set(
            "unprovableFinalPoint",
            stateProofModule.getOwnFinalHistory
        );
        stateProofModule.getOwnFinalHistory = async (forkId) => {
            const history = await getHistory(forkId);
            return {
                ...history,
                proveAt: async (finalHeight) =>
                    this.unprovableFinalHeights.has(finalHeight)
                        ? undefined
                        : history.proveAt(finalHeight)
            };
        };
    }

    public restoreUnprovableFinalPoint(): boolean {
        const original = this.stubOriginals.get("unprovableFinalPoint");
        if (original === undefined) return false;
        this.sm.stateProofModule.getOwnFinalHistory =
            original as typeof this.sm.stateProofModule.getOwnFinalHistory;
        this.stubOriginals.delete("unprovableFinalPoint");
        this.unprovableFinalHeights.clear();
        return true;
    }

    public restoreChainCalls(): void {
        this.restoreChainCallRecording?.();
        this.restoreChainCallRecording = undefined;
    }

    public restoreSyncFinalityReads(): void {
        this.restoreFinalityReads?.();
        this.restoreFinalityReads = undefined;
    }

    // `hold` parks each read until the restore
    public recordChainMembershipReads(hold = false): void {
        const contract = this.sm.stateChannelManagerContract;
        const original = contract.getParticipants;
        const held: (() => void)[] = [];
        this.chainMembershipReadCount = 0;
        this.restoreChainMembership = () => {
            Reflect.set(contract, "getParticipants", original);
            for (const release of held.splice(0)) release();
        };
        Reflect.set(
            contract,
            "getParticipants",
            async (...args: Parameters<typeof original>) => {
                this.chainMembershipReadCount += 1;
                if (hold)
                    await new Promise<void>((resolve) => held.push(resolve));
                return original(...args);
            }
        );
    }

    public getChainMembershipReadCount(): number {
        return this.chainMembershipReadCount;
    }

    public restoreChainMembershipReads(): void {
        this.restoreChainMembership?.();
        this.restoreChainMembership = undefined;
    }

    /** Record each `isSignerOnChain` answer and each `dropMembership` call; both still run. */
    public recordMembershipEndChecks(): void {
        const membership = this.sm.membershipService;
        const isSignerOnChain = membership.isSignerOnChain.bind(membership);
        const dropMembership = membership.dropMembership.bind(membership);
        this.signerOnChainAnswers = [];
        this.membershipDropCount = 0;
        membership.isSignerOnChain = async () => {
            const isOnChain = await isSignerOnChain();
            this.signerOnChainAnswers.push(isOnChain);
            return isOnChain;
        };
        membership.dropMembership = () => {
            this.membershipDropCount += 1;
            dropMembership();
        };
    }

    public getMembershipEndChecks(): {
        signerOnChainAnswers: boolean[];
        dropCount: number;
    } {
        return {
            signerOnChainAnswers: [...this.signerOnChainAnswers],
            dropCount: this.membershipDropCount
        };
    }

    /** Parks every handshake participant check (`canParticipateInDisputes`) until released. */
    public holdParticipantCheck(): void {
        this.releaseParticipantCheck("chain");
        const contract = this.sm.stateChannelManagerContract;
        const original = contract.canParticipateInDisputes;
        const held = {
            entered: 0,
            parked: [] as ((answer: ParticipantCheckAnswer) => void)[]
        };
        this.heldParticipantChecks = held;
        this.restoreParticipantCheck = () => {
            Reflect.set(contract, "canParticipateInDisputes", original);
        };
        Reflect.set(
            contract,
            "canParticipateInDisputes",
            async (...args: Parameters<typeof original>) => {
                held.entered += 1;
                const answer = await new Promise<ParticipantCheckAnswer>(
                    (resolve) => held.parked.push(resolve)
                );
                if (answer === "notParticipant") return false;
                if (answer === "throw")
                    throw new Error(PARTICIPANT_CHECK_STUB_FAILURE);
                return original(...args);
            }
        );
    }

    /** Releases the oldest parked check with `answer`; later checks stay parked. */
    public releaseOneParticipantCheck(answer: ParticipantCheckAnswer): boolean {
        const resolve = this.heldParticipantChecks?.parked.shift();
        resolve?.(answer);
        return resolve !== undefined;
    }

    /** Releases every parked check with `answer` and restores; returns how many were parked. */
    public releaseParticipantCheck(answer: ParticipantCheckAnswer): number {
        const held = this.heldParticipantChecks;
        this.restoreParticipantCheck?.();
        this.restoreParticipantCheck = undefined;
        this.heldParticipantChecks = undefined;
        if (!held) return 0;
        const parked = held.parked.splice(0);
        for (const resolve of parked) resolve(answer);
        return parked.length;
    }

    public getHeldParticipantCheckCount(): number {
        return this.heldParticipantChecks?.entered ?? 0;
    }

    // `beforeFetch` parks after the finality read; `afterPersist` after the local window write
    public holdSyncWindowPersistence(at: "beforeFetch" | "afterPersist"): void {
        const service = this.p2pManager.localRpc.spectateService;
        const original =
            service.fetchAndPersistOnChainDisputeWindows.bind(service);
        const hold = this.createRpcHold("spectate");
        this.syncWindowHold = hold;
        this.restoreSyncWindow = () => {
            service.fetchAndPersistOnChainDisputeWindows = original;
        };
        service.fetchAndPersistOnChainDisputeWindows = async (...args) => {
            if (at === "beforeFetch") {
                this.restoreSyncWindow?.();
                hold.entered += 1;
                await hold.gate;
                return await original(...args);
            }
            const windows = await original(...args);
            this.restoreSyncWindow?.();
            hold.entered += 1;
            await hold.gate;
            return windows;
        };
    }

    public getSyncWindowPersistenceEntered(): number {
        return this.syncWindowHold?.entered ?? 0;
    }

    public releaseSyncWindowPersistence(): void {
        this.restoreSyncWindow?.();
        this.restoreSyncWindow = undefined;
        this.syncWindowHold?.release();
    }

    /** Hold the next state install at its entry, before any VM or storage write. */
    public holdSyncInstall(): void {
        const application = this.sm.stateApplicationService;
        const original = application.unsafeSetLatestState;
        const hold = this.createRpcHold("spectate");
        this.syncInstallHold = hold;
        this.restoreSyncInstall = () => {
            application.unsafeSetLatestState = original;
        };
        application.unsafeSetLatestState = async (...args) => {
            this.restoreSyncInstall?.();
            hold.entered += 1;
            await hold.gate;
            return original.apply(application, args);
        };
    }

    public getSyncInstallEntered(): number {
        return this.syncInstallHold?.entered ?? 0;
    }

    public releaseSyncInstall(): void {
        this.restoreSyncInstall?.();
        this.restoreSyncInstall = undefined;
        this.syncInstallHold?.release();
    }

    /**
     * Hold the next sync persistence (`persistSyncPayload`) at its entry,
     * after its payload was verified and before its proof is staged or
     * merged; later calls run unheld.
     */
    public holdSyncPersist(): void {
        const service = this.p2pManager.localRpc.spectateService;
        const original = service.persistSyncPayload;
        const hold = this.createRpcHold("spectate");
        this.syncPersistHold = hold;
        this.restoreSyncPersist = () => {
            service.persistSyncPayload = original;
        };
        service.persistSyncPayload = async (...args) => {
            this.restoreSyncPersist?.();
            hold.entered += 1;
            await hold.gate;
            return original.apply(service, args);
        };
    }

    public getSyncPersistEntered(): number {
        return this.syncPersistHold?.entered ?? 0;
    }

    public releaseSyncPersist(): void {
        this.restoreSyncPersist?.();
        this.restoreSyncPersist = undefined;
        this.syncPersistHold?.release();
    }

    /**
     * Hold the next received proof's merge after it staged its stored proof
     * from the record it read, before it takes the state mutex; later
     * merges run unheld.
     */
    public holdReceivedProofMerge(): void {
        const module = this.sm.stateProofModule;
        const original = module["withStateMutex"];
        const hold = this.createRpcHold("spectate");
        this.receivedProofMergeHold = hold;
        this.restoreReceivedProofMerge = () => {
            Reflect.set(module, "withStateMutex", original);
        };
        const held: WithStateMutex = async (run, taskName) => {
            if (taskName === "persistSyncPayload") {
                this.restoreReceivedProofMerge?.();
                hold.entered += 1;
                await hold.gate;
            }
            return await original(run, taskName);
        };
        Reflect.set(module, "withStateMutex", held);
    }

    public getReceivedProofMergeEntered(): number {
        return this.receivedProofMergeHold?.entered ?? 0;
    }

    public releaseReceivedProofMerge(): void {
        this.restoreReceivedProofMerge?.();
        this.restoreReceivedProofMerge = undefined;
        this.receivedProofMergeHold?.release();
    }

    // records each sync's supplied windows and those the chain had not finalized, which the sync must reduce
    public recordSyncReductionWindows(): void {
        const service = this.p2pManager.localRpc.spectateService;
        const original = service.applySyncResponse.bind(service);
        const contract =
            this.p2pManager.stateManager.stateChannelManagerContract;
        this.syncReductionWindows = [];
        this.restoreSyncReductionRecorder = () => {
            service.applySyncResponse = original;
        };
        service.applySyncResponse = async (
            peerAddress,
            syncRequest,
            encodedSyncPayload
        ) => {
            const payload = Codec.decode(encodedSyncPayload, Type.SyncPayload);
            const suppliedForks = payload.disputeWindows.map(
                (window) => window.forkId
            );
            const reductionForks: ForkId[] = [];
            for (const forkId of suppliedForks) {
                if (
                    !(await contract.isReduceChallengePeriodExpired(
                        syncRequest.channelId,
                        forkId
                    ))
                )
                    reductionForks.push(forkId);
            }
            const outcome = await original(
                peerAddress,
                syncRequest,
                encodedSyncPayload
            );
            this.syncReductionWindows.push({
                responder: peerAddress,
                latestForkId: payload.latestForkGenesisSnapshot
                    .forkId as ForkId,
                milestoneCount: payload.stateProof.milestones.length,
                synced: outcome.synced,
                suppliedForks,
                reductionForks
            });
            return outcome;
        };
    }

    public getSyncReductionWindows() {
        return this.syncReductionWindows;
    }

    public restoreSyncReductionWindows(): void {
        this.restoreSyncReductionRecorder?.();
        this.restoreSyncReductionRecorder = undefined;
    }

    public holdQueueProbe(): void {
        const service = this.p2pManager.localRpc.spectateService;
        const original = service.syncBlockSource.bind(service);
        this.originalQueueProbe = original;
        const hold = {
            ...this.createRpcHold("spectate"),
            completed: 0,
            succeeded: 0
        };
        this.queueProbeHold = hold;
        service.syncBlockSource = async (...args) => {
            hold.entered += 1;
            await hold.gate;
            try {
                const result = await original(...args);
                if (result) hold.succeeded += 1;
                return result;
            } finally {
                hold.completed += 1;
            }
        };
    }

    public getQueueProbeObservation() {
        const hold = this.queueProbeHold;
        return {
            entered: hold?.entered ?? 0,
            completed: hold?.completed ?? 0,
            succeeded: hold?.succeeded ?? 0
        };
    }

    public releaseQueueProbe(): void {
        this.queueProbeHold?.release();
        if (this.originalQueueProbe)
            this.p2pManager.localRpc.spectateService.syncBlockSource =
                this.originalQueueProbe;
        this.originalQueueProbe = undefined;
    }

    public async startTimeoutConstruction(
        writer: string,
        height: BlockHeight = 1
    ): Promise<boolean> {
        await this.sm.participantTimeoutService["createTimeOutDispute"](
            this.sm.forkId,
            height,
            writer,
            0
        );
        return true;
    }

    public holdTimeoutBuild(seam: "chain" | "mirror" = "chain"): void {
        const sm = this.p2pManager.stateManager;
        // "chain": the read createTimeOutDispute performs for the predecessor;
        // "mirror": the check's own slot read, after its deadline is computed.
        // One-shot, because block-calldata recovery shares the chain read and
        // must keep flowing while the construction is parked.
        const contract =
            seam === "mirror"
                ? sm.diamondStateMachine.localDiamondContract
                : sm.stateChannelManagerContract;
        const original = contract.getBlockCallDataCommitment;
        const store = sm.storage.timeout.storeTimeout.bind(sm.storage.timeout);
        const hold = this.createRpcHold("timeoutBuild");
        this.timeoutBuildHold = hold;
        this.timeoutStoreCalls = 0;
        const entered = deferred();
        const stored = deferred();
        this.timeoutBuildSignals = {
            entered: entered.promise,
            stored: stored.promise
        };
        Reflect.set(
            contract,
            "getBlockCallDataCommitment",
            async (...args: Parameters<typeof original>) => {
                const result = await original(...args);
                if (hold.entered > 0) return result;
                hold.entered += 1;
                entered.resolve();
                await hold.gate;
                return result;
            }
        );
        sm.storage.timeout.storeTimeout = (...args) => {
            this.timeoutStoreCalls += 1;
            const storedTimeout = store(...args);
            stored.resolve();
            return storedTimeout;
        };
        this.restoreTimeoutBuild = () => {
            hold.release();
            Reflect.set(contract, "getBlockCallDataCommitment", original);
            sm.storage.timeout.storeTimeout = store;
        };
    }

    public getTimeoutBuildObservation(): { entered: number; stored: number } {
        return {
            entered: this.timeoutBuildHold?.entered ?? 0,
            stored: this.timeoutStoreCalls
        };
    }

    /** Resolves once the held timeout build has entered its hold. */
    public async awaitTimeoutBuildEntered(): Promise<void> {
        if (!this.timeoutBuildSignals)
            throw new Error("holdTimeoutBuild was not installed");
        await this.timeoutBuildSignals.entered;
    }

    /** Resolves once the held timeout build has stored its claim. */
    public async awaitTimeoutStored(): Promise<void> {
        if (!this.timeoutBuildSignals)
            throw new Error("holdTimeoutBuild was not installed");
        await this.timeoutBuildSignals.stored;
    }

    public releaseTimeoutBuild(): void {
        this.timeoutBuildHold?.release();
    }

    public restoreTimeoutBuildRecording(): void {
        this.restoreTimeoutBuild?.();
        this.restoreTimeoutBuild = undefined;
    }

    // the next `times` chain reads of `method` reject (an RPC outage); later
    // reads, and every read after restore, reach the chain
    public stubFailChainReads(
        method:
            | "getBlockCallDataCommitment"
            | "getDisputeWindowCreationTimestamp"
            | "getReducedResult",
        times: number
    ): void {
        const contract =
            this.p2pManager.stateManager.stateChannelManagerContract;
        const original = contract[method];
        let remaining = times;
        const observation = { failed: 0, passed: 0 };
        this.chainReadObservation = observation;
        Reflect.set(contract, method, async (...args: unknown[]) => {
            if (remaining > 0) {
                remaining -= 1;
                observation.failed += 1;
                throw new Error(`stubbed chain read failure: ${method}`);
            }
            observation.passed += 1;
            return Reflect.apply(original, contract, args);
        });
        this.restoreChainReads = () => Reflect.set(contract, method, original);
    }

    public getChainReadObservation(): { failed: number; passed: number } {
        return { ...this.chainReadObservation };
    }

    public restoreChainReadFailures(): void {
        this.restoreChainReads?.();
        this.restoreChainReads = undefined;
    }

    // the next `times` disputed-fork checks reject (a local-diamond read
    // failure during ingest); later checks, and every check after restore,
    // run the real check
    public stubFailDisputedForkChecks(times: number): void {
        const validation = this.sm.validationService;
        const original = validation.isDisputedFork.bind(validation);
        let remaining = times;
        const observation = { failed: 0, passed: 0 };
        this.disputedForkCheckObservation = observation;
        validation.isDisputedFork = async (...args) => {
            if (remaining > 0) {
                remaining -= 1;
                observation.failed += 1;
                throw new Error("stubbed disputed-fork check failure");
            }
            observation.passed += 1;
            return original(...args);
        };
        this.restoreDisputedForkChecks = () => {
            validation.isDisputedFork = original;
        };
    }

    public getDisputedForkCheckObservation(): {
        failed: number;
        passed: number;
    } {
        return { ...this.disputedForkCheckObservation };
    }

    public restoreDisputedForkCheckFailures(): void {
        this.restoreDisputedForkChecks?.();
        this.restoreDisputedForkChecks = undefined;
    }

    // the next `times` kill-period reads through the reduction manager
    // reject (a chain-provider outage at the fork-recovery read); later
    // reads, and every read after restore, reach the chain
    public stubFailKillPeriodReads(times: number): void {
        const manager = this.sm.reductionManager;
        const original = manager.isKillPeriodExpiredCached.bind(manager);
        let remaining = times;
        const observation = { failed: 0, passed: 0 };
        this.killPeriodReadObservation = observation;
        manager.isKillPeriodExpiredCached = async (...args) => {
            if (remaining > 0) {
                remaining -= 1;
                observation.failed += 1;
                throw new Error("stubbed kill-period read failure");
            }
            observation.passed += 1;
            return original(...args);
        };
        this.restoreKillPeriodReads = () => {
            manager.isKillPeriodExpiredCached = original;
        };
    }

    public getKillPeriodReadObservation(): { failed: number; passed: number } {
        return { ...this.killPeriodReadObservation };
    }

    public restoreKillPeriodReadFailures(): void {
        this.restoreKillPeriodReads?.();
        this.restoreKillPeriodReads = undefined;
    }

    // record-only probe: forwards every ingest unchanged and records how
    // each frame was judged, keyed by its sender and block
    public recordIngestOutcomes(): void {
        const queue = this.sm.blockQueueManager;
        const original = queue.ingestBlockConfirmation.bind(queue);
        const records: {
            senderAddress: string;
            blockHash: string;
            outcome: string;
        }[] = [];
        this.ingestOutcomeRecords = records;
        queue.ingestBlockConfirmation = async (blockConfirmation, options) => {
            const block = Block.tryFromBlockConfirmation(blockConfirmation);
            const record: {
                senderAddress: string;
                blockHash: string;
                outcome: string;
            } = {
                senderAddress:
                    options.origin === BlockOrigin.NETWORK
                        ? String(options.senderAddress)
                        : "",
                blockHash: block?.hash ? String(block.hash) : "",
                outcome: "rejected"
            };
            try {
                const result = await original(blockConfirmation, options);
                record.outcome = String(result);
                records.push(record);
                return result;
            } catch (error) {
                records.push(record);
                throw error;
            }
        };
        this.restoreIngestOutcomeRecorder = () => {
            queue.ingestBlockConfirmation = original;
        };
    }

    public getIngestOutcomeRecords(): {
        senderAddress: string;
        blockHash: string;
        outcome: string;
    }[] {
        return [...this.ingestOutcomeRecords];
    }

    public restoreIngestOutcomeRecording(): void {
        this.restoreIngestOutcomeRecorder?.();
        this.restoreIngestOutcomeRecorder = undefined;
    }

    // payload application during a sync throws on this node's side (an
    // internal failure of `applySyncResponse`, not a peer verdict)
    public stubThrowSyncApplication(): void {
        const spectate = this.p2pManager.localRpc.spectateService;
        const original = spectate.applySyncResponse.bind(spectate);
        const observation = { thrown: 0 };
        this.syncApplicationObservation = observation;
        spectate.applySyncResponse = async () => {
            observation.thrown += 1;
            throw new Error("stubbed sync application failure");
        };
        this.restoreSyncApplication = () => {
            spectate.applySyncResponse = original;
        };
    }

    public getSyncApplicationObservation(): { thrown: number } {
        return { ...this.syncApplicationObservation };
    }

    public restoreSyncApplicationStub(): void {
        this.restoreSyncApplication?.();
        this.restoreSyncApplication = undefined;
    }

    public holdInitHandshakes(): void {
        const service = this.p2pManager.localRpc.initHandshakeService;
        const original = service.initHandshake.bind(service);
        this.heldHandshakeTransports = [];
        service.initHandshake = (transport) => {
            this.heldHandshakeTransports.push(transport);
        };
        this.releaseHandshakes = () => {
            service.initHandshake = original;
            for (const transport of this.heldHandshakeTransports)
                original(transport);
            this.heldHandshakeTransports = [];
        };
    }

    public getHeldHandshakeCount(): number {
        return this.heldHandshakeTransports.length;
    }

    public releaseInitHandshakes(): void {
        this.releaseHandshakes?.();
        this.releaseHandshakes = undefined;
    }

    /**
     * Holds init handshakes as `holdInitHandshakes` does. A held transport's
     * handshake-completion wait also starts its timeout only at release, so
     * the hold alone decides how long a held dial stays pending. Runtime
     * shutdown settles a wait that is still held as not completed.
     */
    public holdInitHandshakesAndCompletionWaits(): void {
        this.holdInitHandshakes();
        const service = this.p2pManager.localRpc.initHandshakeService;
        const wait = service.waitForHandshakeCompleted;
        const dispose = service.dispose;
        const gate = this.createGate();
        this.handshakeCompletionHold = { gate, wait, dispose };
        service.waitForHandshakeCompleted = async (transport, timeoutMs) => {
            if (this.heldHandshakeTransports.includes(transport)) {
                gate.entered += 1;
                await gate.gate;
            }
            return Reflect.apply(wait, service, [transport, timeoutMs]);
        };
        service.dispose = () => {
            gate.release();
            Reflect.apply(dispose, service, []);
        };
    }

    /**
     * Releases `holdInitHandshakesAndCompletionWaits`: the held handshakes
     * start, then their completion waits start their timeouts.
     */
    public releaseInitHandshakesAndCompletionWaits(): void {
        const hold = this.handshakeCompletionHold;
        this.handshakeCompletionHold = undefined;
        if (hold) {
            const service = this.p2pManager.localRpc.initHandshakeService;
            service.waitForHandshakeCompleted = hold.wait;
            service.dispose = hold.dispose;
        }
        this.releaseInitHandshakes();
        hold?.gate.release();
    }

    /**
     * Records every confirmation operation this peer admits from now on: an
     * ingest call until it returns, and a stored-block merge from its
     * scheduling until its run finishes. Record only; every call still runs.
     */
    public recordConfirmationOperations(): void {
        if (this.confirmationOperations) return;
        this.confirmationOperations = new Map();
        const queue = this.sm.blockQueueManager;
        const ingest = queue.ingestBlockConfirmation;
        queue.ingestBlockConfirmation = (blockConfirmation, options) => {
            const operation: Promise<boolean> = Reflect.apply(ingest, queue, [
                blockConfirmation,
                options
            ]);
            this.trackConfirmationOperation(operation);
            return operation;
        };
        const schedule = queue.scheduleStoredBlockConfirmationMerge;
        queue.scheduleStoredBlockConfirmationMerge = (entry, strategy) => {
            const gate = this.createGate();
            this.scheduledMergeGates.set(entry, [
                ...(this.scheduledMergeGates.get(entry) ?? []),
                gate
            ]);
            this.trackConfirmationOperation(gate.gate, entry.block.hash);
            Reflect.apply(schedule, queue, [entry, strategy]);
        };
        const merge = Reflect.get(
            queue,
            "handleStoredBlockConfirmationMerge"
        ) as (
            entry: QueuedBlockEntry,
            strategy: AValidationStrategy
        ) => Promise<void>;
        Reflect.set(
            queue,
            "handleStoredBlockConfirmationMerge",
            async (entry: QueuedBlockEntry, strategy: AValidationStrategy) => {
                const operation: Promise<void> = Reflect.apply(merge, queue, [
                    entry,
                    strategy
                ]);
                this.trackConfirmationOperation(operation, entry.block.hash);
                try {
                    await operation;
                } finally {
                    // the scheduled merge this run belongs to has finished
                    this.scheduledMergeGates.get(entry)?.shift()?.release();
                }
            }
        );
    }

    /**
     * Resolves once no recorded ingest call and no recorded merge of a block
     * in `blockHashes` is pending. A settling operation can admit another,
     * so it waits again until none is left.
     */
    public async settleConfirmationOperations(
        blockHashes: Hash[]
    ): Promise<void> {
        const operations = this.confirmationOperations;
        if (!operations)
            throw new Error("Confirmation operations are not recorded");
        const hashes = new Set(blockHashes);
        for (;;) {
            const pending = [...operations]
                .filter(
                    ([, blockHash]) =>
                        blockHash === undefined || hashes.has(blockHash)
                )
                .map(([operation]) => operation);
            if (pending.length === 0) return;
            await Promise.allSettled(pending);
        }
    }

    /**
     * Fault injection: take a proven peer's profile out of the profile
     * owner, as if it was dropped after the handshake. Its transports stay
     * open and keep their proven address.
     */
    public unregisterPeerProfile(peerAddress: Address): boolean {
        const profile =
            this.p2pManager.profileManager.getProfileByEvmAddress(peerAddress);
        if (!profile) return false;
        this.unregisterProfile(profile);
        return true;
    }

    /**
     * Fault injection: take the profile of every transport the handshake
     * hold parked out of the profile owner. Those transports then have
     * neither a profile nor a proven address.
     */
    public unregisterHeldHandshakeProfiles(): number {
        let unregistered = 0;
        for (const transport of this.heldHandshakeTransports) {
            const profile =
                this.p2pManager.profileManager.getProfileByTransport(transport);
            if (!profile) continue;
            this.unregisterProfile(profile);
            unregistered += 1;
        }
        return unregistered;
    }

    /** Register every profile the unregister stubs removed again. */
    public restoreUnregisteredProfiles(): number {
        const restored = this.unregisteredProfiles.splice(0);
        for (const { profile, peerInfo } of restored) {
            if (peerInfo) profile.setHolepunchPeerInfo(peerInfo);
            this.p2pManager.profileManager.registerProfile(profile);
        }
        return restored.length;
    }

    /**
     * Record-only: keep every inbound request frame for `service` that
     * reaches the network router, with the connection it arrived on. With
     * `senderAddress` instead, keep every frame of any kind from that peer.
     */
    public captureInboundRequestFrames(
        filter: { service: string } | { senderAddress: string }
    ): void {
        this.restoreInboundRequestFrames();
        const router = this.p2pManager.rpcRouter;
        const onRpc = router.onRpc;
        const frames: typeof this.capturedRequestFrames = [];
        this.capturedRequestFrames = frames;
        const isCaptured = (
            serializedRpc: string,
            transport: NetworkTransport
        ): boolean => {
            if ("senderAddress" in filter)
                return (
                    transport.peerAddress !== undefined &&
                    getChecksumAddress(transport.peerAddress) ===
                        getChecksumAddress(filter.senderAddress)
                );
            const frame = deserializeRpcFrame(serializedRpc);
            return (
                frame?.kind === "request" &&
                frame.rpc.service === filter.service &&
                !transport.isTrusted
            );
        };
        router.onRpc = function (serializedRpc, transport) {
            if (isCaptured(serializedRpc, transport))
                frames.push({ serializedRpc, transport });
            return onRpc.call(this, serializedRpc, transport);
        };
        this.restoreRequestFrameCapture = () => {
            router.onRpc = onRpc;
        };
    }

    /**
     * Fault injection: deliver a captured request frame again on the actual
     * connection it arrived on, through the network router entry point.
     */
    public async injectCapturedRequestFrame(
        index: number
    ): Promise<{ transportClosed: boolean }> {
        const frame = this.capturedRequestFrames[index];
        if (!frame) throw new Error(`no captured request frame ${index}`);
        const transportClosed = frame.transport.isClosed;
        await this.p2pManager.rpcRouter.onRpc(
            frame.serializedRpc,
            frame.transport
        );
        return { transportClosed };
    }

    public restoreInboundRequestFrames(): void {
        this.restoreRequestFrameCapture?.();
        this.restoreRequestFrameCapture = undefined;
        this.capturedRequestFrames = [];
    }

    private unregisterProfile(profile: PeerProfile): void {
        const profileManager = this.p2pManager.profileManager;
        const peerInfo = profile.getHolepunchPeerInfo();
        // Unmap every live transport, not only the preferred one.
        for (const transport of profile.getLiveTransports())
            profileManager.unregisterProfile(profile, transport);
        profileManager.unregisterProfile(profile);
        this.unregisteredProfiles.push({ profile, peerInfo });
    }

    public countInitHandshakeCalls(): void {
        const service = this.p2pManager.localRpc.initHandshakeService;
        if (!this.stubOriginals.has("countInitHandshake")) {
            this.stubOriginals.set(
                "countInitHandshake",
                service.initHandshake.bind(service)
            );
        }
        const original = this.stubOriginals.get(
            "countInitHandshake"
        ) as typeof service.initHandshake;
        this.initHandshakeCallCount = 0;
        service.initHandshake = (transport) => {
            this.initHandshakeCallCount += 1;
            return original(transport);
        };
    }

    public getInitHandshakeCallCount(): number {
        return this.initHandshakeCallCount;
    }

    /**
     * Fails this peer's `kind` submissions with a mined, failed receipt; with
     * `once` only the first, and later ones run for real. The replay of a
     * failed one reverts with no data, or with `isReplayPassing` runs the same
     * call on the real chain (nothing is sent). Every submission is counted
     * in `getHeldMembershipReceiptCount`; none is held.
     */
    public failMembershipReceipt(
        kind: HeldMembershipReceiptKind,
        once = false,
        isReplayPassing = false
    ): void {
        const { contract, original } = this.captureMembershipMethod(kind);
        const submissions = this.countMembershipSubmissions(kind);
        Reflect.set(contract, kind, async (...parameters: unknown[]) => {
            submissions.entered += 1;
            if (once && submissions.entered > 1)
                return Reflect.apply(original, contract, parameters);
            if (isReplayPassing)
                return {
                    to: await contract.getAddress(),
                    from: await this.sm.signer.getAddress(),
                    data: (contract.interface as Interface).encodeFunctionData(
                        kind,
                        parameters
                    ),
                    value: 0n,
                    provider: this.chainProvider,
                    wait: async () => {
                        throw this.injectedReceiptFailure(kind);
                    }
                };
            return {
                // the replay of a reverting call reverts too
                provider: {
                    call: async () => {
                        throw this.injectedReceiptFailure(kind);
                    }
                },
                wait: async () => {
                    throw this.injectedReceiptFailure(kind);
                }
            };
        });
    }

    /** A mined membership submission that reverted, with no revert data. */
    private injectedReceiptFailure(kind: HeldMembershipReceiptKind): Error {
        return Object.assign(new Error(`injected ${kind} receipt failure`), {
            code: "CALL_EXCEPTION",
            receipt: { status: 0 }
        });
    }

    public landMembershipSubmissionThenFail(
        kind: HeldMembershipReceiptKind
    ): void {
        const { contract, original } = this.captureMembershipMethod(kind);
        this.heldMembershipReceiptKind = kind;
        Reflect.set(contract, kind, async (...parameters: unknown[]) => {
            const tx = await Reflect.apply(original, contract, parameters);
            await tx.wait();
            throw new Error(`injected uncertain ${kind} outcome after landing`);
        });
    }

    /** Fails this peer's `kind` submissions with no receipt and no revert; each is counted in `getHeldMembershipReceiptCount`. */
    public failMembershipSubmissionUncertain(
        kind: HeldMembershipReceiptKind
    ): void {
        this.captureMembershipMethod(kind);
        const contract = this.sm.stateChannelManagerContract;
        const submissions = this.countMembershipSubmissions(kind);
        Reflect.set(contract, kind, async () => {
            submissions.entered += 1;
            throw new Error(`injected uncertain ${kind} submission failure`);
        });
    }

    public releaseMembershipReceipt(): number {
        const entered = this.heldMembershipReceipt?.entered ?? 0;
        this.heldMembershipReceipt?.release();
        const kind = this.heldMembershipReceiptKind;
        if (kind) {
            const key = this.membershipStubKey(kind);
            const original = this.stubOriginals.get(key);
            if (original) {
                Reflect.set(
                    this.sm.stateChannelManagerContract,
                    kind,
                    original
                );
                this.stubOriginals.delete(key);
            }
        }
        this.heldMembershipReceipt = undefined;
        this.heldMembershipReceiptKind = undefined;
        return entered;
    }

    public getHeldMembershipReceiptCount(): number {
        return this.heldMembershipReceipt?.entered ?? 0;
    }

    public holdSetChannelId(): void {
        this.releaseSetChannelId();
        const original = this.sm.setChannelId.bind(this.sm);
        this.stubOriginals.set("setChannelId", original);
        const hold = this.createRpcHold("exchangeTerms");
        this.heldSetChannelId = hold;
        this.sm.setChannelId = async (channelId) => {
            hold.entered += 1;
            await hold.gate;
            return original(channelId);
        };
    }

    public releaseSetChannelId(): number {
        const entered = this.heldSetChannelId?.entered ?? 0;
        this.heldSetChannelId?.release();
        const original = this.stubOriginals.get("setChannelId");
        if (original) {
            this.sm.setChannelId = original as typeof this.sm.setChannelId;
            this.stubOriginals.delete("setChannelId");
        }
        this.heldSetChannelId = undefined;
        return entered;
    }

    public getHeldSetChannelIdCount(): number {
        return this.heldSetChannelId?.entered ?? 0;
    }

    /**
     * Holds the channel event listener's next subscription removal, the step a
     * select or clear awaits first; later removals pass through. The removal
     * starts at once and only its completion is held, as a slow unsubscribe.
     */
    public holdEventListenerRemoval(): void {
        this.releaseEventListenerRemoval();
        const listener = this.eventListenerInternals();
        const original = listener.removeListener;
        this.stubOriginals.set("eventListenerRemoval", original);
        const hold = this.createRpcHold("eventListenerRemoval");
        this.heldEventListenerRemoval = hold;
        listener.removeListener = async () => {
            const removal = original.call(listener);
            if (hold.entered === 0) {
                hold.entered += 1;
                await hold.gate;
            }
            return removal;
        };
    }

    public releaseEventListenerRemoval(): number {
        const entered = this.heldEventListenerRemoval?.entered ?? 0;
        this.heldEventListenerRemoval?.release();
        if (this.stubOriginals.has("eventListenerRemoval")) {
            Reflect.deleteProperty(
                this.eventListenerInternals(),
                "removeListener"
            );
            this.stubOriginals.delete("eventListenerRemoval");
        }
        this.heldEventListenerRemoval = undefined;
        return entered;
    }

    public getHeldEventListenerRemovalCount(): number {
        return this.heldEventListenerRemoval?.entered ?? 0;
    }

    public overrideLobbyRoleDuration(durationMs: number): void {
        if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
            throw new Error("Role duration must be a positive integer");
        }
        const service = this.p2pManager.localRpc.lobbyMatchingService;
        if (!this.stubOriginals.has("lobbyRoleDuration")) {
            this.stubOriginals.set("lobbyRoleDuration", {
                min: Reflect.get(service, "roleDurationMinMs"),
                max: Reflect.get(service, "roleDurationMaxMs")
            });
        }
        Reflect.set(service, "roleDurationMinMs", durationMs);
        Reflect.set(service, "roleDurationMaxMs", durationMs);
    }

    public restoreLobbyRoleDuration(): boolean {
        const original = this.stubOriginals.get("lobbyRoleDuration") as
            | { min: number; max: number }
            | undefined;
        if (!original) return false;
        const service = this.p2pManager.localRpc.lobbyMatchingService;
        Reflect.set(service, "roleDurationMinMs", original.min);
        Reflect.set(service, "roleDurationMaxMs", original.max);
        this.stubOriginals.delete("lobbyRoleDuration");
        return true;
    }

    /**
     * Start one real timeout-manager task that stays running until the
     * timeout manager's own dispose ran, so dispose provably meets this
     * task in flight.
     */
    public holdScheduledTaskUntilDispose(): void {
        const timeoutManager = this.sm.timeoutManager;
        const gate = this.createGate();
        this.disposeWaitTaskGate = gate;
        const dispose = timeoutManager.dispose.bind(timeoutManager);
        timeoutManager.dispose = () => {
            dispose();
            gate.release();
        };
        timeoutManager.scheduleTask(
            async () => {
                gate.entered += 1;
                await gate.gate;
            },
            0,
            "harness dispose-wait task"
        );
    }

    /** Entries of the dispose-wait task. */
    public getDisposeWaitTask(): { entered: number } {
        return { entered: this.disposeWaitTaskGate?.entered ?? 0 };
    }

    /**
     * Count this runtime's streamed chain logs and arm one timer task due
     * after `timerDelayMs`; the counts are in `runtimeCallbacks`.
     */
    public observeRuntimeCallbacks(timerDelayMs: number): void {
        const calls = { timer: 0, chainLogs: 0 };
        this.runtimeCallbacks = calls;
        const sync = this.sm.eventSyncService;
        const schedule = sync.scheduleStreamedLog.bind(sync);
        sync.scheduleStreamedLog = (...args) => {
            calls.chainLogs += 1;
            return schedule(...args);
        };
        this.sm.timeoutManager.scheduleTask(
            () => {
                calls.timer += 1;
            },
            timerDelayMs,
            "runtime callback probe"
        );
    }

    /** Collect one detached promise that rejects once `heldDetachedWorkReject` runs. */
    public collectHeldDetachedWork(): void {
        DetachedPromises.collect(
            new Promise<void>((_, reject) => {
                this.heldDetachedWorkReject = reject;
            })
        );
    }

    /** A realm-wide double-signature report: a fresh key signs one hash twice. */
    public recoverDoubleSignature(): void {
        const wallet = Wallet.createRandom();
        const blockHash = id("disposed runtime double signature");
        for (const variant of [0, 1])
            recoverSigner(
                getBytes(blockHash),
                signBlockVariant(wallet, blockHash, variant)
            );
    }

    /** One releasable pause shared by the reduction-control stubs. */
    public createGate(): StubGate {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        return { entered: 0, gate, release };
    }

    /**
     * Release every paused reduction-control call and restore the wrapped
     * host methods. Runs on control-root disposal so an abort during a staged
     * hold never leaves a paused drain behind.
     */
    public installBlockWorkHold(point: BlockWorkHoldPoint): void {
        this.releaseBlockWorkHold();
        this.blockWorkEntered = 0;
        const gate = new Promise<void>((resolve) => {
            this.blockWorkRelease = resolve;
        });
        const enter = async () => {
            this.blockWorkRestore?.();
            this.blockWorkRestore = undefined;
            this.blockWorkEntered += 1;
            await gate;
        };
        if (point === "queueDequeue") {
            const owner = this.sm.blockQueueManager;
            const original = owner.tryExecuteFromQueue;
            this.blockWorkRestore = () => {
                owner.tryExecuteFromQueue = original;
            };
            owner.tryExecuteFromQueue = async (...args) => {
                this.blockWorkEntered += 1;
                await gate;
                return original.apply(owner, args);
            };
        } else if (point === "queue") {
            // parks the queue's drain and its timeouts: a queued block stays
            // queued and nothing executes from the queue until release
            const owner = this.sm.blockQueueManager;
            const drain = owner.tryExecuteFromQueue;
            const timeout = owner["queueTimeout"];
            this.blockWorkRestore = () => {
                owner.tryExecuteFromQueue = drain;
                owner["queueTimeout"] = timeout;
            };
            owner.tryExecuteFromQueue = async (...args) => {
                this.blockWorkEntered += 1;
                await gate;
                return drain.apply(owner, args);
            };
            owner["queueTimeout"] = async (...args) => {
                this.blockWorkEntered += 1;
                await gate;
                return timeout.apply(owner, args);
            };
        } else if (point === "stateApplicationInspection") {
            const owner = this.sm.diamondStateMachine;
            const original = owner.getNextToWrite;
            this.blockWorkRestore = () => {
                owner.getNextToWrite = original;
            };
            owner.getNextToWrite = async () => {
                const result = await original.call(owner);
                await enter();
                return result;
            };
        } else if (point === "storedMerge") {
            const owner = this.sm.storedBlockMergeService;
            const original = owner.tryMergeStoredBlockConfirmation;
            this.blockWorkRestore = () => {
                owner.tryMergeStoredBlockConfirmation = original;
            };
            owner.tryMergeStoredBlockConfirmation = async (...args) => {
                await enter();
                return original.apply(owner, args);
            };
        } else if (
            point === "confirmationValidation" ||
            point === "proofConfirmationValidation"
        ) {
            const owner = this.sm.validationService;
            const original = owner.normalizeConfirmationSignatures;
            this.blockWorkRestore = () => {
                owner.normalizeConfirmationSignatures = original;
            };
            owner.normalizeConfirmationSignatures = async (...args) => {
                if (
                    point === "confirmationValidation" ||
                    args[0].origin === BlockOrigin.PROOF
                )
                    await enter();
                return original.apply(owner, args);
            };
        } else if (point === "authoringStart") {
            // parks the writer's own block before it takes the state mutex:
            // it authors nothing, and its audits and other work run on
            const owner = this.sm.blockProductionService;
            const original = owner.playTransaction;
            this.blockWorkRestore = () => {
                owner.playTransaction = original;
            };
            owner.playTransaction = async (...args) => {
                await enter();
                return original.apply(owner, args);
            };
        } else if (point === "authoring") {
            const owner = this.sm.snapshotAssemblyService;
            const original = owner.assembleFromTransaction;
            this.blockWorkRestore = () => {
                owner.assembleFromTransaction = original;
            };
            owner.assembleFromTransaction = async (...args) => {
                await enter();
                return original.apply(owner, args);
            };
        } else if (point === "commit") {
            const owner = this.sm.blockCommitService;
            const original = owner.success;
            this.blockWorkRestore = () => {
                owner.success = original;
            };
            owner.success = async (...args) => {
                await enter();
                return original.apply(owner, args);
            };
        } else if (point === "confirmation") {
            // parks every queued confirmation until release, so a timeout
            // check meets the posted block still in flight
            const owner = this.sm.blockIngestService;
            const original = owner.onBlockConfirmation;
            this.blockWorkRestore = () => {
                owner.onBlockConfirmation = original;
            };
            owner.onBlockConfirmation = async (...args) => {
                this.blockWorkEntered += 1;
                await gate;
                return original.apply(owner, args);
            };
        } else {
            const owner = this.sm.signer;
            const original = owner.signMessage;
            this.blockWorkRestore = () => {
                owner.signMessage = original;
            };
            owner.signMessage = async (...args) => {
                await enter();
                return original.apply(owner, args);
            };
        }
    }

    public releaseBlockWorkHold(): void {
        this.blockWorkRestore?.();
        this.blockWorkRestore = undefined;
        this.blockWorkRelease?.();
        this.blockWorkRelease = undefined;
    }

    public recordForkLeave(forkId: ForkId): void {
        this.restoreForkLeave();
        const observation = { scheduled: 0, cancelled: 0 };
        this.forkLeaveObservation = observation;
        const timers = this.sm.timeoutManager;
        const schedule = timers.scheduleTask;
        const cancel = timers.cancelTask;
        const handles = new Set<ReturnType<typeof setTimeout>>();
        timers.scheduleTask = (...args) => {
            const handle = schedule.apply(timers, args);
            if (args[2] === `reduction-${forkId}`) {
                observation.scheduled += 1;
                handles.add(handle);
            }
            return handle;
        };
        timers.cancelTask = (handle) => {
            if (handles.delete(handle)) observation.cancelled += 1;
            cancel.call(timers, handle);
        };
        this.restoreForkLeaveObservation = () => {
            timers.scheduleTask = schedule;
            timers.cancelTask = cancel;
        };
    }

    public restoreForkLeave(): void {
        this.restoreForkLeaveObservation?.();
        this.restoreForkLeaveObservation = undefined;
    }

    public releaseReductionHolds(): void {
        this.restoreDoubleSignatureLogs();
        this.restoreBlacklistWriteFailure();
        this.restoreDisputeParticipationObservation();
        this.restoreAdmissionObservation();
        this.restoreForkLeave();
        this.releaseBlockWorkHold();
        this.restoreReductionApplication();
        this.restoreReductionAttempt();
        this.releaseStateMutex();
        this.releaseNonceMutex();
    }

    public restoreReductionApplication(): void {
        const sm = this.sm;
        const application = this.stubOriginals.get("reductionApplication");
        if (application) {
            sm.stateApplicationService.unsafeApplyReductionGenesis =
                application as typeof sm.stateApplicationService.unsafeApplyReductionGenesis;
            this.stubOriginals.delete("reductionApplication");
        }
        const setState = this.stubOriginals.get("reductionApplicationSetState");
        if (setState) {
            sm.diamondStateMachine.setState =
                setState as typeof sm.diamondStateMachine.setState;
            this.stubOriginals.delete("reductionApplicationSetState");
        }
        const getParticipants = this.stubOriginals.get(
            "reductionApplicationGetParticipants"
        );
        if (getParticipants) {
            sm.diamondStateMachine.getParticipants =
                getParticipants as typeof sm.diamondStateMachine.getParticipants;
            this.stubOriginals.delete("reductionApplicationGetParticipants");
        }
        const getNextToWrite = this.stubOriginals.get(
            "reductionApplicationGetNextToWrite"
        );
        if (getNextToWrite) {
            sm.diamondStateMachine.getNextToWrite =
                getNextToWrite as typeof sm.diamondStateMachine.getNextToWrite;
            this.stubOriginals.delete("reductionApplicationGetNextToWrite");
        }
        this.reductionApplicationControl = undefined;
        this.reductionApplicationGate?.release();
        this.reductionApplicationGate = undefined;
    }

    public restoreReductionAttempt(): void {
        const manager = this.sm.reductionManager;
        const executor = manager["reductionExecutor"];
        const computation = manager["reductionComputationService"];
        const contract = this.sm.stateChannelManagerContract;
        const admission = this.stubOriginals.get("reductionAdmission");
        if (admission) {
            Reflect.set(contract, "isForkDisputed", admission);
            this.stubOriginals.delete("reductionAdmission");
        }
        const attempt = this.stubOriginals.get("reductionAttempt");
        if (attempt) {
            executor.tryReduce = attempt as typeof executor.tryReduce;
            this.stubOriginals.delete("reductionAttempt");
        }
        const observed = this.stubOriginals.get("reductionObservedAttempt");
        if (observed) {
            executor.tryReduce = observed as typeof executor.tryReduce;
            this.stubOriginals.delete("reductionObservedAttempt");
        }
        const disputes = this.stubOriginals.get("reductionDisputes");
        if (disputes) {
            executor.getSyncedForkDisputes =
                disputes as typeof executor.getSyncedForkDisputes;
            this.stubOriginals.delete("reductionDisputes");
        }
        const compute = this.stubOriginals.get("reductionCompute");
        if (compute) {
            computation.compute = compute as typeof computation.compute;
            this.stubOriginals.delete("reductionCompute");
        }
        const multicall = this.stubOriginals.get("reductionSubmitMulticall");
        if (multicall) {
            Reflect.set(contract, "multicall", multicall);
            this.stubOriginals.delete("reductionSubmitMulticall");
        }
        this.reductionAttemptGate?.release();
        this.reductionAttemptGate = undefined;
    }

    public releaseStateMutex(): void {
        this.stateMutexGate?.release();
        this.stateMutexGate = undefined;
    }

    /** Hold the signer's nonce mutex: every chain send queues behind it. */
    public holdNonceMutex(): void {
        this.releaseNonceMutex();
        const mutex = this.nonceMutex();
        void mutex.lock({ taskName: "stub.holdNonceMutex" });
        this.unlockNonceMutex = () => mutex.unlock();
    }

    public releaseNonceMutex(): void {
        this.unlockNonceMutex?.();
        this.unlockNonceMutex = undefined;
    }

    /** Chain sends parked on the nonce mutex behind its holder. */
    public getNonceMutexWaiterCount(): number {
        const queue = Reflect.get(this.nonceMutex(), "queue");
        if (!Array.isArray(queue))
            throw new Error("Expected a mutex waiter queue");
        return queue.length;
    }

    // the signer's private nonce mutex
    private nonceMutex(): Mutex {
        const mutex = Reflect.get(this.sm.signer, "mutex");
        if (!(mutex instanceof Mutex))
            throw new Error("Expected the signer's nonce mutex");
        return mutex;
    }

    // the listener's private removal step
    private eventListenerInternals(): {
        removeListener: () => Promise<void>;
    } {
        return this.sm.stateChannelEventListener as unknown as {
            removeListener: () => Promise<void>;
        };
    }

    private createRpcHold(kind: HeldRpcReply["kind"]): HeldRpcReply {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        return { kind, entered: 0, gate, release };
    }

    private restoreLobbyReply(): void {
        const original = this.stubOriginals.get("lobbyCreateRpcMethods");
        if (original) {
            this.p2pManager.localRpc.lobbyMatchingService.createRPCMethods =
                original as (
                    transport: NetworkTransport
                ) => LobbyMatchingRpcMethods;
            this.stubOriginals.delete("lobbyCreateRpcMethods");
        }
        this.heldLobbyReply = undefined;
    }

    private restoreNegotiationReply(): void {
        const original = this.stubOriginals.get("negotiationCreateRpcMethods");
        if (original) {
            this.p2pManager.localRpc.openChannelNegotiationService.createRPCMethods =
                original as (
                    transport: NetworkTransport
                ) => OpenChannelNegotiationRpcMethods;
            this.stubOriginals.delete("negotiationCreateRpcMethods");
        }
        this.heldNegotiationReply = undefined;
    }

    public notifyCalldataPostedEventHeld(): void {
        this.heldCalldataPostedWaiters
            .splice(0)
            .forEach((resolve) => resolve());
    }

    public waitForHeldCalldataPostedEvent(): Promise<boolean> {
        if (this.heldCalldataPostedEventKeys.size > 0) {
            return Promise.resolve(true);
        }
        return new Promise((resolve) =>
            this.heldCalldataPostedWaiters.push(() => resolve(true))
        );
    }

    /** Hold subscribed calldata logs before the scheduler records their key. */
    public holdCalldataPostedEvents(): void {
        const eventSyncService = this.sm.eventSyncService;
        if (!this.stubOriginals.has("calldataPostedEvents")) {
            this.stubOriginals.set(
                "calldataPostedEvents",
                eventSyncService.scheduleLog.bind(eventSyncService)
            );
        }
        const original = this.stubOriginals.get(
            "calldataPostedEvents"
        ) as typeof eventSyncService.scheduleLog;
        eventSyncService.scheduleLog = async (...args) => {
            const parsed =
                this.sm.stateChannelManagerContract.interface.parseLog({
                    topics: args[0].topics,
                    data: args[0].data
                });
            if (parsed?.name === "BlockCalldataPosted") {
                const eventKey = `${args[0].transactionHash}:${args[0].index}`;
                if (!this.heldCalldataPostedEventKeys.has(eventKey)) {
                    // Lose the subscribed delivery once. A later explicit
                    // query of the same log must reach the real scheduler so
                    // this stub accurately models missed subscription data.
                    this.heldCalldataPostedEventKeys.add(eventKey);
                    this.notifyCalldataPostedEventHeld();
                    return;
                }
            }
            return original(...args);
        };
    }

    /**
     * Hold every contract log before the scheduler sees it, as a paused
     * runtime that handles no chain event: each log is kept once, in arrival
     * order, for `releaseContractLogs`. Unlike the calldata hold, recovery
     * reads are held too: a paused runtime reads nothing.
     */
    public holdContractLogs(): void {
        const eventSyncService = this.sm.eventSyncService;
        if (!this.stubOriginals.has("contractLogs")) {
            this.stubOriginals.set(
                "contractLogs",
                eventSyncService.scheduleLog.bind(eventSyncService)
            );
        }
        eventSyncService.scheduleLog = async (...args) => {
            const key = `${args[0].transactionHash}:${args[0].index}`;
            if (!this.heldContractLogs.has(key))
                this.heldContractLogs.set(key, args);
        };
    }

    /**
     * Start the held logs in arrival order, running concurrently as a resumed
     * runtime handles the events it missed. With `events`, only their logs
     * start and every other log, later ones included, stays held; without
     * (none, or an empty list: the control RPC sends a missing argument as
     * one), all start and the hold ends. A released dispatch must not wait on
     * a log that is still held. Resolves with the error message of each
     * dispatch that failed.
     */
    public async releaseContractLogs(events?: string[]): Promise<string[]> {
        const eventSyncService = this.sm.eventSyncService;
        const original = this.stubOriginals.get("contractLogs") as
            | typeof eventSyncService.scheduleLog
            | undefined;
        if (original === undefined) return [];
        const isReleasingAll = !events?.length;
        if (isReleasingAll) {
            eventSyncService.scheduleLog = original;
            this.stubOriginals.delete("contractLogs");
        }
        const contract = this.sm.stateChannelManagerContract;
        const released = [...this.heldContractLogs].filter(
            ([, [log]]) =>
                isReleasingAll ||
                events.includes(contract.interface.parseLog(log)?.name ?? "")
        );
        for (const [key] of released) this.heldContractLogs.delete(key);
        const outcomes = await Promise.allSettled(
            released.map(([, args]) => original(...args))
        );
        return outcomes.flatMap((outcome) =>
            outcome.status === "rejected" ? [errorMessage(outcome.reason)] : []
        );
    }

    public restoreCalldataPostedEvents(): boolean {
        const eventSyncService = this.sm.eventSyncService;
        const original = this.stubOriginals.get("calldataPostedEvents");
        if (original === undefined) return false;
        eventSyncService.scheduleLog =
            original as typeof eventSyncService.scheduleLog;
        this.stubOriginals.delete("calldataPostedEvents");
        this.heldCalldataPostedEventKeys.clear();
        return true;
    }

    /**
     * A provider that lags the chain: the head and every `latest` read stay at
     * `atBlock` (default: the current block) until released. `holdLogs`:
     * streamed logs above that block are held too, as when every node lags;
     * otherwise another node keeps streaming them. Returns the pinned block.
     */
    public async lagChainView(
        holdLogs: boolean,
        atBlock?: number
    ): Promise<number> {
        const provider = this.jsonRpcChainProvider;
        const pinned = atBlock ?? (await provider.getBlockNumber());
        const pinnedTag = toQuantity(pinned);
        const send = provider.send.bind(provider);
        this.stubOriginals.set("chainViewSend", send);
        this.laggedHeadReads = 0;
        this.chainHeadWaitsEntered = 0;
        this.chainHeadWaitsSettled = 0;
        provider.send = async (method, params) => {
            if (method === "eth_blockNumber") {
                this.laggedHeadReads++;
                return pinnedTag;
            }
            return send(
                method,
                (params as unknown[]).map((param) =>
                    param === "latest" ? pinnedTag : param
                )
            );
        };
        const eventSyncService = this.sm.eventSyncService;
        // record-only: counts the waits and their returns, forwards each unchanged
        const waitForChainHead =
            eventSyncService.waitForChainHead.bind(eventSyncService);
        this.stubOriginals.set("chainViewWait", waitForChainHead);
        eventSyncService.waitForChainHead = (...args) => {
            this.chainHeadWaitsEntered++;
            return waitForChainHead(...args).finally(
                () => this.chainHeadWaitsSettled++
            );
        };
        if (holdLogs) {
            const scheduleStreamedLog =
                eventSyncService.scheduleStreamedLog.bind(eventSyncService);
            this.stubOriginals.set("chainViewStream", scheduleStreamedLog);
            eventSyncService.scheduleStreamedLog = (log, channelId) => {
                if (log.blockNumber <= pinned)
                    return scheduleStreamedLog(log, channelId);
                this.heldChainViewLogs.push([
                    log,
                    channelId ?? this.sm.channelId
                ]);
                return Promise.resolve();
            };
        }
        return pinned;
    }

    /**
     * End the lag: restore the provider and deliver the held logs. Nothing is
     * announced; a waiting sync sees the real head at the next mined block.
     */
    public releaseChainView(): boolean {
        const send = this.stubOriginals.get("chainViewSend") as
            | JsonRpcApiProvider["send"]
            | undefined;
        const waitForChainHead = this.stubOriginals.get("chainViewWait") as
            | EventSyncService["waitForChainHead"]
            | undefined;
        if (!send || !waitForChainHead) return false;
        const eventSyncService = this.sm.eventSyncService;
        this.jsonRpcChainProvider.send = send;
        eventSyncService.waitForChainHead = waitForChainHead;
        this.stubOriginals.delete("chainViewSend");
        this.stubOriginals.delete("chainViewWait");
        const scheduleStreamedLog = this.stubOriginals.get(
            "chainViewStream"
        ) as EventSyncService["scheduleStreamedLog"] | undefined;
        if (scheduleStreamedLog) {
            eventSyncService.scheduleStreamedLog = scheduleStreamedLog;
            this.stubOriginals.delete("chainViewStream");
            for (const [log, channelId] of this.heldChainViewLogs.splice(0))
                void scheduleStreamedLog(log, channelId);
        }
        return true;
    }

    /**
     * Hold the state mutex as a replay does: install the fork's state at
     * `height` (the genesis state below height 0) on the shared state
     * machine, and while held write it again after any other task's
     * `setState`, as a replay's own write would land between that task's
     * install and read. The release restores the live state.
     */
    public holdStateMutexOnState(height: BlockHeight): void {
        const sm = this.sm;
        const machine = sm.diamondStateMachine;
        // this peer's own final point can be past the height
        const block = this.executedHistory.getBlock(sm.forkId, height);
        const heldState = block
            ? this.executedHistory.getPointOf(block)?.encodedState
            : this.executedHistory.getState(
                  sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                      sm.forkId
                  )!.stateMachineStateHash
              );
        if (!heldState)
            throw new Error(`No state machine state at height ${height}`);
        this.releaseStateMutex();
        const gate = this.createGate();
        this.stateMutexGate = gate;
        void sm.withMutex(
            async () => {
                const setState = machine.setState;
                const live = await machine.getState();
                await setState.call(machine, heldState);
                const hold: StateMutexStateHold = {
                    nextToWrite: String(await machine.getNextToWrite()),
                    overwrittenWrites: 0
                };
                this.stateMutexStateHold = hold;
                machine.setState = async (state) => {
                    const written = await setState.call(machine, state);
                    await setState.call(machine, heldState);
                    hold.overwrittenWrites += 1;
                    return written;
                };
                gate.entered += 1;
                try {
                    await gate.gate;
                } finally {
                    machine.setState = setState;
                    await setState.call(machine, live);
                }
            },
            { taskName: "stub.holdStateMutexOnState" }
        );
    }

    /**
     * Park `localDiamondContract.getOnChainSlashedParticipants` callers until
     * released - the dispute audit's first await after it captured auditing
     * data, so a test can mutate real state mid-audit deterministically. Both
     * live call sites invoke the method plainly, so a plain async replacement
     * is faithful.
     */
    public installOnChainSlashesQueryHold(): void {
        const localDiamond = this.sm.diamondStateMachine.localDiamondContract;
        if (!this.stubOriginals.has("onChainSlashesQuery")) {
            this.stubOriginals.set(
                "onChainSlashesQuery",
                localDiamond.getOnChainSlashedParticipants
            );
        }
        const original = this.stubOriginals.get(
            "onChainSlashesQuery"
        ) as typeof localDiamond.getOnChainSlashedParticipants;
        let releaseGate!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        const held: HeldOnChainSlashesQueryState = {
            entered: 0,
            released: false,
            gate,
            release: () => {
                held.released = true;
                releaseGate();
            }
        };
        this.heldOnChainSlashesQuery = held;
        localDiamond.getOnChainSlashedParticipants = (async (
            ...args: Parameters<typeof original>
        ) => {
            held.entered += 1;
            this.heldOnChainSlashesQueryWaiters
                .splice(0)
                .forEach((resolve) => resolve());
            await gate;
            return original(...args);
        }) as typeof localDiamond.getOnChainSlashedParticipants;
    }

    /**
     * Fault injection: the next execution of the block at `forkId:height`
     * (`SnapshotAssemblyService.assembleFromTransaction`, the state
     * transition step of every replay) throws a genuine internal error
     * instead of a verdict. One-shot: the real method is back once it fired.
     */
    public failBlockReplayAt(forkId: ForkId, height: BlockHeight): void {
        this.restoreBlockReplayFault();
        const assembly = this.sm.snapshotAssemblyService;
        const original = assembly.assembleFromTransaction;
        this.blockReplayFaultFired = false;
        this.restoreBlockReplay = () => {
            assembly.assembleFromTransaction = original;
        };
        assembly.assembleFromTransaction = (async (...args) => {
            const [coordinates] = args;
            if (
                coordinates.forkId === forkId &&
                coordinates.height === height
            ) {
                this.restoreBlockReplayFault();
                this.blockReplayFaultFired = true;
                throw new Error(BLOCK_REPLAY_FAULT_MESSAGE);
            }
            return Reflect.apply(original, assembly, args);
        }) as typeof assembly.assembleFromTransaction;
    }

    /**
     * Keep this peer's force-join route closed: every force-join dispute it
     * would start (block bound or deadline) is recorded by its trigger and
     * reported as started, so the deadline does not re-arm. Its other
     * dispute routes are untouched.
     */
    public suppressForceJoinDispute(): void {
        // private: ChannelJoinService's single entry to the force-join dispute
        const joinService = this.sm.channelJoinService;
        Reflect.set(
            joinService,
            "startForceJoinDispute",
            async (join: JoinRecord, trigger: string) => {
                this.suppressedForceJoinTriggers.push(trigger);
                this.sm.storage.forceJoin.updateJoin(join.id, {
                    isDisputeStarted: true
                });
                Reflect.apply(
                    Reflect.get(joinService, "cancelTimer"),
                    joinService,
                    []
                );
            }
        );
    }

    public getSuppressedForceJoinTriggers(): string[] {
        return [...this.suppressedForceJoinTriggers];
    }

    public didBlockReplayFaultFire(): boolean {
        return this.blockReplayFaultFired;
    }

    public restoreBlockReplayFault(): boolean {
        if (!this.restoreBlockReplay) return false;
        this.restoreBlockReplay();
        this.restoreBlockReplay = undefined;
        return true;
    }

    /**
     * `rewindStoredProof`, and the blocks above `options.throughHeight` are
     * forgotten, as if this peer never got them.
     */
    public async rebuildStoredProof(
        forkId: ForkId,
        options: {
            throughHeight?: BlockHeight;
            finalizeThrough?: BlockHeight;
        } = {}
    ): Promise<void> {
        await this.advanceStoredProof(forkId);
        if (options.throughHeight !== undefined)
            this.executedHistory.forgetAbove(forkId, options.throughHeight);
        await this.rewindStoredProof(forkId, options);
    }

    /**
     * `run` with this peer's stored proof of `forkId` as with its head at
     * `height`; `finalizeThrough` as in `rewindStoredProof`.
     */
    public async withHeadAt<T>(
        forkId: ForkId,
        height: BlockHeight,
        run: () => Promise<T>,
        finalizeThrough?: BlockHeight
    ): Promise<T> {
        const { storedProofs } = this.sm.storage;
        const stored = storedProofs.get(forkId);
        if (!stored || height >= Number(stored.latestSnapshot.blockHeight))
            return run();
        await this.rewindStoredProof(forkId, {
            throughHeight: height,
            finalizeThrough
        });
        try {
            return await run();
        } finally {
            storedProofs.set(forkId, stored);
            // the write of the lower head pruned the points above `height`
            const { stateSnapshots, stateMachineStates } = this.sm.storage;
            for (const struct of [
                stored.anchorSnapshot,
                ...stored.hops.map(({ snapshot }) => snapshot)
            ])
                stateSnapshots.storeStateSnapshot(StateSnapshot.from(struct));
            const finalized = StateSnapshot.from(stored.finalizedSnapshot);
            const { points } = this.executedHistory.getHistoryFrom(forkId, 0);
            for (const { snapshot, encodedState } of points) {
                if (
                    !finalized.isGenesis &&
                    snapshot.blockHeight < finalized.blockHeight
                )
                    continue;
                stateSnapshots.storeStateSnapshot(snapshot);
                stateMachineStates.storeStateMachineState(encodedState);
            }
        }
    }

    /**
     * Test-harness rewind: drops this peer's stored proof of `forkId` and
     * builds it again over the blocks it executed, up to
     * `options.throughHeight` when given. With `options.finalizeThrough`
     * only the blocks up to that height are advanced over; those above it
     * are its tail, not advanced yet (as right after their commit).
     */
    public async rewindStoredProof(
        forkId: ForkId,
        options: {
            throughHeight?: BlockHeight;
            finalizeThrough?: BlockHeight;
        } = {}
    ): Promise<void> {
        const { stateProofModule, storage } = this.sm;
        await this.advanceStoredProof(forkId);
        const stored = storage.storedProofs.get(forkId)!;
        const throughHeight = options.throughHeight ?? Infinity;
        const { blocks, points } = this.executedHistory.getHistoryFrom(
            forkId,
            0
        );
        const storedAnchor = StateSnapshot.from(stored.anchorSnapshot);
        const isAnchorKept =
            storedAnchor.isGenesis || storedAnchor.blockHeight <= throughHeight;
        const anchor = isAnchorKept
            ? storedAnchor
            : storage.stateSnapshots.getGenesisSnapshotByForkId(forkId)!;
        const anchorHeight = anchor.isGenesis ? -1 : anchor.blockHeight;
        // the advance prunes the points below its final point
        const holdPoints = () => {
            for (const { snapshot, encodedState } of points) {
                storage.stateSnapshots.storeStateSnapshot(snapshot);
                storage.stateMachineStates.storeStateMachineState(encodedState);
            }
        };
        holdPoints();
        const encodedAnchorState =
            storage.stateMachineStates.getStateMachineState(
                anchor.stateMachineStateHash
            );
        if (encodedAnchorState === undefined)
            throw new Error("rebuildStoredProof: no state at the anchor");
        const setTail = (
            proven: ProvenHistory,
            fromHeight: BlockHeight,
            toHeight: BlockHeight
        ) => {
            const tail = blocks.filter(
                (block) =>
                    block.height >= fromHeight &&
                    block.height <= Math.min(toHeight, throughHeight)
            );
            const last = tail.at(-1);
            const head = (last && this.executedHistory.getPointOf(last)) ?? {
                snapshot: anchor,
                encodedState: encodedAnchorState
            };
            storage.storedProofs.set(
                forkId,
                toStoredProof(proven, {
                    tail: tail.map((block) => block.blockConfirmationStruct),
                    latestSnapshot: head.snapshot.toStruct(),
                    encodedLatestState: head.encodedState
                })
            );
        };
        const topHeight = blocks.at(-1)?.height ?? -1;
        setTail(
            {
                anchorSnapshot: anchor.toStruct(),
                hops: [],
                finalizedSnapshot: anchor.toStruct(),
                encodedFinalizedState: encodedAnchorState
            },
            Math.max(anchorHeight, 0),
            options.finalizeThrough ?? topHeight
        );
        await this.advanceStoredProof(forkId);
        if (options.finalizeThrough === undefined) return;
        const finalized = storage.storedProofs.get(forkId)!;
        setTail(
            toProvenHistory(finalized),
            finalized.hops.length > 0
                ? Number(finalized.finalizedSnapshot.blockHeight) + 1
                : Math.max(anchorHeight, 0),
            topHeight
        );
        // the advance pruned the points above `finalizeThrough`: hold their
        // snapshots again, and of their states only the new head's (only the
        // final point and the head keep a state; the final point's is held)
        for (const { snapshot } of points)
            storage.stateSnapshots.storeStateSnapshot(snapshot);
        storage.stateMachineStates.storeStateMachineState(
            storage.storedProofs.get(forkId)!.encodedLatestState
        );
    }

    /**
     * Test-harness advance of this peer's stored proof of `forkId` (the
     * active fork by default), awaited. The node advances inside each write
     * and does not wait for it.
     */
    public advanceStoredProof(forkId: ForkId = this.sm.forkId): Promise<void> {
        return this.sm.stateProofModule["advanceStoredProof"](forkId);
    }

    /**
     * Re-root this peer's stored proof at the snapshot with `snapshotHash`,
     * one it had at its head (the node itself may have pruned it), with
     * the re-root's verdict.
     */
    public reRootStoredProof(snapshotHash: Hash): Promise<ReRootVerdict> {
        const point = this.executedHistory.getPoint(snapshotHash);
        if (!point)
            throw new Error(`reRootStoredProof: unknown ${snapshotHash}`);
        return this.sm.stateProofModule.apply({
            kind: "anchor",
            anchor: point.snapshot
        });
    }

    /**
     * Test-harness removal of one signer's confirmation signature from this
     * peer's executed block of `forkId` at `height` (the author's signature
     * cannot be removed). The final point does not move until
     * `rebuildStoredProof`.
     */
    public stripStoredBlockSignature(
        forkId: ForkId,
        height: BlockHeight,
        signer: Address
    ): void {
        const block = this.getExecutedBlockOrThrow(forkId, height);
        if (block.author === signer)
            throw new Error(
                "stripStoredBlockSignature: the author's signature cannot be removed"
            );
        const signatures = [...block.confirmationSignatures];
        const kept = signatures.filter(
            (signature) => block.signatureToAddress(signature) !== signer
        );
        if (kept.length === signatures.length)
            throw new Error(
                `stripStoredBlockSignature: ${signer} did not sign height ${height}`
            );
        this.replaceExecutedBlock(
            block.authorSignedCopy().expandSignatures(kept)
        );
    }

    /**
     * Test-harness removal of every confirmation signature from this peer's
     * executed block of `forkId` at `height`. The final point does not move
     * until `rebuildStoredProof`.
     */
    public keepOnlyBlockSignature(forkId: ForkId, height: BlockHeight): void {
        this.replaceExecutedBlock(
            this.getExecutedBlockOrThrow(forkId, height).authorSignedCopy()
        );
    }

    /**
     * Test-harness pruning of one stored state snapshot by hash. Snapshot
     * storage deletes only by fork and height, so this removes the entry
     * from its map. A genesis snapshot is refused.
     */
    public deleteStoredSnapshot(snapshotHash: Hash): void {
        const snapshots = this.sm.storage.stateSnapshots;
        const snapshot = snapshots.getStateSnapshotByHash(snapshotHash);
        if (!snapshot)
            throw new Error(
                `deleteStoredSnapshot: no stored snapshot ${snapshotHash}`
            );
        if (snapshot.isGenesis)
            throw new Error("deleteStoredSnapshot: a genesis snapshot is kept");
        snapshots["snapshotsByHash"].delete(snapshotHash);
    }

    /** Remove one required application state; session teardown discards the peer. */
    public deleteStoredState(stateHash: Hash): boolean {
        return this.sm.storage.stateMachineStates.deleteStateMachineState(
            stateHash
        );
    }

    /**
     * Park every dispute output computation (the local diamond's
     * `computeDisputeOutputSnapshotData`) until released. Its two callers are
     * `DisputeManager.constructDispute`, after the dispute marker and before
     * the dispute is signed or stored, and the commit handler of a final
     * dispute, before it installs the reduced result. `at: "auditingData"`
     * parks `DisputeBuilder.buildAuditingData` instead: inside
     * `constructDispute`, before it reads the force-exit flag.
     */
    public installAuditingDataRebuildHold(
        at: "output" | "auditingData" = "output"
    ): void {
        if (at === "auditingData") return this.installAuditingDataBuildHold();
        const localDiamond = this.sm.diamondStateMachine.localDiamondContract;
        if (!this.stubOriginals.has("auditingDataRebuild")) {
            this.stubOriginals.set(
                "auditingDataRebuild",
                localDiamond.computeDisputeOutputSnapshotData
            );
        }
        const original = this.stubOriginals.get(
            "auditingDataRebuild"
        ) as typeof localDiamond.computeDisputeOutputSnapshotData;
        let releaseGate!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        const held: HeldOnChainSlashesQueryState = {
            entered: 0,
            released: false,
            gate,
            release: () => {
                held.released = true;
                releaseGate();
            }
        };
        this.heldAuditingDataRebuild = held;
        // the callers use only staticCall; the hold patches that member
        localDiamond.computeDisputeOutputSnapshotData = Object.assign(
            original.bind(localDiamond),
            {
                staticCall: async (
                    ...args: Parameters<typeof original.staticCall>
                ) => {
                    held.entered += 1;
                    this.heldAuditingDataRebuildWaiters
                        .splice(0)
                        .forEach((resolve) => resolve());
                    await gate;
                    return original.staticCall(...args);
                }
            }
        ) as unknown as typeof original;
    }

    /**
     * Hold this runtime's discovery join until `afterCutMs` after the network
     * cut, so the join always resumes after it; the poll timer keeps the
     * worker's loop alive until then. The tests that use it end the runtime,
     * which disposes this worker, so there is nothing left to restore.
     */
    public installDiscoveryJoinHold(afterCutMs: number): void {
        if (this.stubOriginals.has("discoveryJoinHold")) return;
        const original =
            LocalDiscoveryServer.connectToPeers.bind(LocalDiscoveryServer);
        this.stubOriginals.set("discoveryJoinHold", original);
        LocalDiscoveryServer.connectToPeers = (async (...args) => {
            while (!this.p2pManager.isDisposed) await sleep(20);
            await sleep(afterCutMs);
            return original(...args);
        }) as typeof LocalDiscoveryServer.connectToPeers;
    }

    public async joinAndLeavePendingLocalDiscovery(
        topic: string
    ): Promise<void> {
        await LocalDiscoveryServer.tryStart();
        await Promise.all([
            LocalDiscoveryServer.connectToPeers(
                this.p2pManager,
                topic,
                this.sm.signerAddress.toString()
            ),
            LocalDiscoveryServer.leave(topic, this.p2pManager)
        ]);
    }

    /** Leaves every local discovery session of this runtime. */
    public async leaveAllLocalDiscovery(): Promise<void> {
        await LocalDiscoveryServer.leave(undefined, this.p2pManager);
    }

    /**
     * Starts a discovery join whose listener fails to bind, then leaves every
     * session of this runtime while the join is still starting. Answers how
     * the leave settled.
     */
    public async leaveAllDuringFailingLocalDiscoveryJoin(
        topic: string
    ): Promise<string> {
        await LocalDiscoveryServer.tryStart();
        const original = Reflect.get(
            LocalDiscoveryServer,
            "createServerWithRetry"
        );
        Reflect.set(LocalDiscoveryServer, "createServerWithRetry", async () => {
            await sleep(50);
            throw new Error("listener bind failed");
        });
        try {
            const join = LocalDiscoveryServer.connectToPeers(
                this.p2pManager,
                topic,
                this.sm.signerAddress.toString()
            ).catch(() => undefined);
            const leave = await LocalDiscoveryServer.leave(
                undefined,
                this.p2pManager
            ).then(
                () => "resolved",
                (error: unknown) => `rejected: ${errorMessage(error)}`
            );
            await join;
            return leave;
        } finally {
            Reflect.set(
                LocalDiscoveryServer,
                "createServerWithRetry",
                original
            );
        }
    }

    /**
     * Grants every later local EVM call `callGasLimit`, configured the way
     * the executor factory configures it from the chain reads.
     */
    public async configureExecutorCallGas(
        callGasLimit: string,
        dedicatedThread: boolean
    ): Promise<void> {
        await localExecutorConnection(this.sm)
            .rpc.executor.configure({
                callGasLimit,
                clockAdjustmentSeconds:
                    dedicatedThread && Clock.isInitialized()
                        ? Clock.getClockAdjustmentSeconds()
                        : undefined
            })
            .request();
    }

    public getLocalDiscoveryListenerPorts(): number[] {
        return [...localDiscoverySockets("peerServers")].flatMap((server) => {
            const address = server.address();
            if (!address || typeof address === "string") return [];
            this.listenersByPort.set(address.port, server);
            return [address.port];
        });
    }

    /** Pauses the real accepted sockets of this realm's listeners; returns how many. */
    public holdAcceptedSocketReads(): number {
        const held = [...localDiscoverySockets("peerServers")].flatMap(
            (server) => [...server.clients]
        );
        for (const socket of held) socket.pause();
        this.heldAcceptedSockets.push(...held);
        return held.length;
    }

    public releaseAcceptedSocketReads(): void {
        for (const socket of this.heldAcceptedSockets.splice(0))
            socket.resume();
    }

    /** This realm's dial sockets to one of `listenerPorts` still closing. */
    public getClosingLocalDialCount(listenerPorts: number[]): number {
        return [...localDiscoverySockets("activeClientConnections")].filter(
            (socket) =>
                listenerPorts.includes(Number(new URL(socket.url).port)) &&
                socket.readyState === WebSocket.CLOSING
        ).length;
    }

    /** Whether this runtime's topic sessions have a local dial in flight. */
    public hasPendingLocalDial(): boolean {
        // Read the real private topic sessions; do not replace their behavior.
        // Each runtime's sessions are keyed by rendezvous key (hex topic).
        const sessions = Reflect.get(
            LocalDiscoveryServer,
            "discoverySessions"
        ) as WeakMap<P2PManager, Map<string, { dialingPeers: Set<Address> }>>;
        return [...(sessions.get(this.p2pManager)?.values() ?? [])].some(
            (session) => session.dialingPeers.size > 0
        );
    }

    /** Records the listener ports the registry announces for `peerAddress` on this realm's sockets. */
    public observeLocalDiscoveryAnnouncements(peerAddress: string): void {
        this.restoreLocalDiscoveryAnnouncements();
        const ports: number[] = [];
        const observe = (data: WebSocket.RawData) => {
            const announcement = JSON.parse(data.toString());
            if (announcement.peerAddress === peerAddress)
                ports.push(announcement.port);
        };
        const sockets = [...localDiscoverySockets("activeClientConnections")];
        for (const socket of sockets) socket.on("message", observe);
        this.discoveryAnnouncements = {
            ports,
            restore: () => {
                for (const socket of sockets) socket.off("message", observe);
            }
        };
    }

    public getLocalDiscoveryAnnouncedPorts(): number[] {
        return [...(this.discoveryAnnouncements?.ports ?? [])];
    }

    public restoreLocalDiscoveryAnnouncements(): void {
        this.discoveryAnnouncements?.restore();
        this.discoveryAnnouncements = undefined;
    }

    /**
     * Terminates the accepted sockets of the listener `getLocalDiscoveryListenerPorts`
     * read on `port`; a left topic's closed listener keeps them.
     */
    public terminateLocalDiscoveryListenerClients(port: number): void {
        for (const socket of this.listenersByPort.get(port)?.clients ?? [])
            socket.terminate();
    }

    public getLocalDiscoveryListenerCount(): number {
        const servers = Reflect.get(LocalDiscoveryServer, "peerServers");
        if (!(servers instanceof Set))
            throw new Error("Missing discovery listener registry");
        return [...servers].filter(
            (server) =>
                server instanceof WebSocketServer && server.address() !== null
        ).length;
    }

    public expireCalldataPost(): void {
        const contract = this.sm.stateChannelManagerContract;
        if (this.stubOriginals.has("expiredCalldataPost")) return;
        const original = contract.postBlockCalldata;
        this.stubOriginals.set("expiredCalldataPost", original);
        contract.postBlockCalldata = new Proxy(original, {
            apply: async (target, receiver, parameters) =>
                Reflect.apply(target, receiver, [
                    parameters[0],
                    (await Clock.getBlockchainTime()).timestamp - 1,
                    { gasLimit: 1_000_000 }
                ])
        });
    }

    public restoreCalldataPost(): boolean {
        const original = this.stubOriginals.get("expiredCalldataPost");
        if (original === undefined) return false;
        this.sm.stateChannelManagerContract.postBlockCalldata =
            original as StateChannelManagerInterface["postBlockCalldata"];
        this.stubOriginals.delete("expiredCalldataPost");
        return true;
    }

    /**
     * Park this peer's snapshot post at its contract send, after the post
     * was prepared against the chain state of that moment; the send then
     * runs for real against the chain state at release. With `adoptionOnly`
     * only an adopt-only post (a multicall whose only call is
     * `updateStateSnapshotFork`) is parked; every other multicall, such as a
     * reduction, runs at once. With `at: "broadcast"` the post parks in the
     * signer instead, after its gas estimate passed against the chain state
     * of that moment; at release it is signed, broadcast and mined against
     * the chain state then.
     */
    public installSnapshotPostSendHold(
        adoptionOnly = false,
        at: SnapshotPostHoldPoint = "send"
    ): void {
        const contract = this.sm.stateChannelManagerContract;
        if (!this.stubOriginals.has("snapshotPostSend")) {
            this.stubOriginals.set("snapshotPostSend", contract.multicall);
        }
        const original = this.stubOriginals.get(
            "snapshotPostSend"
        ) as StateChannelManagerInterface["multicall"];
        let releaseGate!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        const held: HeldOnChainSlashesQueryState = {
            entered: 0,
            released: false,
            gate,
            release: () => {
                held.released = true;
                releaseGate();
            }
        };
        this.heldSnapshotPostSend = held;
        this.snapshotPostSendOutcome = undefined;
        const enter = () => {
            held.entered += 1;
            this.heldSnapshotPostSendWaiters
                .splice(0)
                .forEach((resolve) => resolve());
        };
        // Encoded multicall data of each post to park at its broadcast.
        const encodedBroadcastMulticalls = new Set<string>();
        if (at === "broadcast") {
            this.restoreSnapshotPostBroadcast?.();
            // The wrapped wallet signs after the host nonce manager's
            // estimate and before its broadcast.
            const wallet = this.sm.signer.signer;
            const sign = wallet.signTransaction;
            this.restoreSnapshotPostBroadcast = () => {
                wallet.signTransaction = sign;
            };
            wallet.signTransaction = async (tx) => {
                if (
                    typeof tx.data === "string" &&
                    encodedBroadcastMulticalls.delete(tx.data)
                ) {
                    enter();
                    await gate;
                }
                return sign.call(wallet, tx);
            };
        }
        // Only the send is held; simulation and population keep the real
        // contract method's properties, including when another hold wraps it.
        contract.multicall = new Proxy(original, {
            apply: (target, receiver, parameters) => {
                if (adoptionOnly) {
                    const calls = parameters[0] as string[];
                    const isAdoption =
                        calls.length === 1 &&
                        contract.interface.parseTransaction({ data: calls[0] })
                            ?.name === "updateStateSnapshotFork";
                    if (!isAdoption)
                        return Reflect.apply(target, receiver, parameters);
                }
                let sent: ReturnType<typeof original>;
                if (at === "broadcast") {
                    encodedBroadcastMulticalls.add(
                        contract.interface.encodeFunctionData("multicall", [
                            parameters[0] as string[]
                        ])
                    );
                    sent = Reflect.apply(target, receiver, parameters);
                } else {
                    enter();
                    sent = gate.then(
                        (): ReturnType<typeof original> =>
                            Reflect.apply(target, receiver, parameters)
                    );
                }
                // the first post this hold parks
                if (!this.snapshotPostSendOutcome)
                    this.snapshotPostSendOutcome = sent
                        .then((response) => response.wait())
                        .then(
                            () => null,
                            (error) =>
                                tryDecodeCustomError(error)?.name ??
                                String(error)
                        );
                return sent;
            }
        });
    }

    public releaseSnapshotPostSendHold(): boolean {
        this.heldSnapshotPostSend?.release();
        this.heldSnapshotPostSend = undefined;
        this.restoreSnapshotPostBroadcast?.();
        this.restoreSnapshotPostBroadcast = undefined;
        const original = this.stubOriginals.get("snapshotPostSend");
        if (original === undefined) return false;
        this.sm.stateChannelManagerContract.multicall =
            original as StateChannelManagerInterface["multicall"];
        this.stubOriginals.delete("snapshotPostSend");
        return true;
    }

    /**
     * Fail this peer's first `failures` adopt-only snapshot posts (a multicall
     * whose only call is `updateStateSnapshotFork`) at their send, and record
     * the call names of every multicall the peer sends; later sends run for real.
     */
    public installAdoptionPostFailure(failures: number): void {
        const contract = this.sm.stateChannelManagerContract;
        if (!this.stubOriginals.has("adoptionPostFailure")) {
            this.stubOriginals.set("adoptionPostFailure", contract.multicall);
        }
        const original = this.stubOriginals.get(
            "adoptionPostFailure"
        ) as StateChannelManagerInterface["multicall"];
        this.recordedMulticallNames = [];
        let failed = 0;
        contract.multicall = new Proxy(original, {
            apply: (target, receiver, parameters) => {
                const names = (parameters[0] as string[]).map(
                    (data) =>
                        contract.interface.parseTransaction({ data })?.name ??
                        "unknown"
                );
                this.recordedMulticallNames.push(names);
                if (
                    failed < failures &&
                    names.length === 1 &&
                    names[0] === "updateStateSnapshotFork"
                ) {
                    failed++;
                    return Promise.reject(
                        new Error("injected adoption post send failure")
                    );
                }
                return Reflect.apply(target, receiver, parameters);
            }
        });
    }

    /**
     * Send this peer's first reduce (a multicall carrying `reduceAndFinalize`)
     * with gas for its calldata and little else, so it is mined and reverts
     * out of gas; later sends run for real. Every transaction carrying a
     * reduce, the resend included, is recorded until restored.
     */
    public installUnderfundedReducePost(): void {
        const contract = this.sm.stateChannelManagerContract;
        const signer = this.sm.signer;
        const original = contract.multicall;
        const sendTransaction = signer.sendTransaction;
        const carriesReduce = (calls: readonly string[]) =>
            calls.some(
                (data) =>
                    contract.interface.parseTransaction({ data })?.name ===
                    "reduceAndFinalize"
            );
        this.reduceSendHashes = [];
        this.stubOriginals.set("underfundedReducePost", original);
        this.stubOriginals.set("underfundedReduceSends", sendTransaction);
        const restoreMulticall = () => {
            contract.multicall = original;
            this.stubOriginals.delete("underfundedReducePost");
        };
        contract.multicall = new Proxy(original, {
            apply: (target, receiver, parameters) => {
                const calls = parameters[0] as string[];
                if (
                    !carriesReduce(calls) ||
                    !this.stubOriginals.has("underfundedReducePost")
                )
                    return Reflect.apply(target, receiver, parameters);
                restoreMulticall();
                const data = contract.interface.encodeFunctionData(
                    "multicall",
                    [calls]
                );
                const calldataGas = 16n * BigInt((data.length - 2) / 2);
                return Reflect.apply(target, receiver, [
                    calls,
                    { gasLimit: 21_000n + calldataGas + 50_000n }
                ]);
            }
        });
        signer.sendTransaction = async (request) => {
            const response = await sendTransaction.call(signer, request);
            const parsed =
                typeof request.data === "string"
                    ? contract.interface.parseTransaction({
                          data: request.data
                      })
                    : null;
            if (
                parsed?.name === "multicall" &&
                carriesReduce(parsed.args[0] as string[])
            )
                this.reduceSendHashes.push(response.hash);
            return response;
        };
    }

    /** Mined status of each recorded reduce send, in send order: 1 success, 0 failure, null not mined. */
    public async getReduceSendStatuses(): Promise<(number | null)[]> {
        const provider = this.sm.signer.provider!;
        return await Promise.all(
            this.reduceSendHashes.map(
                async (hash) =>
                    (await provider.getTransactionReceipt(hash))?.status ?? null
            )
        );
    }

    public restoreUnderfundedReducePost(): void {
        const multicall = this.stubOriginals.get("underfundedReducePost");
        if (multicall !== undefined) {
            this.sm.stateChannelManagerContract.multicall =
                multicall as StateChannelManagerInterface["multicall"];
            this.stubOriginals.delete("underfundedReducePost");
        }
        const sendTransaction = this.stubOriginals.get(
            "underfundedReduceSends"
        );
        if (sendTransaction !== undefined) {
            this.sm.signer.sendTransaction =
                sendTransaction as typeof this.sm.signer.sendTransaction;
            this.stubOriginals.delete("underfundedReduceSends");
        }
    }

    /** Restore the real send; the call names recorded while installed. */
    public restoreAdoptionPostFailure(): string[][] {
        const original = this.stubOriginals.get("adoptionPostFailure");
        if (original !== undefined) {
            this.sm.stateChannelManagerContract.multicall =
                original as StateChannelManagerInterface["multicall"];
            this.stubOriginals.delete("adoptionPostFailure");
        }
        return this.recordedMulticallNames;
    }

    /** Resolve with the parked count once a post is held at its send. */
    public waitForHeldSnapshotPostSend(): Promise<number> {
        const held = this.heldSnapshotPostSend;
        if (!held) {
            return Promise.reject(
                new Error("snapshotPostSend hold not installed")
            );
        }
        if (held.entered > 0) return Promise.resolve(held.entered);
        return new Promise((resolve) =>
            this.heldSnapshotPostSendWaiters.push(() => resolve(held.entered))
        );
    }

    private installAuditingDataBuildHold(): void {
        const disputeManager = this.sm.disputeManager;
        if (!this.stubOriginals.has("auditingDataBuild")) {
            this.stubOriginals.set(
                "auditingDataBuild",
                disputeManager["disputeBuilder"]["buildAuditingData"].bind(
                    disputeManager["disputeBuilder"]
                )
            );
        }
        const original = this.stubOriginals.get(
            "auditingDataBuild"
        ) as DisputeBuilder["buildAuditingData"];
        let releaseGate!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        const held: HeldOnChainSlashesQueryState = {
            entered: 0,
            released: false,
            gate,
            release: () => {
                held.released = true;
                releaseGate();
            }
        };
        this.heldAuditingDataRebuild = held;
        disputeManager["disputeBuilder"]["buildAuditingData"] = (async (
            ...args
        ) => {
            held.entered += 1;
            this.heldAuditingDataRebuildWaiters
                .splice(0)
                .forEach((resolve) => resolve());
            await gate;
            return original(...args);
        }) as DisputeBuilder["buildAuditingData"];
    }

    /**
     * Park every proof walk of this peer's audits (after their pre-walk
     * checks, before the walk, its replay and the persistence of what it
     * verified) until the test releases it by the proof's latest block hash.
     * With `firstOnly` the walks after the first one run unheld. With
     * `afterWalkStart` the walk is parked after its first tier is walked
     * (the held history is read), before that tier's replay.
     */
    public installProofWalkHold(
        firstOnly: boolean,
        afterWalkStart = false
    ): void {
        const agreementManager = this.sm.agreementManager;
        const stateProofModule = this.sm.stateProofModule;
        if (!this.stubOriginals.has("proofWalkHold"))
            this.stubOriginals.set(
                "proofWalkHold",
                stateProofModule.walkStateProofTiers.bind(stateProofModule)
            );
        const original = this.stubOriginals.get(
            "proofWalkHold"
        ) as typeof stateProofModule.walkStateProofTiers;
        const held = this.heldProofWalks;
        let parkedCount = 0;
        stateProofModule.walkStateProofTiers = async function* (
            forkId,
            stateProof,
            evidence,
            fromTier
        ) {
            const latest =
                agreementManager.getLatestBlockFromStateProof(stateProof);
            const isHeld = !firstOnly || parkedCount++ === 0;
            const park = () =>
                new Promise<void>((release) =>
                    held.push({
                        latestBlockHash: String(latest?.hash ?? ""),
                        release
                    })
                );
            if (isHeld && !afterWalkStart) await park();
            let isFirstTier = true;
            for await (const walk of original(
                forkId,
                stateProof,
                evidence,
                fromTier
            )) {
                if (isHeld && afterWalkStart && isFirstTier) await park();
                isFirstTier = false;
                yield walk;
            }
        };
    }

    /**
     * Park the next walk from the trusted start `startHash` that a stored
     * proof read or write runs (`StateProofModule.walkFromStart`: an
     * advance's fold, a re-root, a proof build) until
     * `releaseStoredProofWalk`. A held write keeps the stored-proof write
     * queue waiting behind it. Later walks run unheld.
     */
    public holdStoredProofWalkFrom(startHash: Hash): void {
        const stateProofModule = this.sm.stateProofModule;
        const original = stateProofModule["walkFromStart"];
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const restore = () => {
            stateProofModule["walkFromStart"] = original;
        };
        const hold = { entered: 0, release, restore };
        this.storedProofWalkHold = hold;
        stateProofModule["walkFromStart"] = async function (
            forkId,
            stateProof,
            evidence,
            start
        ) {
            if (hold.entered === 0 && start.hash === startHash) {
                hold.entered += 1;
                restore();
                await gate;
            }
            return original.call(
                stateProofModule,
                forkId,
                stateProof,
                evidence,
                start
            );
        };
    }

    /**
     * Park the stored-proof write queue: every write queued from now on, an
     * advance a block or signature queues too, waits until
     * `releaseStoredProofWrites`.
     */
    public holdStoredProofWrites(): void {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        this.storedProofWritesRelease = release;
        void this.sm.stateProofModule["enqueueStoredProofWrite"](() => gate);
    }

    /** Release the parked stored-proof write queue. */
    public releaseStoredProofWrites(): boolean {
        const release = this.storedProofWritesRelease;
        if (!release) return false;
        this.storedProofWritesRelease = undefined;
        release();
        return true;
    }

    /**
     * Test-harness override of the verdict every later re-root to a new
     * on-chain anchor reports (`StateProofModule.apply`): the re-root still
     * runs, its caller then acts on `verdict`.
     */
    public stubReRootVerdict(verdict: ReRootVerdict): void {
        this.wrapAnchorVerdict("reRootVerdict", (input, apply) =>
            (apply(input) as Promise<ReRootVerdict>).then(() => verdict)
        );
    }

    /** Restore the real re-root verdict. */
    public restoreReRootVerdict(): boolean {
        const original = this.stubOriginals.get("reRootVerdict");
        if (original === undefined) return false;
        this.sm.stateProofModule.apply =
            original as typeof this.sm.stateProofModule.apply;
        this.stubOriginals.delete("reRootVerdict");
        return true;
    }

    /**
     * Hold the re-root verdict of one anchor (`target`) until
     * `releaseReRootVerdict`: its re-root runs as usual, then reports
     * `verdict` once released. Every other input runs as usual; the anchor's
     * arrival state is kept in `heldReRootVerdict` until the release. Only an
     * anchor that arrives after this call is held.
     */
    public holdReRootVerdict(
        verdict: ReRootVerdict,
        target: ReRootHoldTarget
    ): void {
        this.releaseReRootVerdict();
        const module = this.sm.stateProofModule;
        const gate = new Promise<void>(
            (resolve) => (this.releaseHeldReRootVerdict = resolve)
        );
        // snapshot hash -> this node's fork and status when the snapshot's
        // event reached the handler, before the handler's first await
        const arrivals = new Map<Hash, { forkId: ForkId; status: Status }>();
        const eventHandler = this.sm.eventHandler;
        const onSnapshot = eventHandler.onStateSnapshotUpdated;
        this.stubOriginals.set("reRootArrival", onSnapshot);
        eventHandler.onStateSnapshotUpdated = (
            ...args: Parameters<typeof onSnapshot>
        ) => {
            arrivals.set(StateSnapshot.from(args[1]).hash, {
                forkId: this.sm.forkId,
                status: this.sm.status
            });
            return onSnapshot.apply(eventHandler, args);
        };
        const isTarget = (anchor: StateSnapshot, forkIdAtAnchor: ForkId) => {
            if (target === "ownFork") return anchor.forkID === forkIdAtAnchor;
            if (target === "otherFork") return anchor.forkID !== forkIdAtAnchor;
            return !this.sm.membershipService.includesSigner(
                anchor.toStruct().snapshotData.participants as Address[]
            );
        };
        this.wrapAnchorVerdict("reRootVerdictHold", (input, apply) => {
            const arrival = arrivals.get(input.anchor.hash);
            if (!arrival || !isTarget(input.anchor, arrival.forkId))
                return apply(input);
            // only this anchor is held: later inputs run as usual
            module.apply = this.stubOriginals.get(
                "reRootVerdictHold"
            ) as typeof module.apply;
            const held: HeldReRootVerdict = {
                isHeld: false,
                anchorForkId: input.anchor.forkID,
                forkIdAtAnchor: arrival.forkId,
                statusAtAnchor: arrival.status,
                statusAtReRoot: this.sm.status
            };
            this.heldReRootVerdict = held;
            return (apply(input) as Promise<ReRootVerdict>).then(async () => {
                held.isHeld = true;
                await gate;
                return verdict;
            });
        });
    }

    /**
     * Release the held re-root verdict and restore `apply` if no anchor was
     * held. The verdict's handling runs in the microtasks that follow, before
     * this node answers another request.
     */
    public releaseReRootVerdict(): boolean {
        const isAnchorHeld = this.heldReRootVerdict !== undefined;
        this.heldReRootVerdict = undefined;
        const onSnapshot = this.stubOriginals.get("reRootArrival");
        if (onSnapshot !== undefined) {
            this.sm.eventHandler.onStateSnapshotUpdated =
                onSnapshot as typeof this.sm.eventHandler.onStateSnapshotUpdated;
            this.stubOriginals.delete("reRootArrival");
        }
        const original = this.stubOriginals.get("reRootVerdictHold");
        if (original === undefined) return false;
        this.stubOriginals.delete("reRootVerdictHold");
        if (!isAnchorHeld)
            this.sm.stateProofModule.apply =
                original as typeof this.sm.stateProofModule.apply;
        this.releaseHeldReRootVerdict?.();
        this.releaseHeldReRootVerdict = undefined;
        return true;
    }

    /**
     * The mirror applies the next snapshot that does not list this signer
     * only once this node is SYNCED: that snapshot's handler has started and
     * waits on the mirror while the removal ends the membership. One-shot.
     */
    public holdRemovalSnapshotUntilSynced(): void {
        this.restoreRemovalSnapshotHold();
        const localDiamond = this.sm.diamondStateMachine.localDiamondContract;
        const original = localDiamond.onStateSnapshotUpdated;
        this.stubOriginals.set("removalSnapshotHold", original);
        localDiamond.onStateSnapshotUpdated = (async (
            ...args: Parameters<typeof original>
        ) => {
            // the event handler passes the event's struct
            const snapshot = args[1] as StateSnapshotStruct;
            const participants = snapshot.snapshotData
                .participants as Address[];
            if (this.sm.membershipService.includesSigner(participants))
                return original(...args);
            this.restoreRemovalSnapshotHold();
            if (this.sm.status !== Status.SYNCED)
                await this.sm.events.next(
                    "p2pEventHooks",
                    "onStatusChanged",
                    (_, status) => status === Status.SYNCED
                );
            return original(...args);
        }) as typeof original;
    }

    /**
     * Route the anchor inputs of `StateProofModule.apply` to `onAnchor`,
     * which gets the real `apply`; every other input runs as usual. The real
     * `apply` is kept under `key` until that stub restores it.
     */
    private wrapAnchorVerdict(
        key: StubKey,
        onAnchor: (
            input: AnchorInput,
            apply: (input: ProofInput) => unknown
        ) => unknown
    ): void {
        const module = this.sm.stateProofModule;
        if (!this.stubOriginals.has(key))
            this.stubOriginals.set(key, module.apply);
        // one signature over the overloads: each input keeps its own result
        const apply = (
            this.stubOriginals.get(key) as (input: ProofInput) => unknown
        ).bind(module);
        module.apply = ((input: ProofInput) =>
            input.kind === "anchor"
                ? onAnchor(input, apply)
                : apply(input)) as typeof module.apply;
    }

    private restoreRemovalSnapshotHold(): void {
        const original = this.stubOriginals.get("removalSnapshotHold");
        if (original === undefined) return;
        const localDiamond = this.sm.diamondStateMachine.localDiamondContract;
        localDiamond.onStateSnapshotUpdated =
            original as typeof localDiamond.onStateSnapshotUpdated;
        this.stubOriginals.delete("removalSnapshotHold");
    }

    /** How many walks entered the `holdStoredProofWalkFrom` hold (0 or 1). */
    public getStoredProofWalkHoldEntered(): number {
        return this.storedProofWalkHold?.entered ?? 0;
    }

    /** Release the parked stored-proof walk and restore the real walk. */
    public releaseStoredProofWalk(): boolean {
        const hold = this.storedProofWalkHold;
        if (!hold) return false;
        hold.restore();
        hold.release();
        this.storedProofWalkHold = undefined;
        return true;
    }

    /** Release the parked walk whose proof ends at `latestBlockHash`. */
    public releaseHeldProofWalk(latestBlockHash: string): boolean {
        const index = this.heldProofWalks.findIndex(
            (walk) => walk.latestBlockHash === latestBlockHash
        );
        if (index === -1) return false;
        const [walk] = this.heldProofWalks.splice(index, 1);
        walk!.release();
        return true;
    }

    /** Release every parked walk and restore the real walk. */
    public restoreProofWalkHold(): boolean {
        this.heldProofWalks.splice(0).forEach((walk) => walk.release());
        const original = this.stubOriginals.get("proofWalkHold");
        if (original === undefined) return false;
        this.sm.stateProofModule.walkStateProofTiers =
            original as typeof this.sm.stateProofModule.walkStateProofTiers;
        this.stubOriginals.delete("proofWalkHold");
        return true;
    }

    public releaseAuditingDataRebuildHold(): boolean {
        this.heldAuditingDataRebuild?.release();
        this.heldAuditingDataRebuild = undefined;
        const build = this.stubOriginals.get("auditingDataBuild");
        if (build !== undefined) {
            this.sm.disputeManager["disputeBuilder"]["buildAuditingData"] =
                build as DisputeBuilder["buildAuditingData"];
            this.stubOriginals.delete("auditingDataBuild");
            return true;
        }
        const original = this.stubOriginals.get("auditingDataRebuild");
        if (original === undefined) return false;
        const localDiamond = this.sm.diamondStateMachine.localDiamondContract;
        localDiamond.computeDisputeOutputSnapshotData =
            original as typeof localDiamond.computeDisputeOutputSnapshotData;
        this.stubOriginals.delete("auditingDataRebuild");
        return true;
    }

    /** Resolve with the parked-caller count once at least one rebuild is held. */
    public waitForHeldAuditingDataRebuild(): Promise<number> {
        const held = this.heldAuditingDataRebuild;
        if (!held) {
            return Promise.reject(
                new Error("auditingDataRebuild hold not installed")
            );
        }
        if (held.entered > 0) return Promise.resolve(held.entered);
        return new Promise((resolve) =>
            this.heldAuditingDataRebuildWaiters.push(() =>
                resolve(held.entered)
            )
        );
    }

    public releaseOnChainSlashesQueryHold(): boolean {
        this.heldOnChainSlashesQuery?.release();
        this.heldOnChainSlashesQuery = undefined;
        const original = this.stubOriginals.get("onChainSlashesQuery");
        if (original === undefined) return false;
        const localDiamond = this.sm.diamondStateMachine.localDiamondContract;
        localDiamond.getOnChainSlashedParticipants =
            original as typeof localDiamond.getOnChainSlashedParticipants;
        this.stubOriginals.delete("onChainSlashesQuery");
        return true;
    }

    /** Resolve with the parked-caller count once at least one is held. */
    public waitForHeldOnChainSlashesQuery(): Promise<number> {
        const held = this.heldOnChainSlashesQuery;
        if (!held) {
            return Promise.reject(
                new Error("onChainSlashesQuery hold not installed")
            );
        }
        if (held.entered > 0) return Promise.resolve(held.entered);
        return new Promise((resolve) =>
            this.heldOnChainSlashesQueryWaiters.push(() =>
                resolve(held.entered)
            )
        );
    }

    /**
     * Record the contract error of a mined opening submission that reverted.
     * An interval-mined node accepts the transaction and reverts it in its
     * block, so the error is read back by replaying it as a call at that
     * block, which every node serves (the peer3 node has no debug traces).
     */
    async recordMinedOpeningRejection(transactionHash: string): Promise<void> {
        const provider = this.jsonRpcChainProvider;
        const receipt = await provider.waitForTransaction(transactionHash);
        if (!receipt || receipt.status !== 0) return;
        const transaction = await provider.getTransaction(transactionHash);
        if (!transaction) throw new Error("mined opening submission is gone");
        try {
            await provider.call({
                from: transaction.from,
                to: transaction.to,
                data: transaction.data,
                value: transaction.value,
                gasLimit: transaction.gasLimit,
                blockTag: receipt.blockNumber
            });
            this.openingSubmissionRejections.push("undecoded");
        } catch (error) {
            this.openingSubmissionRejections.push(
                tryDecodeCustomError(error)?.name ?? "undecoded"
            );
        }
    }

    get chainProvider() {
        const provider = this.sm.stateChannelManagerContract.runner?.provider;
        if (!provider) throw new Error("Expected a chain provider");
        return provider;
    }

    get jsonRpcChainProvider() {
        const provider = this.chainProvider;
        if (!(provider instanceof JsonRpcApiProvider))
            throw new Error("Expected a JSON-RPC chain provider");
        return provider;
    }

    /** Spans of the getLogs calls seen since the current patch went in. */
    get chainLogQueries(): readonly ChainLogQuerySpan[] {
        return this.chainLogQuerySpans;
    }

    /**
     * Make every provider getLogs answer no logs, as a node that has not
     * indexed them -> no recovery query finds a missing log.
     */
    hideChainLogs(): void {
        this.patchChainLogQueries(true);
    }

    /** Record every provider getLogs span and forward it. */
    countChainLogQueries(): void {
        this.patchChainLogQueries(false);
    }

    failOnChainSlashesRead(): void {
        const contract = this.sm.stateChannelManagerContract;
        if (!this.stubOriginals.has("onChainSlashesRead")) {
            this.stubOriginals.set(
                "onChainSlashesRead",
                this.chainProvider.call.bind(this.chainProvider)
            );
        }
        const original = this.stubOriginals.get(
            "onChainSlashesRead"
        ) as typeof this.chainProvider.call;
        const selector = contract.interface
            .getFunction("getOnChainSlashedParticipants")!
            .selector.slice(2);
        this.chainProvider.call = async (transaction) => {
            if (String(transaction.data).includes(selector))
                throw new Error("authoritative slash read failed");
            return original(transaction);
        };
    }

    restoreOnChainSlashesRead(): boolean {
        const original = this.stubOriginals.get("onChainSlashesRead");
        if (original === undefined) return false;
        this.chainProvider.call = original as typeof this.chainProvider.call;
        this.stubOriginals.delete("onChainSlashesRead");
        return true;
    }

    restoreChainLogQueries(): boolean {
        const original = this.stubOriginals.get("chainLogQueries");
        if (original === undefined) return false;
        this.chainProvider.getLogs =
            original as typeof this.chainProvider.getLogs;
        this.stubOriginals.delete("chainLogQueries");
        return true;
    }

    /** The recorded getLogs spans as a probe reports them. */
    // Shared with ValidationProbeService, which reads the same query recorder.
    public describeChainLogQueries() {
        const spans = this.chainLogQueries;
        return {
            queryCount: spans.length,
            queriedFromBlocks: spans.map((span) => span.fromBlock),
            toBlock: spans.length ? spans[spans.length - 1].toBlock : null
        };
    }

    get failedDisputeCommittedHandlerCalls(): number {
        return this.failedDisputeCommittedCalls;
    }

    /**
     * Make `onDisputeCommitted` throw, counting the dispatches that reached
     * it - a re-dispatched dispute log that fails again.
     */
    failDisputeCommittedHandler(): void {
        const eventHandler = this.sm.eventHandler;
        if (!this.stubOriginals.has("disputeCommittedHandler")) {
            this.stubOriginals.set(
                "disputeCommittedHandler",
                eventHandler.onDisputeCommitted.bind(eventHandler)
            );
        }
        this.failedDisputeCommittedCalls = 0;
        eventHandler.onDisputeCommitted = async () => {
            this.failedDisputeCommittedCalls += 1;
            throw new Error("stubbed onDisputeCommitted failure");
        };
    }

    restoreDisputeCommittedHandler(): boolean {
        const original = this.stubOriginals.get("disputeCommittedHandler");
        if (original === undefined) return false;
        this.sm.eventHandler.onDisputeCommitted =
            original as typeof this.sm.eventHandler.onDisputeCommitted;
        this.stubOriginals.delete("disputeCommittedHandler");
        return true;
    }

    /**
     * Hold `onDisputeCommitted` until this peer's next chain log query for
     * dispute logs has answered: a dispute log dispatched meanwhile stays in
     * flight, so a recovery query finds its handling scheduled and joins it.
     * The held handlings then run the real handler.
     */
    holdDisputeCommittedHandlingUntilLogQuery(): void {
        const eventHandler = this.sm.eventHandler;
        const provider = this.chainProvider;
        if (!this.stubOriginals.has("disputeCommittedHandling")) {
            this.stubOriginals.set(
                "disputeCommittedHandling",
                eventHandler.onDisputeCommitted.bind(eventHandler)
            );
            this.stubOriginals.set(
                "disputeLogQueries",
                provider.getLogs.bind(provider)
            );
        }
        const handle = this.stubOriginals.get(
            "disputeCommittedHandling"
        ) as typeof eventHandler.onDisputeCommitted;
        const getLogs = this.stubOriginals.get(
            "disputeLogQueries"
        ) as typeof provider.getLogs;
        const disputeTopic =
            this.sm.stateChannelManagerContract.interface.getEvent(
                "DisputeCommitted"
            ).topicHash;
        const gate = this.createGate();
        this.disputeCommittedHandlingGate = gate;
        eventHandler.onDisputeCommitted = async (...args) => {
            gate.entered += 1;
            await gate.gate;
            return handle(...args);
        };
        provider.getLogs = (async (filter) => {
            const logs = await getLogs(filter);
            if (filter.topics?.flat().includes(disputeTopic)) {
                // a macrotask later: the querying recovery has run on this
                // answer and joined the held handlings by then
                setTimeout(() => this.releaseDisputeCommittedHandling(), 0);
            }
            return logs;
        }) as typeof provider.getLogs;
    }

    /** Restore the handler and the log queries, and run the held handlings. */
    releaseDisputeCommittedHandling(): boolean {
        const handle = this.stubOriginals.get("disputeCommittedHandling");
        if (handle === undefined) return false;
        this.sm.eventHandler.onDisputeCommitted =
            handle as typeof this.sm.eventHandler.onDisputeCommitted;
        this.chainProvider.getLogs = this.stubOriginals.get(
            "disputeLogQueries"
        ) as typeof this.chainProvider.getLogs;
        this.stubOriginals.delete("disputeCommittedHandling");
        this.stubOriginals.delete("disputeLogQueries");
        this.disputeCommittedHandlingGate?.release();
        return true;
    }

    /**
     * Record-only probe over the three dispute-upload entry points. A real
     * upload posts an on-chain dispute against the live fork, which derails the
     * session, so the probe records the send and hands `dispute()` a stand-in
     * transaction; the real uploads keep their coverage on the e2e paths.
     * `holdSubmissions` parks every recorded send until released, so a second
     * caller can be observed queueing behind the dispute mutex. `failure` makes
     * the send (or its `wait()`) fail - a custom error reverts with the real
     * 4-byte selector, exactly what the SDK's decoder reads off a real revert.
     */
    public installDisputeSubmissionRecorder(
        holdSubmissions: boolean,
        failure?: DisputeSubmissionFailureSpec,
        forward = false,
        refuseUpload?: RefusedUploadKind,
        refuseKill = false
    ): void {
        const contract = this.sm.stateChannelManagerContract;
        if (!this.stubOriginals.has("disputeSubmissions")) {
            this.stubOriginals.set("disputeSubmissions", {
                multicallBestEffortLast: contract.multicallBestEffortLast,
                uploadDispute: contract.uploadDispute,
                uploadDisputeWithCalldata: contract.uploadDisputeWithCalldata
            } satisfies DisputeSubmissionOriginals);
        }
        const originals = this.stubOriginals.get(
            "disputeSubmissions"
        ) as DisputeSubmissionOriginals;
        this.recordedDisputeSubmissions.length = 0;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.disputeSubmissionHold = holdSubmissions
            ? { gate, release, held: 0 }
            : undefined;
        this.disputeSubmissionFailure = failure;

        let failuresRemaining = failure?.times ?? Infinity;
        const record = async (
            submission: Omit<
                RecordedDisputeSubmission,
                "waited" | "revert" | "lastCallRevertData"
            >,
            send: () => Promise<unknown>
        ) => {
            const entry: RecordedDisputeSubmission = {
                ...submission,
                waited: false,
                revert: null,
                lastCallRevertData: null
            };
            this.recordedDisputeSubmissions.push(entry);
            const hold = this.disputeSubmissionHold;
            if (hold) {
                hold.held += 1;
                await hold.gate;
            }
            const activeFailure = failuresRemaining > 0 ? failure : undefined;
            if (activeFailure) failuresRemaining -= 1;
            if (activeFailure?.at === "send")
                throw this.submissionFailure(activeFailure, "estimateGas");
            if (forward && !activeFailure) {
                let tx: ContractTransactionResponse;
                try {
                    tx = (await send()) as ContractTransactionResponse;
                } catch (error) {
                    entry.revert = recordedRevert(error);
                    throw error;
                }
                const originalWait = tx.wait.bind(tx);
                tx.wait = (async (...args: Parameters<typeof originalWait>) => {
                    try {
                        const receipt = await originalWait(...args);
                        entry.waited = true;
                        entry.lastCallRevertData =
                            (await multicallLastCallRevertData(
                                contract,
                                receipt?.logs ?? []
                            )) ?? null;
                        entry.revert =
                            entry.lastCallRevertData === null
                                ? null
                                : recordedRevert({
                                      data: entry.lastCallRevertData
                                  });
                        return receipt;
                    } catch (error) {
                        entry.revert = recordedRevert(
                            await withRevertData(tx, error)
                        );
                        throw error;
                    }
                }) as typeof tx.wait;
                return tx;
            }
            return {
                // a tx that reverts also reverts the preflight `call` that
                // tryHandleEvmError retries through
                provider:
                    activeFailure?.at === "wait"
                        ? {
                              call: async () => {
                                  throw this.submissionFailure(
                                      activeFailure,
                                      "call"
                                  );
                              }
                          }
                        : undefined,
                wait: async () => {
                    if (activeFailure?.at === "wait") {
                        throw this.submissionFailure(
                            activeFailure,
                            "sendTransaction"
                        );
                    }
                    entry.waited = true;
                    // a receipt without logs: the upload was not refused
                    return { logs: [] };
                }
            };
        };

        contract.uploadDispute = this.asRecordingContractMethod(
            contract.uploadDispute,
            (confirmation: DisputeConfirmationStruct, overrides?: unknown) =>
                record(
                    {
                        method: "uploadDispute",
                        innerMethods: [],
                        encodedDispute: String(
                            confirmation.signedDispute.encodedDispute
                        ),
                        encodedAuditingData: null,
                        fraudProofParticipants: [],
                        gasLimit: this.overrideGasLimit(overrides)
                    },
                    () =>
                        Reflect.apply(originals.uploadDispute, contract, [
                            confirmation,
                            ...(overrides ? [overrides] : [])
                        ])
                )
        );

        contract.uploadDisputeWithCalldata = this.asRecordingContractMethod(
            contract.uploadDisputeWithCalldata,
            (
                confirmation: DisputeConfirmationStruct,
                auditingData: DisputeAuditingDataStruct,
                overrides?: unknown
            ) =>
                record(
                    {
                        method: "uploadDisputeWithCalldata",
                        innerMethods: [],
                        encodedDispute: String(
                            confirmation.signedDispute.encodedDispute
                        ),
                        encodedAuditingData: Codec.encode(
                            auditingData,
                            Type.DisputeAuditingData
                        ) as string,
                        fraudProofParticipants: [],
                        gasLimit: this.overrideGasLimit(overrides)
                    },
                    () =>
                        Reflect.apply(
                            originals.uploadDisputeWithCalldata,
                            contract,
                            [
                                confirmation,
                                auditingData,
                                ...(overrides ? [overrides] : [])
                            ]
                        )
                )
        );

        contract.multicallBestEffortLast = this.asRecordingContractMethod(
            contract.multicallBestEffortLast,
            (calls: string[], overrides?: unknown) =>
                record(
                    {
                        ...this.describeMulticall(calls),
                        method: "multicallBestEffortLast",
                        gasLimit: this.overrideGasLimit(overrides)
                    },
                    () =>
                        Reflect.apply(
                            originals.multicallBestEffortLast,
                            contract,
                            [
                                this.refusedKillCalls(
                                    refuseUpload
                                        ? this.refusedUploadCalls(
                                              calls,
                                              refuseUpload
                                          )
                                        : calls,
                                    refuseKill
                                ),
                                ...(overrides ? [overrides] : [])
                            ]
                        )
                )
        );
    }

    /**
     * A stand-in that records the send but keeps the original method's helpers
     * (`populateTransaction`, `staticCall`, …) - the multicall branch builds its
     * legs through `populateTransaction` on these very methods.
     */
    // Shared with ValidationProbeService to install its recording contract methods.
    public asRecordingContractMethod<T extends object>(
        original: T,
        recorder: (...args: never[]) => unknown
    ): T {
        Object.defineProperties(
            recorder,
            Object.getOwnPropertyDescriptors(original)
        );
        return recorder as unknown as T;
    }

    /**
     * `calls` with a leading kill (`applyDisputeFraudProofs`) rewritten, when
     * `refuseKill`, to claim on-chain slashes that are not a subset: the chain
     * refuses a dispute that lists no slash with RaceConditionOnChainSlashes,
     * which reverts the whole multicall.
     */
    private refusedKillCalls(calls: string[], refuseKill: boolean): string[] {
        if (!refuseKill) return calls;
        const manager: Interface =
            this.sm.stateChannelManagerContract.interface;
        const kill = manager.parseTransaction({ data: calls[0] });
        if (kill?.name !== "applyDisputeFraudProofs") return calls;
        const proofs = (kill.args[0] as DisputeFraudProofStruct[]).map(
            (proof) => ({
                participant: proof.participant,
                proofType: toSolidityDisputeFraudProofType(
                    DisputeFraudProofType.DisputeOnChainSlashesNotSubset
                ),
                encodedProof: proof.encodedProof,
                dispute: proof.dispute
            })
        );
        return [
            manager.encodeFunctionData("applyDisputeFraudProofs", [proofs]),
            ...calls.slice(1)
        ];
    }

    /** `calls` with its last call, the upload, rewritten as `kind` says. */
    private refusedUploadCalls(
        calls: string[],
        kind: RefusedUploadKind
    ): string[] {
        const manager: Interface =
            this.sm.stateChannelManagerContract.interface;
        if (kind !== "unhandledCustomError")
            return [
                ...calls.slice(0, -1),
                manager.getFunction(
                    kind === "emptyRevert" ? "multicall" : "uploadDispute"
                )!.selector
            ];
        const upload = manager.parseTransaction({ data: calls.at(-1)! })!;
        const confirmation = Codec.decode(
            Codec.encode(upload.args[0], Type.DisputeConfirmation),
            Type.DisputeConfirmation
        );
        const dispute = Codec.decode(
            confirmation.signedDispute.encodedDispute,
            Type.Dispute
        );
        dispute.input.disputer = ZeroAddress;
        confirmation.signedDispute.encodedDispute = Codec.encode(
            dispute,
            Type.Dispute
        );
        return [
            ...calls.slice(0, -1),
            manager.encodeFunctionData(upload.fragment, [
                confirmation,
                ...upload.args.slice(1)
            ])
        ];
    }

    /** Decode a dispute multicall's legs into the fields a test asserts on. */
    private describeMulticall(
        calls: string[]
    ): Omit<
        RecordedDisputeSubmission,
        "waited" | "revert" | "lastCallRevertData" | "method" | "gasLimit"
    > {
        const contract = this.sm.stateChannelManagerContract;
        const innerMethods: string[] = [];
        let encodedDispute = "";
        let encodedAuditingData: string | null = null;
        const fraudProofParticipants: string[] = [];
        for (const data of calls) {
            const parsed = contract.interface.parseTransaction({ data });
            if (!parsed) throw new Error("Undecodable dispute multicall leg");
            innerMethods.push(parsed.name);
            if (parsed.name === "applyFraudProofs") {
                for (const proof of parsed.args[0]) {
                    fraudProofParticipants.push(String(proof.participant));
                }
            } else if (
                parsed.name === "uploadDispute" ||
                parsed.name === "uploadDisputeWithCalldata"
            ) {
                encodedDispute = String(parsed.args[0].signedDispute[0]);
                if (parsed.name === "uploadDisputeWithCalldata") {
                    encodedAuditingData = Codec.encode(
                        parsed.args[1],
                        Type.DisputeAuditingData
                    ) as string;
                }
            }
        }
        return {
            innerMethods,
            encodedDispute,
            encodedAuditingData,
            fraudProofParticipants
        };
    }

    /**
     * The error an injected failure throws. A custom error is the
     * CALL_EXCEPTION ethers' JSON-RPC provider builds for a revert of
     * `action`: it carries the revert data, and its message does not name
     * the custom error.
     */
    private submissionFailure(
        failure: DisputeSubmissionFailureSpec,
        action: CallExceptionAction
    ): unknown {
        if (failure.customError) {
            // Built from the error's own ABI fragment; a hand-hashed `Name()`
            // selector decodes to nothing once the error gains a parameter.
            return AbiCoder.getBuiltinCallException(
                action,
                {},
                factory.encodedCustomErrorRevert(
                    failure.customError,
                    failure.customErrorArgs
                )
            );
        }
        return new Error(failure.message ?? "dispute upload failed");
    }

    private overrideGasLimit(overrides: unknown): string | null {
        const gasLimit = (overrides as { gasLimit?: bigint } | undefined)
            ?.gasLimit;
        return gasLimit === undefined ? null : String(gasLimit);
    }

    public restoreDisputeSubmissions(): boolean {
        this.disputeSubmissionHold?.release();
        this.disputeSubmissionHold = undefined;
        this.disputeSubmissionFailure = undefined;
        const originals = this.stubOriginals.get("disputeSubmissions") as
            | DisputeSubmissionOriginals
            | undefined;
        if (originals === undefined) return false;
        const contract = this.sm.stateChannelManagerContract;
        contract.multicallBestEffortLast = originals.multicallBestEffortLast;
        contract.uploadDispute = originals.uploadDispute;
        contract.uploadDisputeWithCalldata =
            originals.uploadDisputeWithCalldata;
        this.stubOriginals.delete("disputeSubmissions");
        return true;
    }

    /**
     * Record every `applyDisputeFraudProofs` send and how it settled, still
     * running the real transaction. `holdApplies` parks each send until
     * released, so several kills can be staged inside one live kill window;
     * `failure` reverts the send (or its `wait()`) instead of sending it.
     */
    public installDisputeFraudProofApplyRecorder(
        holdApplies: boolean,
        failure?: DisputeSubmissionFailureSpec
    ): void {
        const contract = this.sm.stateChannelManagerContract;
        if (!this.stubOriginals.has("disputeFraudProofApplies")) {
            this.stubOriginals.set(
                "disputeFraudProofApplies",
                contract.applyDisputeFraudProofs
            );
        }
        const original = this.stubOriginals.get(
            "disputeFraudProofApplies"
        ) as typeof contract.applyDisputeFraudProofs;
        this.recordedFraudProofApplies.length = 0;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.fraudProofApplyHold = holdApplies
            ? { gate, release, held: 0 }
            : undefined;
        this.fraudProofApplyFailure = failure;

        contract.applyDisputeFraudProofs = this.recordingProofSend(
            original,
            this.recordedFraudProofApplies,
            { beforeSend: () => this.fraudProofApplyHold },
            failure
        );
    }

    /**
     * Record every `applyFraudProofs` sent alone (the fraud proofs sent
     * ahead of a dispute upload that does not fit with them) and how it
     * settled, still running the real transaction. `failure` reverts the
     * send (or its `wait()`) instead of sending it. `holdAt` parks the first
     * send before it is sent, or after it landed, until released. With
     * `limitToFirstProofs` the per-transaction calldata limit is set to the
     * first `applyFraudProofs` calldata the manager builds, so those proofs
     * fit alone but not with the upload (`restoreMaxTransactionBytes`
     * restores it). The multicall's `applyFraudProofs` leg is built, not
     * sent, and is not recorded.
     */
    public installFraudProofsAloneRecorder(
        failure?: DisputeSubmissionFailureSpec,
        holdAt?: FraudProofsAloneHoldPoint,
        limitToFirstProofs = false
    ): void {
        const contract = this.sm.stateChannelManagerContract;
        if (!this.stubOriginals.has("fraudProofsAlone"))
            this.stubOriginals.set(
                "fraudProofsAlone",
                contract.applyFraudProofs
            );
        const original = this.stubOriginals.get(
            "fraudProofsAlone"
        ) as typeof contract.applyFraudProofs;
        this.recordedFraudProofsAlone.length = 0;
        this.fraudProofsAloneHold?.hold.release();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.fraudProofsAloneHold = holdAt
            ? { point: holdAt, hold: { gate, release, held: 0 } }
            : undefined;
        const holdAtPoint = (point: FraudProofsAloneHoldPoint) => () =>
            this.fraudProofsAloneHold?.point === point
                ? this.fraudProofsAloneHold.hold
                : undefined;
        // the method the recording sends through and copies its helpers from:
        // with `limitToFirstProofs` its `populateTransaction` also sets the
        // limit (the original's own helpers cannot be redefined)
        let source = original;
        if (limitToFirstProofs) {
            const populate = original.populateTransaction;
            let isLimited = false;
            const sending = (...args: Parameters<typeof original>) =>
                Reflect.apply(original, original, args);
            Object.defineProperties(sending, {
                ...Object.getOwnPropertyDescriptors(original),
                populateTransaction: {
                    value: async (...args: Parameters<typeof populate>) => {
                        const populated = await Reflect.apply(
                            populate,
                            original,
                            args
                        );
                        if (!isLimited) {
                            isLimited = true;
                            this.limitTransactionBytes(
                                dataLength(populated.data)
                            );
                        }
                        return populated;
                    }
                }
            });
            source = sending as unknown as typeof original;
        }
        const recording = this.recordingProofSend(
            source,
            this.recordedFraudProofsAlone,
            {
                beforeSend: holdAtPoint("beforeSend"),
                afterLanding: holdAtPoint("afterLanding")
            },
            failure
        );
        contract.applyFraudProofs = recording;
    }

    public restoreFraudProofsAlone(): boolean {
        this.fraudProofsAloneHold?.hold.release();
        this.fraudProofsAloneHold = undefined;
        const original = this.stubOriginals.get("fraudProofsAlone");
        if (original === undefined) return false;
        const contract = this.sm.stateChannelManagerContract;
        contract.applyFraudProofs =
            original as typeof contract.applyFraudProofs;
        this.stubOriginals.delete("fraudProofsAlone");
        return true;
    }

    /**
     * `original`, a manager method that sends fraud proofs, recording each
     * send in `entries` and how it settled; parked at `holds.beforeSend()`
     * before the send and at `holds.afterLanding()` once it landed, when
     * set, and replaced by `failure` when given (only its first `times`
     * sends, when set).
     */
    private recordingProofSend<
        T extends ((...args: never[]) => unknown) & {
            fragment: FunctionFragment;
        }
    >(
        original: T,
        entries: RecordedFraudProofApply[],
        holds: {
            beforeSend: () => DisputeSubmissionHold | undefined;
            afterLanding?: () => DisputeSubmissionHold | undefined;
        },
        failure: DisputeSubmissionFailureSpec | undefined
    ): T {
        const contract = this.sm.stateChannelManagerContract;
        let failedSends = 0;
        return this.asRecordingContractMethod(
            original,
            async (
                proofs: { participant: AddressLike; proofType: BigNumberish }[],
                ...rest: unknown[]
            ) => {
                const entry: RecordedFraudProofApply = {
                    participants: proofs.map((proof) =>
                        String(proof.participant)
                    ),
                    proofTypes: proofs.map((proof) => Number(proof.proofType)),
                    gasLimit: this.overrideGasLimit(rest.at(-1)),
                    error: null,
                    customError: null,
                    waited: false
                };
                entries.push(entry);
                const hold = holds.beforeSend();
                if (hold) {
                    hold.held += 1;
                    await hold.gate;
                }
                const fail = (error: unknown) => {
                    entry.error =
                        error instanceof Error ? error.message : String(error);
                    entry.customError =
                        tryDecodeCustomError(error)?.name ?? null;
                };
                // an injected failure replaces the send entirely - forwarding it
                // would leave a landed transaction behind a "failed" apply
                if (
                    failure &&
                    (failure.times === undefined || failedSends < failure.times)
                ) {
                    failedSends += 1;
                    const reject = (action: CallExceptionAction) => {
                        const error = this.submissionFailure(failure, action);
                        fail(error);
                        throw error;
                    };
                    if (failure.at === "send") reject("estimateGas");
                    if (failure.isReplayPassing)
                        return {
                            // the same call: its replay runs on the real chain
                            to: await contract.getAddress(),
                            from: await this.sm.signer.getAddress(),
                            data: (
                                contract.interface as Interface
                            ).encodeFunctionData(
                                original.fragment,
                                [proofs, ...rest].slice(
                                    0,
                                    original.fragment.inputs.length
                                )
                            ),
                            value: 0n,
                            provider: this.chainProvider,
                            wait: async () => reject("sendTransaction")
                        };
                    return {
                        // a tx that reverts also reverts the preflight `call` that
                        // tryHandleEvmError retries through
                        provider: { call: async () => reject("call") },
                        wait: async () => reject("sendTransaction")
                    };
                }
                let tx;
                try {
                    tx = await Reflect.apply(original, contract, [
                        proofs,
                        ...rest.filter((arg) => arg !== undefined)
                    ]);
                } catch (error) {
                    fail(error);
                    throw error;
                }
                const originalWait = tx.wait.bind(tx);
                const sent = tx;
                sent.wait = (async (
                    ...args: Parameters<typeof originalWait>
                ) => {
                    try {
                        const receipt = await originalWait(...args);
                        entry.waited = true;
                        const landed = holds.afterLanding?.();
                        if (landed) {
                            landed.held += 1;
                            await landed.gate;
                        }
                        return receipt;
                    } catch (error) {
                        fail(error);
                        // a mined revert carries no revert data: name it by
                        // replaying the same call, as tryHandleEvmError does
                        if (entry.customError === null)
                            await sent.provider
                                .call({
                                    from: sent.from,
                                    to: sent.to,
                                    data: sent.data,
                                    value: sent.value
                                })
                                .catch((replayError: unknown) => {
                                    entry.customError =
                                        tryDecodeCustomError(replayError)
                                            ?.name ?? null;
                                });
                        throw error;
                    }
                }) as typeof sent.wait;
                return sent;
            }
        );
    }

    /**
     * Fault: this peer reads each stored dispute fraud proof with its encoded
     * proof cut to nothing. The chain refuses a kill built from it, alone or
     * at the front of a multicall, with the proxy's "Delegatecall failed"
     * `Error(string)`: a kill refusal that is not moot.
     */
    public installUndecodableDisputeFraudProofs(): void {
        const proofs = this.sm.storage.disputeFraudProofs;
        if (!this.stubOriginals.has("undecodableDisputeFraudProofs"))
            this.stubOriginals.set(
                "undecodableDisputeFraudProofs",
                proofs.getDisputeFraudProofForDispute
            );
        const original = this.stubOriginals.get(
            "undecodableDisputeFraudProofs"
        ) as typeof proofs.getDisputeFraudProofForDispute;
        proofs.getDisputeFraudProofForDispute = (dispute) => {
            const proof = original.call(proofs, dispute);
            return proof && { ...proof, encodedProof: "0x" };
        };
    }

    public restoreUndecodableDisputeFraudProofs(): boolean {
        const original = this.stubOriginals.get(
            "undecodableDisputeFraudProofs"
        );
        if (original === undefined) return false;
        const proofs = this.sm.storage.disputeFraudProofs;
        proofs.getDisputeFraudProofForDispute =
            original as typeof proofs.getDisputeFraudProofForDispute;
        this.stubOriginals.delete("undecodableDisputeFraudProofs");
        return true;
    }

    /**
     * Fault: this peer's chain estimates of a lone kill
     * (`applyDisputeFraudProofs`) fail as `failure` says: with its custom
     * error (the chain refuses the kill) or with its message (a transport
     * failure). With `failure.times`, only the first `times` kill estimates
     * fail; later ones run on the chain. Each kill estimate is counted;
     * other estimates pass through.
     */
    public installKillEstimateFailure(
        failure: Omit<DisputeSubmissionFailureSpec, "at">
    ): void {
        this.restoreKillEstimateFailure();
        const selector =
            this.sm.stateChannelManagerContract.interface.getFunction(
                "applyDisputeFraudProofs"
            )!.selector;
        this.killEstimateCount = 0;
        this.wrapManagerEstimateGas(
            "killEstimateFailures",
            (estimateGas) => async (tx) => {
                if (String(tx.data).slice(0, 10) !== selector)
                    return estimateGas(tx);
                this.killEstimateCount += 1;
                if (
                    failure.times != null &&
                    this.killEstimateCount > failure.times
                )
                    return estimateGas(tx);
                throw this.submissionFailure(
                    { ...failure, at: "send" },
                    "estimateGas"
                );
            }
        );
    }

    public restoreKillEstimateFailure(): boolean {
        return this.restoreManagerEstimateGas("killEstimateFailures");
    }

    public restoreDisputeFraudProofApplies(): boolean {
        this.fraudProofApplyHold?.release();
        this.fraudProofApplyHold = undefined;
        this.fraudProofApplyFailure = undefined;
        const original = this.stubOriginals.get("disputeFraudProofApplies");
        if (original === undefined) return false;
        const contract = this.sm.stateChannelManagerContract;
        contract.applyDisputeFraudProofs =
            original as typeof contract.applyDisputeFraudProofs;
        this.stubOriginals.delete("disputeFraudProofApplies");
        return true;
    }

    /**
     * Probe on this peer's chain estimates for transactions calling one of
     * `methods` on the manager: each estimate is taken by the real chain
     * (without the signer's headroom), recorded, and answered scaled by
     * `numerator / denominator`. Scaling stands in for an estimator that
     * reports a different figure for the same transaction (a spent-gas
     * estimator answers below the replay requirement, a searching one at or
     * above it); the transaction itself is unchanged and still sent for real
     * by the caller. With `times`, only the first `times` recorded estimates
     * are scaled; later ones are answered real. Other estimates pass through
     * unrecorded.
     */
    public installReplayGasEstimateScale(
        methods: ReplayGasEstimateMethod[],
        numerator: number,
        denominator: number,
        times?: number
    ): void {
        const contract = this.sm.stateChannelManagerContract;
        this.restoreReplayGasEstimateScale();
        const selectors = new Map(
            methods.map((method) => [
                contract.interface.getFunction(method)!.selector,
                method
            ])
        );
        this.recordedGasEstimates.length = 0;
        this.wrapManagerEstimateGas(
            "replayGasEstimates",
            (estimateGas) => async (tx) => {
                const estimate = await estimateGas(tx);
                const method = selectors.get(String(tx.data).slice(0, 10));
                if (method === undefined) return estimate;
                const scaled =
                    times == null || this.recordedGasEstimates.length < times;
                const answer = scaled
                    ? (estimate * BigInt(numerator)) / BigInt(denominator)
                    : estimate;
                this.recordedGasEstimates.push({
                    method,
                    estimate: String(estimate),
                    answer: String(answer)
                });
                return answer;
            }
        );
    }

    public restoreReplayGasEstimateScale(): boolean {
        return this.restoreManagerEstimateGas("replayGasEstimates");
    }

    /**
     * Answer this peer's next `applyDisputeFraudProofs` call that declares a
     * gas limit (tryHandleEvmError's preflight of a mined replay revert) as
     * passed, without running it, so the handler resends; later calls run.
     */
    public installPassedReplayPreflight(): void {
        const provider = this.chainProvider;
        const call = provider.call.bind(provider);
        const selector =
            this.sm.stateChannelManagerContract.interface.getFunction(
                "applyDisputeFraudProofs"
            ).selector;
        let passed = false;
        Reflect.set(
            provider,
            "call",
            async (transaction: TransactionRequest): Promise<string> => {
                if (
                    passed ||
                    transaction.gasLimit == null ||
                    !String(transaction.data).startsWith(selector)
                )
                    return call(transaction);
                passed = true;
                this.replayPreflightsPassed += 1;
                return "0x";
            }
        );
    }

    /**
     * Probe on this peer's chain estimates of a dispute multicall. The
     * all-or-nothing `multicall` estimate is taken for real and recorded with
     * its refusal. The `multicallBestEffortLast` estimate is answered with
     * the least gas at which the best-effort call succeeds: a searching
     * estimator. The search replays the call on the chain. Other estimates
     * pass through unrecorded.
     */
    public installMinimumBestEffortEstimate(): void {
        const contract = this.sm.stateChannelManagerContract;
        this.restoreMinimumBestEffortEstimate();
        const multicall = contract.interface.getFunction("multicall").selector;
        const bestEffort = contract.interface.getFunction(
            "multicallBestEffortLast"
        ).selector;
        this.recordedBestEffortEstimates.length = 0;
        this.wrapManagerEstimateGas(
            "bestEffortEstimates",
            (estimateGas) =>
                async (tx: TransactionRequest): Promise<bigint> => {
                    const selector = String(tx.data).slice(0, 10);
                    if (selector === multicall) {
                        const estimate = estimateGas(tx);
                        const refusal = await estimate.then(
                            () => null,
                            (error: unknown) =>
                                tryDecodeCustomError(error)?.name ??
                                String(error)
                        );
                        this.recordedBestEffortEstimates.push({
                            method: "multicall",
                            refusal,
                            answer:
                                refusal === null ? String(await estimate) : null
                        });
                        return estimate;
                    }
                    if (selector !== bestEffort) return estimateGas(tx);
                    const least = await this.leastSucceedingGas(
                        tx,
                        await estimateGas(tx)
                    );
                    this.recordedBestEffortEstimates.push({
                        method: "multicallBestEffortLast",
                        refusal: null,
                        answer: String(least)
                    });
                    return least;
                }
        );
    }

    /** The least gas limit at which `tx` succeeds on the chain, at most `enough`. */
    private async leastSucceedingGas(
        tx: TransactionRequest,
        enough: bigint
    ): Promise<bigint> {
        const succeeds = (gasLimit: bigint) =>
            this.chainProvider
                .call({ ...tx, from: this.sm.signerAddress, gasLimit })
                .then(
                    () => true,
                    () => false
                );
        let low = 0n;
        let high = enough;
        while (high - low > 1n) {
            const middle = (low + high) / 2n;
            if (await succeeds(middle)) high = middle;
            else low = middle;
        }
        return high;
    }

    public restoreMinimumBestEffortEstimate(): boolean {
        return this.restoreManagerEstimateGas("bestEffortEstimates");
    }

    /**
     * Probe on the local diamond's `verifyOutboundRunAboveAnchor`: the dispute
     * audit's verdict on a posted outbound run, taken between its chain
     * anchor read and its counter check. Every call is counted. `holdFirst`
     * parks the first call until released, so the chain's anchor can move in
     * between; `answerInvalid` answers every call with an invalid run instead
     * of the local verdict.
     */
    public installOutboundRunVerificationProbe(
        holdFirst: boolean,
        answerInvalid: boolean
    ): void {
        this.restoreOutboundRunVerificationProbe();
        const localDiamond = this.sm.diamondStateMachine.localDiamondContract;
        const original = localDiamond.verifyOutboundRunAboveAnchor;
        this.stubOriginals.set("outboundRunVerification", original);
        let release = () => {};
        const gate = holdFirst
            ? new Promise<void>((resolve) => {
                  release = resolve;
              })
            : Promise.resolve();
        const probe: OutboundRunVerificationProbe = {
            calls: 0,
            release: () => release()
        };
        this.outboundRunVerificationProbe = probe;
        localDiamond.verifyOutboundRunAboveAnchor = (async (
            ...args: Parameters<typeof original>
        ) => {
            probe.calls += 1;
            if (probe.calls === 1) await gate;
            if (answerInvalid) return { isValid: false, aboveAnchor: [] };
            return original(...args);
        }) as typeof original;
    }

    public restoreOutboundRunVerificationProbe(): boolean {
        this.outboundRunVerificationProbe?.release();
        this.outboundRunVerificationProbe = undefined;
        const original = this.stubOriginals.get("outboundRunVerification");
        if (original === undefined) return false;
        const localDiamond = this.sm.diamondStateMachine.localDiamondContract;
        localDiamond.verifyOutboundRunAboveAnchor =
            original as typeof localDiamond.verifyOutboundRunAboveAnchor;
        this.stubOriginals.delete("outboundRunVerification");
        return true;
    }

    /**
     * Record-only probe on the manager's `getStateTransitionReplayGas` read:
     * every read is recorded with how it settled and forwarded to the real
     * contract, except the first `failFirst` reads, which reject with
     * REPLAY_GAS_READ_STUB_FAILURE instead of reaching the chain. `hold`
     * parks each read (recorded as pending) until released, before it is
     * forwarded.
     */
    public installReplayGasReadRecorder(
        failFirst: number,
        hold: boolean
    ): void {
        const contract = this.sm.stateChannelManagerContract;
        if (!this.stubOriginals.has("replayGasReads"))
            this.stubOriginals.set(
                "replayGasReads",
                contract.getStateTransitionReplayGas
            );
        const original = this.stubOriginals.get(
            "replayGasReads"
        ) as StateChannelManagerInterface["getStateTransitionReplayGas"];
        this.recordedReplayGasReads.length = 0;
        this.replayGasReadHold?.release();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.replayGasReadHold = hold ? { gate, release, held: 0 } : undefined;
        let failuresRemaining = failFirst;
        contract.getStateTransitionReplayGas = this.asRecordingContractMethod(
            original,
            async (...args: never[]): Promise<bigint> => {
                const entry: RecordedReplayGasRead = {
                    outcome: "pending",
                    replayGas: null
                };
                this.recordedReplayGasReads.push(entry);
                const held = this.replayGasReadHold;
                if (held) {
                    held.held += 1;
                    await held.gate;
                }
                if (failuresRemaining > 0) {
                    failuresRemaining -= 1;
                    entry.outcome = "rejected";
                    throw new Error(REPLAY_GAS_READ_STUB_FAILURE);
                }
                try {
                    const replayGas: bigint = await Reflect.apply(
                        original,
                        contract,
                        args
                    );
                    entry.outcome = "resolved";
                    entry.replayGas = String(replayGas);
                    return replayGas;
                } catch (error) {
                    entry.outcome = "rejected";
                    throw error;
                }
            }
        );
    }

    /** Let every parked replay-gas read (and any later one) through. */
    public releaseReplayGasReads(): boolean {
        const hold = this.replayGasReadHold;
        if (!hold) return false;
        this.replayGasReadHold = undefined;
        hold.release();
        return true;
    }

    public restoreReplayGasReads(): boolean {
        this.releaseReplayGasReads();
        const original = this.stubOriginals.get("replayGasReads");
        if (original === undefined) return false;
        this.sm.stateChannelManagerContract.getStateTransitionReplayGas =
            original as StateChannelManagerInterface["getStateTransitionReplayGas"];
        this.stubOriginals.delete("replayGasReads");
        return true;
    }

    public createRPCMethods(transport: NetworkTransport): StubRpcMethods {
        return new StubRpcMethods(transport, this);
    }

    private trackConfirmationOperation(
        operation: Promise<unknown>,
        blockHash?: Hash
    ): void {
        this.confirmationOperations?.set(operation, blockHash);
        void operation
            .catch(() => undefined)
            .then(() => this.confirmationOperations?.delete(operation));
    }

    /** An open hold that only counts `kind` submissions for `getHeldMembershipReceiptCount`. */
    private countMembershipSubmissions(kind: HeldMembershipReceiptKind) {
        const submissions = this.createRpcHold("exchangeTerms");
        submissions.release();
        this.heldMembershipReceipt = submissions;
        this.heldMembershipReceiptKind = kind;
        return submissions;
    }

    /**
     * Record every provider getLogs span; with `hide` each call answers no
     * logs.
     * One such patch is active at a time - installing a second one resets the
     * recorded spans.
     */
    private patchChainLogQueries(hide: boolean): void {
        const provider = this.chainProvider;
        if (!this.stubOriginals.has("chainLogQueries")) {
            this.stubOriginals.set(
                "chainLogQueries",
                provider.getLogs.bind(provider)
            );
        }
        const original = this.stubOriginals.get(
            "chainLogQueries"
        ) as typeof provider.getLogs;
        this.chainLogQuerySpans = [];
        provider.getLogs = (async (filter) => {
            this.chainLogQuerySpans.push({
                fromBlock:
                    "fromBlock" in filter ? Number(filter.fromBlock) : null,
                toBlock: "toBlock" in filter ? Number(filter.toBlock) : null
            });
            if (hide) return [];
            return original(filter);
        }) as typeof provider.getLogs;
    }

    /** The block this peer executed at `height` of `forkId`. */
    private getExecutedBlockOrThrow(
        forkId: ForkId,
        height: BlockHeight
    ): Block {
        const block = this.executedHistory.getBlock(forkId, height);
        if (!block)
            throw new Error(
                `No executed block at height ${height} of ${forkId}`
            );
        return block;
    }

    /** Replaces an executed block by `copy`, in the archive and in the tail. */
    private replaceExecutedBlock(copy: Block): void {
        const { forkId, height } = copy;
        this.executedHistory.replaceBlock(copy);
        const { storedProofs } = this.sm.storage;
        const stored = storedProofs.get(forkId)!;
        storedProofs.set(forkId, {
            ...stored,
            tail: stored.tail.map((confirmation) =>
                Block.fromBlockConfirmation(confirmation).height === height
                    ? copy.blockConfirmationStruct
                    : confirmation
            )
        });
    }
}

export default StubService;
