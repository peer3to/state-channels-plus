// @spec-test-coverage-ignore: RPC fixture support exercised by owning E2E declarations.
import { EvidenceComparisonRecorder } from "./node/EvidenceComparisonRecorder";
import { LiveBlockRetentionRecorder } from "./node/LiveBlockRetentionRecorder";
import StubRpcMethods from "./StubRpcMethods";
import type { HarnessControlRpcShape } from "../../HarnessControlRpc";
import {
    failedChainRead,
    interceptLocalGenesisHook,
    localExecutorConnection
} from "../chainReads/ChainReadsService";
import { doesMulticallCarry } from "../chainReads/multicallCalls";
import { recoverSigner } from "@/cache";
import Clock from "@/Clock";
import type DisputeBuilder from "@/disputeManager/DisputeBuilder";
import type {
    DisputeBundle,
    SentBundle
} from "@/disputeManager/DisputeBundleSender";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import MultiRpcProvider from "@/evm/p2pRuntime/rpcNodes/MultiRpcProvider";
import {
    isRevert,
    type NodeSocket
} from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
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
import { type SyncRequest } from "@/rpc/network/services/spectate/syncMessages";
import {
    type SyncResult,
    SyncVerdict
} from "@/rpc/network/services/spectate/syncVerdict";
import { deserializeRpcFrame } from "@/rpc/Rpc";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import type MembershipService from "@/stateManager/membership/MembershipService";
import type StateManager from "@/stateManager/StateManager";
import type AValidationStrategy from "@/stateManager/validationStrategy/AValidationStrategy";
import { getProofBytes } from "@/stateProof/ProofBuilder";
import type { StateProofModule } from "@/stateProof/StateProofModule";
import type { JoinRecord } from "@/storage/ForceJoinStorage";
import { BlockOrigin, type QueuedBlockEntry } from "@/storage/QueueStorage";
import type NetworkTransport from "@/transport/NetworkTransport";
import {
    BlockValidationResult,
    earliestTimeoutTimestamp,
    type Status
} from "@/types";
import type {
    Address,
    BlockHeight,
    Bytes,
    ChannelId,
    ForkId,
    Hash,
    Timestamp
} from "@/types/types";
import {
    Codec,
    type CustomEvmError,
    DetachedPromises,
    getChecksumAddress,
    LocalDiscoveryServer,
    sleep,
    tryDecodeCustomError,
    Type
} from "@/utils";
import { type ChannelKey, channelKey } from "@/utils/channelKey";
import { errorMessage } from "@/utils/errorMessage";
import type { RaceConditionErrorName } from "@/utils/evmErrorHandler";
import { Mutex } from "@/utils/Mutex";
import type { TimeoutManager } from "@/utils/TimeoutManager";
import * as factory from "@test/factory";
import { signBlockVariant } from "@test/fixtures/QueueAdmissionFixture";
import type { StateChannelManagerInterface } from "@typechain-types";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import {
    type BlockTag,
    type BytesLike,
    dataSlice,
    getBytes,
    hexlify,
    id,
    type Interface,
    JsonRpcApiProvider,
    makeError,
    type Log,
    toQuantity,
    type TransactionRequest,
    type TransactionResponse,
    Wallet,
    ZeroAddress
} from "ethers";
import { AsyncLocalStorage } from "node:async_hooks";
import WebSocket, { WebSocketServer } from "ws";

// `NetworkTransport` is used both for `createRPCMethods` and the captured transport.

/** One warning of the participant-timeout service, with the check it names. */
export type ParticipantTimeoutWarning = {
    message: string;
    forkId?: string;
    blockHeight?: number;
    participantAddress?: string;
};

export type BlockWorkHoldPoint =
    | "queueDequeue"
    /** the drains and the queue timeouts: no entry leaves the queue */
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
    | "auditingDataBuild"
    | "stateProofBuilds"
    | "authorOnlySignatures"
    | "completeWithGenesis"
    | "discoveryJoinHold"
    | "auditingDataRebuild"
    | "snapshotPostSend"
    | "adoptionPostFailure"
    | "underfundedReducePost"
    | "underfundedReduceSends"
    | "minedReduceFailure"
    | "expiredCalldataPost"
    | "broadcast"
    | "calldataPosting"
    | "undecodableUnfinalizedBlock"
    | "invalidBlockStructurePredicate"
    | "pendingInboundInclusion"
    | "inboundMessageRefusal"
    | "selectiveDisconnect"
    | "recordBlacklists"
    | "spectateCreateRpcMethods"
    | "heldSpectateCreateRpcMethods"
    | "joinSignatureCreateRpcMethods"
    | "disputeAckCreateRpcMethods"
    | "postStateSnapshotWait"
    | "unsafeSetLatestState"
    | "blockedInitHandshake"
    | "captureInitHandshake"
    | "initHandshakeCreateRpcMethods"
    | "maybePostBlockOnChain"
    | "stateManagerAbort"
    | "snapshotUpdatedEvents"
    | "inboundMessageEvents"
    | "inboundMessageStorage"
    | "disputeCommittedEvents"
    | "calldataPostedEvents"
    | "contractLogs"
    | "disputeInitiation"
    | "disputeAudits"
    | "reducedCommitEvents"
    | "finalDisputeEvents"
    | "reduce"
    | "reductionSimulation"
    | "finalDisputePreparation"
    | "spectateSync"
    | "spectateExactRecoverySync"
    | "pausedReduction"
    | "pausedReductionKillPeriod"
    | "constructDisputeSlashRead"
    | "constructDisputeEntry"
    | "replayGasEstimates"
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
    | "reductionAdmissionCaller"
    | "reductionObservedAttempt"
    | "reductionSubmitMulticall"
    | "denyTurn"
    | "ingestConfirmations"
    | "networkConfirmations"
    | "spectateSyncApplication"
    | "latestStateAudit"
    | "eventLogs"
    | "chainLogQueries"
    | "onChainSlashesRead"
    | "disputeCommittedHandler"
    | "inboundMessagesProcessedHandler"
    | "chainSlashedHandler"
    | "disputeKilledHandler"
    | "disputeCommittedHandling"
    | "disputeLogQueries"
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
    | "openingSubmission"
    | "openingSimulation";

/** A follow or unfollow call of the runtime's chain access: the contract in lower case and the channel's key. */
export type RecordedChainFollow = {
    call: "follow" | "unfollow";
    contract: string;
    channelKey: ChannelKey;
};

/** A replay of a failed membership submission: the block its receipt named, and the block tag the replay ran at (null for latest). */
export type RecordedMembershipReplay = {
    receiptBlock: number | null;
    blockTag: BlockTag | null;
};

/**
 * What a peer emitted since `recordSyncEmissions`: each block confirmation
 * it broadcast, each status and installed-state announcement, the digest
 * of each message its signer signed (a block signature signs the block
 * hash) and the hash of each block it reported processed
 * (`onBlockConfirmationProcessed`).
 */
export type SyncEmissionRecords = {
    broadcasts: {
        height: number;
        hash: string;
        isSignedBySelf: boolean;
        /** the author signature the confirmation carries */
        originalSignature: string;
        confirmationSignatures: string[];
    }[];
    statusChanges: [Status, Status][];
    setStates: number;
    signedDigests: string[];
    processedBlocks: string[];
};

/**
 * A stored-block merge this peer ran since `recordStoredMerges`: the
 * merged block's hash and the merge's verdict (`BlockValidationResult`
 * name; null when the block is not stored).
 */
export type StoredMergeRecord = { blockHash: string; result: string | null };

/** A retained-slash check the event handler ran: the fork it checked and whether it settled. */
export type RetainedSlashCheck = { forkId: ForkId; isSettled: boolean };

/**
 * A transaction this peer's signer handed to block production
 * (`BlockProductionService.playTransaction`) since `recordPlayedTransactions`:
 * the fork and height it was stamped with.
 */
export type PlayedTransactionRecord = {
    forkId: string;
    transactionCnt: number;
};

/**
 * A growth snapshot post a peer ran since `recordFinalSnapshotPosts`
 * (`StateManager.postGrowthSnapshot`): whether it is still on its way,
 * resolved (a chain refusal ends it quietly) or rejected, and a rejection's
 * custom error name and message.
 */
export type FinalSnapshotPostRecord = {
    outcome: "pending" | "resolved" | "rejected";
    refusal: string | null;
    message: string | null;
};

/** The payload of a sync's answer, with the request it answers. */
export type SyncApplication = {
    peerAddress: string;
    syncRequest: SyncRequest;
    encodedSyncPayload: Bytes;
};

/** What a stub does around each of this peer's own syncs (`StubService.addSyncHook`). */
export type SyncHook = {
    /** the sync started, inside its `requestSync` call before any wait */
    onStart?: (timeoutMs: number) => void;
    /** an answer with a payload arrived; a returned result ends the sync with it unchecked */
    beforeApplication?: (
        application: SyncApplication
    ) => Promise<SyncResult | undefined>;
    /** the payload was checked, dry-run and merged (or refused); the sync has not returned yet */
    afterApplication?: (
        application: SyncApplication,
        result: SyncResult
    ) => Promise<void>;
};

/** One tail block of a sync's dry run (`recordStagedSyncReplay`). */
export type StagedSyncReplayRecord = {
    blockHash: string;
    height: number;
    /** the hash the dry-run proof held at the block's height right before the block ran */
    storedHashBefore: string | null;
    /** the snapshot the block's state transition assembled; null when no transition assembled one */
    assembledSnapshotHash: string | null;
    isAccepted: boolean;
};

/** How a recorder runs one dispute bundle it intercepted (`interceptBundleSends`). */
type InterceptedBundle = {
    /** what is sent */
    bundle: DisputeBundle;
    /**
     * the bundle is about to be broadcast, or the chain refused it before:
     * a bundle that fails earlier was never sent
     */
    onAttempted: () => void;
    /** the bundle is built, its gas not estimated yet */
    beforeEstimate?: () => Promise<void>;
    /** the bundle passed its estimate and is about to be broadcast */
    beforeBroadcast: (gasLimit: bigint | null) => Promise<void>;
    /** nothing is broadcast: a stand-in lands, or fails as named */
    standIn?: { failure?: DisputeSubmissionFailureSpec };
    /** the chain (or the stand-in) answered: the calls it refused, by their index */
    onAnswer: (refusals: { index: number; error: CustomEvmError }[]) => void;
    /** the send or the reading of its answer failed */
    onError: (error: unknown) => void;
};

/** The dispute bundles a recorder intercepts, and how it runs each. */
type BundleInterceptor = {
    isIntercepted: (bundle: DisputeBundle) => boolean;
    begin: (bundle: DisputeBundle) => InterceptedBundle;
};

/** The peer's view of a sync's fork (`observeSync`), before or after it. */
export type SyncView = {
    forkId: ForkId;
    status: Status;
    vmState: string;
    finalized: { hash: string; height: number } | null;
    proof: string | null;
    latestHeight: number | null;
};

/** What one real sync observed in its own host call (`observeSync`). */
export type SyncObservation = {
    result: SyncResult;
    rejections: string[];
    /** the first height of each incoming run that conflicts with the retained history */
    conflictHeights: number[];
    /** each tail block the dry run took: the pipeline's answer and the dry-run proof's tip after it */
    replay: {
        isAccepted: boolean;
        tipHeight: number | null;
    }[];
    blacklisted: boolean;
    emissions: SyncEmissionRecords;
    before: SyncView;
    after: SyncView;
};

/** How a node answers a reduction call, without revert data: its internal error, or out of gas at its call gas cap. */
export type ReductionNodeFailure = "internalError" | "outOfGas";

export type HeldLobbyReplyKind = "pick" | "commit";
export type HeldNegotiationReplyKind = "exchangeTerms" | "openProposal";
export type HeldMembershipReceiptKind = "joinChannel" | "topUpBalance";
/**
 * How the admission observation fails the chain membership read: a chain
 * read with no answer (a provider failure), or an internal failure.
 */
export type MembershipReadFailure = "chainRead" | "internal";
/** The initial-sync deadline, armed once at the first peer connection to an open channel, or at its opening. */
export const INITIAL_SYNC_DEADLINE_TASK = "InitialSync - deadline";
/** The time for a first peer to connect, armed when a peer without one sees the channel open. */
export const INITIAL_SYNC_CONNECTION_TASK = "InitialSync - connection deadline";

export const INJECTED_MEMBERSHIP_INTERNAL_FAILURE =
    "Injected internal membership read failure";
/** How {@link StubService.stubThrowSyncApplication} fails an application. */
export type SyncApplicationFailure = "chainRead" | "internal";
export const INJECTED_SYNC_APPLICATION_FAILURE =
    "stubbed sync application failure";
export const INJECTED_SYNC_APPLICATION_CHAIN_READ_FAILURE =
    "Injected sync application provider failure";
/** The chain read {@link StubService.observeAdmission} fails with `failMembership: "chainRead"`. */
export const INJECTED_MEMBERSHIP_CHAIN_READ_FAILURE =
    "Injected membership provider failure";
/** The chain read {@link StubService.stubFailDisputedForkChecks} fails. */
export const STUBBED_DISPUTED_FORK_CHECK_FAILURE =
    "stubbed disputed-fork check failure";
/** The chain read {@link StubService.stubFailKillPeriodReads} fails. */
export const STUBBED_KILL_PERIOD_READ_FAILURE =
    "stubbed kill-period read failure";

/** How {@link StubService.failMembershipReceipt} fails a membership submission. */
export type MembershipReceiptFailure = {
    /** Fail only the first submission; later ones run for real. */
    once?: boolean;
    /** The replay runs the same call on the real chain instead of reverting with no data. */
    isReplayPassing?: boolean;
    /** The failed receipt names the chain's block at the failure. */
    isReceiptBlockNamed?: boolean;
};
/** Which of a connect's opened-status reads a hold parks. */
export type HeldOpenedStatusRead = "first" | "second";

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
        | "joinSendAfterEstimate"
        | "finalSnapshotPostPreparation"
        | "finalSnapshotPostSettlement";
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
    /** Inner call names when `method` is `multicallIndependent`, in order. */
    innerMethods: string[];
    /** `encodedDispute` carried by the uploaded dispute confirmation. */
    encodedDispute: string;
    /** Auditing data uploaded alongside the dispute, encoded, or null. */
    encodedAuditingData: string | null;
    /** Participants of the fraud proofs bundled by `applyFraudProofs`. */
    fraudProofParticipants: string[];
    /** Gas limit the transaction was sent with, or null while it was not sent. */
    gasLimit: string | null;
    /** Set once the sender read from the answer that the upload landed. */
    waited: boolean;
    /** Custom error the chain (or an injected failure) refused the upload with, or null. */
    revert: RecordedRevert | null;
};

/**
 * How the recorder rewrites the upload call of a forwarded dispute bundle so
 * the chain refuses it: `unhandledCustomError` names no disputer, refused with
 * ErrorDisputerNotMsgSender, a custom error no dispute handler takes;
 * `emptyRevert` is the manager's own `multicall` selector without arguments,
 * whose argument decoding reverts without data; `reasonStringRevert` is the
 * manager's `depositAssetsComposable`, which only the manager itself may
 * call, so it reverts with a reason string (`Error(string)`).
 */
export type RefusedUploadKind =
    | "unhandledCustomError"
    | "emptyRevert"
    | "reasonStringRevert";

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
    if (error === undefined) return null;
    const decoded = tryDecodeCustomError(error);
    return (
        decoded && {
            name: decoded.name,
            args: decoded.errorDescription.args.map(String)
        }
    );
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
     * With `at: "wait"`, tryHandleEvmError's preflight of the failed
     * submission passes, so it resends the submission through the signer.
     */
    preflightPasses?: boolean;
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

export type HeldCallState = {
    /** Callers parked at the hold so far. */
    entered: number;
    released: boolean;
    gate: Promise<void>;
    release: () => void;
};

export type RecordedFraudProofApply = {
    /** Participants named by the applied dispute fraud proofs. */
    participants: string[];
    /** Gas limit the transaction was sent with, or null while it was not sent. */
    gasLimit: string | null;
    /** Failure message from the send or from `wait()`, or null when it landed. */
    error: string | null;
    /**
     * Custom-error name decoded from that failure, when there was one; for a
     * mined revert, from the replay of the same call.
     */
    customError: string | null;
    /** Set once the sender read from the answer that the kill landed. */
    waited: boolean;
};

/** Manager methods whose sends carry a fraud-proof replay. */
export type ReplayGasEstimateMethod =
    | "multicallIndependent"
    | "applyDisputeFraudProofs";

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

/** Message of the failed read holdReductionGenesisApplication injects. */
export const REDUCTION_GENESIS_READ_FAILURE =
    "Stubbed reduction genesis read failure";

/** Message of the failed latest-block read stubReplayGasBlockRead injects. */
export const BLOCK_READ_STUB_FAILURE = "stubbed block read failure";

export type PausedConstructDisputeStatus = {
    /** Calls parked at the held boundary so far. */
    entered: number;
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

// the unpatched clock read, captured once so a held offset never restores another patch
const realClockTimeInSeconds = Clock.getTimeInSeconds;

/** One recorded sync: its responder and the forks its dispute windows named. */
export type SyncReductionWindow = {
    responder: string;
    latestForkId: ForkId;
    milestoneCount: number;
    synced: boolean;
    suppliedForks: ForkId[];
    reductionForks: ForkId[];
};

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
    private restoreFinalityReads?: () => void;
    private restoreSyncRejections?: () => void;
    private restoreClockOffset?: () => void;
    /** Reasons passed to the real sync rejection handler. */
    private syncRejectionReasons: string[] = [];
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
    /** The follow and unfollow calls of the runtime's chain access, in call order. */
    private chainFollows: RecordedChainFollow[] = [];
    private restoreChainFollowRecording?: () => void;
    private chainMembershipReadCount = 0;
    private restoreChainMembership?: () => void;
    /** Answers of the recorded `isSignerOnChain` reads, in settle order. */
    private signerOnChainAnswers: boolean[] = [];
    private membershipDropCount = 0;
    private failedSignerOnChainReads = 0;
    private heldParticipantChecks?: {
        entered: number;
        /** One answer resolver per parked check, oldest first. */
        parked: ((answer: ParticipantCheckAnswer) => void)[];
    };
    private restoreParticipantCheck?: () => void;
    private servedWindowHold?: HeldRpcReply;
    private restoreServedWindow?: () => void;
    private syncInstallHold?: HeldRpcReply;
    private stagedCommitEffectHold?: HeldRpcReply;
    private restoreStagedCommitEffects?: () => void;
    // accepted discovery sockets this realm's listeners stopped reading
    private heldAcceptedSockets: WebSocket[] = [];
    // listener port -> the listener read at that port; a closed listener
    // has no address left to match
    private readonly listenersByPort = new Map<number, WebSocketServer>();
    // listener ports one peer's registry announcements carried while observed
    private discoveryAnnouncements?: { ports: number[]; restore: () => void };
    private restoreSyncInstall?: () => void;
    // the proof growth's final snapshot posts run since recorded (`recordFinalSnapshotPosts`)
    private finalSnapshotPostRecords: FinalSnapshotPostRecord[] = [];
    private restoreFinalSnapshotPostRecorder?: () => void;
    private finalSnapshotPostPreparationHold?: HeldRpcReply;
    private restoreFinalSnapshotPostPreparation?: () => void;
    private finalSnapshotPostSettlementHold?: HeldRpcReply;
    private restoreFinalSnapshotPostSettlement?: () => void;
    private restoreSyncReductionRecorder?: () => void;
    private syncReductionWindows: SyncReductionWindow[] = [];
    private blockWorkRelease?: () => void;
    private blockWorkRestore?: () => void;
    // Double-signature handler log entries recorded while forwarding them.
    private doubleSignatureLogObservation?: {
        entries: DoubleSignatureLogEntry[];
        restore: () => void;
    };
    // Restores the real blacklist write after an injected failure.
    private restoreBlacklistWrite?: () => void;
    private disputeParticipationObservation?: {
        attempts: number;
        refusals: number;
        restore: () => void;
    };
    // the participant-timeout service's warnings since observation began,
    // each forwarded to its logger
    private participantTimeoutWarnings?: {
        entries: ParticipantTimeoutWarning[];
        restore: () => void;
    };
    private admissionObservation?: {
        completedIntakes: number;
        completedSyncs: number;
        provenSources: number;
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
    private restoreOnChainSlashesRecovery?: () => void;
    readonly stubOriginals = new Map<StubKey, unknown>();
    /** Set by the record-dispute-ack stub when its method fires. */
    disputeAckRequestCalled = false;
    /** Set by the record-unsafe-set-latest-state stub when an install runs. */
    unsafeSetLatestStateCalled = false;
    /** Set by the recording spectate guard when it blocks an RPC. */
    spectateGuardBlocked = false;
    /** Transport captured by the init-handshake capture stub (pre-handshake). */
    capturedInitHandshakeTransport?: NetworkTransport;
    /** Opening submissions parked by the hold stub, released together. */
    heldOpeningSubmissions: (() => void)[] = [];
    /** Decoded contract error names of opening steps the chain rejected. */
    openingSubmissionRejections: string[] = [];
    /** Hashes of the opening transactions sent while the opening hold stub is set. */
    openingTransactionHashes: string[] = [];
    /** The opening step the hold stub parks; none after its release. */
    openingHoldStep?: "send" | "simulate";
    /** Deadline the short-opening-deadline stub gave this proposer's terms. */
    shortOpeningDeadline: Timestamp | null = null;
    /** Real init-handshake calls observed by the counting wrapper. */
    private queueProbeHold?: HeldRpcReply & {
        completed: number;
        proven: number;
    };
    private restoreQueueProbe?: () => void;
    /** Removes the hook `stubRecordSpectateSync` reads each request's timeout with. */
    removeSyncStartHook?: () => void;
    /** What stubs do around this peer's own syncs (`addSyncHook`). */
    private syncHooks?: Set<SyncHook>;
    private timeoutBuildHold?: HeldRpcReply;
    private restoreTimeoutBuild?: () => void;
    private restoreChainReads?: () => void;
    // delays the join service armed its pending-set read rechecks with
    private pendingReadRechecks: number[] = [];
    private restorePendingReadRechecks?: () => void;
    private restoreBlockchainTimeReads?: () => void;
    // fork ids (as strings) of the dispute requests the dispute manager received since they were recorded
    private disputeRequests: string[] = [];
    private restoreDisputeRequests?: () => void;
    // each retained-slash check the event handler ran since it was recorded: its fork and whether it settled
    private retainedSlashChecks: RetainedSlashCheck[] = [];
    private restoreDisputedForkChecks?: () => void;
    private playedTransactions: PlayedTransactionRecord[] = [];
    private restorePlayedTransactionRecorder?: () => void;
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
    // the stored-block merges this peer ran since recorded (`recordStoredMerges`)
    private storedMergeRecords: StoredMergeRecord[] = [];
    private restoreStoredMergeRecorder?: () => void;
    // what this peer emitted since recorded: each block confirmation it
    // broadcast (with whether it carries this peer's signature), each status
    // announcement, each installed-state announcement, each signed digest
    // and each block reported processed
    private syncEmissionRecords: SyncEmissionRecords = {
        broadcasts: [],
        statusChanges: [],
        setStates: 0,
        signedDigests: [],
        processedBlocks: []
    };
    private restoreSyncEmissionRecorder?: () => void;
    private syncAtomicEntryHold?: HeldRpcReply;
    private syncPersistenceRecords: SyncVerdict[] = [];
    private stagedSyncReplayRecords: StagedSyncReplayRecord[] = [];
    // the view at each abort event since recorded (`recordAbortViews`)
    private abortViews: Promise<SyncView>[] = [];
    private restoreAbortViewRecorder?: () => void;
    private restoreSyncAtomicEntry?: () => void;
    private deliveredReducedResultEvents?: Promise<number>;
    // restores the proof module's sync byte limit (`stubSyncProofBytesBelowOwnProof`)
    private restoreSyncProofBytesLimit?: () => void;
    private syncApplicationObservation = { thrown: 0 };
    private restoreSyncApplication?: () => void;
    // reads of the stubbed chain method: rejected, then passed through
    private chainReadObservation = { failed: 0, passed: 0 };
    private restoreChainCallBlockRecording?: () => void;
    // [function name, the block tag of the eth_call, the newest block the light
    // client had accepted from its node's push when the call was sent (null
    // without a light client)] of each recorded chain call
    private chainCallBlocks: [string, unknown, number | null][] = [];
    private restoreReductionCallFailures?: () => void;
    // reduceAndFinalize calls the node answered with its internal error
    private reductionCallObservation = { failed: 0 };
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
    /** The height each counted onSpectateRequest named; null for an open-ended request. */
    spectateRequestedHeights: (number | null)[] = [];
    /** The addresses this peer blacklisted while the blacklist recorder runs, in order. */
    recordedBlacklists: Address[] = [];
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
    /** The suppressed tasks of the record stub, in order, until run. */
    readonly suppressedScheduledTasks: (() => void | Promise<void>)[] = [];
    /** Event arg-tuples captured by the hold-event stubs. */
    readonly heldSnapshotUpdatedArgs: unknown[][] = [];
    readonly heldDisputeCommittedArgs: unknown[][] = [];
    readonly heldInboundMessageArgs: unknown[][] = [];
    /** onInboundMessage arg-tuples held by the inbound-storage hold stub. */
    readonly heldInboundStorageArgs: Parameters<
        StateManager["onInboundMessage"]
    >[] = [];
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
    // the held dispute handlings fail instead of running the real handler
    private failHeldDisputeCommitted = false;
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
    /** Final dispute events held by `stubHoldFinalDisputeCommittedEvents`. */
    readonly heldFinalDisputeArgs: unknown[][] = [];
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
    private restoreDisputeSubmissionRecorder?: () => void;
    /** Applies seen by the dispute-fraud-proof apply probe (newest last). */
    readonly recordedFraudProofApplies: RecordedFraudProofApply[] = [];
    /** Gate the apply probe parks sends on, when installed. */
    fraudProofApplyHold?: DisputeSubmissionHold;
    private restoreFraudProofApplyRecorder?: () => void;
    /** The recorders of this peer's dispute bundles (`interceptBundleSends`). */
    private bundleInterceptors?: Set<BundleInterceptor>;
    /** Estimates seen by the replay-gas estimate probe (newest last). */
    readonly recordedGasEstimates: RecordedGasEstimate[] = [];
    /** The local outbound-run verdict probe, when installed. */
    outboundRunVerificationProbe?: OutboundRunVerificationProbe;
    /** Reads seen by the replay-gas read probe (newest last). */
    readonly recordedReplayGasReads: RecordedReplayGasRead[] = [];
    /** Gate the replay-gas read probe parks reads on, when installed. */
    replayGasReadHold?: DisputeSubmissionHold;
    /** Incremented per kill skipped by the suppress-kill stub. */
    suppressedDisputeKillCount = 0;
    // dispute audits recorded (not run) by stubRecordDisputeAudits
    recordedDisputeAuditCount = 0;
    /** The disputer of every dispute audited since `stubRecordAuditedDisputers`. */
    auditedDisputers: string[] = [];
    // full state-proof builds counted by stubCountStateProofBuilds
    stateProofBuildCount = 0;
    // reductionManager.completeWithGenesis calls counted by stubCountCompleteWithGenesis
    completeWithGenesisCount = 0;
    // gasLimitFor block reads answered by stubReplayGasBlockRead
    replayGasBlockReadsStubbed = 0;
    // replay preflights answered as passed by stubPassReplayPreflight
    replayPreflightsPassed = 0;
    /** The state the state-mutex hold installed, while it is held. */
    stateMutexStateHold?: StateMutexStateHold;
    /** State for the dispute-audit hold before its latest-state checks. */
    heldLatestStateAudit?: HeldCallState;
    heldAuditingDataRebuild?: HeldCallState;
    /** Audit proof walks parked by the proof-walk hold, by their proof's latest block hash. */
    readonly heldProofWalks: {
        latestBlockHash: string;
        release: () => void;
    }[] = [];
    /** State for the hold on this peer's snapshot post at its send. */
    heldSnapshotPostSend?: HeldCallState;
    /** The first parked send's custom revert name once released, or null when it was mined. */
    snapshotPostSendOutcome?: Promise<string | null>;
    /** Call names of every multicall this peer sent while the adoption-post failure stub was installed. */
    recordedMulticallNames: string[][] = [];
    /** Hashes of this peer's reduce transactions while the underfunded-reduce stub was installed. */
    reduceSendHashes: string[] = [];
    /** Resolvers waiting for the first parked latest-state audit. */
    private readonly heldLatestStateAuditWaiters: (() => void)[] = [];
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
    /** The passing replays of the failed submissions `failMembershipReceipt` made, in order. */
    private membershipReplays: RecordedMembershipReplay[] = [];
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
        const info = logger.info.bind(logger);
        const observation = {
            attempts: 0,
            refusals: 0,
            restore: () => {
                manager.dispute = dispute;
                logger.info = info;
            }
        };
        manager.dispute = async (...args) => {
            observation.attempts++;
            return dispute(...args);
        };
        logger.info = (...args) => {
            if (args[0] === "dispute: signer cannot participate in dispute")
                observation.refusals++;
            return info(...args);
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
            refusals: this.disputeParticipationObservation?.refusals ?? 0,
            status: this.sm.status,
            disposed: this.sm.isDisposed,
            didDispute: this.sm.storage.disputes.didIDispute(this.sm.forkId)
        };
    }

    public restoreDisputeParticipationObservation(): void {
        this.disputeParticipationObservation?.restore();
        this.disputeParticipationObservation = undefined;
    }

    /** Record the participant-timeout service's warnings, forwarding each. */
    public observeParticipantTimeoutWarnings(): void {
        this.restoreParticipantTimeoutWarnings();
        // the service's logger is private
        const logger = this.sm.participantTimeoutService["logger"];
        const warn = logger.warn.bind(logger);
        const entries: ParticipantTimeoutWarning[] = [];
        logger.warn = (message, ...meta) => {
            const fields = (meta[0] ?? {}) as Record<string, unknown>;
            entries.push({
                message: String(message),
                forkId:
                    fields.forkId === undefined
                        ? undefined
                        : String(fields.forkId),
                blockHeight:
                    fields.blockHeight === undefined
                        ? undefined
                        : Number(fields.blockHeight),
                participantAddress:
                    fields.participantAddress === undefined
                        ? undefined
                        : String(fields.participantAddress)
            });
            return warn(message, ...meta);
        };
        this.participantTimeoutWarnings = {
            entries,
            restore: () => {
                logger.warn = warn;
            }
        };
    }

    public getParticipantTimeoutWarnings(): ParticipantTimeoutWarning[] {
        return [...(this.participantTimeoutWarnings?.entries ?? [])];
    }

    public restoreParticipantTimeoutWarnings(): void {
        this.participantTimeoutWarnings?.restore();
        this.participantTimeoutWarnings = undefined;
    }

    public observeAdmission(
        options: {
            source?: Address;
            holdGossip?: boolean;
            holdMembership?: boolean;
            failMembership?: MembershipReadFailure;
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
        const read = chain.readChainMembership.bind(chain);
        const participants = machine.getParticipants.bind(machine);
        const broadcast = router.broadcastRpc.bind(router);
        const request = router.sendRpcRequest.bind(router);
        const getProvenFork = queue["getProvenFork"].bind(queue);
        let releaseMembership: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            releaseMembership = resolve;
        });
        if (!options.holdMembership) releaseMembership();
        const observation = {
            completedIntakes: 0,
            completedSyncs: 0,
            provenSources: 0,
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
                queue["getProvenFork"] = getProvenFork;
                queues.createEntry = createEntry;
                chain.readChainMembership = read;
                machine.getParticipants = participants;
                router.broadcastRpc = broadcast;
                router.sendRpcRequest = request;
            }
        };
        this.admissionObservation = observation;
        queue["getProvenFork"] = async (source, block) => {
            try {
                const provenForkId = await getProvenFork(source, block);
                if (provenForkId === block.forkId) observation.provenSources++;
                return provenForkId;
            } finally {
                observation.completedSyncs++;
            }
        };
        queues.createEntry = (...args) => {
            const entry = createEntry(...args);
            const { origin } = args[1];
            // Like completedIntakes, a source filter counts only that sender's
            // entries: concurrent copies from honest participants are not
            // the observed source's admission.
            if (
                origin === BlockOrigin.NETWORK &&
                (!options.source ||
                    (args[1].origin === BlockOrigin.NETWORK &&
                        args[1].senderAddress === options.source))
            )
                observation.networkEntries++;
            if (origin === BlockOrigin.CALLDATA) observation.calldataEntries++;
            if (origin === BlockOrigin.PROOF) {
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
        chain.readChainMembership = async (...args) => {
            observation.chainReads++;
            if (options.failMembership === "chainRead")
                throw failedChainRead(
                    new Error(INJECTED_MEMBERSHIP_CHAIN_READ_FAILURE)
                );
            if (options.failMembership === "internal")
                throw new Error(INJECTED_MEMBERSHIP_INTERNAL_FAILURE);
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
            provenSources: observation?.provenSources ?? 0,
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
        ) as (...args: unknown[]) => Promise<boolean>;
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
                refusal: { custom: { name: string } | null },
                ...rest: unknown[]
            ) => {
                this.restoreJoinRetryDecision?.();
                this.joinRetryDecisionRefusals.push(
                    refusal.custom?.name ?? null
                );
                hold.entered += 1;
                await hold.gate;
                return decide.call(joinService, prepared, refusal, ...rest);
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

    /**
     * Runs `hook` around each of this peer's own syncs until the returned
     * function removes it. The hooks of several stubs run in the order they
     * were added and are removed on their own.
     */
    public addSyncHook(hook: SyncHook): () => void {
        const hooks = (this.syncHooks ??= this.installSyncHooks());
        hooks.add(hook);
        return () => {
            hooks.delete(hook);
        };
    }

    /** Wraps the real sync and its first payload check once, for the runtime's life. */
    private installSyncHooks(): Set<SyncHook> {
        const hooks = new Set<SyncHook>();
        const spectate = this.p2pManager.localRpc.spectateService;
        const verifier = spectate["verifier"];
        const sync = spectate["sync"];
        const verify = verifier.verify;
        const context = new AsyncLocalStorage<{
            application?: SyncApplication;
        }>();
        // on its caller's `this`: a view over the live service
        // (`spectateAnsweredWith`) runs this too, with its own answer
        spectate["sync"] = function (
            this: SpectateService,
            peerAddress,
            syncRequest,
            timeoutMs
        ) {
            for (const hook of hooks) hook.onStart?.(timeoutMs);
            const state: { application?: SyncApplication } = {};
            return context.run(state, async () => {
                const result = await sync.call(
                    this,
                    peerAddress,
                    syncRequest,
                    timeoutMs
                );
                if (state.application)
                    for (const hook of [...hooks])
                        await hook.afterApplication?.(
                            state.application,
                            result
                        );
                return result;
            });
        };
        verifier.verify = async (
            peerAddress,
            syncRequest,
            encodedSyncPayload
        ) => {
            const application = {
                peerAddress,
                syncRequest,
                encodedSyncPayload
            };
            const state = context.getStore();
            if (state) state.application = application;
            for (const hook of [...hooks]) {
                const result = await hook.beforeApplication?.(application);
                if (result) return result;
            }
            return verify.call(
                verifier,
                peerAddress,
                syncRequest,
                encodedSyncPayload
            );
        };
        return hooks;
    }

    /** Records the reason of each sync that rejected its peer; the peer is still punished. */
    public recordSyncRejections(): void {
        this.restoreSyncRejections?.();
        const service = this.p2pManager.localRpc.spectateService;
        const original = service["onRejected"].bind(service);
        this.syncRejectionReasons = [];
        this.restoreSyncRejections = () => {
            service["onRejected"] = original;
        };
        service["onRejected"] = (peerAddress, reason) => {
            this.syncRejectionReasons.push(reason);
            return original(peerAddress, reason);
        };
    }

    public restoreRecordedSyncRejections(): string[] {
        this.restoreSyncRejections?.();
        this.restoreSyncRejections = undefined;
        return [...this.syncRejectionReasons];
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

    public restoreChainCalls(): void {
        this.restoreChainCallRecording?.();
        this.restoreChainCallRecording = undefined;
    }

    /** Record each follow and unfollow call of the runtime's chain access; each still runs. */
    public recordChainFollows(): void {
        this.restoreChainFollows();
        const provider = this.chainProvider;
        if (!(provider instanceof MultiRpcProvider))
            throw new Error("Expected the runtime RPC node provider");
        const { followChannel, unfollowChannel } = provider;
        this.chainFollows = [];
        this.restoreChainFollowRecording = () => {
            provider.followChannel = followChannel;
            provider.unfollowChannel = unfollowChannel;
        };
        provider.followChannel = (contract, channelId) => {
            this.chainFollows.push({
                call: "follow",
                contract: contract.toLowerCase(),
                channelKey: channelKey(channelId)
            });
            followChannel.call(provider, contract, channelId);
        };
        provider.unfollowChannel = (contract, channelId) => {
            this.chainFollows.push({
                call: "unfollow",
                contract: contract.toLowerCase(),
                channelKey: channelKey(channelId)
            });
            unfollowChannel.call(provider, contract, channelId);
        };
    }

    public getRecordedChainFollows(): RecordedChainFollow[] {
        return [...this.chainFollows];
    }

    public restoreChainFollows(): void {
        this.restoreChainFollowRecording?.();
        this.restoreChainFollowRecording = undefined;
    }

    public restoreSyncFinalityReads(): void {
        this.restoreFinalityReads?.();
        this.restoreFinalityReads = undefined;
    }

    // counts the multicalls that read the chain's participants
    // (`getOnChainParticipantUnion`); `hold` parks each until the restore
    public recordChainMembershipReads(hold = false): void {
        const contract = this.sm.stateChannelManagerContract;
        const { multicall } = contract;
        const held: (() => void)[] = [];
        this.chainMembershipReadCount = 0;
        this.restoreChainMembership = () => {
            contract.multicall = multicall;
            for (const release of held.splice(0)) release();
        };
        contract.multicall = new Proxy(multicall, {
            get: (target, property) =>
                property === "staticCall"
                    ? async (calls: BytesLike[], ...overrides: unknown[]) => {
                          if (
                              doesMulticallCarry(
                                  contract,
                                  calls,
                                  "getParticipants"
                              )
                          ) {
                              this.chainMembershipReadCount += 1;
                              if (hold)
                                  await new Promise<void>((resolve) =>
                                      held.push(resolve)
                                  );
                          }
                          return Reflect.apply(target.staticCall, target, [
                              calls,
                              ...overrides
                          ]);
                      }
                    : Reflect.get(target, property)
        });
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
        this.failedSignerOnChainReads = 0;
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

    /** The next `times` `isSignerOnChain` reads get no answer, as an RPC outage leaves them (with `isOtherError`: a refusal of the chain access, which is no read failure); the reads after them run. */
    public failNextSignerOnChainReads(
        times: number,
        isOtherError: boolean
    ): void {
        const membership = this.sm.membershipService;
        const isSignerOnChain = membership.isSignerOnChain.bind(membership);
        let remaining = times;
        membership.isSignerOnChain = async () => {
            if (remaining > 0) {
                remaining -= 1;
                if (isOtherError)
                    // a refusal of the chain access is an answer, not a failed read
                    throw makeError(
                        "stubbed signer on chain refusal",
                        "UNSUPPORTED_OPERATION",
                        { operation: "isSignerOnChain" }
                    );
                this.failedSignerOnChainReads += 1;
                throw failedChainRead(
                    new Error("stubbed signer on chain read failure")
                );
            }
            return isSignerOnChain();
        };
    }

    public getMembershipEndChecks(): {
        signerOnChainAnswers: boolean[];
        failedSignerOnChainReads: number;
        dropCount: number;
    } {
        return {
            signerOnChainAnswers: [...this.signerOnChainAnswers],
            failedSignerOnChainReads: this.failedSignerOnChainReads,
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

    /**
     * Hold this responder's next sync answer at its dispute window
     * computation (`SyncPayloadGenerator.computeWindow`), after the answer's
     * finality read of that window.
     */
    public holdServedWindowComputation(): void {
        const generator = this.p2pManager.localRpc.spectateService["generator"];
        const original = generator["computeWindow"];
        const hold = this.createRpcHold("spectate");
        this.servedWindowHold = hold;
        this.restoreServedWindow = () => {
            generator["computeWindow"] = original;
        };
        generator["computeWindow"] = async (...args) => {
            this.restoreServedWindow?.();
            hold.entered += 1;
            await hold.gate;
            return await original.apply(generator, args);
        };
    }

    public getServedWindowComputationEntered(): number {
        return this.servedWindowHold?.entered ?? 0;
    }

    public releaseServedWindowComputation(): void {
        this.restoreServedWindow?.();
        this.restoreServedWindow = undefined;
        this.servedWindowHold?.release();
    }

    /**
     * Hold the next state install (`StateApplicationService.installLatestState`)
     * at its entry, before any VM or storage write; with
     * `isHeldAfterInstall`, once the install returned instead. Either way its
     * caller holds the validation mutex meanwhile.
     */
    public holdSyncInstall(isHeldAfterInstall = false): void {
        const application = this.sm.stateApplicationService;
        const original = application.installLatestState;
        const hold = this.createRpcHold("spectate");
        this.syncInstallHold = hold;
        this.restoreSyncInstall = () => {
            application.installLatestState = original;
        };
        application.installLatestState = async (install) => {
            this.restoreSyncInstall?.();
            const park = async () => {
                hold.entered += 1;
                await hold.gate;
            };
            if (!isHeldAfterInstall) await park();
            const isInstalled = await original.call(application, install);
            if (isHeldAfterInstall) await park();
            return isInstalled;
        };
    }

    /**
     * Hold the signing and relay of the first block a sync's install made
     * canonical (`BlockCommitService.confirmSyncedBlock`), after the install
     * committed and under the validation mutex; the later blocks run on.
     * Live blocks are not touched.
     */
    public holdStagedCommitEffects(): void {
        const commit = this.sm.blockCommitService;
        const original = commit.confirmSyncedBlock;
        const hold = this.createRpcHold("spectate");
        this.stagedCommitEffectHold = hold;
        this.restoreStagedCommitEffects = () => {
            commit.confirmSyncedBlock = original;
        };
        commit.confirmSyncedBlock = async (accepted) => {
            if (hold.entered === 0) {
                hold.entered += 1;
                await hold.gate;
            }
            await original.call(commit, accepted);
        };
    }

    public getStagedCommitEffectEntered(): number {
        return this.stagedCommitEffectHold?.entered ?? 0;
    }

    /** Releases the held effects. */
    public releaseStagedCommitEffects(): void {
        this.stagedCommitEffectHold?.release();
    }

    public restoreStagedCommitEffectHold(): void {
        this.stagedCommitEffectHold?.release();
        this.restoreStagedCommitEffects?.();
        this.restoreStagedCommitEffects = undefined;
    }

    /**
     * Records, without changing them, the snapshot posts the proof's growth
     * requests (`StateManager.postGrowthSnapshot`): each request's outcome
     * once it settled. A rejected one still rejects (its failure stays fatal).
     */
    public recordFinalSnapshotPosts(): void {
        const sm = this.sm;
        const post = sm["postGrowthSnapshot"];
        const records: FinalSnapshotPostRecord[] = [];
        this.finalSnapshotPostRecords = records;
        sm["postGrowthSnapshot"] = (forkId) => {
            const record: FinalSnapshotPostRecord = {
                outcome: "pending",
                refusal: null,
                message: null
            };
            records.push(record);
            const run = post.call(sm, forkId);
            run.then(
                () => {
                    record.outcome = "resolved";
                },
                (error: unknown) => {
                    record.outcome = "rejected";
                    record.refusal = tryDecodeCustomError(error)?.name ?? null;
                    record.message = errorMessage(error);
                }
            );
            return run;
        };
        this.restoreFinalSnapshotPostRecorder = () => {
            sm["postGrowthSnapshot"] = post;
        };
    }

    public getFinalSnapshotPostRecords(): FinalSnapshotPostRecord[] {
        return this.finalSnapshotPostRecords.map((record) => ({ ...record }));
    }

    public restoreFinalSnapshotPostRecording(): void {
        this.restoreFinalSnapshotPostRecorder?.();
        this.restoreFinalSnapshotPostRecorder = undefined;
    }

    /**
     * Hold the next snapshot post the proof's growth requests
     * (`StateManager.postGrowthSnapshot`) at its first chain read, the
     * on-chain snapshot its preparation starts from: only that post's own
     * call chain is held, once. With `releaseFailure`, the released read
     * throws an error with that message instead of reading the chain.
     */
    public holdFinalSnapshotPostPreparation(
        releaseFailure: string | null
    ): void {
        this.restoreFinalSnapshotPostPreparationHold();
        const sm = this.sm;
        const agreement = sm.agreementManager;
        const post = sm["postGrowthSnapshot"];
        const readChain = agreement.readChainSnapshotAndOwnForkDispute;
        const hold = this.createRpcHold("finalSnapshotPostPreparation");
        const postContext = new AsyncLocalStorage<true>();
        this.finalSnapshotPostPreparationHold = hold;
        this.restoreFinalSnapshotPostPreparation = () => {
            sm["postGrowthSnapshot"] = post;
            agreement.readChainSnapshotAndOwnForkDispute = readChain;
        };
        sm["postGrowthSnapshot"] = (forkId) =>
            postContext.run(true, () => post.call(sm, forkId));
        agreement.readChainSnapshotAndOwnForkDispute = async (...args) => {
            if (postContext.getStore() && hold.entered === 0) {
                hold.entered += 1;
                await hold.gate;
                if (releaseFailure !== null) throw new Error(releaseFailure);
            }
            return readChain.apply(agreement, args);
        };
    }

    public getFinalSnapshotPostPreparationEntered(): number {
        return this.finalSnapshotPostPreparationHold?.entered ?? 0;
    }

    /** Releases the held read and restores the post and the chain read. */
    public restoreFinalSnapshotPostPreparationHold(): void {
        this.finalSnapshotPostPreparationHold?.release();
        this.finalSnapshotPostPreparationHold = undefined;
        this.restoreFinalSnapshotPostPreparation?.();
        this.restoreFinalSnapshotPostPreparation = undefined;
    }

    /**
     * Hold the next snapshot post the proof's growth requests after it ran
     * to its end (`SnapshotUpdateService.postStateSnapshot`): its result
     * reaches the service once released, so the post stays in flight. Only
     * that post is held, once.
     */
    public holdFinalSnapshotPostSettlement(): void {
        this.restoreFinalSnapshotPostSettlementHold();
        const sm = this.sm;
        const service = sm.snapshotUpdateService;
        const request = sm["postGrowthSnapshot"];
        const post = service["postStateSnapshot"];
        const hold = this.createRpcHold("finalSnapshotPostSettlement");
        const postContext = new AsyncLocalStorage<true>();
        this.finalSnapshotPostSettlementHold = hold;
        this.restoreFinalSnapshotPostSettlement = () => {
            sm["postGrowthSnapshot"] = request;
            service["postStateSnapshot"] = post;
        };
        sm["postGrowthSnapshot"] = (forkId) =>
            postContext.run(true, () => request.call(sm, forkId));
        service["postStateSnapshot"] = async (...args) => {
            const posted = await post.apply(service, args);
            if (postContext.getStore() && hold.entered === 0) {
                hold.entered += 1;
                await hold.gate;
            }
            return posted;
        };
    }

    public getFinalSnapshotPostSettlementEntered(): number {
        return this.finalSnapshotPostSettlementHold?.entered ?? 0;
    }

    /** Releases the held result and restores the post. */
    public restoreFinalSnapshotPostSettlementHold(): void {
        this.finalSnapshotPostSettlementHold?.release();
        this.finalSnapshotPostSettlementHold = undefined;
        this.restoreFinalSnapshotPostSettlement?.();
        this.restoreFinalSnapshotPostSettlement = undefined;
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
     * Records, for each of this peer's own syncs whose answer arrived, the
     * windows it supplied and those the chain had not finalized then, which
     * the sync must reduce, with whether the sync succeeded.
     */
    public recordSyncReductionWindows(): void {
        const contract = this.sm.stateChannelManagerContract;
        this.syncReductionWindows = [];
        const reductionForks = new Map<SyncApplication, ForkId[]>();
        this.restoreSyncReductionRecorder?.();
        this.restoreSyncReductionRecorder = this.addSyncHook({
            beforeApplication: async (application) => {
                const { disputeWindows } = Codec.decode(
                    application.encodedSyncPayload,
                    Type.SyncPayload
                );
                const forks: ForkId[] = [];
                for (const { forkId } of disputeWindows)
                    if (
                        !(await contract.isReduceChallengePeriodExpired(
                            application.syncRequest.channelId,
                            forkId
                        ))
                    )
                        forks.push(forkId);
                reductionForks.set(application, forks);
                return undefined;
            },
            afterApplication: async (application, result) => {
                const payload = Codec.decode(
                    application.encodedSyncPayload,
                    Type.SyncPayload
                );
                this.syncReductionWindows.push({
                    responder: application.peerAddress,
                    latestForkId: payload.latestForkGenesisSnapshot
                        .forkId as ForkId,
                    milestoneCount: payload.stateProof.milestones.length,
                    synced: result.verdict === SyncVerdict.Verified,
                    suppliedForks: payload.disputeWindows.map(
                        (window) => window.forkId
                    ),
                    reductionForks: reductionForks.get(application) ?? []
                });
            }
        });
    }

    public getSyncReductionWindows() {
        return this.syncReductionWindows;
    }

    public restoreSyncReductionWindows(): void {
        this.restoreSyncReductionRecorder?.();
        this.restoreSyncReductionRecorder = undefined;
    }

    /**
     * Holds every request of the block queue that a source proves the block
     * it sent (`BlockQueueManager.getProvenFork`) before its sync starts.
     */
    public holdQueueProbe(): void {
        const queue = this.sm.blockQueueManager;
        const original = queue["getProvenFork"].bind(queue);
        this.restoreQueueProbe = () => {
            queue["getProvenFork"] = original;
        };
        const hold = {
            ...this.createRpcHold("spectate"),
            completed: 0,
            proven: 0
        };
        this.queueProbeHold = hold;
        queue["getProvenFork"] = async (source, block) => {
            hold.entered += 1;
            await hold.gate;
            try {
                const provenForkId = await original(source, block);
                if (provenForkId === block.forkId) hold.proven += 1;
                return provenForkId;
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
            proven: hold?.proven ?? 0
        };
    }

    public releaseQueueProbe(): void {
        this.queueProbeHold?.release();
        this.restoreQueueProbe?.();
        this.restoreQueueProbe = undefined;
    }

    public async startTimeoutConstruction(
        writer: string,
        height: BlockHeight = 1
    ): Promise<boolean> {
        const { forkId, stateProof, timeConfig } = this.sm;
        const previousBlock = stateProof.getPrevious({ forkId, height }).block;
        await this.sm.participantTimeoutService["createTimeOutDispute"](
            forkId,
            height,
            writer,
            // the check's own deadline: construction starts over after a later one
            previousBlock
                ? earliestTimeoutTimestamp(
                      timeConfig,
                      height,
                      previousBlock.getRelevantTimestamp(writer)
                  )
                : 0,
            false
        );
        return true;
    }

    public holdTimeoutBuild(
        seam: "predecessor" | "slot" = "predecessor"
    ): void {
        const sm = this.p2pManager.stateManager;
        // "predecessor": the read createTimeOutDispute performs for the
        // predecessor; "slot": the check's own slot read, after its deadline
        // is computed. Both read the chain contract; the predecessor read is
        // the one for a block that is stored here under that author, the slot
        // read is for a block that is not. One-shot, because block-calldata
        // recovery shares the chain read and must keep flowing while the
        // construction is parked.
        const contract = sm.stateChannelManagerContract;
        const original = contract.getBlockCallDataCommitment;
        const store = sm.storage.timeout.storeTimeout.bind(sm.storage.timeout);
        const hold = this.createRpcHold("timeoutBuild");
        this.timeoutBuildHold = hold;
        this.timeoutStoreCalls = 0;
        Reflect.set(
            contract,
            "getBlockCallDataCommitment",
            async (...args: Parameters<typeof original>) => {
                const result = await original(...args);
                if (hold.entered > 0) return result;
                const [, forkId, height, author] = args;
                const stored = sm.stateProof.getBlock(
                    String(forkId),
                    Number(height)
                );
                const isPredecessorRead =
                    stored !== undefined && stored.author === author;
                if (
                    (seam === "predecessor") !== isPredecessorRead ||
                    hold.entered > 0
                )
                    return result;
                hold.entered += 1;
                await hold.gate;
                return result;
            }
        );
        sm.storage.timeout.storeTimeout = (...args) => {
            this.timeoutStoreCalls += 1;
            return store(...args);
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

    public releaseTimeoutBuild(): void {
        this.timeoutBuildHold?.release();
    }

    public restoreTimeoutBuildRecording(): void {
        this.restoreTimeoutBuild?.();
        this.restoreTimeoutBuild = undefined;
    }

    // the next `times` chain reads of `method` reject (an RPC outage), alone
    // or as one call of a multicall read; later reads, and every read after
    // restore, reach the chain. With `isLocalFailure`, the read fails with a
    // plain local error instead of a chain read no provider answered.
    public stubFailChainReads(
        method:
            | "getBlockCallDataCommitment"
            | "getDisputeWindowCreationTimestamp"
            | "getDisputeWindows"
            | "isChannelOpen"
            | "isKillPeriodExpired"
            | "getParticipants"
            | "getPendingParticipants"
            | "getReducedResult"
            | "getStateSnapshot",
        times: number,
        options: { isLocalFailure?: boolean } = {}
    ): void {
        const contract =
            this.p2pManager.stateManager.stateChannelManagerContract;
        const original = contract[method];
        const { multicall } = contract;
        let remaining = times;
        const observation = { failed: 0, passed: 0 };
        this.chainReadObservation = observation;
        const observeRead = () => {
            if (remaining === 0) {
                observation.passed += 1;
                return;
            }
            remaining -= 1;
            observation.failed += 1;
            if (options.isLocalFailure)
                throw new Error(`stubbed local read failure: ${method}`);
            throw failedChainRead(
                new Error(`stubbed chain read failure: ${method}`)
            );
        };
        Reflect.set(contract, method, async (...args: unknown[]) => {
            observeRead();
            return Reflect.apply(original, contract, args);
        });
        // only the multicall's reads are observed: its sends run as they are
        contract.multicall = new Proxy(multicall, {
            get: (target, property) =>
                property === "staticCall"
                    ? async (calls: BytesLike[], ...overrides: unknown[]) => {
                          if (doesMulticallCarry(contract, calls, method))
                              observeRead();
                          return Reflect.apply(target.staticCall, target, [
                              calls,
                              ...overrides
                          ]);
                      }
                    : Reflect.get(target, property)
        });
        this.restoreChainReads = () => {
            Reflect.set(contract, method, original);
            contract.multicall = multicall;
        };
    }

    // the next `times` reads of the chain's time (`Clock.getBlockchainTime`)
    // reject; later reads, and every read after restore, reach the chain.
    // Counted in the observation `getChainReadObservation` returns. The
    // Clock is shared by the runtimes of one process: restore it in a finally.
    public stubFailBlockchainTimeReads(times: number): void {
        const original = Clock.getBlockchainTime;
        let remaining = times;
        const observation = { failed: 0, passed: 0 };
        this.chainReadObservation = observation;
        Clock.getBlockchainTime = async () => {
            if (remaining > 0) {
                remaining -= 1;
                observation.failed += 1;
                throw failedChainRead(
                    new Error("stubbed chain read failure: getBlockchainTime")
                );
            }
            observation.passed += 1;
            return original.call(Clock);
        };
        this.restoreBlockchainTimeReads = () => {
            Clock.getBlockchainTime = original;
        };
    }

    public restoreBlockchainTimeReadFailures(): void {
        this.restoreBlockchainTimeReads?.();
        this.restoreBlockchainTimeReads = undefined;
    }

    public getChainReadObservation(): { failed: number; passed: number } {
        return { ...this.chainReadObservation };
    }

    public restoreChainReadFailures(): void {
        this.restoreChainReads?.();
        this.restoreChainReads = undefined;
    }

    // records the delay of each read recheck the join service
    // arms, until restore; each is still scheduled
    public stubRecordPendingReadRechecks(): void {
        const timeouts = this.sm.timeoutManager;
        const scheduleTask = timeouts.scheduleTask;
        this.pendingReadRechecks = [];
        timeouts.scheduleTask = (task, delayMs, name) => {
            if (name === "join read recheck")
                this.pendingReadRechecks.push(delayMs);
            return Reflect.apply(scheduleTask, timeouts, [task, delayMs, name]);
        };
        this.restorePendingReadRechecks = () => {
            timeouts.scheduleTask = scheduleTask;
        };
    }

    public getPendingReadRecheckDelays(): number[] {
        return [...this.pendingReadRechecks];
    }

    public restorePendingReadRecheckRecording(): void {
        this.restorePendingReadRechecks?.();
        this.restorePendingReadRechecks = undefined;
    }

    /**
     * Capture timer tasks whose name starts with `prefix` instead of
     * scheduling them. Holds for different prefixes chain; each is released
     * by its own restore call.
     */
    public stubHoldScheduledTasks(prefix: string): boolean {
        const timeoutManager = this.sm.timeoutManager;
        if (this.heldScheduledTasks.has(prefix)) return false;
        this.heldScheduledTasks.set(prefix, []);
        if (this.heldScheduledTaskBase) return true;
        // One dispatcher for every active prefix: a task is held by the first
        // prefix it matches, everything else reaches the real scheduler.
        const base = timeoutManager.scheduleTask.bind(timeoutManager);
        const cancelBase = timeoutManager.cancelTask.bind(timeoutManager);
        this.heldScheduledTaskBase = base;
        this.heldScheduledTaskCancelBase = cancelBase;
        timeoutManager.scheduleTask = (task, delayMs, taskName = "unnamed") => {
            for (const [held, tasks] of this.heldScheduledTasks) {
                if (taskName.startsWith(held)) {
                    const handle = {} as ReturnType<typeof setTimeout>;
                    tasks.push({ taskName, task, handle, isCancelled: false });
                    return handle;
                }
            }
            return base(task, delayMs, taskName);
        };
        // A cancel of a held task is recorded; the task stays held.
        timeoutManager.cancelTask = (timeoutId) => {
            for (const tasks of this.heldScheduledTasks.values()) {
                const held = tasks.find((entry) => entry.handle === timeoutId);
                if (held) {
                    held.isCancelled = true;
                    return;
                }
            }
            cancelBase(timeoutId);
        };
        return true;
    }

    /** Held task count for `prefix` so far. */
    public getHeldScheduledTaskCount(prefix: string): number {
        return this.heldScheduledTasks.get(prefix)?.length ?? 0;
    }

    /** Held tasks for `prefix` their owner cancelled so far. */
    public getCancelledHeldScheduledTaskCount(prefix: string): number {
        return (
            this.heldScheduledTasks
                .get(prefix)
                ?.filter((entry) => entry.isCancelled).length ?? 0
        );
    }

    /**
     * Restore scheduling for `prefix`; optionally run the held tasks
     * (fire-and-forget).
     */
    public restoreHeldScheduledTasks(
        prefix: string,
        runHeld: boolean
    ): boolean {
        const timeoutManager = this.sm.timeoutManager;
        const held = this.heldScheduledTasks.get(prefix);
        if (held === undefined) return false;
        this.heldScheduledTasks.delete(prefix);
        if (this.heldScheduledTasks.size === 0 && this.heldScheduledTaskBase) {
            timeoutManager.scheduleTask = this.heldScheduledTaskBase;
            this.heldScheduledTaskBase = undefined;
            if (this.heldScheduledTaskCancelBase)
                timeoutManager.cancelTask = this.heldScheduledTaskCancelBase;
            this.heldScheduledTaskCancelBase = undefined;
        }
        if (runHeld) for (const { task } of held) void task();
        return true;
    }

    /**
     * Restore scheduling for `prefix`, run its held tasks and wait for each to
     * finish. Like TimeoutManager.scheduleTask, a failing task does not reject
     * the call; its error is returned so the caller can require a clean run.
     */
    public async runHeldScheduledTasks(
        prefix: string
    ): Promise<{ ran: number; errors: string[] }> {
        const held = this.heldScheduledTasks.get(prefix) ?? [];
        this.restoreHeldScheduledTasks(prefix, false);
        const errors: string[] = [];
        for (const { task } of held) {
            try {
                await task();
            } catch (error) {
                errors.push(errorMessage(error));
            }
        }
        return { ran: held.length, errors };
    }

    /**
     * Run the oldest held task for `prefix` its owner has not cancelled, wait
     * for it to finish and remove it; the hold stays, so later tasks of the
     * prefix stay held. It runs through the real scheduler, so a failure
     * meets the scheduler's own handling; like `runHeldScheduledTasks`, a
     * failing task does not reject the call: its error is returned.
     */
    public async runNextHeldScheduledTask(
        prefix: string
    ): Promise<{ ran: number; errors: string[] }> {
        const held = this.heldScheduledTasks.get(prefix);
        const index = held?.findIndex((entry) => !entry.isCancelled) ?? -1;
        if (held === undefined || index < 0) return { ran: 0, errors: [] };
        const [{ task, taskName }] = held.splice(index, 1);
        return await new Promise((resolve) => {
            this.heldScheduledTaskBase!(
                async () => {
                    try {
                        await task();
                    } catch (error) {
                        resolve({ ran: 1, errors: [errorMessage(error)] });
                        throw error;
                    }
                    resolve({ ran: 1, errors: [] });
                },
                0,
                taskName
            );
        });
    }

    // records the fork of each dispute this peer asks for on its own
    // (`DisputeManager.dispute`, which `requestDispute` runs too), until
    // restore; each is forwarded to the real `dispute` unless `shouldForward`
    // is false (record-only: no dispute is submitted). A kill and the
    // evidence for another peer's dispute are not requests of its own: they
    // run unrecorded
    public stubRecordDisputeRequests(shouldForward: boolean): void {
        const disputes = this.sm.disputeManager;
        const dispute = disputes.dispute;
        this.disputeRequests = [];
        disputes.dispute = async (forkId, options) => {
            const isOwnRequest = !options?.kill && !options?.standing;
            if (isOwnRequest) this.disputeRequests.push(String(forkId));
            if (!isOwnRequest || shouldForward)
                await dispute.call(disputes, forkId, options);
        };
        this.restoreDisputeRequests = () => {
            disputes.dispute = dispute;
        };
    }

    public getRecordedDisputeRequests(): string[] {
        return [...this.disputeRequests];
    }

    public restoreDisputeRequestRecording(): void {
        this.restoreDisputeRequests?.();
        this.restoreDisputeRequests = undefined;
    }

    // records each check of the chain's retained slashes after an install
    // (`EventHandler.disputeIfSlashedParticipant` with no slash named) and
    // when it settles; each still runs the real check
    public stubRecordRetainedSlashChecks(): void {
        const eventHandler = this.sm.eventHandler;
        const original = eventHandler.disputeIfSlashedParticipant;
        this.retainedSlashChecks = [];
        eventHandler.disputeIfSlashedParticipant = async (forkId, slashed) => {
            const run = () => original.call(eventHandler, forkId, slashed);
            if (slashed) return run();
            const check = { forkId, isSettled: false };
            this.retainedSlashChecks.push(check);
            try {
                await run();
            } finally {
                check.isSettled = true;
            }
        };
    }

    public getRecordedRetainedSlashChecks(): RetainedSlashCheck[] {
        return this.retainedSlashChecks.map((check) => ({ ...check }));
    }

    // every reduceAndFinalize eth_call the requester sends is answered by its
    // node socket with JSON-RPC's internal error and no revert data, until
    // restore; the runtime's own provider turns that answer into its read
    // error. "internalError": Besu at a head block it has not stored;
    // "outOfGas": the peer3 node's answer to a call that exhausts its gas cap
    public stubNodeFailureOnReductionCalls(
        failure: ReductionNodeFailure
    ): void {
        const provider = this.chainProvider;
        if (!(provider instanceof MultiRpcProvider))
            throw new Error("Expected the runtime RPC node provider");
        const selector = this.sm.stateChannelManagerContract.interface
            .getFunction("reduceAndFinalize")!
            .selector.slice(2);
        const observation = { failed: 0 };
        this.reductionCallObservation = observation;
        const restores: (() => void)[] = [];
        for (const node of provider.nodes) {
            // the node's open socket is private to its provider
            const connection: { socket: NodeSocket } | undefined = Reflect.get(
                node,
                "connection"
            );
            if (!connection) continue;
            const { socket } = connection;
            const original = socket._send.bind(socket);
            socket._send = async (payload) => {
                const requests = Array.isArray(payload) ? payload : [payload];
                if (
                    !requests.some(
                        ({ method, params }) =>
                            method === "eth_call" &&
                            JSON.stringify(params).includes(selector)
                    )
                )
                    return original(payload);
                observation.failed += 1;
                return requests.map(({ id }) => ({
                    id,
                    error: {
                        code: -32603,
                        message:
                            failure === "outOfGas"
                                ? "out of gas"
                                : "Internal error"
                    }
                }));
            };
            restores.push(() => Reflect.deleteProperty(socket, "_send"));
        }
        this.restoreReductionCallFailures = () => {
            for (const restore of restores) restore();
        };
    }

    // records the block tag of each eth_call of `functionNames` the requester's
    // node socket sends, forwarding them unchanged, until restore
    public stubRecordChainCallBlocks(
        functionNames: ("getBlockCallDataCommitment" | "hasInvalidTimestamp")[]
    ): void {
        const provider = this.chainProvider;
        if (!(provider instanceof MultiRpcProvider))
            throw new Error("Expected the runtime RPC node provider");
        const iface = this.sm.stateChannelManagerContract.interface;
        const selectors = new Map(
            functionNames.map((name) => [
                iface.getFunction(name)!.selector.slice(2),
                name
            ])
        );
        const batchSelector = iface.getFunction("multicall")!.selector;
        const records: [string, unknown, number | null][] = [];
        this.chainCallBlocks = records;
        const restores: (() => void)[] = [];
        for (const node of provider.nodes) {
            // the node's open socket is private to its provider
            const connection: { socket: NodeSocket } | undefined = Reflect.get(
                node,
                "connection"
            );
            if (!connection) continue;
            const { socket } = connection;
            const original = socket._send.bind(socket);
            socket._send = async (payload) => {
                for (const { method, params } of Array.isArray(payload)
                    ? payload
                    : [payload]) {
                    if (method !== "eth_call" || !Array.isArray(params))
                        continue;
                    const data: unknown = params[0]?.data ?? params[0]?.input;
                    if (typeof data !== "string") continue;
                    // Batched reads share the outer eth_call's block tag.
                    const calls: readonly string[] = data.startsWith(
                        batchSelector
                    )
                        ? iface.decodeFunctionData("multicall", data)[0]
                        : [data];
                    for (const call of calls) {
                        const name = selectors.get(call.slice(2, 10));
                        if (!name) continue;
                        records.push([
                            name,
                            params[1],
                            provider instanceof LightClientRpcProvider
                                ? (provider.pushedBlockTimings.at(-1)?.number ??
                                  null)
                                : null
                        ]);
                    }
                }
                return original(payload);
            };
            restores.push(() => Reflect.deleteProperty(socket, "_send"));
        }
        this.restoreChainCallBlockRecording = () => {
            for (const restore of restores) restore();
        };
    }

    public getChainCallBlocks(): [string, unknown, number | null][] {
        return [...this.chainCallBlocks];
    }

    public restoreChainCallBlocks(): void {
        this.restoreChainCallBlockRecording?.();
        this.restoreChainCallBlockRecording = undefined;
    }

    public getReductionCallObservation(): { failed: number } {
        return { ...this.reductionCallObservation };
    }

    public restoreNodeFailureOnReductionCalls(): void {
        this.restoreReductionCallFailures?.();
        this.restoreReductionCallFailures = undefined;
    }

    // the next `times` disputed-fork checks reject with a chain read that
    // got no answer (no verdict during ingest); later checks, and every
    // check after restore, run the real check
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
                throw failedChainRead(
                    new Error(STUBBED_DISPUTED_FORK_CHECK_FAILURE)
                );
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

    /**
     * Records, without changing it, each transaction handed to block
     * production (`playTransaction`): the fork and height it was stamped
     * with. The call runs on as usual.
     */
    public recordPlayedTransactions(): void {
        const production = this.sm.blockProductionService;
        const play = production.playTransaction;
        const records: PlayedTransactionRecord[] = [];
        this.playedTransactions = records;
        this.restorePlayedTransactionRecorder = () => {
            production.playTransaction = play;
        };
        production.playTransaction = async (...args) => {
            records.push({
                forkId: String(args[0].header.forkId),
                transactionCnt: Number(args[0].header.transactionCnt)
            });
            return play.apply(production, args);
        };
    }

    public getPlayedTransactions(): PlayedTransactionRecord[] {
        return this.playedTransactions.map((record) => ({ ...record }));
    }

    public restorePlayedTransactionRecording(): void {
        this.restorePlayedTransactionRecorder?.();
        this.restorePlayedTransactionRecorder = undefined;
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
                throw failedChainRead(
                    new Error(STUBBED_KILL_PERIOD_READ_FAILURE)
                );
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

    /**
     * Records, without changing them, the block confirmations this peer
     * broadcasts, its status and installed-state announcements, the
     * digest of each message its signer signs and the blocks it reports
     * processed.
     */
    public recordSyncEmissions(): void {
        const sm = this.sm;
        const service = this.p2pManager.remoteRpc.stateTransitionService;
        const original = service.onBlockConfirmation;
        const signer = sm.signer;
        const signMessage = signer.signMessage;
        const records: SyncEmissionRecords = {
            broadcasts: [],
            statusChanges: [],
            setStates: 0,
            signedDigests: [],
            processedBlocks: []
        };
        signer.signMessage = (message) => {
            records.signedDigests.push(
                typeof message === "string" ? message : hexlify(message)
            );
            return Reflect.apply(signMessage, signer, [message]);
        };
        this.syncEmissionRecords = records;
        service.onBlockConfirmation = ((
            blockConfirmation: Parameters<typeof original>[0]
        ) => {
            const call = original.call(service, blockConfirmation);
            return {
                broadcast: (...args: Parameters<typeof call.broadcast>) => {
                    const block =
                        Block.tryFromBlockConfirmation(blockConfirmation);
                    records.broadcasts.push({
                        height: block?.height ?? -1,
                        hash: String(block?.hash ?? ""),
                        isSignedBySelf:
                            block?.allSignerAddresses.has(sm.signerAddress) ??
                            false,
                        originalSignature: String(
                            blockConfirmation.signedBlock.signature
                        ),
                        confirmationSignatures:
                            blockConfirmation.signatures.map(String)
                    });
                    return call.broadcast(...args);
                },
                sendOne: call.sendOne.bind(call),
                sendMultiple: call.sendMultiple.bind(call)
            };
        }) as unknown as typeof original;
        const offStatus = sm.events.on(
            "p2pEventHooks",
            "onStatusChanged",
            (oldStatus, status) =>
                records.statusChanges.push([oldStatus, status])
        );
        const offSetState = sm.events.on("p2pEventHooks", "onSetState", () => {
            records.setStates += 1;
        });
        const offProcessed = sm.events.on(
            "p2pEventHooks",
            "onBlockConfirmationProcessed",
            (blockHash) => records.processedBlocks.push(String(blockHash))
        );
        this.restoreSyncEmissionRecorder = () => {
            service.onBlockConfirmation = original;
            signer.signMessage = signMessage;
            offStatus();
            offSetState();
            offProcessed();
        };
    }

    public getSyncEmissionRecords(): SyncEmissionRecords {
        return {
            broadcasts: [...this.syncEmissionRecords.broadcasts],
            statusChanges: [...this.syncEmissionRecords.statusChanges],
            setStates: this.syncEmissionRecords.setStates,
            signedDigests: [...this.syncEmissionRecords.signedDigests],
            processedBlocks: [...this.syncEmissionRecords.processedBlocks]
        };
    }

    public restoreSyncEmissionRecording(): void {
        this.restoreSyncEmissionRecorder?.();
        this.restoreSyncEmissionRecorder = undefined;
    }

    /**
     * Hold this peer's next verified sync before it takes the validation
     * mutex for its merge (`SpectateService.applySync`): its chain checks and
     * its dry run are done and nothing is stored. The verdict of each
     * application since is recorded (`getSyncPersistenceRecords`) until
     * `restoreSyncAtomicEntryHold`.
     */
    public holdSyncAtomicEntry(): void {
        const service = this.p2pManager.localRpc.spectateService;
        const applySync = service["applySync"];
        const hold = this.createRpcHold("spectate");
        const records: SyncVerdict[] = [];
        this.syncAtomicEntryHold = hold;
        this.syncPersistenceRecords = records;
        this.restoreSyncAtomicEntry = () => {
            service["applySync"] = applySync;
        };
        service["applySync"] = async (...args) => {
            if (hold.entered === 0) {
                hold.entered += 1;
                await hold.gate;
            }
            const result = await applySync.apply(service, args);
            records.push(result.verdict);
            return result;
        };
    }

    /**
     * Records, without changing them, the tail blocks this node's syncs
     * dry-run (`BlockIngestService.onBlockConfirmationStruct` on a proof that
     * records accepted blocks): each block, the hash the dry-run proof held
     * at its height right before, the snapshot its state transition assembled
     * (`SnapshotAssemblyService.assembleFromTransaction`) and whether the
     * pipeline accepted it. A dry run takes one block at a time.
     */
    public recordStagedSyncReplay(): void {
        const sm = this.sm;
        const assembly = sm.snapshotAssemblyService;
        const assemble = assembly.assembleFromTransaction;
        const records: StagedSyncReplayRecord[] = [];
        let assembledSnapshotHash: string | null = null;
        this.stagedSyncReplayRecords = records;
        assembly.assembleFromTransaction = async (...callArgs) => {
            const assembled = await Reflect.apply(assemble, assembly, callArgs);
            if (assembled.success)
                assembledSnapshotHash = String(assembled.stateSnapshot.hash);
            return assembled;
        };
        this.wrapDryRunBlocks(async (confirmation, dryRun, run) => {
            const block = Block.fromBlockConfirmation(confirmation);
            const stored = dryRun.getBlock(block.forkId, block.height);
            assembledSnapshotHash = null;
            const isAccepted = await run();
            records.push({
                blockHash: String(block.hash),
                height: block.height,
                storedHashBefore: stored ? String(stored.hash) : null,
                assembledSnapshotHash,
                isAccepted
            });
            return isAccepted;
        });
    }

    public getStagedSyncReplayRecords(): StagedSyncReplayRecord[] {
        return this.stagedSyncReplayRecords.map((record) => ({ ...record }));
    }

    /**
     * Records the view this node holds at each abort event (the bus's
     * `onAbort`, emitted before the abort sets OPENED), as a listener: every
     * field is read at the event, the VM state's read is issued there.
     */
    public recordAbortViews(forkId: ForkId): void {
        const views: Promise<SyncView>[] = [];
        this.abortViews = views;
        this.restoreAbortViewRecorder = this.sm.events.on(
            "p2pEventHooks",
            "onAbort",
            () => {
                // the status at the event: the proof read waits for a
                // running sync's end, the abort's status change lands first
                const status = this.sm.status;
                views.push(
                    this.readSyncView(forkId).then((view) => ({
                        ...view,
                        status
                    }))
                );
            }
        );
    }

    public async getAbortViews(): Promise<SyncView[]> {
        return await Promise.all(this.abortViews);
    }

    public restoreAbortViewRecording(): void {
        this.restoreAbortViewRecorder?.();
        this.restoreAbortViewRecorder = undefined;
    }

    public getSyncAtomicEntryEntered(): number {
        return this.syncAtomicEntryHold?.entered ?? 0;
    }

    public getSyncPersistenceRecords(): SyncVerdict[] {
        return [...this.syncPersistenceRecords];
    }

    /** Releases the held sync; its persistence is still recorded. */
    public releaseSyncAtomicEntry(): void {
        this.syncAtomicEntryHold?.release();
    }

    /**
     * Delivers the chain's `DisputeReducedResultCommitted` logs of `forkId`
     * to this peer's event pipeline (a cleared listener missed them),
     * without waiting for their handling: `awaitDeliveredReducedResultEvents`
     * awaits it, a handler failure rejecting there.
     */
    public async deliverReducedResultEvents(forkId: ForkId): Promise<number> {
        const sm = this.sm;
        const contract = sm.stateChannelManagerContract;
        const logs = (
            await contract.queryFilter(
                contract.filters.DisputeReducedResultCommitted(sm.channelId)
            )
        ).filter((log) => log.args.forkId === forkId);
        this.deliveredReducedResultEvents = Promise.all(
            logs.map((log) => sm.eventSyncService.scheduleLog(log))
        ).then(() => logs.length);
        return logs.length;
    }

    /** The handled count of the last `deliverReducedResultEvents`, once handled. */
    public async awaitDeliveredReducedResultEvents(): Promise<number> {
        if (!this.deliveredReducedResultEvents)
            throw new Error("No reduced result events were delivered");
        return await this.deliveredReducedResultEvents;
    }

    public restoreSyncAtomicEntryHold(): void {
        this.syncAtomicEntryHold?.release();
        this.restoreSyncAtomicEntry?.();
        this.restoreSyncAtomicEntry = undefined;
    }

    /**
     * Lowers this peer's whole-proof sync byte limit (a private limit of its
     * proof module) to one byte below its own built proof of `forkId`: its
     * proof stands above the admission limits, as an over-grown proof whose
     * snapshot post is still on its way does. The proof and its checks stay
     * real. Returns that proof's encoded bytes and the lowered limit.
     */
    public stubSyncProofBytesBelowOwnProof(forkId: ForkId): {
        proofBytes: number;
        syncProofBytes: number;
    } {
        const stateProof = this.sm.stateProof;
        const built = stateProof.getProof(forkId);
        if (!built) throw new Error(`No provable proof of fork ${forkId}`);
        const proofBytes = getProofBytes(built.stateProof.milestones);
        const limits = stateProof["limits"];
        const original = limits.syncProofBytes;
        this.restoreSyncProofBytesLimit?.();
        this.restoreSyncProofBytesLimit = () => {
            limits.syncProofBytes = original;
        };
        limits.syncProofBytes = proofBytes - 1;
        return { proofBytes, syncProofBytes: limits.syncProofBytes };
    }

    /**
     * Lowers this peer's snapshot post byte threshold (a private limit of its
     * proof module) to one byte above the tracked whole-proof bytes of
     * `forkId`: the fork's next block reaches it, and the proof's own growth
     * trigger decides at that block (no trigger runs at the change). The
     * proof and its triggers stay real. Returns the tracked bytes and the
     * lowered threshold.
     */
    public stubSnapshotPostProofBytesAboveOwnGrowth(forkId: ForkId): {
        proofBytes: number;
        snapshotPostProofBytes: number;
    } {
        const stateProof = this.sm.stateProof;
        const growth = stateProof["maintained"].get(forkId)?.growth;
        if (!growth) throw new Error(`No held proof of fork ${forkId}`);
        const limits = stateProof["limits"];
        limits.snapshotPostProofBytes = growth.proofBytes + 1;
        return {
            proofBytes: growth.proofBytes,
            snapshotPostProofBytes: limits.snapshotPostProofBytes
        };
    }

    public restoreSyncProofBytes(): void {
        this.restoreSyncProofBytesLimit?.();
        this.restoreSyncProofBytesLimit = undefined;
    }

    /**
     * One real sync of this peer toward `responderAddress` on `forkId`
     * (`blockHeight` null: no request target), observed in the sync's own
     * host call so a runtime the sync aborts is still read: the result, the
     * rejection reasons, each tail block its dry run took, whether the
     * pipeline accepted it and the dry-run proof's tip after it, the first
     * height of each incoming run that conflicts with the retained history
     * (`findConflictingRuns`), whether the responder is blacklisted, what
     * this peer emitted (`recordSyncEmissions`), and its view before and
     * after the sync (`readSyncView`).
     */
    public async observeSync(
        responderAddress: string,
        forkId: ForkId,
        blockHeight: number | null
    ): Promise<SyncObservation> {
        const sm = this.sm;
        const replay: SyncObservation["replay"] = [];
        const restoreDryRun = this.wrapDryRunBlocks(
            async (_confirmation, dryRun, run) => {
                const isAccepted = await run();
                replay.push({
                    isAccepted,
                    tipHeight: dryRun.getTip(forkId)?.block.height ?? null
                });
                return isAccepted;
            }
        );
        const { stateProof } = sm;
        const findConflictingRuns = stateProof.findConflictingRuns;
        const conflictHeights: number[] = [];
        stateProof.findConflictingRuns = (...args) => {
            const runs = findConflictingRuns.apply(stateProof, args);
            conflictHeights.push(...runs.map(([first]) => first.height));
            return runs;
        };
        const before = await this.readSyncView(forkId);
        this.recordSyncRejections();
        this.recordSyncEmissions();
        try {
            const result =
                await sm.p2pManager.localRpc.spectateService.requestSync(
                    responderAddress,
                    sm.channelId,
                    forkId,
                    blockHeight ?? undefined
                );
            return {
                result,
                rejections: [...this.syncRejectionReasons],
                conflictHeights,
                replay,
                blacklisted: sm.p2pManager.isBlacklisted(responderAddress),
                emissions: this.getSyncEmissionRecords(),
                before,
                after: await this.readSyncView(forkId)
            };
        } finally {
            this.restoreSyncEmissionRecording();
            this.restoreRecordedSyncRejections();
            restoreDryRun();
            stateProof.findConflictingRuns = findConflictingRuns;
        }
    }

    /**
     * A network copy of `encodedConfirmation` from `senderAddress` that was
     * dequeued and outlived its queue window while out of the queue: it is
     * put back through the sanctioned restore (`restoreQueuedEntry`), which
     * hands it to an immediate queue timeout task ("restore past deadline").
     */
    public async putBackExpiredNetworkEntry(
        encodedConfirmation: string,
        senderAddress: Address
    ): Promise<Hash> {
        const sm = this.sm;
        const block = Block.fromBlockConfirmation(
            Codec.decode(encodedConfirmation, Type.BlockConfirmation)
        );
        const entry = sm.storage.queues.createEntry(block, {
            origin: BlockOrigin.NETWORK,
            senderAddress
        });
        entry.firstSeenAt -= sm.timeConfig.agreementTime + 1;
        await sm.withMutex(
            () =>
                sm.blockQueueManager.restoreQueuedEntry(
                    { entry },
                    sm.getActiveValidationStrategy(entry.block)
                ),
            { taskName: "test put back" }
        );
        return block.hash;
    }

    /**
     * Runs `encodedConfirmation` once through the pipeline itself
     * (`onBlockConfirmation`, a sourceless proof entry) and counts the
     * signer recoveries made on that block during the run
     * (`Block.signatureToAddress` of the entry's block, which every signer
     * read goes through). Returns whether the connection is kept, the
     * recoveries and the fork's tip height after the run.
     */
    public async runPipelineCountingSignerRecoveries(
        encodedConfirmation: string
    ): Promise<{
        keepConnection: boolean;
        recoveries: number;
        tipHeight: number | null;
    }> {
        const sm = this.sm;
        const block = Block.fromBlockConfirmation(
            Codec.decode(encodedConfirmation, Type.BlockConfirmation)
        );
        const entry = sm.storage.queues.createEntry(block, {
            origin: BlockOrigin.PROOF
        });
        // the entry holds its own copy: the pipeline reads that one
        const target = entry.block;
        const recover = target.signatureToAddress;
        let recoveries = 0;
        target.signatureToAddress = (...args) => {
            recoveries += 1;
            return recover.apply(target, args);
        };
        try {
            const keepConnection =
                await sm.blockIngestService.onBlockConfirmation({ entry });
            return {
                keepConnection,
                recoveries,
                tipHeight:
                    sm.stateProof.getTip(block.forkId)?.block.height ?? null
            };
        } finally {
            target.signatureToAddress = recover;
        }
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

    /**
     * Records, without changing them, the stored-block merges this peer
     * runs (`StoredBlockMergeService.tryMergeStoredBlockConfirmation`):
     * each block's hash and the merge's verdict.
     */
    public recordStoredMerges(): void {
        const service = this.sm.storedBlockMergeService;
        const original = service.tryMergeStoredBlockConfirmation;
        const records: StoredMergeRecord[] = [];
        this.storedMergeRecords = records;
        service.tryMergeStoredBlockConfirmation = async (entry, strategy) => {
            const result = await Reflect.apply(original, service, [
                entry,
                strategy
            ]);
            records.push({
                blockHash: String(entry.block.hash),
                result:
                    result === undefined ? null : BlockValidationResult[result]
            });
            return result;
        };
        this.restoreStoredMergeRecorder = () => {
            service.tryMergeStoredBlockConfirmation = original;
        };
    }

    public getStoredMergeRecords(): StoredMergeRecord[] {
        return this.storedMergeRecords.map((record) => ({ ...record }));
    }

    public restoreStoredMergeRecording(): void {
        this.restoreStoredMergeRecorder?.();
        this.restoreStoredMergeRecorder = undefined;
    }

    /**
     * Every sync of this peer throws on its own side once its answer arrived:
     * an internal failure, or a chain read no provider answered (`chainRead`).
     */
    public stubThrowSyncApplication(
        failure: SyncApplicationFailure = "internal"
    ): void {
        const observation = { thrown: 0 };
        this.syncApplicationObservation = observation;
        this.restoreSyncApplication = this.addSyncHook({
            beforeApplication: async () => {
                observation.thrown += 1;
                if (failure === "chainRead")
                    throw failedChainRead(
                        new Error(INJECTED_SYNC_APPLICATION_CHAIN_READ_FAILURE)
                    );
                throw new Error(INJECTED_SYNC_APPLICATION_FAILURE);
            }
        });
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
        const schedule = queue["scheduleStoredBlockConfirmationMerge"];
        queue["scheduleStoredBlockConfirmationMerge"] = (entry, strategy) => {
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
     * in `blockHashes` (of any block when omitted) is pending. A settling
     * operation can admit another, so it waits again until none is left.
     */
    public async settleConfirmationOperations(
        blockHashes?: Hash[]
    ): Promise<void> {
        const operations = this.confirmationOperations;
        if (!operations)
            throw new Error("Confirmation operations are not recorded");
        const hashes = blockHashes && new Set(blockHashes);
        for (;;) {
            const pending = [...operations]
                .filter(
                    ([, blockHash]) =>
                        !hashes ||
                        blockHash === undefined ||
                        hashes.has(blockHash)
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
     * in `getHeldMembershipReceiptCount`; none is held. With
     * `isReceiptBlockNamed`, the failed receipt names the chain's block at the
     * failure, and each passing replay is recorded in
     * `getMembershipReplays` with that block and the block tag it ran at.
     */
    public failMembershipReceipt(
        kind: HeldMembershipReceiptKind,
        {
            once = false,
            isReplayPassing = false,
            isReceiptBlockNamed = false
        }: MembershipReceiptFailure = {}
    ): void {
        const { contract, original } = this.captureMembershipMethod(kind);
        const submissions = this.countMembershipSubmissions(kind);
        this.membershipReplays = [];
        Reflect.set(contract, kind, async (...parameters: unknown[]) => {
            submissions.entered += 1;
            if (once && submissions.entered > 1)
                return Reflect.apply(original, contract, parameters);
            if (isReplayPassing) {
                let receiptBlock: number | null = null;
                const chain = this.chainProvider;
                return {
                    to: await contract.getAddress(),
                    from: await this.sm.signer.getAddress(),
                    data: (contract.interface as Interface).encodeFunctionData(
                        kind,
                        parameters
                    ),
                    value: 0n,
                    provider: {
                        call: async (transaction: TransactionRequest) => {
                            this.membershipReplays.push({
                                receiptBlock,
                                blockTag: transaction.blockTag ?? null
                            });
                            return chain.call(transaction);
                        }
                    },
                    wait: async () => {
                        if (isReceiptBlockNamed)
                            receiptBlock = await chain.getBlockNumber();
                        throw this.injectedReceiptFailure(
                            kind,
                            receiptBlock ?? undefined
                        );
                    }
                };
            }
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

    /** A mined membership submission that reverted, with no revert data; the receipt names `blockNumber` when given. */
    private injectedReceiptFailure(
        kind: HeldMembershipReceiptKind,
        blockNumber?: number
    ): Error {
        return Object.assign(new Error(`injected ${kind} receipt failure`), {
            code: "CALL_EXCEPTION",
            receipt: { status: 0, blockNumber }
        });
    }

    public getMembershipReplays(): RecordedMembershipReplay[] {
        return [...this.membershipReplays];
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
            void recoverSigner(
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
            const original = owner["tryExecuteFromQueue"];
            this.blockWorkRestore = () => {
                owner["tryExecuteFromQueue"] = original;
            };
            owner["tryExecuteFromQueue"] = async (...args) => {
                this.blockWorkEntered += 1;
                await gate;
                return original.apply(owner, args);
            };
        } else if (point === "queue") {
            const owner = this.sm.blockQueueManager;
            const drain = owner["tryExecuteFromQueue"];
            const timeout = owner["queueTimeout"];
            this.blockWorkRestore = () => {
                owner["tryExecuteFromQueue"] = drain;
                owner["queueTimeout"] = timeout;
            };
            owner["tryExecuteFromQueue"] = async (...args) => {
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
                    args[0].stateProof !== undefined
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
            sm.stateApplicationService.installReductionGenesis =
                application as typeof sm.stateApplicationService.installReductionGenesis;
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
        const admissionCaller = this.stubOriginals.get(
            "reductionAdmissionCaller"
        );
        if (admissionCaller) {
            manager.tryReduce = admissionCaller as typeof manager.tryReduce;
            this.stubOriginals.delete("reductionAdmissionCaller");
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
     * A provider that lags the chain: both head sources stay at `atBlock`
     * (default: the current block) until released: `eth_blockNumber` answers
     * it and the serving node's pushed head is hidden, so a read at the head
     * asks the node; every `latest` read stays at it too. `holdLogs`:
     * streamed logs above that block are held too, as when every node lags;
     * otherwise another node keeps streaming them. Returns the pinned block.
     */
    public async lagChainView(
        holdLogs: boolean,
        atBlock?: number
    ): Promise<number> {
        const provider = this.multiRpcProvider;
        const pinned = atBlock ?? (await provider.getBlockNumber());
        const pinnedTag = toQuantity(pinned);
        const send = provider.send.bind(provider);
        this.stubOriginals.set("chainViewSend", send);
        // the pushed head is the second head source: hidden, so readAtHead asks
        provider.servingNodeHead = () => undefined;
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
        Reflect.deleteProperty(this.multiRpcProvider, "servingNodeHead");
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
    public async holdStateMutexOnState(
        height: BlockHeight,
        encodedState?: string
    ): Promise<void> {
        const sm = this.sm;
        const machine = sm.diamondStateMachine;
        // a state pruned here is passed in by the caller, which read it
        // while it was held
        const heldState = encodedState ?? this.readStateAt(sm.forkId, height);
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
     * Park dispute audits after their replay and before the checks on the
     * latest state until released, so a test can move real state mid-audit
     * deterministically.
     */
    public installLatestStateAuditHold(): void {
        const audit = this.sm.disputeValidationService["latestStateAudit"];
        if (!this.stubOriginals.has("latestStateAudit"))
            this.stubOriginals.set("latestStateAudit", audit.check);
        const original = this.stubOriginals.get(
            "latestStateAudit"
        ) as typeof audit.check;
        let releaseGate!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        const held: HeldCallState = {
            entered: 0,
            released: false,
            gate,
            release: () => {
                held.released = true;
                releaseGate();
            }
        };
        this.heldLatestStateAudit = held;
        audit.check = async (...args) => {
            held.entered += 1;
            this.heldLatestStateAuditWaiters
                .splice(0)
                .forEach((resolve) => resolve());
            await gate;
            return original.apply(audit, args);
        };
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
     * Test-harness pruning of one stored state snapshot by hash. A genesis
     * snapshot is refused.
     */
    public deleteStoredSnapshot(snapshotHash: Hash): void {
        const { stateSnapshots } = this.sm.storage;
        const snapshot = stateSnapshots.getStateSnapshotByHash(snapshotHash);
        if (!snapshot)
            throw new Error(
                `deleteStoredSnapshot: no stored snapshot ${snapshotHash}`
            );
        if (snapshot.isGenesis)
            throw new Error("deleteStoredSnapshot: a genesis snapshot is kept");
        stateSnapshots.deleteStateSnapshot(snapshotHash);
    }

    /** Remove one required application state; session teardown discards the peer. */
    public deleteStoredState(stateHash: Hash): boolean {
        return this.sm.storage.stateMachineStates["statesByHash"].delete(
            stateHash
        );
    }

    /**
     * Park every dispute output computation (the local dispute executor's
     * `computeDisputeOutputSnapshotData`) until released. Its two callers are
     * `DisputeBuilder.constructDispute`, after the dispute marker and before
     * the dispute is signed or stored, and the commit handler of a final
     * dispute, before it installs the reduced result. `at: "auditingData"`
     * parks `DisputeBuilder.buildAuditingData` instead: inside
     * `constructDispute`, before it reads the force-exit flag.
     */
    public installAuditingDataRebuildHold(
        at: "output" | "auditingData" = "output"
    ): void {
        if (at === "auditingData") return this.installAuditingDataBuildHold();
        const executor = this.sm.diamondStateMachine.localDisputeExecutor;
        if (!this.stubOriginals.has("auditingDataRebuild")) {
            this.stubOriginals.set(
                "auditingDataRebuild",
                executor.computeDisputeOutputSnapshotData
            );
        }
        const original = this.stubOriginals.get(
            "auditingDataRebuild"
        ) as typeof executor.computeDisputeOutputSnapshotData;
        let releaseGate!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        const held: HeldCallState = {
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
        executor.computeDisputeOutputSnapshotData = Object.assign(
            original.bind(executor),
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
        const held: HeldCallState = {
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
     * whose only call is `updateStateSnapshotFork`) after the first `skip`,
     * at their send, and record the call names of every multicall the peer
     * sends; the other sends run for real.
     */
    public installAdoptionPostFailure(failures: number, skip = 0): void {
        const contract = this.sm.stateChannelManagerContract;
        if (!this.stubOriginals.has("adoptionPostFailure")) {
            this.stubOriginals.set("adoptionPostFailure", contract.multicall);
        }
        const original = this.stubOriginals.get(
            "adoptionPostFailure"
        ) as StateChannelManagerInterface["multicall"];
        this.recordedMulticallNames = [];
        let failed = 0;
        let skipped = 0;
        contract.multicall = new Proxy(original, {
            apply: (target, receiver, parameters) => {
                const names = (parameters[0] as string[]).map(
                    (data) =>
                        contract.interface.parseTransaction({ data })?.name ??
                        "unknown"
                );
                this.recordedMulticallNames.push(names);
                const isAdoption =
                    names.length === 1 &&
                    names[0] === "updateStateSnapshotFork";
                if (isAdoption && skipped < skip) skipped++;
                else if (isAdoption && failed < failures) {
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

    /**
     * This peer's first reduce (a multicall carrying `reduceAndFinalize`) is
     * not sent: it stands in as mined and failed without revert data, with a
     * replay that passes, so tryHandleEvmError resends it through the
     * signer. Later sends run for real.
     */
    public installMinedReduceFailure(): void {
        const contract = this.sm.stateChannelManagerContract;
        if (this.stubOriginals.has("minedReduceFailure"))
            throw new Error("the mined reduce failure is already installed");
        const original = contract.multicall;
        this.stubOriginals.set("minedReduceFailure", original);
        let hasFailed = false;
        contract.multicall = new Proxy(original, {
            apply: async (target, receiver, parameters) => {
                const calls = parameters[0] as string[];
                const carriesReduce = calls.some(
                    (data) =>
                        contract.interface.parseTransaction({ data })?.name ===
                        "reduceAndFinalize"
                );
                if (!carriesReduce || hasFailed)
                    return Reflect.apply(target, receiver, parameters);
                hasFailed = true;
                return {
                    to: await contract.getAddress(),
                    from: await this.sm.signer.getAddress(),
                    data: contract.interface.encodeFunctionData("multicall", [
                        calls
                    ]),
                    value: 0n,
                    provider: { call: async () => "0x" },
                    wait: async () => {
                        // ethers gives every answer of a node a code
                        throw Object.assign(
                            new Error(
                                "injected reduce mined without revert data"
                            ),
                            { code: "CALL_EXCEPTION" }
                        );
                    }
                };
            }
        });
    }

    public restoreMinedReduceFailure(): void {
        const original = this.stubOriginals.get("minedReduceFailure");
        if (original === undefined) return;
        this.sm.stateChannelManagerContract.multicall =
            original as StateChannelManagerInterface["multicall"];
        this.stubOriginals.delete("minedReduceFailure");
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
        const held: HeldCallState = {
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
     */
    public installProofWalkHold(): void {
        const agreementManager = this.sm.agreementManager;
        if (!this.stubOriginals.has("proofWalkHold"))
            this.stubOriginals.set(
                "proofWalkHold",
                agreementManager.walkStateProofTiers.bind(agreementManager)
            );
        const original = this.stubOriginals.get(
            "proofWalkHold"
        ) as typeof agreementManager.walkStateProofTiers;
        const held = this.heldProofWalks;
        agreementManager.walkStateProofTiers = async function* (
            forkId,
            stateProof,
            evidence,
            chainSnapshot
        ) {
            const latest =
                agreementManager.getLatestBlockFromStateProof(stateProof);
            await new Promise<void>((release) =>
                held.push({
                    latestBlockHash: String(latest?.hash ?? ""),
                    release
                })
            );
            yield* original(forkId, stateProof, evidence, chainSnapshot);
        };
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
        this.sm.agreementManager.walkStateProofTiers =
            original as typeof this.sm.agreementManager.walkStateProofTiers;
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
        const executor = this.sm.diamondStateMachine.localDisputeExecutor;
        executor.computeDisputeOutputSnapshotData =
            original as typeof executor.computeDisputeOutputSnapshotData;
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

    public releaseLatestStateAuditHold(): boolean {
        this.heldLatestStateAudit?.release();
        this.heldLatestStateAudit = undefined;
        const original = this.stubOriginals.get("latestStateAudit");
        if (original === undefined) return false;
        const audit = this.sm.disputeValidationService["latestStateAudit"];
        audit.check = original as typeof audit.check;
        this.stubOriginals.delete("latestStateAudit");
        return true;
    }

    /** Resolve with the parked-caller count once at least one is held. */
    public waitForHeldLatestStateAudit(): Promise<number> {
        const held = this.heldLatestStateAudit;
        if (!held) {
            return Promise.reject(
                new Error("latestStateAudit hold not installed")
            );
        }
        if (held.entered > 0) return Promise.resolve(held.entered);
        return new Promise((resolve) =>
            this.heldLatestStateAuditWaiters.push(() => resolve(held.entered))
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

    get multiRpcProvider() {
        const provider = this.chainProvider;
        if (!(provider instanceof MultiRpcProvider))
            throw new Error("Expected the runtime RPC node provider");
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

    /**
     * Fail the chain's slash reads made by `recoverOnChainSlashes`; the
     * reads outside a recovery (a dispute's construction) are untouched.
     */
    failOnChainSlashesRead(): void {
        const contract = this.sm.stateChannelManagerContract;
        const service = this.sm.eventSyncService;
        const recover = service.recoverOnChainSlashes;
        let isRecovering = false;
        service.recoverOnChainSlashes = async (...parameters) => {
            isRecovering = true;
            try {
                return await recover.apply(service, parameters);
            } finally {
                isRecovering = false;
            }
        };
        this.restoreOnChainSlashesRecovery = () => {
            service.recoverOnChainSlashes = recover;
        };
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
            if (isRecovering && String(transaction.data).includes(selector))
                throw failedChainRead(
                    new Error("authoritative slash read failed")
                );
            return original(transaction);
        };
    }

    restoreOnChainSlashesRead(): boolean {
        this.restoreOnChainSlashesRecovery?.();
        this.restoreOnChainSlashesRecovery = undefined;
        const original = this.stubOriginals.get("onChainSlashesRead");
        if (original === undefined) return false;
        this.chainProvider.call = original as typeof this.chainProvider.call;
        this.stubOriginals.delete("onChainSlashesRead");
        return true;
    }

    /**
     * Make the local genesis hook fail: a real revert (the call runs
     * with its arguments cut), or `message` thrown outside the EVM, as the
     * executor itself failing.
     */
    failGenesisHook(message: string, failure: "revert" | "executor"): void {
        interceptLocalGenesisHook(this.sm, async (data, forward) => {
            if (failure === "executor") throw new Error(message);
            return forward(dataSlice(data, 0, 4));
        });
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

    /**
     * Make `onInboundMessagesProcessed` throw for every dispatched inbound log,
     * a recovery's dispatch included.
     */
    failInboundMessagesProcessedHandler(): void {
        const eventHandler = this.sm.eventHandler;
        if (!this.stubOriginals.has("inboundMessagesProcessedHandler")) {
            this.stubOriginals.set(
                "inboundMessagesProcessedHandler",
                eventHandler.onInboundMessagesProcessed.bind(eventHandler)
            );
        }
        eventHandler.onInboundMessagesProcessed = async () => {
            throw new Error("stubbed onInboundMessagesProcessed failure");
        };
    }

    /**
     * Make `onChainSlashed` and `onDisputeKilled` throw for every dispatched
     * slash or kill log, a recovery's dispatch included.
     */
    failSlashHandlers(): void {
        const eventHandler = this.sm.eventHandler;
        if (!this.stubOriginals.has("chainSlashedHandler")) {
            this.stubOriginals.set(
                "chainSlashedHandler",
                eventHandler.onChainSlashed.bind(eventHandler)
            );
            this.stubOriginals.set(
                "disputeKilledHandler",
                eventHandler.onDisputeKilled.bind(eventHandler)
            );
        }
        eventHandler.onChainSlashed = async () => {
            throw new Error("stubbed slash handler failure");
        };
        eventHandler.onDisputeKilled = async () => {
            throw new Error("stubbed slash handler failure");
        };
    }

    restoreSlashHandlers(): boolean {
        const slashed = this.stubOriginals.get("chainSlashedHandler");
        const killed = this.stubOriginals.get("disputeKilledHandler");
        if (slashed === undefined || killed === undefined) return false;
        this.sm.eventHandler.onChainSlashed =
            slashed as typeof this.sm.eventHandler.onChainSlashed;
        this.sm.eventHandler.onDisputeKilled =
            killed as typeof this.sm.eventHandler.onDisputeKilled;
        this.stubOriginals.delete("chainSlashedHandler");
        this.stubOriginals.delete("disputeKilledHandler");
        return true;
    }

    restoreInboundMessagesProcessedHandler(): boolean {
        const original = this.stubOriginals.get(
            "inboundMessagesProcessedHandler"
        );
        if (original === undefined) return false;
        this.sm.eventHandler.onInboundMessagesProcessed =
            original as typeof this.sm.eventHandler.onInboundMessagesProcessed;
        this.stubOriginals.delete("inboundMessagesProcessedHandler");
        return true;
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
        this.failHeldDisputeCommitted = false;
        eventHandler.onDisputeCommitted = async (...args) => {
            gate.entered += 1;
            await gate.gate;
            if (this.failHeldDisputeCommitted)
                throw new Error("stubbed in-flight onDisputeCommitted failure");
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

    /**
     * The handlings held by {@link holdDisputeCommittedHandlingUntilLogQuery}
     * fail when they run, before the real handler stores the dispute. Only
     * the handlings already in flight fail; a later dispatch runs the real
     * handler.
     */
    failHeldDisputeCommittedHandling(): void {
        this.failHeldDisputeCommitted = true;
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
     * Record-only probe over the sends that carry this peer's own dispute
     * upload (`DisputeBundleSender`). A real upload posts an on-chain dispute
     * against the live fork, which derails the session, so the probe records
     * the send and hands the sender a stand-in transaction that lands; the
     * real uploads keep their coverage on the e2e paths. `holdSubmissions`
     * parks every recorded send after its estimate, before its broadcast, so a
     * second caller can be observed queueing behind the dispute mutex.
     * `failure` makes the send (or its `wait()`) fail - a custom error reverts
     * with the real 4-byte selector, exactly what the SDK's decoder reads off
     * a real revert; in a bundle of several calls it refuses the upload alone,
     * as the chain does.
     */
    public installDisputeSubmissionRecorder(
        holdSubmissions: boolean,
        failure?: DisputeSubmissionFailureSpec,
        forward = false,
        refuseUpload?: RefusedUploadKind
    ): void {
        this.restoreDisputeSubmissions();
        this.recordedDisputeSubmissions.length = 0;
        this.disputeSubmissionHold = holdSubmissions
            ? this.createSubmissionHold()
            : undefined;
        let failuresRemaining = failure?.times ?? Infinity;
        this.restoreDisputeSubmissionRecorder = this.interceptBundleSends({
            isIntercepted: (bundle) => bundle.uploadCall !== undefined,
            begin: (bundle) => {
                const entry = this.describeSubmission(bundle);
                const activeFailure =
                    failuresRemaining > 0 ? failure : undefined;
                if (activeFailure) failuresRemaining -= 1;
                return {
                    bundle: refuseUpload
                        ? {
                              ...bundle,
                              uploadCall: this.refusedUploadCall(
                                  bundle.uploadCall!,
                                  refuseUpload
                              )
                          }
                        : bundle,
                    standIn:
                        forward && !activeFailure
                            ? undefined
                            : { failure: activeFailure },
                    onAttempted: () => {
                        if (!this.recordedDisputeSubmissions.includes(entry))
                            this.recordedDisputeSubmissions.push(entry);
                    },
                    // a held upload meets the chain only once released: its
                    // estimate runs then
                    beforeEstimate: async () => {
                        if (!this.disputeSubmissionHold) return;
                        this.recordedDisputeSubmissions.push(entry);
                        await this.parkAtSubmissionHold(
                            this.disputeSubmissionHold
                        );
                    },
                    beforeBroadcast: async (gasLimit) => {
                        entry.gasLimit =
                            gasLimit === null ? null : String(gasLimit);
                    },
                    onAnswer: (refusals) => {
                        // the upload follows the proofs
                        const refusal = refusals.find(
                            ({ index }) => index === bundle.proofs.length
                        );
                        entry.revert = recordedRevert(refusal?.error);
                        entry.waited = refusal === undefined;
                    },
                    onError: (error) => {
                        entry.revert = recordedRevert(error);
                    }
                };
            }
        });
    }

    /**
     * Runs `interceptor` on this peer's dispute bundles it names until the
     * returned function removes it; every other bundle is sent as it is. The
     * recorders of different bundles are removed on their own.
     */
    private interceptBundleSends(interceptor: BundleInterceptor): () => void {
        const interceptors = (this.bundleInterceptors ??=
            this.installBundleInterceptors());
        interceptors.add(interceptor);
        return () => {
            interceptors.delete(interceptor);
        };
    }

    /** Wraps the real dispute sender and signer once, for the runtime's life. */
    private installBundleInterceptors(): Set<BundleInterceptor> {
        const interceptors = new Set<BundleInterceptor>();
        const sender = this.sm.disputeManager["bundleSender"];
        const signer = this.sm.signer;
        const send = sender.send;
        const readFailures = sender["readFailures"];
        const gasLimitFor = sender["gasLimitFor"];
        const sendTransaction = signer.sendTransaction;
        const context = new AsyncLocalStorage<InterceptedBundle>();
        const intercepts = new WeakMap<SentBundle, InterceptedBundle>();
        const broadcast = new WeakSet<InterceptedBundle>();
        sender.send = async (bundle) => {
            const intercepted = [...interceptors]
                .find(({ isIntercepted }) => isIntercepted(bundle))
                ?.begin(bundle);
            if (!intercepted) return send.call(sender, bundle);
            try {
                const sent = await context.run(intercepted, () =>
                    send.call(sender, intercepted.bundle)
                );
                if (sent.refusal && !broadcast.has(intercepted))
                    intercepted.onAttempted();
                intercepts.set(sent, intercepted);
                return sent;
            } catch (error) {
                if (isRevert(error) && !broadcast.has(intercepted))
                    intercepted.onAttempted();
                intercepted.onError(error);
                throw error;
            }
        };
        sender["readFailures"] = async (sent) => {
            const intercepted = intercepts.get(sent);
            try {
                const refusals = await readFailures.call(sender, sent);
                // none: the node refused the transaction at submission
                if (refusals) intercepted?.onAnswer(refusals);
                return refusals;
            } catch (error) {
                intercepted?.onError(error);
                throw error;
            }
        };
        sender["gasLimitFor"] = async (data, doesReplay) => {
            await context.getStore()?.beforeEstimate?.();
            try {
                return await gasLimitFor.call(sender, data, doesReplay);
            } catch (error) {
                // the chain's refusal of a stand-in decides nothing
                if (!context.getStore()?.standIn || !isRevert(error))
                    throw error;
                return 0n;
            }
        };
        signer.sendTransaction = async (transaction) => {
            const intercepted = context.getStore();
            if (!intercepted) return sendTransaction.call(signer, transaction);
            if (!broadcast.has(intercepted)) {
                broadcast.add(intercepted);
                intercepted.onAttempted();
            }
            await intercepted.beforeBroadcast(
                transaction.gasLimit == null
                    ? null
                    : BigInt(transaction.gasLimit)
            );
            return intercepted.standIn
                ? this.standInTransaction(
                      intercepted.bundle,
                      transaction,
                      intercepted.standIn.failure
                  )
                : sendTransaction.call(signer, transaction);
        };
        return interceptors;
    }

    /**
     * The transaction of a bundle that is not broadcast: it lands, or
     * `failure` refuses it. The chain names the refusal of one call of
     * several in its receipt (`MulticallCallFailed`); a single call is
     * refused whole, at the send or at its `wait()`.
     */
    private async standInTransaction(
        { proofs, uploadCall }: DisputeBundle,
        transaction: TransactionRequest,
        failure?: DisputeSubmissionFailureSpec
    ): Promise<TransactionResponse> {
        const contract = this.sm.stateChannelManagerContract;
        const callCount = proofs.length + (uploadCall ? 1 : 0);
        const isRefusedCall =
            failure?.customError !== undefined && callCount > 1;
        if (failure?.at === "send" && !isRefusedCall)
            throw this.submissionFailure(failure);
        const logs = isRefusedCall
            ? [
                  {
                      address: await contract.getAddress(),
                      ...contract.interface.encodeEventLog(
                          "MulticallCallFailed",
                          [
                              callCount - 1,
                              factory.encodedCustomErrorRevert(
                                  failure.customError!,
                                  failure.customErrorArgs
                              )
                          ]
                      )
                  }
              ]
            : [];
        const answer = async <T>(landed: T): Promise<T> => {
            if (failure && !isRefusedCall)
                throw this.submissionFailure(failure);
            return landed;
        };
        // a tx that reverts also reverts the preflight `call` that
        // tryHandleEvmError retries through, unless `preflightPasses`: then
        // it resends the transaction through the real signer
        const standIn = {
            to: transaction.to,
            from: await this.sm.signer.getAddress(),
            data: transaction.data,
            value: 0n,
            provider: {
                call: () => (failure?.preflightPasses ? "0x" : answer("0x"))
            },
            wait: () => answer({ logs })
        };
        return standIn as unknown as TransactionResponse;
    }

    private createSubmissionHold(): DisputeSubmissionHold {
        const { gate, release } = this.createGate();
        return { gate, release, held: 0 };
    }

    private async parkAtSubmissionHold(
        hold: DisputeSubmissionHold | undefined
    ): Promise<void> {
        if (!hold) return;
        hold.held += 1;
        await hold.gate;
    }

    /**
     * A stand-in that records the send but keeps the original method's helpers
     * (`populateTransaction`, `staticCall`, …) callers use.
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

    /** `uploadCall` rewritten as `kind` says. */
    private refusedUploadCall(
        uploadCall: string,
        kind: RefusedUploadKind
    ): string {
        const manager: Interface =
            this.sm.stateChannelManagerContract.interface;
        if (kind === "emptyRevert")
            return manager.getFunction("multicall")!.selector;
        if (kind === "reasonStringRevert")
            return manager.encodeFunctionData("depositAssetsComposable", [[]]);
        const upload = manager.parseTransaction({ data: uploadCall })!;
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
        return manager.encodeFunctionData(upload.fragment, [
            confirmation,
            ...upload.args.slice(1)
        ]);
    }

    /** The fields a test asserts on of a bundle that carries our upload, before it is sent. */
    private describeSubmission({
        proofs,
        uploadCall
    }: DisputeBundle): RecordedDisputeSubmission {
        const upload =
            this.sm.stateChannelManagerContract.interface.parseTransaction({
                data: uploadCall!
            })!;
        const isBundle = proofs.length > 0;
        return {
            method: isBundle ? "multicallIndependent" : upload.name,
            innerMethods: isBundle
                ? [
                      ...proofs.map((proof) =>
                          "dispute" in proof
                              ? "applyDisputeFraudProofs"
                              : "applyFraudProofs"
                      ),
                      upload.name
                  ]
                : [],
            encodedDispute: String(upload.args[0].signedDispute[0]),
            encodedAuditingData:
                upload.name === "uploadDisputeWithCalldata"
                    ? (Codec.encode(
                          upload.args[1],
                          Type.DisputeAuditingData
                      ) as string)
                    : null,
            fraudProofParticipants: proofs.flatMap((proof) =>
                "dispute" in proof ? [] : proof.slashes.map(String)
            ),
            gasLimit: null,
            waited: false,
            revert: null
        };
    }

    private submissionFailure(failure: DisputeSubmissionFailureSpec): unknown {
        if (failure.customError) {
            // Built from the error's own ABI fragment; a hand-hashed `Name()`
            // selector decodes to nothing once the error gains a parameter.
            return {
                data: factory.encodedCustomErrorRevert(
                    failure.customError,
                    failure.customErrorArgs
                )
            };
        }
        // ethers gives every answer of a node, also a refused send, a code
        return Object.assign(
            new Error(failure.message ?? "dispute upload failed"),
            { code: "UNKNOWN_ERROR" }
        );
    }

    public restoreDisputeSubmissions(): boolean {
        this.disputeSubmissionHold?.release();
        this.disputeSubmissionHold = undefined;
        const restore = this.restoreDisputeSubmissionRecorder;
        this.restoreDisputeSubmissionRecorder = undefined;
        restore?.();
        return restore !== undefined;
    }

    /**
     * Record every kill this peer sends without its own dispute (a lone
     * `applyDisputeFraudProofs`) and how it settled, still running the real
     * transaction. `holdApplies` parks each send after its estimate until
     * released, so several kills can be staged inside one live kill window;
     * `failure` reverts the send (or its `wait()`) instead of sending it,
     * for the first `failure.times` sends when set.
     */
    public installDisputeFraudProofApplyRecorder(
        holdApplies: boolean,
        failure?: DisputeSubmissionFailureSpec
    ): void {
        this.restoreDisputeFraudProofApplies();
        this.recordedFraudProofApplies.length = 0;
        this.fraudProofApplyHold = holdApplies
            ? this.createSubmissionHold()
            : undefined;
        let failuresRemaining = failure?.times ?? Infinity;
        this.restoreFraudProofApplyRecorder = this.interceptBundleSends({
            isIntercepted: ({ proofs, uploadCall }) =>
                uploadCall === undefined &&
                proofs.some((proof) => "dispute" in proof),
            begin: (bundle) => {
                const entry: RecordedFraudProofApply = {
                    // a dispute fraud proof slashes its disputer alone
                    participants: bundle.proofs.map((proof) =>
                        String(proof.slashes[0])
                    ),
                    gasLimit: null,
                    error: null,
                    customError: null,
                    waited: false
                };
                const fail = (error: unknown) => {
                    entry.error = errorMessage(error);
                    entry.customError =
                        tryDecodeCustomError(error)?.name ?? null;
                };
                const activeFailure =
                    failuresRemaining > 0 ? failure : undefined;
                if (activeFailure) failuresRemaining -= 1;
                return {
                    bundle,
                    // an injected failure replaces the send entirely -
                    // forwarding it would leave a landed transaction behind a
                    // "failed" apply
                    standIn: activeFailure && { failure: activeFailure },
                    onAttempted: () =>
                        this.recordedFraudProofApplies.push(entry),
                    beforeBroadcast: async (gasLimit) => {
                        entry.gasLimit =
                            gasLimit === null ? null : String(gasLimit);
                        await this.parkAtSubmissionHold(
                            this.fraudProofApplyHold
                        );
                    },
                    onAnswer: ([refusal]) => {
                        if (refusal) fail(refusal.error);
                        else entry.waited = true;
                    },
                    onError: fail
                };
            }
        });
    }

    public restoreDisputeFraudProofApplies(): boolean {
        this.fraudProofApplyHold?.release();
        this.fraudProofApplyHold = undefined;
        const restore = this.restoreFraudProofApplyRecorder;
        this.restoreFraudProofApplyRecorder = undefined;
        restore?.();
        return restore !== undefined;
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
     * Probe on the local dispute executor's `verifyOutboundRunAboveAnchor`: the dispute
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
        const executor = this.sm.diamondStateMachine.localDisputeExecutor;
        const original = executor.verifyOutboundRunAboveAnchor;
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
        // the callers use only staticCall; the probe patches that member
        executor.verifyOutboundRunAboveAnchor = Object.assign(
            original.bind(executor),
            {
                staticCall: async (
                    ...args: Parameters<typeof original.staticCall>
                ) => {
                    probe.calls += 1;
                    if (probe.calls === 1) await gate;
                    if (answerInvalid)
                        return { isValid: false, aboveAnchor: [] };
                    return original.staticCall(...args);
                }
            }
        ) as unknown as typeof original;
    }

    public restoreOutboundRunVerificationProbe(): boolean {
        this.outboundRunVerificationProbe?.release();
        this.outboundRunVerificationProbe = undefined;
        const original = this.stubOriginals.get("outboundRunVerification");
        if (original === undefined) return false;
        const executor = this.sm.diamondStateMachine.localDisputeExecutor;
        executor.verifyOutboundRunAboveAnchor =
            original as typeof executor.verifyOutboundRunAboveAnchor;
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
                    throw failedChainRead(
                        new Error(REPLAY_GAS_READ_STUB_FAILURE)
                    );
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

    /**
     * The peer's view for `observeSync`: the active fork, the status, the VM
     * state, its held proof of the active fork as `getProof` builds it (null
     * while not provable) with the proof's final point, and its tip on
     * `forkId`. The VM state's read is issued first; every other field is
     * read with no await between them.
     */
    private async readSyncView(forkId: ForkId): Promise<SyncView> {
        const sm = this.sm;
        const vmState = sm.diamondStateMachine.getState();
        const built = sm.stateProof.getProof(sm.forkId);
        const view = {
            forkId: sm.forkId,
            status: sm.status,
            finalized: built
                ? {
                      hash: String(built.finalizedSnapshot.hash),
                      height: Number(built.finalizedSnapshot.blockHeight)
                  }
                : null,
            proof: built
                ? JSON.stringify(
                      built.stateProof.milestones.map((milestone) =>
                          milestone.blockConfirmations.map((confirmation) => ({
                              block: confirmation.signedBlock.encodedBlock,
                              signatures: [...confirmation.signatures]
                                  .map(String)
                                  .sort()
                          }))
                      )
                  )
                : null,
            latestHeight: sm.stateProof.getTip(forkId)?.block.height ?? null
        };
        return { ...view, vmState: String(await vmState) };
    }

    /** The full state this node holds at `height` of `forkId`; its genesis state below height 0. */
    private readStateAt(forkId: ForkId, height: BlockHeight) {
        const { stateProof } = this.sm;
        const block = stateProof.getBlock(forkId, height);
        const snapshot =
            height < 0
                ? stateProof.getGenesis(forkId)
                : block && stateProof.getSnapshot(block.stateSnapshotHash);
        return (
            snapshot && stateProof.getFullState(snapshot.stateMachineStateHash)
        );
    }

    /**
     * Runs `around` for each tail block a sync's dry run takes, with the
     * block, its dry-run proof and the real pipeline call; a dispute replay
     * is not touched. Returns the restore.
     */
    private wrapDryRunBlocks(
        around: (
            confirmation: BlockConfirmationStruct,
            dryRun: StateProofModule,
            run: () => Promise<boolean>
        ) => Promise<boolean>
    ): () => void {
        const ingest = this.sm.blockIngestService;
        const original = ingest.onBlockConfirmationStruct;
        ingest.onBlockConfirmationStruct = (confirmation, options) => {
            const run = () => original.call(ingest, confirmation, options);
            return options.stateProof.isRecordingAccepted()
                ? around(confirmation, options.stateProof, run)
                : run();
        };
        return () => {
            ingest.onBlockConfirmationStruct = original;
        };
    }
}

export default StubService;
