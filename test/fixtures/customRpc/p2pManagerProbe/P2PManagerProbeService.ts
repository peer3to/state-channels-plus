// @spec-test-coverage-ignore: worker-side support service for mapped P2PManager component cases
import type { PingPongRpc } from "../PingPongRpcManifest";
import { P2PManagerProbeRpcMethods } from "./P2PManagerProbeRpcMethods";
import Clock from "@/Clock";
import { DisconnectPolicy } from "@/DisconnectPolicy";
import { ChainReadFailedError } from "@/evm/p2pRuntime/rpcNodes/ChainReadFailedError";
import type P2PManager from "@/P2PManager";
import PeerProfile from "@/PeerProfile";
import ProfileManager from "@/ProfileManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import InitHandshakeService from "@/rpc/network/services/initHandshake/InitHandshakeService";
import LobbyMatchingService from "@/rpc/network/services/lobbyMatching/LobbyMatchingService";
import type { LobbyMatch } from "@/rpc/network/services/lobbyMatching/LobbyMatchingTypes";
import { compareAddresses } from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationHelpers";
import OpenChannelNegotiationService from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationService";
import type {
    MatchedNegotiationOptions,
    NegotiationMode,
    NegotiationOutcome
} from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationService";
import {
    UNKNOWN_STATE,
    type WebRTCConnectionCallbacks,
    type WebRTCConnectionStateSnapshot
} from "@/rpc/network/services/WebRTCSetup/connection/WebRTCConnectionTypes";
import type { RpcRequestId } from "@/rpc/router/ARpcRouter";
import { MAX_RPC_FRAME_BYTES } from "@/rpc/Rpc";
import type Rpc from "@/rpc/Rpc";
import { BlacklistStorage } from "@/storage/BlacklistStorage";
import { HolepunchTransport, WebRTCTransport } from "@/transport";
import NetworkTransport from "@/transport/NetworkTransport";
import { TransportType, type OpenConnection } from "@/transport/TransportType";
import { Status } from "@/types";
import type { Address, ChannelId, Timestamp } from "@/types/types";
import {
    Codec,
    DetachedPromises,
    SignatureUtils,
    Type,
    getChecksumAddress
} from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import { errorAbis } from "@/utils/GeneratedArtifacts";
import type { Logger } from "@/utils/logging";
import type { TimeoutManager } from "@/utils/TimeoutManager";
import { buildOpenChannel } from "@test/fixtures/buildOpenChannel";
import {
    RecordingBannablePeerInfo,
    RecordingHolepunchSocket,
    RecordingSwarm,
    RecordingWebRTCDataChannel
} from "@test/fixtures/P2PTransportFixture";
import { waitForPlain } from "@test/utils/waitForPlain";
import { Buffer } from "buffer";
import { ethers } from "ethers";
import sinon from "sinon";

const HyperDHT = require("hyperdht");
const Hyperswarm = require("hyperswarm");

/**
 * A contract `open` stub: `send` answers the transaction and `simulate` its
 * static call, which passes unless given.
 */
function openStub<T>(
    send: (...args: never[]) => Promise<unknown>,
    simulate: () => Promise<unknown> = async () => undefined
): T {
    return Object.assign(send, { staticCall: simulate }) as unknown as T;
}

/** Holepunch log messages a logger spy recorded, in order. */
function holepunchMessages(spy: sinon.SinonSpy): string[] {
    return spy.args
        .map((args) => String(args[0]))
        .filter((message) => message.startsWith("Holepunch"));
}

/** Let every pending promise callback run. */
function settleCallbacks(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

class RecordingTransport extends NetworkTransport {
    public transportType = TransportType.HOLEPUNCH;
    public readonly frames: string[] = [];
    public closeCalls = 0;
    public sendError?: Error;
    public closeError?: Error;

    private frameWaiters: (() => void)[] = [];

    public _send(frame: string): void {
        if (this.sendError) throw this.sendError;
        this.frames.push(frame);
        const waiters = this.frameWaiters;
        this.frameWaiters = [];
        for (const wake of waiters) wake();
    }

    /** Resolve once a recorded frame matches `predicate`. */
    public async waitForFrame(
        predicate: (frame: string) => boolean
    ): Promise<void> {
        while (!this.frames.some(predicate))
            await new Promise<void>((wake) => this.frameWaiters.push(wake));
    }

    // Overrides NetworkTransport.onMessage: deliver through this probe transport.
    public override onMessage(): void {}

    protected _close(): void {
        this.closeCalls += 1;
        if (this.closeError) throw this.closeError;
    }
}

export type DispatchHeadProbe = {
    oversizedDisconnected: boolean;
    oversizedBlacklisted: boolean;
    exactLimitAccepted: boolean;
    malformedDisconnected: boolean;
    malformedBlacklisted: boolean;
    unknownServiceDisconnected: boolean;
    unknownServiceBlacklisted: boolean;
    responseClassifiedBeforeDispatch: boolean;
};

export type FrameByteBoundaryProbe = {
    multibyteExactAccepted: boolean;
    multibyteOverDisconnected: boolean;
    multibyteOverBlacklisted: boolean;
    validJsonInvalidEnvelopeDisconnected: boolean;
    validJsonInvalidEnvelopeBlacklisted: boolean;
};

export type DispatchOutcomeProbe = {
    validMethodStayedConnected: boolean;
    validMethodCalls: number;
    unknownMethodDisconnected: boolean;
    unknownMethodBlacklisted: boolean;
    throwingServiceDisconnected: boolean;
    throwingServiceBlacklisted: boolean;
};

export type RequestSettlementProbe = {
    successValue: string;
    remoteError: string;
    defaultRemoteError: string;
    sendError: string;
    pendingCount: number;
    timerCount: number;
};

export type RequestRaceProbe = {
    firstOutcome: string;
    connectionPresent: boolean;
    pendingCount: number;
    timerCount: number;
};

export type TimeoutSelectionProbe = {
    defaultOutcome: string;
    explicitOutcome: string;
    pendingCount: number;
    timerCount: number;
};

export type ConcurrentSettlementProbe = {
    firstRequestId: string;
    secondRequestId: string;
    firstValue: string;
    secondValue: string;
    racedValue: string;
    pendingCount: number;
    timerCount: number;
};

export type DisposalProbe = {
    outcomes: string[];
    samePromise: boolean;
    pendingCount: number;
    timerCount: number;
};

export type DisconnectCleanupProbe = {
    closeCalls: number;
    connectionRemoved: boolean;
    profileTransportRetained: boolean;
    pendingError: string;
    pendingCount: number;
    timerCount: number;
};

export type TransportRetirementProbe = {
    isOldRequestPendingOnReplacement: boolean;
    oldRequestValue: string;
    oldConnectionRemoved: boolean;
    replacementConnected: boolean;
    replacementValue: string;
    pendingCount: number;
    timerCount: number;
};

export type RemoteRetirementProbe = {
    hookCallsAfterRemoteRetirement: number;
    hookCallsAfterLastClose: number;
};

export type BulkPenaltyProbe = {
    blacklisted: boolean[];
    disconnected: boolean[];
};

export type ConnectedPeerFallbackProbe = {
    connectedPeers: string[];
};

export type ConnectionsChangedProbe = {
    /** Each onConnectionsChanged set, in order. */
    snapshots: OpenConnection[][];
    openConnections: OpenConnection[];
};

export type ProfileDisconnectLifecycleProbe = {
    unauthenticatedFinalCount: number;
    authenticatedRebindCount: number;
    upgradeCountBeforeFinal: number;
    fallbackWasPromoted: boolean;
    upgradeFinalCount: number;
    repeatedCloseCount: number;
    unsubscribeCount: number;
};

export type LobbyProtocolProbe = {
    role: string;
    firstStatus: string;
    concurrentStatus: string;
    malformedCommitStatus: string;
    validCommitStatus: string;
    candidateCountAfterSameEpochUnavailable: number;
    candidateCountAfterSameEpochReadvertisement: number;
    candidateCountAfterStaleAvailability: number;
    matchPeer: string;
    matchHasChannelId: boolean;
    localChannelId: string;
    lobbyTransportsExcludedBeforeCommit: boolean;
    ordinaryHookCountBeforeCommit: number;
    selectedTransportPromotedAtCommit: boolean;
    selectedTransportHeldAfterExpiredTimeout: boolean;
    selectedTransportConnectedAfterCompletion: boolean;
    nonSelectedTransportClosed: boolean;
    ordinaryHookCountAfterCommit: number;
    ordinaryHookCountAfterCompletion: number;
    selectedPeerReceivedOrdinaryBroadcast: boolean;
    discardedPeerMissedOrdinaryBroadcast: boolean;
};

/** How a committed lobby handoff ends without an opened channel. */
export type LobbyHandoffExit = "release" | "disconnect";

export type LobbyHandoffExitProbe = {
    selectedPromotedAtCommit: boolean;
    /** Unset when the probe adds no replacement transport. */
    replacementPromoted?: boolean;
    ordinaryHookCountBeforeExit: number;
    /** The selected (and replacement) transports are closed and out of the connection set. */
    handedOffTransportsRemovedAfterExit: boolean;
    /** Peer addresses of the last connection set `onConnectionsChanged` reported before the exit. */
    reportedConnectionsAfterCommit: string[];
    /** `onConnectionsChanged` calls during the exit. */
    reportsDuringExit: number;
    /** Peer addresses of the last connection set reported by `onConnectionsChanged`. */
    lastReportedConnections: string[];
};

export type LobbyRecoveryProbe = {
    reservationAccepted: boolean;
    reservedAfterFinalLoss: boolean;
    matchingAfterFinalLoss: boolean;
    disconnectedPeerBlacklisted: boolean;
    disconnectedPeerStrikes: number;
    openAtRejectionLimit: boolean;
    notificationReplies: number;
    abusiveTransportClosed: boolean;
    abusivePeerBlacklisted: boolean;
};

/** Later readings of the reservation staged by `probeLobbyRecovery`. */
export type LobbyRecoveryBoundProbe = {
    reserved: boolean;
    matching: boolean;
    disconnectedPeerBlacklisted: boolean;
    disconnectedPeerStrikes: number;
};

export type LobbyCommitCancellationProbe = {
    cancellationResult: boolean;
    matchResultMissing: boolean;
    topicCleared: boolean;
    matchingCleared: boolean;
    selectionCleared: boolean;
    candidateCount: number;
    transportClosed: boolean;
    peerBlacklisted: boolean;
};

export type LobbyBootstrapValidationProbe = {
    bothNoneRole: string;
    bothNoneExpectedRole: string;
    oneNoneRole: string;
    malformedCandidateCount: number;
    wrongTopicCandidateCount: number;
    unauthenticatedCandidateCount: number;
    filteredCandidateCount: number;
    filteredPickStatus: string;
};

export type LobbyRoleTimerProbe = {
    defaultRoleDelayMs: number;
    configuredRoleDelayMs: number;
    roleWhileReservedAfterTimer: string;
    commitAfterTimerStatus: string;
    reservationExpiryBlacklisted: boolean;
    reservationExpiryStrikes: number;
    roleTimerScheduleCount: number;
    availabilityFramesBeforeExpiry: number;
    availabilityFramesAfterExpiry: number;
};

export type LobbySessionCleanupProbe = {
    defaultTimeoutScheduled: boolean;
    nullTimeoutScheduled: boolean;
    replacementResolvedUndefined: boolean;
    replacementTopicActive: boolean;
    replacementResolvedOnLeave: boolean;
    timeoutResolvedUndefined: boolean;
    timeoutClearedTopic: boolean;
    timeoutStatus: Status;
    replacementClosedOldTransport: boolean;
    leaveClosedSessionTransport: boolean;
    timeoutClosedSessionTransport: boolean;
    ordinaryCancellationSucceeded: boolean;
    targetedCancellationSucceeded: boolean;
    cancellationNoopAfterHandoff: boolean;
    handedOffTransportPreservedByCancellationNoop: boolean;
    negotiationHandoffReleased: boolean;
    selectedTargetRetainedAfterRelease: boolean;
};

export type LobbyRetryEpochProbe = {
    firstRoleEpoch: number;
    secondRoleEpoch: number;
    observerCandidateCountAfterFirstSession: number;
    observerCandidateCountAfterRetry: number;
};

export type LobbySessionRestartProbe = {
    firstRoles: string[];
    secondRoles: string[];
};

export type LobbyExhaustionTimerProbe = {
    scheduledAfterExhaustion: number;
    scheduledAfterRepeatedAvailability: number;
};

export type LobbyLatePickProbe = {
    responseStatus: string;
    requesterBlacklisted: boolean;
};

export type MatchedNegotiationAdmissionProbe = {
    responseBeforeInitialization: boolean;
    responseAfterInitialization: boolean;
    selectedChannelId: string;
    peerBlacklistedAfterLoss: boolean;
    peerStrikesAfterLoss: number;
    channelIdAfterLoss: string;
    statusAfterLoss: Status;
};

export type InvalidNegotiationAmountProbe = {
    error: string;
    peerBlacklisted: boolean;
    channelId: string;
    status: Status;
    rendezvousTopic?: string;
    matching: boolean;
    oldLobbyTransportClosed: boolean;
};

export type AttemptClearedDuringTermsProbe = {
    error: string;
    status: Status;
    channelId: string;
    /** subscriptions per node for the cleared attempt's channel */
    subscriptionCounts: (number | null)[];
};

export type LowerTermsPendingProbe = {
    channelId: string;
    /** subscriptions per node for the attempt's channel */
    subscriptionCounts: (number | null)[];
};

export type NegotiationFailureProbe = {
    channelIdAfterHigherInit: string;
    initiatorTimeoutBlacklisted: boolean;
    initiatorTimeoutCleared: boolean;
    wrongPeerBlacklisted: boolean;
    wrongPeerLeftAttemptActive: boolean;
    wrongAttemptBlacklistedSelectedPeer: boolean;
    wrongAttemptCleared: boolean;
    duplicateTermsIdempotent: boolean;
    conflictingTermsBlacklisted: boolean;
    malformedProposalBlacklisted: boolean;
    malformedProposalCleared: boolean;
    initiatorTimeoutStrikes: number;
};

export type NegotiationFailureScenario =
    | "initiator-timeout"
    | "wrong-peer"
    | "wrong-attempt"
    | "terms"
    | "malformed-proposal";

export type SignedAttemptObservationProbe = {
    submissionFailureThrew: boolean;
    higherSubmittedExactPayload: boolean;
    higherSubmittedBothSignatures: boolean;
    signedAttemptRetainedAfterSubmissionFailure: boolean;
    submissionFailureDidNotReportOpen: boolean;
    higherDidNotBlacklistLowerAfterSubmissionFailure: boolean;
    higherDidNotBlacklistLowerAfterExpiry: boolean;
    lowerDidNotBlacklistHigherBeforeExpiry: boolean;
    lowerBlacklistedHigherAfterExpiry: boolean;
    expiredWindowStrikes: number;
    signedPeerBlacklistedOnFinalLoss: boolean;
    signedAttemptRetainedAfterFinalLoss: boolean;
    signedAttemptClearedAfterExpiry: boolean;
    signedAttemptIdClearedAfterExpiry: boolean;
    wrongOpenEventIgnored: boolean;
    submissionStayedPendingUntilObservation: boolean;
    matchingOpenEventClearedAttempt: boolean;
    matchingOpenEventRetainedChannelId: boolean;
};

/** The chain read of the opening payload expiry observation that fails. */
export type DeadlineObservationFailingRead =
    | "isChannelOpen"
    | "getParticipants";

export type DeadlineObservationReadFailureProbe = {
    failedReads: number;
    attemptRetained: boolean;
};

/** Where the chain's time stands against an unopened channel's opening deadline. */
export type ChainTimeAtOpeningDeadline = "before" | "at" | "after";

export type OpeningDeadlineProbe = {
    attemptRetained: boolean;
    /** whether the opening is read again later */
    isReadAgain: boolean;
};

export type TargetedNegotiationRaceProbe = {
    signatureOutcome: string;
    signatureSubmitCalls: number;
    signaturePeerBlacklisted: boolean;
    signatureAttemptCleared: boolean;
    signatureTargetRetained: boolean;
    signatureLookupBlockedBeforeRelease: boolean;
    receiptOutcome: string;
    receiptSubmitCalls: number;
    receiptPeerBlacklisted: boolean;
    receiptAttemptCleared: boolean;
    receiptTargetRetained: boolean;
    detachedErrors: number;
    unopenedReceiptOutcome: string;
    /** The error the outcome carries to the connect call, "" for none. */
    unopenedReceiptOutcomeError: string;
    /** The detached rejection the receipt failure left, "" for none. */
    unopenedReceiptError: string;
    /** Metadata of each "Our opening reverted" warning. */
    unopenedReceiptWarnings: Record<string, unknown>[];
    unopenedReceiptPeerAddress: string;
    unopenedReceiptPeerBlacklisted: boolean;
    unopenedReceiptTargetRetained: boolean;
    ordinaryReceiptOutcome: string;
    /** The detached rejection the receipt failure left, "" for none. */
    ordinaryReceiptError: string;
    ordinaryReceiptWarnings: Record<string, unknown>[];
    ordinaryReceiptPeerAddress: string;
    ordinaryReceiptPeerBlacklisted: boolean;
    ordinaryReceiptStrikes: number;
    /** After the mined failure, before the expiry check. */
    ordinaryReceiptAttemptRetained: boolean;
    ordinaryReceiptTransportClosed: boolean;
    ordinaryReceiptChannelCleared: boolean;
    /** Outcome of an attempt its payload expiry ended before its receipt failed. */
    staleReceiptExpiryOutcome: string;
    staleReceiptAttemptCleared: boolean;
    staleReceiptError: string;
    staleReceiptWarnings: Record<string, unknown>[];
    staleReceiptPeerAddress: string;
    /** An ordinary attempt whose opening simulation reverted. */
    unfundedOutcome: string;
    unfundedOpeningsSent: number;
    unfundedError: string;
    unfundedWarnings: Record<string, unknown>[];
    unfundedPeerAddress: string;
    unfundedPeerBlacklisted: boolean;
    unfundedStrikes: number;
    unfundedTransportClosed: boolean;
    /** An ordinary attempt whose simulation reports the channel already open. */
    simulatedOpenAttemptRetained: boolean;
    simulatedOpenSent: number;
    simulatedOpenPeerBlacklisted: boolean;
    simulatedOpenTransportClosed: boolean;
    /** An ordinary attempt whose simulation failed without a revert. */
    transientRejection: string;
    transientFatals: string[];
    transientSent: number;
    transientAttemptRetained: boolean;
    transientTransportClosed: boolean;
    transientPeerBlacklisted: boolean;
    transientStrikes: number;
    /** An ordinary attempt whose receipt wait failed without proof. */
    unprovenError: string;
    unprovenWarnings: Record<string, unknown>[];
    unprovenAttemptRetained: boolean;
    unprovenPeerBlacklisted: boolean;
    unprovenStrikes: number;
    /** An ordinary attempt its payload expiry ended during its simulation. */
    inFlightOutcome: string;
    inFlightSent: number;
    /** A targeted attempt whose simulation reverted, target unopened. */
    targetedUnfundedOutcome: string;
    targetedUnfundedOutcomeError: string;
    targetedUnfundedSent: number;
    targetedUnfundedError: string;
    targetedUnfundedPeerBlacklisted: boolean;
    targetedUnfundedStrikes: number;
};

/** How an opening fails on a participant's deposit; the peer is participant 0. */
export type OpeningDepositFailure = {
    mode: NegotiationMode;
    /** Before the send, or mined after a passing simulation. */
    step: "simulated" | "mined";
    /**
     * Whom the failure names; "none" once the failure no longer holds, and
     * "alreadyOpen" when another account landed the same opening first.
     */
    named: "peer" | "own" | "none" | "alreadyOpen";
    /** The attempt ends before its failure is known. */
    attemptEnds?: "duringSimulation" | "duringSend" | "afterSend";
};

export type OpeningDepositFailureProbe = {
    sent: number;
    /** "pending" while the attempt goes on with its channel ID selected. */
    outcome: string;
    /** What the expiry check makes of a pending attempt. */
    outcomeAtDeadline?: string;
    standing: "blacklisted" | "suspended" | "struck" | "clean";
    transportClosed: boolean;
    detachedErrors: number;
};

export type OverlappingNegotiationProbe = {
    openingsSent: number;
    peerBlacklisted: boolean;
    deadlineReadStaysArmed: boolean;
};

export type ForeignResponseProbe = {
    foreignBlacklisted: boolean;
    foreignDisconnected: boolean;
    intendedValue: string;
};

export type RequestRegistryProbe = {
    replacementValue: string;
    unknownResponseIgnored: boolean;
    duplicateResponseIgnored: boolean;
    pendingDisconnectErrors: string[];
    pendingCount: number;
    timerCount: number;
};

export type LifecycleProbe = {
    broadcastCounts: number[];
    duplicateAddCount: number;
    disconnectedCount: number;
    blacklistByTransport: boolean;
    blacklistByAddress: boolean;
    blacklistByStaleTransportAddress: boolean;
    staleAndCurrentDisconnected: boolean;
    missingAddressRecorded: boolean;
    connectedPeers: string[];
};

export type HolepunchSocketErrorProbe = {
    /** Holepunch log messages by level, in order. */
    debugs: string[];
    warnings: string[];
    errors: string[];
    /** Whether each errored transport closed: [duplicate, reset, relayed reset, other]. */
    closed: boolean[];
};

export type BanPolicyProbe = {
    banCalls: boolean[];
    socketDestroyed: boolean;
    profileBlacklisted: boolean;
};

export type DisconnectPolicyProbe = BanPolicyProbe & {
    connectionRemoved: boolean;
};

export type SuspendPolicyProbe = DisconnectPolicyProbe & {
    profileSuspended: boolean;
};

export type RetryTierProbe = {
    suspended: boolean;
    blacklisted: boolean;
    readmitted: boolean;
    banCalls: boolean[];
};

export type UnauthenticatedRetryProbe = {
    strikes: number;
    suspended: boolean;
    banCalls: boolean[];
    refusedAtRegistration: boolean;
};

export type HandshakeRequestSkewProbe = {
    responded: boolean;
    threw: boolean;
    closed: boolean;
    strikes: number;
    suspended: boolean;
    blacklisted: boolean;
};

export type HandshakeResponseTimingKind =
    | "valid"
    | "responseSkew"
    | "roundTrip"
    | "rejected";

export type HandshakeResponseTimingProbe = {
    closed: boolean;
    strikes: number;
    suspended: boolean;
    blacklisted: boolean;
    acked: boolean;
};

export type HandshakeAckTimeoutProbe = {
    strikesPerRound: number[];
    keySuspended: boolean;
    verifiedAddressSuspended: boolean;
};

type ScheduledTaskCapture = {
    taskName?: string;
    task: () => void | Promise<void>;
    handle: ReturnType<TimeoutManager["scheduleTask"]>;
};

export type DualIdentitySuspensionProbe = {
    addressSuspended: boolean;
    keySuspended: boolean;
    sameKeyRefusedAtRegistration: boolean;
    sameAddressRefusedAtAuthentication: boolean;
};

export type BlacklistStorageProbe = {
    recordedReason: string | null;
    freshManagerRefuses: boolean;
    freshManagerAdmitsAfterUnblacklist: boolean;
    entryRemovedAfterUnblacklist: boolean;
};

export type AddressStrikeProbe = {
    strikesBelowBound: number;
    suspendedAtBound: boolean;
    laterAuthenticationRefused: boolean;
};

export type NegotiationAbortScenario =
    | "unsigned"
    | "signed"
    | "targeted"
    | "duplicate";

export type NegotiationAbortProbe = {
    attemptCleared: boolean;
    outcomeStatus: string;
    peerBlacklisted: boolean;
    strikes: number;
    transportClosed: boolean;
    duplicateRejected: boolean;
};

export type ExclusionScopeProbe = {
    barredInCurrentSession: boolean;
    barredInFreshSession: boolean;
};

export type UpgradeBanPolicyProbe = {
    banCallsAfterUpgrade: boolean[];
    banCallsAfterStaleClose: boolean[];
    banCallsAfterCurrentClose: boolean[];
    banCallsAfterFallback: boolean[];
};

/** A state the WebRTC connection reports, or a wait between reports. */
export type WebRTCStateStep =
    | WebRTCConnectionStateSnapshot
    | { waitMs: number };
export type WebRTCStateSteps = WebRTCStateStep[];

export type WebRTCConnectionStatesScenario = {
    steps: WebRTCStateSteps;
    /** How long to wait after the steps. */
    waitMs: number;
    /** A second connection for the same peer replaces the first after the steps. */
    shouldReplace?: boolean;
    /** False: the first connection never gets a data channel, so it has no transport. */
    hasDataChannel?: boolean;
};

export type WebRTCNegotiatingAtDisposeProbe = {
    /** Factory closes after a data channel arrived for the second peer after the cut. */
    factoryClosesAfterCut: string[];
    /** Factory closes after the setup service's release. */
    factoryClosesAfterRelease: string[];
    /** Whether the late data channel is closed. */
    lateChannelClosed: boolean;
    /** The peers whose connection the service still tracks. */
    trackedPeers: string[];
};

export type WebRTCConnectionStatesProbe = {
    /** Whether the WebRTC transport is open after the steps and the wait; false without one. */
    transportOpen: boolean;
    /** With a replacing connection: whether its transport is open. */
    replacementOpen?: boolean;
    /** The peers whose factory connection the service closed, in order. */
    factoryCloses: string[];
    /** The peers whose connection the service still tracks. */
    trackedPeers: string[];
    warnings: string[];
    infos: string[];
};

export type UnblacklistBanPolicyScenario =
    | "selected-webrtc"
    | "selected-holepunch-with-live-webrtc"
    | "selected-holepunch-without-live-webrtc";

export type UnblacklistBanPolicyProbe = {
    selectedTransportType: TransportType | null;
    liveWebRtcCount: number;
    profileBlacklistedAfterBlacklist: boolean;
    profileBlacklistedAfterUnblacklist: boolean;
    banCalls: boolean[];
};

export type RelayAdmissionProbe = {
    admitted: boolean;
    attemptedClosed: boolean;
    attemptedSocketDestroyed: boolean;
    currentTransportType: TransportType | null;
    activePeerConnections: number;
    originalBanCalls: boolean[];
    attemptedBanCalls: boolean[];
    profileBlacklisted: boolean;
    handshakeCompleted: boolean;
    usableTrafficSent: boolean;
    disconnectionHookCalls: number;
};

export type HolepunchTopicProbe = {
    joinedTopics: string[];
    joinCalls: {
        topicHex: string;
        options: { server: boolean; client: boolean };
    }[];
    leaveCalls: string[];
};

/** How the announce of one joined topic ends before its lookup. */
export type HolepunchAnnounceScenario =
    | "flushed"
    | "duplicate-left-once"
    | "left-before-flush"
    | "destroyed-before-flush"
    | "flush-failed"
    | "lookup-failed";

export type HolepunchAnnounceLookupProbe = {
    /** Topic lookups (topic hex) while the announce is still pending. */
    lookupsBeforeFlush: string[];
    /** Topic lookups (topic hex) once the announce settled. */
    lookupsAfterFlush: string[];
    /** Holepunch log messages by level, in order. */
    debugs: string[];
    warningsAndErrors: string[];
    /** `sinceJoinMs` of each Holepunch debug message that has one, in order. */
    debugTimings: { message: string; sinceJoinMs: unknown }[];
};

export type HolepunchConnectionAttemptProbe = {
    /** "connection attempt started" messages after each step, in order. */
    attemptLogsAfterUpdateWithoutDial: number;
    attemptLogsAfterOneDial: number;
    attemptLogsAfterUpdateWithoutDialAgain: number;
    attemptLogsAfterTwoDials: number;
    /** Calls of a listener another owner added before Holepunch set the swarm up. */
    foreignUpdateCalls: number;
    /** `update` listeners on the swarm while joined and after dispose. */
    updateListenersWhileJoined: number;
    updateListenersAfterDispose: number;
};

export type HolepunchBanReleaseProbe = {
    /** Values Hyperswarm's own peer info received. */
    banCalls: boolean[];
    /** Topic lookups (topic hex) the ban call started. */
    lookups: string[];
};

/** One runtime's Holepunch connections to one peer over a real swarm. */
export type HolepunchSwarmProbe = {
    /** Connections the swarm handed to Holepunch since it was created. */
    swarmConnections: number;
    /** Open swarm connections now. */
    openSwarmConnections: number;
    /** Authenticated open Holepunch connections to the peer. */
    authenticatedToPeer: number;
    /** Connections this swarm dialed since it was created. */
    dialAttempts: number;
    /** Hyperswarm's verdict on each incoming connection, in order: true refused it. */
    firewallVerdicts: boolean[];
    /** This swarm's public key (hex). */
    publicKey: string;
};

export type LateHandshakeProbe = {
    connected: boolean;
    hookCount: number;
};

export type TransportsAfterCutProbe = {
    closed: boolean[];
    socketsClosed: boolean[];
    framesSent: number;
    dispatches: number;
    openConnections: number;
};

export type ReplacementHandshakeProbe = {
    connectedCount: number;
    replacementConnected: boolean;
    hookCount: number;
};

/** Starts the message of the read that `failNextParticipantRead` failed. */
export const PARTICIPANT_READ_FAILURE = "the participant read failed: ";

export class P2PManagerProbeService extends ANetworkRpcService<
    P2PManagerProbeRpcMethods,
    P2PManager<PingPongRpc>
> {
    // Real endpoint holds keyed by the test invocation token.
    private readonly networkReplyHolds = new Map<string, () => void>();
    public dispatchCalls = 0;
    /** Profile of the selector staged by probeLobbyRecovery. */
    private lobbyRecoveryProfile?: PeerProfile;
    /** Hyperswarm's verdicts on incoming connections of the local DHT swarm. */
    private readonly firewallVerdicts: boolean[] = [];
    private readonly firewallVerdictWaiters: (() => void)[] = [];
    /** While set, the local DHT swarm accepts no connection. */
    private incomingHold?: Promise<void>;

    constructor(p2pManager: P2PManager<PingPongRpc>) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "P2PManagerProbeService"
            })
        );
    }

    public createRPCMethods(
        transport: NetworkTransport
    ): P2PManagerProbeRpcMethods {
        return new P2PManagerProbeRpcMethods(transport, this);
    }

    public holdNetworkReply(token: string): Promise<string> {
        if (this.networkReplyHolds.has(token))
            throw new Error("Network reply already held");
        return new Promise((resolve) =>
            this.networkReplyHolds.set(token, () => resolve(token))
        );
    }

    public releaseNetworkReply(token: string): boolean {
        const release = this.networkReplyHolds.get(token);
        this.networkReplyHolds.delete(token);
        release?.();
        return release !== undefined;
    }

    public networkReplyState(token: string, foreignAddress: string) {
        // Observe the production registry; no fixture correlates or settles responses.
        const pending = Reflect.get(
            this.p2pManager.rpcRouter,
            "pendingRpcRequests"
        ) as Map<RpcRequestId, { rpc: Rpc }>;
        const requestId = [...pending].find(
            ([, entry]) =>
                entry.rpc.method === "holdNetworkReply" &&
                entry.rpc.params[0] === token
        )?.[0];
        return {
            held: this.networkReplyHolds.has(token),
            requestId,
            foreignBlacklisted: this.p2pManager.isBlacklisted(foreignAddress)
        };
    }

    public sendNetworkReply(peerAddress: string, requestId: string): void {
        const transport =
            this.p2pManager.profileManager.getTransportByEvmAddress(
                peerAddress
            );
        if (!transport || transport.isClosed)
            throw new Error("Real peer transport is not connected");
        transport.sendRpcResponse({
            rpcResponse: true,
            requestId,
            ok: true,
            result: "foreign reply"
        });
    }

    public recordDispatch(): void {
        this.dispatchCalls += 1;
    }

    private transport(address?: string): RecordingTransport {
        const transport = new RecordingTransport(this.p2pManager.rpcRouter);
        transport.peerAddress = address;
        return transport;
    }

    private registerProfile(
        transport: NetworkTransport,
        address: Address
    ): PeerProfile {
        const profile = new PeerProfile(transport, address);
        this.p2pManager.profileManager.registerProfile(profile);
        return profile;
    }

    /** Ends a probe's lobby session through the service's own cleanup. */
    private endLobbySession(service: LobbyMatchingService): Promise<void> {
        return service["cleanup"]();
    }

    /** Ends a probe's negotiation attempt, as a failed match does. */
    private async endNegotiation(
        service: OpenChannelNegotiationService
    ): Promise<void> {
        const attempt = service.state.attempt;
        if (attempt)
            await service["clearAttempt"](attempt, "probe ended", "retry");
    }

    /**
     * Runs the attempt's scheduled expiry check now. The chain answers it with
     * the channel unopened in a block past the deadline of its terms.
     */
    private async expireOpening(
        service: OpenChannelNegotiationService,
        scheduled: ScheduledTaskCapture[]
    ): Promise<void> {
        const expiry = scheduled.find(
            ({ taskName }) => taskName === "opening payload expiry observation"
        );
        if (!expiry || service.state.attempt?.timeoutHandle !== expiry.handle)
            throw new Error("no armed opening payload expiry observation");
        this.p2pManager.stateManager.timeoutManager.cancelTask(expiry.handle);
        service["readOpening"] = async () => ({
            isOpen: false,
            blockTimestamp: Clock.getTimeInSeconds() + 3_600
        });
        await expiry.task();
    }

    private makeMatch(
        peerAddress: string,
        seed: string,
        localAddress: Address,
        selectorSeed: string,
        advertiserSeed: string
    ): LobbyMatch {
        return {
            peerAddress: getChecksumAddress(peerAddress),
            attemptNonce: `0x${seed.repeat(32)}`,
            selectorAddress: getChecksumAddress(peerAddress),
            advertiserAddress: localAddress,
            selectorChallenge: `0x${selectorSeed.repeat(32)}`,
            advertiserChallenge: `0x${advertiserSeed.repeat(32)}`
        };
    }

    private registeredTransport(address: string): {
        transport: RecordingTransport;
        profile: PeerProfile;
    } {
        const transport = this.transport();
        const profile = this.authenticateTransport(
            transport,
            getChecksumAddress(address)
        );
        return { transport, profile };
    }

    private requestId(transport: RecordingTransport): string {
        const frame = JSON.parse(transport.frames.at(-1) ?? "{}") as {
            requestId?: string;
        };
        if (!frame.requestId) throw new Error("Request frame has no requestId");
        return frame.requestId;
    }

    private holepunchTransport(publicKey?: string): {
        transport: HolepunchTransport;
        peerInfo: RecordingBannablePeerInfo;
        socket: RecordingHolepunchSocket;
    } {
        const peerInfo = new RecordingBannablePeerInfo(publicKey);
        const socket = new RecordingHolepunchSocket();
        const transport = new HolepunchTransport(
            socket,
            peerInfo,
            this.p2pManager.rpcRouter
        );
        return { transport, peerInfo, socket };
    }

    private registeredHolepunchTransport(
        address: string,
        publicKey?: string
    ): {
        transport: HolepunchTransport;
        peerInfo: RecordingBannablePeerInfo;
        socket: RecordingHolepunchSocket;
        profile: PeerProfile;
    } {
        const { transport, peerInfo, socket } =
            this.holepunchTransport(publicKey);
        const normalizedAddress = getChecksumAddress(address);
        const profile = this.authenticateTransport(
            transport,
            normalizedAddress
        );
        return { transport, peerInfo, socket, profile };
    }

    private authenticateTransport(
        transport: NetworkTransport,
        address: string
    ): PeerProfile {
        const profile = this.p2pManager.profileManager.authenticateTransport(
            transport,
            address
        );
        if (!profile) throw new Error("Fixture transport was not admitted");
        return profile;
    }

    private response(
        transport: RecordingTransport,
        requestId: string,
        ok: boolean,
        value?: string
    ): void {
        this.p2pManager.rpcRouter.onRpc(
            JSON.stringify({
                rpcResponse: true,
                requestId,
                ok,
                ...(ok ? { result: value } : value ? { error: value } : {})
            }),
            transport
        );
    }

    private timerCount(): number {
        const timeoutManager = this.p2pManager.stateManager
            .timeoutManager as unknown as { timeouts: Set<unknown> };
        return timeoutManager.timeouts.size;
    }

    private resourceCounts(
        baseline: { pendingCount: number; timerCount: number } = {
            pendingCount: 0,
            timerCount: 0
        }
    ): { pendingCount: number; timerCount: number } {
        return {
            pendingCount:
                this.p2pManager.rpcRouter.pendingRequestCount -
                baseline.pendingCount,
            timerCount: this.timerCount() - baseline.timerCount
        };
    }

    public async probeDispatchHead(): Promise<DispatchHeadProbe> {
        const { transport: oversized, profile: oversizedProfile } =
            this.registeredTransport(
                "0x5100000000000000000000000000000000000001"
            );
        this.p2pManager.addConnection(oversized);
        await this.p2pManager.rpcRouter.onRpc(
            "x".repeat(MAX_RPC_FRAME_BYTES + 1),
            oversized
        );

        const exact = this.transport();
        this.p2pManager.addConnection(exact);
        const response = JSON.stringify({
            rpcResponse: true,
            requestId: "not-pending",
            ok: true
        });
        await this.p2pManager.rpcRouter.onRpc(
            response + " ".repeat(MAX_RPC_FRAME_BYTES - response.length),
            exact
        );

        const { transport: malformed, profile: malformedProfile } =
            this.registeredTransport(
                "0x5100000000000000000000000000000000000002"
            );
        this.p2pManager.addConnection(malformed);
        await this.p2pManager.rpcRouter.onRpc("{", malformed);

        const { transport: unknownService, profile: unknownServiceProfile } =
            this.registeredTransport(
                "0x5100000000000000000000000000000000000003"
            );
        this.p2pManager.addConnection(unknownService);
        await this.p2pManager.rpcRouter.onRpc(
            JSON.stringify({ service: "absent", method: "call", params: [] }),
            unknownService
        );

        const responseFirst = this.transport();
        this.p2pManager.addConnection(responseFirst);
        const callsBefore = this.dispatchCalls;
        await this.p2pManager.rpcRouter.onRpc(
            JSON.stringify({
                rpcResponse: true,
                requestId: "not-pending-either",
                ok: true,
                service: "p2pManagerProbe",
                method: "recordDispatch",
                params: []
            }),
            responseFirst
        );

        return {
            oversizedDisconnected:
                !this.p2pManager.openConnections.includes(oversized),
            oversizedBlacklisted: oversizedProfile.isBlackListed,
            exactLimitAccepted: this.p2pManager.openConnections.includes(exact),
            malformedDisconnected:
                !this.p2pManager.openConnections.includes(malformed),
            malformedBlacklisted: malformedProfile.isBlackListed,
            unknownServiceDisconnected:
                !this.p2pManager.openConnections.includes(unknownService),
            unknownServiceBlacklisted: unknownServiceProfile.isBlackListed,
            responseClassifiedBeforeDispatch:
                this.p2pManager.openConnections.includes(responseFirst) &&
                this.dispatchCalls === callsBefore
        };
    }

    private exactMultibyteFrame(): string {
        const base = JSON.stringify({
            rpcResponse: true,
            requestId: "not-pending-multibyte",
            ok: true,
            result: ""
        });
        const remainingBytes =
            MAX_RPC_FRAME_BYTES - Buffer.byteLength(base, "utf8");
        const payload =
            "é".repeat(Math.floor(remainingBytes / 2)) +
            (remainingBytes % 2 ? "a" : "");
        const frame = JSON.stringify({
            rpcResponse: true,
            requestId: "not-pending-multibyte",
            ok: true,
            result: payload
        });
        if (Buffer.byteLength(frame, "utf8") !== MAX_RPC_FRAME_BYTES) {
            throw new Error("Failed to build an exact-size multibyte frame");
        }
        return frame;
    }

    public async probeFrameByteBoundaries(): Promise<FrameByteBoundaryProbe> {
        const exact = this.transport();
        this.p2pManager.addConnection(exact);
        const exactFrame = this.exactMultibyteFrame();
        await this.p2pManager.rpcRouter.onRpc(exactFrame, exact);

        const { transport: over, profile: overProfile } =
            this.registeredTransport(
                "0x5200000000000000000000000000000000000001"
            );
        this.p2pManager.addConnection(over);
        await this.p2pManager.rpcRouter.onRpc(`${exactFrame}x`, over);

        const { transport: invalidEnvelope, profile: invalidEnvelopeProfile } =
            this.registeredTransport(
                "0x5200000000000000000000000000000000000002"
            );
        this.p2pManager.addConnection(invalidEnvelope);
        await this.p2pManager.rpcRouter.onRpc(
            JSON.stringify({ service: "p2pManagerProbe" }),
            invalidEnvelope
        );

        return {
            multibyteExactAccepted:
                this.p2pManager.openConnections.includes(exact),
            multibyteOverDisconnected:
                !this.p2pManager.openConnections.includes(over),
            multibyteOverBlacklisted: overProfile.isBlackListed,
            validJsonInvalidEnvelopeDisconnected:
                !this.p2pManager.openConnections.includes(invalidEnvelope),
            validJsonInvalidEnvelopeBlacklisted:
                invalidEnvelopeProfile.isBlackListed
        };
    }

    public async probeDispatchOutcomes(): Promise<DispatchOutcomeProbe> {
        const valid = this.transport();
        this.p2pManager.addConnection(valid);
        const callsBefore = this.dispatchCalls;
        await this.p2pManager.rpcRouter.onRpc(
            JSON.stringify({
                service: "p2pManagerProbe",
                method: "recordDispatch",
                params: []
            }),
            valid
        );

        const { transport: unknownMethod, profile: unknownMethodProfile } =
            this.registeredTransport(
                "0x5300000000000000000000000000000000000001"
            );
        this.p2pManager.addConnection(unknownMethod);
        await this.p2pManager.rpcRouter.onRpc(
            JSON.stringify({
                service: "p2pManagerProbe",
                method: "absent",
                params: []
            }),
            unknownMethod
        );

        const { transport: throwing, profile: throwingProfile } =
            this.registeredTransport(
                "0x5300000000000000000000000000000000000002"
            );
        this.p2pManager.addConnection(throwing);
        const root = this.p2pManager.localRpc as PingPongRpc & {
            throwingProbe?: {
                router: object;
                createRPCMethods(): object;
                runRPC: P2PManagerProbeService["runRPC"];
            };
        };
        root.throwingProbe = {
            router: this.p2pManager.rpcRouter,
            createRPCMethods: () => ({}),
            runRPC: () => {
                throw new Error("dispatch failed");
            }
        };
        try {
            await this.p2pManager.rpcRouter.onRpc(
                JSON.stringify({
                    service: "throwingProbe",
                    method: "call",
                    params: []
                }),
                throwing
            );
        } finally {
            delete root.throwingProbe;
        }

        return {
            validMethodStayedConnected:
                this.p2pManager.openConnections.includes(valid),
            validMethodCalls: this.dispatchCalls - callsBefore,
            unknownMethodDisconnected:
                !this.p2pManager.openConnections.includes(unknownMethod),
            unknownMethodBlacklisted: unknownMethodProfile.isBlackListed,
            throwingServiceDisconnected:
                !this.p2pManager.openConnections.includes(throwing),
            throwingServiceBlacklisted: throwingProfile.isBlackListed
        };
    }

    private beginRequest(
        transport: RecordingTransport,
        timeoutMs = 100
    ): { requestId: string; promise: Promise<string> } {
        const promise = this.p2pManager.rpcRouter.sendRpcRequest<string>(
            { service: "pingService", method: "sum", params: [] },
            transport,
            { timeoutMs }
        );
        return { requestId: this.requestId(transport), promise };
    }

    public async probeRequestSettlement(): Promise<RequestSettlementProbe> {
        const resourceBaseline = this.resourceCounts();
        const success = this.transport(
            "0x1000000000000000000000000000000000000001"
        );
        const first = this.beginRequest(success);
        this.response(success, first.requestId, true, "accepted");

        const remoteFailure = this.transport(
            "0x2000000000000000000000000000000000000002"
        );
        const second = this.beginRequest(remoteFailure);
        this.response(remoteFailure, second.requestId, false, "remote failed");

        const defaultFailure = this.transport(
            "0x3000000000000000000000000000000000000003"
        );
        const third = this.beginRequest(defaultFailure);
        this.response(defaultFailure, third.requestId, false);

        const sendFailure = this.transport();
        sendFailure.sendError = new Error("send failed");
        const fourth = this.p2pManager.rpcRouter.sendRpcRequest<string>(
            { service: "pingService", method: "sum", params: [] },
            sendFailure,
            { timeoutMs: 20 }
        );

        const error = async (promise: Promise<string>): Promise<string> => {
            try {
                await promise;
                return "resolved";
            } catch (reason) {
                return reason instanceof Error
                    ? reason.message
                    : String(reason);
            }
        };

        const result = {
            successValue: await first.promise,
            remoteError: await error(second.promise),
            defaultRemoteError: await error(third.promise),
            sendError: await error(fourth)
        };
        return { ...result, ...this.resourceCounts(resourceBaseline) };
    }

    public async probeTimeoutSelection(): Promise<TimeoutSelectionProbe> {
        const resourceBaseline = this.resourceCounts();
        const originalAgreementTime =
            this.p2pManager.stateManager.timeConfig.agreementTime;
        this.p2pManager.stateManager.timeConfig.agreementTime = 0.02;
        try {
            const defaultTransport = this.transport();
            const defaultPromise =
                this.p2pManager.rpcRouter.sendRpcRequest<string>(
                    { service: "pingService", method: "never", params: [] },
                    defaultTransport
                );
            const explicitTransport = this.transport();
            const explicitPromise =
                this.p2pManager.rpcRouter.sendRpcRequest<string>(
                    { service: "pingService", method: "never", params: [] },
                    explicitTransport,
                    { timeoutMs: 7 }
                );
            const outcomes = await Promise.all([
                defaultPromise.catch((error: Error) => error.message),
                explicitPromise.catch((error: Error) => error.message)
            ]);
            return {
                defaultOutcome: outcomes[0],
                explicitOutcome: outcomes[1],
                ...this.resourceCounts(resourceBaseline)
            };
        } finally {
            this.p2pManager.stateManager.timeConfig.agreementTime =
                originalAgreementTime;
        }
    }

    public async probeResponseTimeoutRace(
        responseFirst: boolean
    ): Promise<RequestRaceProbe> {
        const resourceBaseline = this.resourceCounts();
        const transport = this.transport(
            "0x4000000000000000000000000000000000000004"
        );
        this.p2pManager.addConnection(transport);
        const request = this.beginRequest(transport, 20);
        if (responseFirst)
            this.response(transport, request.requestId, true, "response");
        const firstOutcome = await request.promise.catch(
            (error: Error) => error.message
        );
        if (!responseFirst)
            this.response(transport, request.requestId, true, "late");
        await new Promise((resolve) => setTimeout(resolve, 30));
        return {
            firstOutcome,
            connectionPresent:
                this.p2pManager.openConnections.includes(transport),
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeRemoteErrorTimeoutRace(
        errorFirst: boolean
    ): Promise<RequestRaceProbe> {
        const resourceBaseline = this.resourceCounts();
        const transport = this.transport(
            "0x4100000000000000000000000000000000000004"
        );
        this.p2pManager.addConnection(transport);
        const request = this.beginRequest(transport, 20);
        if (errorFirst)
            this.response(transport, request.requestId, false, "remote error");
        const firstOutcome = await request.promise.catch(
            (error: Error) => error.message
        );
        if (!errorFirst)
            this.response(transport, request.requestId, false, "late error");
        await new Promise((resolve) => setTimeout(resolve, 30));
        return {
            firstOutcome,
            connectionPresent:
                this.p2pManager.openConnections.includes(transport),
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeResponseRemoteErrorRace(
        responseFirst: boolean
    ): Promise<RequestRaceProbe> {
        const resourceBaseline = this.resourceCounts();
        const transport = this.transport(
            "0x4200000000000000000000000000000000000004"
        );
        this.p2pManager.addConnection(transport);
        const request = this.beginRequest(transport);
        if (responseFirst) {
            this.response(transport, request.requestId, true, "response");
            this.response(transport, request.requestId, false, "late error");
        } else {
            this.response(transport, request.requestId, false, "remote error");
            this.response(transport, request.requestId, true, "late response");
        }
        return {
            firstOutcome: await request.promise.catch(
                (error: Error) => error.message
            ),
            connectionPresent:
                this.p2pManager.openConnections.includes(transport),
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeResponseDisconnectRace(
        responseFirst: boolean
    ): Promise<RequestRaceProbe> {
        const resourceBaseline = this.resourceCounts();
        const transport = this.transport(
            "0x5000000000000000000000000000000000000005"
        );
        this.p2pManager.addConnection(transport);
        const request = this.beginRequest(transport);
        if (responseFirst) {
            this.response(transport, request.requestId, true, "response");
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.ALLOW
            );
        } else {
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.ALLOW
            );
            this.response(transport, request.requestId, true, "late");
        }
        return {
            firstOutcome: await request.promise.catch(
                (error: Error) => error.message
            ),
            connectionPresent:
                this.p2pManager.openConnections.includes(transport),
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeRemoteErrorDisconnectRace(
        errorFirst: boolean
    ): Promise<RequestRaceProbe> {
        const resourceBaseline = this.resourceCounts();
        const transport = this.transport(
            "0x5100000000000000000000000000000000000005"
        );
        this.p2pManager.addConnection(transport);
        const request = this.beginRequest(transport);
        if (errorFirst) {
            this.response(transport, request.requestId, false, "remote error");
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.ALLOW
            );
        } else {
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.ALLOW
            );
            this.response(transport, request.requestId, false, "late error");
        }
        return {
            firstOutcome: await request.promise.catch(
                (error: Error) => error.message
            ),
            connectionPresent:
                this.p2pManager.openConnections.includes(transport),
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeTimeoutDisconnectRace(
        timeoutFirst: boolean
    ): Promise<RequestRaceProbe> {
        const resourceBaseline = this.resourceCounts();
        const transport = this.transport(
            "0x6000000000000000000000000000000000000006"
        );
        this.p2pManager.addConnection(transport);
        const request = this.beginRequest(transport, timeoutFirst ? 15 : 100);
        const outcome = request.promise.catch((error: Error) => error.message);
        if (timeoutFirst) {
            await new Promise((resolve) => setTimeout(resolve, 25));
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.ALLOW
            );
        } else {
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.ALLOW
            );
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return {
            firstOutcome: await outcome,
            connectionPresent:
                this.p2pManager.openConnections.includes(transport),
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeConcurrentSettlement(): Promise<ConcurrentSettlementProbe> {
        const resourceBaseline = this.resourceCounts();
        const transport = this.transport(
            "0x7000000000000000000000000000000000000007"
        );
        const first = this.beginRequest(transport);
        const second = this.beginRequest(transport);
        this.response(transport, second.requestId, true, "second");
        this.response(transport, first.requestId, true, "first");

        const raced = this.beginRequest(transport);
        await Promise.all([
            Promise.resolve().then(() =>
                this.response(transport, raced.requestId, true, "winner")
            ),
            Promise.resolve().then(() =>
                this.response(transport, raced.requestId, true, "loser")
            )
        ]);

        return {
            firstRequestId: first.requestId,
            secondRequestId: second.requestId,
            firstValue: await first.promise,
            secondValue: await second.promise,
            racedValue: await raced.promise,
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeDisposalFailure() {
        const first = this.transport(ethers.Wallet.createRandom().address);
        const second = this.transport(ethers.Wallet.createRandom().address);
        this.p2pManager.profileManager.registerTransport(first);
        this.p2pManager.profileManager.registerTransport(second);
        first.closeError = new Error("first transport close failed");
        const holepunch = this.p2pManager.holepunch;
        const dispose = holepunch.dispose.bind(holepunch);
        let holepunchDisposed = false;
        holepunch.dispose = async () => {
            await dispose();
            holepunchDisposed = true;
        };
        const firstDisposal = this.p2pManager.dispose();
        const samePromise = firstDisposal === this.p2pManager.dispose();
        const failure = await firstDisposal.catch((error: Error) => error);
        // The real owner remains failed on later disposal; consume that same expected
        // failure at fixture teardown after verifying its public promise below.
        const originalDispose = this.p2pManager.dispose.bind(this.p2pManager);
        this.p2pManager.dispose = async () => {
            try {
                await originalDispose();
            } catch (error) {
                if (error !== failure) throw error;
            }
        };
        return {
            message: failure instanceof Error ? failure.message : undefined,
            failedTransportReleased:
                this.p2pManager.profileManager.getProfileByTransport(first) ===
                undefined,
            firstCloseCalls: first.closeCalls,
            secondCloseCalls: second.closeCalls,
            secondClosed: second.isClosed,
            holepunchDisposed,
            samePromise
        };
    }

    public async probeDisposal(): Promise<DisposalProbe> {
        const resourceBaseline = this.resourceCounts();
        const firstTransport = this.transport(
            "0x8000000000000000000000000000000000000008"
        );
        const secondTransport = this.transport(
            "0x9000000000000000000000000000000000000009"
        );
        this.p2pManager.addConnection(firstTransport);
        this.p2pManager.addConnection(secondTransport);
        const first = this.beginRequest(firstTransport, 1000);
        const second = this.beginRequest(secondTransport, 1000);
        const outcomesPromise = Promise.all([
            first.promise.catch((error: Error) => error.message),
            second.promise.catch((error: Error) => error.message)
        ]);
        const firstDisposal = this.p2pManager.dispose();
        const secondDisposal = this.p2pManager.dispose();
        await firstDisposal;
        return {
            outcomes: await outcomesPromise,
            samePromise: firstDisposal === secondDisposal,
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeDisconnectCleanup(
        addressInput: string
    ): Promise<DisconnectCleanupProbe> {
        const resourceBaseline = this.resourceCounts();
        const address = getChecksumAddress(addressInput);
        const transport = this.transport(address);
        transport.closeError = new Error("close failed");
        const profile = this.registerProfile(transport, address);
        this.p2pManager.addConnection(transport);
        const request = this.beginRequest(transport, 1000);

        this.p2pManager.disconnectConnection(transport, DisconnectPolicy.ALLOW);

        return {
            closeCalls: transport.closeCalls,
            connectionRemoved:
                !this.p2pManager.openConnections.includes(transport),
            profileTransportRetained:
                this.p2pManager.profileManager.getProfileByTransport(
                    transport
                ) === profile,
            pendingError: await request.promise.catch(
                (error: Error) => error.message
            ),
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeTransportRetirement(
        addressInput: string
    ): Promise<TransportRetirementProbe> {
        const resourceBaseline = this.resourceCounts();
        const address = getChecksumAddress(addressInput);
        const oldTransport = this.transport(address);
        const replacement = this.transport(address);
        const profile = this.registerProfile(oldTransport, address);
        this.p2pManager.addConnection(oldTransport);
        const oldRequest = this.beginRequest(oldTransport, 1000);
        const originalAgreementTime =
            this.p2pManager.stateManager.timeConfig.agreementTime;
        this.p2pManager.stateManager.timeConfig.agreementTime = 0.005;
        try {
            this.p2pManager.profileManager.updateTransport(
                address,
                replacement
            );
            this.p2pManager.addConnection(replacement);
            // The grace period retires the original transport.
            await new Promise<void>((resolve) => {
                if (oldTransport.isClosed) resolve();
                else oldTransport.onClosed(() => resolve());
            });
            const isOldRequestPendingOnReplacement =
                this.p2pManager.rpcRouter.pendingRequestsFor(oldTransport)
                    .length === 0 &&
                this.p2pManager.rpcRouter.pendingRequestsFor(replacement)
                    .length === 1;
            // The reply to the request sent before the upgrade arrives over the replacement.
            this.response(
                replacement,
                oldRequest.requestId,
                true,
                "old-settled-by-replacement"
            );

            const replacementRequest = this.beginRequest(replacement, 1000);
            this.response(
                replacement,
                replacementRequest.requestId,
                true,
                "replacement-live"
            );
            return {
                isOldRequestPendingOnReplacement,
                oldRequestValue: await oldRequest.promise,
                oldConnectionRemoved:
                    !this.p2pManager.openConnections.includes(oldTransport),
                replacementConnected:
                    this.p2pManager.openConnections.includes(replacement),
                replacementValue: await replacementRequest.promise,
                ...this.resourceCounts(resourceBaseline)
            };
        } finally {
            this.p2pManager.stateManager.timeConfig.agreementTime =
                originalAgreementTime;
        }
    }

    /**
     * The remote retires the original transport after an upgrade: our side
     * sees an unexpected close while the replacement stays live, then the
     * replacement closes too.
     */
    public probeRemoteRetirement(addressInput: string): RemoteRetirementProbe {
        const address = getChecksumAddress(addressInput);
        const oldTransport = this.transport(address);
        const replacement = this.transport(address);
        this.registerProfile(oldTransport, address);
        this.p2pManager.addConnection(oldTransport);
        this.p2pManager.profileManager.updateTransport(address, replacement);
        this.p2pManager.addConnection(replacement);
        let hookCalls = 0;
        const unsubscribe = this.p2pManager.stateManager.events.on(
            "p2pEventHooks",
            "onDisconnection",
            () => {
                hookCalls += 1;
            }
        );
        try {
            oldTransport.close();
            const hookCallsAfterRemoteRetirement = hookCalls;
            replacement.close();
            return {
                hookCallsAfterRemoteRetirement,
                hookCallsAfterLastClose: hookCalls
            };
        } finally {
            unsubscribe();
        }
    }

    public probeBulkPenalty(
        firstAddressInput: string,
        secondAddressInput: string
    ): BulkPenaltyProbe {
        const firstAddress = getChecksumAddress(firstAddressInput);
        const secondAddress = getChecksumAddress(secondAddressInput);
        const first = this.transport(firstAddress);
        const second = this.transport(secondAddress);

        const firstProfile = this.registerProfile(first, firstAddress);
        const secondProfile = this.registerProfile(second, secondAddress);
        this.p2pManager.addConnection(first);
        this.p2pManager.addConnection(second);

        this.p2pManager.disconnectAndBlacklistPeers([
            firstAddress,
            secondAddress
        ]);

        return {
            blacklisted: [
                firstProfile.isBlackListed,
                secondProfile.isBlackListed
            ],
            disconnected: [first, second].map(
                (transport) =>
                    !this.p2pManager.openConnections.includes(transport)
            )
        };
    }

    public probeConnectedPeerPrecedence(
        profileAddress: string,
        transportAddress: string
    ): Address[] {
        const transport = this.transport(profileAddress);
        this.registerProfile(transport, getChecksumAddress(profileAddress));
        transport.peerAddress = transportAddress;
        this.p2pManager.addConnection(transport);
        return [...this.p2pManager.getConnectedPeers()];
    }

    public async probeLobbyFilterOrder(peerAddress: string) {
        let calls = 0;
        const service = new LobbyMatchingService(this.p2pManager, {
            shouldMatchPeer: () => {
                calls++;
                return false;
            }
        });
        const transport = this.transport(peerAddress);
        this.registerProfile(transport, getChecksumAddress(peerAddress));
        const topic = ethers.id("filter-order-topic");
        const matching = service.match(topic);
        try {
            await Promise.resolve();
            service.receiveAvailability(transport, {
                topic,
                role: "none",
                roleEpoch: -1,
                available: false
            });
            service.receiveCommit(transport, topic, 0, topic, topic);
            const beforeValid = calls;
            service.receiveAvailability(transport, {
                topic,
                role: "none",
                roleEpoch: 0,
                available: false
            });
            const afterValid = calls;
            const pick = service.receivePick(transport, topic, 0, topic);
            return {
                beforeValid,
                afterValid,
                afterPick: calls,
                pick: pick.status
            };
        } finally {
            await this.endLobbySession(service);
            await matching;
        }
    }

    public async probeLobbyFilterBoundary(
        peerAddress: string,
        mode: "self" | "unknown" | "throw"
    ) {
        let calls = 0;
        const failure = new Error("configured filter failure");
        const service = new LobbyMatchingService(this.p2pManager, {
            shouldMatchPeer: () => {
                calls++;
                throw failure;
            }
        });
        const transport =
            mode === "self"
                ? this.p2pManager.loopbackTransport
                : this.transport(peerAddress);
        if (mode !== "unknown") {
            this.registerProfile(
                transport,
                mode === "self"
                    ? this.p2pManager.stateManager.checksumSignerAddress
                    : getChecksumAddress(peerAddress)
            );
        }
        const topic = ethers.id("filter-boundary-topic");
        const matching = service.match(topic);
        try {
            await Promise.resolve();
            let sameError = false;
            try {
                service.receiveAvailability(transport, {
                    topic,
                    role: "none",
                    roleEpoch: 0,
                    available: false
                });
            } catch (error) {
                sameError = error === failure;
            }
            return { calls, sameError };
        } finally {
            await this.endLobbySession(service);
            await matching;
        }
    }

    public async probeCommitmentComparison(
        peerAddress: string,
        mismatch: "selector" | "advertiser" | "absent" | "malformed"
    ) {
        const service = new OpenChannelNegotiationService(this.p2pManager);
        const transport = this.transport(peerAddress);
        const match = this.makeMatch(
            peerAddress,
            "31",
            this.p2pManager.stateManager.checksumSignerAddress,
            "32",
            "33"
        );
        const rpc = {
            service: "openChannelNegotiationService",
            method: "exchangeTerms",
            params: [
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge
            ]
        };
        if (mismatch === "absent")
            return {
                admitted: service.isRpcAdmitted(rpc, transport),
                active: false,
                threw: false
            };
        if (mismatch === "malformed") {
            transport.peerAddress = "invalid-address";
            try {
                service.isRpcAdmitted(rpc, transport);
                return { admitted: false, active: false, threw: false };
            } catch {
                return { admitted: false, active: false, threw: true };
            }
        }
        this.registerProfile(transport, getChecksumAddress(peerAddress));
        const { outcome } = await this.startNegotiation(service, match);
        try {
            rpc.params[mismatch === "selector" ? 1 : 2] =
                ethers.id("wrong-challenge");
            return {
                admitted: service.isRpcAdmitted(rpc, transport),
                active: !!service.state.attempt,
                threw: false
            };
        } finally {
            await this.endNegotiation(service);
            await outcome;
        }
    }

    public probeConnectedPeerFallback(
        addressInput: string
    ): ConnectedPeerFallbackProbe {
        const address = getChecksumAddress(addressInput);
        const fromProfile = this.transport();
        const duplicate = this.transport(address.toLowerCase());
        const unknown = this.transport();
        const profile = this.registerProfile(fromProfile, address);
        fromProfile.peerAddress = undefined;
        this.p2pManager.addConnection(fromProfile);
        this.p2pManager.addConnection(duplicate);
        this.p2pManager.addConnection(unknown);

        return {
            connectedPeers: [...this.p2pManager.getConnectedPeers()].map(String)
        };
    }

    /**
     * Adds a Holepunch transport twice, a transport of no known peer, and a
     * WebRTC transport; closes the Holepunch one twice, then the WebRTC one
     * unexpectedly (as a dropped peer does), recording every
     * onConnectionsChanged.
     */
    public probeConnectionsChanged(
        holepunchAddress: string,
        webRtcAddress: string
    ): ConnectionsChangedProbe {
        const snapshots: ConnectionsChangedProbe["snapshots"] = [];
        const unsubscribe = this.p2pManager.stateManager.events.on(
            "p2pEventHooks",
            "onConnectionsChanged",
            (connections) => {
                snapshots.push(connections.map((c) => ({ ...c })));
            }
        );
        try {
            const holepunch = this.transport(
                getChecksumAddress(holepunchAddress)
            );
            const webRtc = this.transport(getChecksumAddress(webRtcAddress));
            webRtc.transportType = TransportType.WEBRTC;
            this.p2pManager.addConnection(holepunch);
            this.p2pManager.addConnection(holepunch);
            this.p2pManager.addConnection(this.transport());
            this.p2pManager.addConnection(webRtc);
            this.p2pManager.disconnectConnection(
                holepunch,
                DisconnectPolicy.ALLOW
            );
            this.p2pManager.disconnectConnection(
                holepunch,
                DisconnectPolicy.ALLOW
            );
            webRtc.close();
            return {
                snapshots,
                openConnections: this.p2pManager.getOpenConnections()
            };
        } finally {
            unsubscribe();
        }
    }

    public async probeForeignResponse(
        intendedAddressInput: string,
        foreignAddressInput: string
    ): Promise<ForeignResponseProbe> {
        const intendedAddress = getChecksumAddress(intendedAddressInput);
        const foreignAddress = getChecksumAddress(foreignAddressInput);
        const intended = this.transport(intendedAddress);
        const foreign = this.transport(foreignAddress);
        const foreignProfile = this.registerProfile(foreign, foreignAddress);
        this.p2pManager.addConnection(intended);
        this.p2pManager.addConnection(foreign);
        const request = this.beginRequest(intended);
        this.response(foreign, request.requestId, true, "forged");
        this.response(intended, request.requestId, true, "intended");
        return {
            foreignBlacklisted: foreignProfile.isBlackListed,
            foreignDisconnected:
                !this.p2pManager.openConnections.includes(foreign),
            intendedValue: await request.promise
        };
    }

    public async probeRequestRegistry(
        addressInput: string
    ): Promise<RequestRegistryProbe> {
        const resourceBaseline = this.resourceCounts();
        const address = getChecksumAddress(addressInput);
        const original = this.transport(address);
        const replacement = this.transport(address);
        const replacementProfile = this.registerProfile(original, address);
        this.p2pManager.addConnection(original);
        const replacementRequest = this.beginRequest(original);
        const originalAgreementTime =
            this.p2pManager.stateManager.timeConfig.agreementTime;
        this.p2pManager.stateManager.timeConfig.agreementTime = 0.005;
        this.p2pManager.profileManager.updateTransport(address, replacement);
        this.p2pManager.addConnection(replacement);
        this.response(
            replacement,
            replacementRequest.requestId,
            true,
            "replacement"
        );
        await new Promise((resolve) => setTimeout(resolve, 15));
        this.p2pManager.stateManager.timeConfig.agreementTime =
            originalAgreementTime;

        const unknown = this.transport();
        this.p2pManager.addConnection(unknown);
        this.response(unknown, "absent", true, "ignored");

        const duplicate = this.transport(address);
        this.p2pManager.addConnection(duplicate);
        const duplicateRequest = this.beginRequest(duplicate);
        this.response(duplicate, duplicateRequest.requestId, true, "once");
        await duplicateRequest.promise;
        this.response(duplicate, duplicateRequest.requestId, true, "twice");

        const pending = this.transport(
            "0xB000000000000000000000000000000000000001"
        );
        this.p2pManager.addConnection(pending);
        const first = this.beginRequest(pending);
        const second = this.beginRequest(pending);
        this.p2pManager.disconnectConnection(pending, DisconnectPolicy.ALLOW);
        const errors = await Promise.all([
            first.promise.catch((error: Error) => error.message),
            second.promise.catch((error: Error) => error.message)
        ]);

        return {
            replacementValue: await replacementRequest.promise,
            unknownResponseIgnored:
                this.p2pManager.openConnections.includes(unknown),
            duplicateResponseIgnored:
                this.p2pManager.openConnections.includes(duplicate),
            pendingDisconnectErrors: errors,
            ...this.resourceCounts(resourceBaseline)
        };
    }

    public async probeLifecycle(
        firstAddressInput: string,
        secondAddressInput: string,
        missingAddressInput: string
    ): Promise<LifecycleProbe> {
        const firstAddress = getChecksumAddress(firstAddressInput);
        const secondAddress = getChecksumAddress(secondAddressInput);
        const missingAddress = getChecksumAddress(missingAddressInput);
        const first = this.transport(firstAddress.toLowerCase());
        const second = this.transport(secondAddress);
        const unknown = this.transport();
        this.p2pManager.addConnection(first);
        this.p2pManager.addConnection(first);
        this.p2pManager.addConnection(second);
        this.p2pManager.addConnection(unknown);
        const duplicateAddCount = this.p2pManager.openConnections.filter(
            (transport) => transport === first
        ).length;
        this.p2pManager.rpcRouter.broadcastRpc({
            service: "pingService",
            method: "recordPing",
            params: ["broadcast"]
        });
        const broadcastCounts = [
            first.frames.length,
            second.frames.length,
            unknown.frames.length
        ];
        const connectedPeers = [...this.p2pManager.getConnectedPeers()].map(
            String
        );

        const firstProfile = this.registerProfile(first, firstAddress);
        const secondProfile = this.registerProfile(second, secondAddress);

        const staleAddress = getChecksumAddress(
            "0x5400000000000000000000000000000000000001"
        );
        const current = this.transport(staleAddress);
        const stale = this.transport(staleAddress);
        const staleAddressProfile = this.registerProfile(current, staleAddress);
        this.p2pManager.addConnection(current);
        this.p2pManager.addConnection(stale);

        this.p2pManager.disconnectConnection(first, DisconnectPolicy.BLACKLIST);
        this.p2pManager.disconnectAndBlacklistPeerByEvmAddress(secondAddress);
        this.p2pManager.disconnectConnection(stale, DisconnectPolicy.BLACKLIST);
        this.p2pManager.disconnectAndBlacklistPeerByEvmAddress(missingAddress);

        return {
            broadcastCounts,
            duplicateAddCount,
            disconnectedCount: [first, second].filter(
                (transport) =>
                    !this.p2pManager.openConnections.includes(transport)
            ).length,
            blacklistByTransport: firstProfile.isBlackListed,
            blacklistByAddress: secondProfile.isBlackListed,
            blacklistByStaleTransportAddress: staleAddressProfile.isBlackListed,
            staleAndCurrentDisconnected:
                !this.p2pManager.openConnections.includes(stale) &&
                !this.p2pManager.openConnections.includes(current),
            // A verdict by address needs no profile: the identity is known.
            missingAddressRecorded:
                this.p2pManager.isBlacklisted(missingAddress),
            connectedPeers
        };
    }

    public probeUnauthenticatedBlacklist(): BanPolicyProbe {
        const { transport, peerInfo, socket } = this.holepunchTransport();
        const profile =
            this.p2pManager.profileManager.getProfileByTransport(transport);

        this.p2pManager.disconnectConnection(
            transport,
            DisconnectPolicy.BLACKLIST
        );

        return {
            banCalls: [...peerInfo.banCalls],
            socketDestroyed: socket.destroyed,
            profileBlacklisted: profile?.isBlackListed ?? false
        };
    }

    /**
     * Errors four Holepunch sockets: a dropped duplicate connection, a peer
     * reset with its code (ECONNRESET), a peer reset that carries only the
     * message (as dht-relay forwards it), and another socket error. Records
     * the logger level each reaches.
     */
    public probeHolepunchSocketErrors(): HolepunchSocketErrorProbe {
        const logger = this.p2pManager.logger;
        const debug = sinon.spy(logger, "debug");
        const warn = sinon.spy(logger, "warn");
        const error = sinon.spy(logger, "error");
        try {
            const duplicate = this.holepunchTransport();
            const reset = this.holepunchTransport();
            const relayedReset = this.holepunchTransport();
            const other = this.holepunchTransport();
            duplicate.socket.emit("error", new Error("Duplicate connection"));
            reset.socket.emit(
                "error",
                Object.assign(new Error("connection reset by peer"), {
                    code: "ECONNRESET"
                })
            );
            relayedReset.socket.emit(
                "error",
                new Error("connection reset by peer")
            );
            other.socket.emit("error", new Error("socket hang up"));
            return {
                debugs: holepunchMessages(debug),
                warnings: holepunchMessages(warn),
                errors: holepunchMessages(error),
                closed: [
                    duplicate.transport.isClosed,
                    reset.transport.isClosed,
                    relayedReset.transport.isClosed,
                    other.transport.isClosed
                ]
            };
        } finally {
            debug.restore();
            warn.restore();
            error.restore();
        }
    }

    public probeUnauthenticatedClose(): BanPolicyProbe {
        const { transport, peerInfo, socket } = this.holepunchTransport();
        const profile =
            this.p2pManager.profileManager.getProfileByTransport(transport);

        transport.close();
        this.p2pManager.disconnectConnection(
            transport,
            DisconnectPolicy.BLACKLIST
        );

        return {
            banCalls: [...peerInfo.banCalls],
            socketDestroyed: socket.destroyed,
            profileBlacklisted: profile?.isBlackListed ?? false
        };
    }

    public probeDisconnectPolicyAllow(address: string): DisconnectPolicyProbe {
        return this.probeDisconnectPolicy(address, DisconnectPolicy.ALLOW);
    }

    public probeDisconnectPolicyBlacklist(
        address: string
    ): DisconnectPolicyProbe {
        return this.probeDisconnectPolicy(address, DisconnectPolicy.BLACKLIST);
    }

    public probeDisconnectPolicySuspend(address: string): SuspendPolicyProbe {
        return this.probeDisconnectPolicy(address, DisconnectPolicy.SUSPEND);
    }

    /** Close one registered Holepunch transport under `policy` and read the outcome. */
    private probeDisconnectPolicy(
        address: string,
        policy: DisconnectPolicy
    ): SuspendPolicyProbe {
        return this.closeRegisteredHolepunch(address, (transport) =>
            this.p2pManager.disconnectConnection(transport, policy)
        );
    }

    public probeExpectedCloseDisconnectPolicy(
        address: string
    ): DisconnectPolicyProbe {
        // NetworkTransport.afterClose decides the policy for this close.
        return this.closeRegisteredHolepunch(address, (transport) =>
            transport.close(true)
        );
    }

    /**
     * Register one authenticated Holepunch transport, close it through
     * `close`, and read every standing the ladder can leave behind.
     */
    private closeRegisteredHolepunch(
        address: string,
        close: (transport: HolepunchTransport) => void
    ): SuspendPolicyProbe {
        const { transport, peerInfo, socket, profile } =
            this.registeredHolepunchTransport(address);
        this.p2pManager.addConnection(transport);
        peerInfo.banCalls.length = 0;

        close(transport);

        return {
            banCalls: [...peerInfo.banCalls],
            socketDestroyed: socket.destroyed,
            profileBlacklisted: profile.isBlackListed,
            profileSuspended: this.p2pManager.isSuspended(address),
            connectionRemoved:
                !this.p2pManager.openConnections.includes(transport)
        };
    }

    public probeAllowReleasesUpgradeBan(
        address: string
    ): DisconnectPolicyProbe {
        const { peerInfo, profile } =
            this.registeredHolepunchTransport(address);
        const webRTC = new WebRTCTransport(
            new RecordingWebRTCDataChannel(),
            this.p2pManager.rpcRouter
        );
        this.authenticateTransport(webRTC, address);
        this.p2pManager.addConnection(webRTC);

        this.p2pManager.disconnectConnection(webRTC, DisconnectPolicy.ALLOW);

        return {
            banCalls: [...peerInfo.banCalls],
            socketDestroyed: webRTC.isClosed,
            profileBlacklisted: profile.isBlackListed,
            connectionRemoved: !this.p2pManager.openConnections.includes(webRTC)
        };
    }

    /**
     * Apply `closes` retry-tier disconnects against one peer under a bound of
     * `maxRetries`, re-admitting a fresh Holepunch transport before each one,
     * then report the peer's standing and whether it can still be admitted.
     */
    public probeRetryTier(
        address: string,
        maxRetries: number,
        closes: number
    ): RetryTierProbe {
        let banCalls: boolean[] = [];
        for (let close = 0; close < closes; close++) {
            const { transport, peerInfo } =
                this.registeredHolepunchTransport(address);
            this.p2pManager.addConnection(transport);
            peerInfo.banCalls.length = 0;
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.allowRetry(maxRetries)
            );
            banCalls = [...peerInfo.banCalls];
        }

        return {
            suspended: this.p2pManager.isSuspended(address),
            blacklisted: this.p2pManager.isBlacklisted(address),
            readmitted: this.readmitHolepunchTransport(address),
            banCalls
        };
    }

    /**
     * Retry-tier closes against a transport that never authenticated: the
     * strikes count against the Hyperswarm key the peer info carries, and the
     * close that reaches the bound bans the handle. A later dial with the same
     * key is refused at registration, before any handshake work.
     */
    public probeUnauthenticatedRetryTier(
        publicKey: string,
        maxRetries: number,
        closes: number
    ): UnauthenticatedRetryProbe {
        let banCalls: boolean[] = [];
        for (let close = 0; close < closes; close++) {
            const { transport, peerInfo } = this.holepunchTransport(publicKey);
            this.p2pManager.addConnection(transport);
            peerInfo.banCalls.length = 0;
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.allowRetry(maxRetries)
            );
            banCalls = [...peerInfo.banCalls];
        }
        const redial = this.holepunchTransport(publicKey);
        const refusedAtRegistration = redial.transport.isClosed;
        if (!refusedAtRegistration) {
            this.p2pManager.disconnectConnection(
                redial.transport,
                DisconnectPolicy.ALLOW
            );
        }
        return {
            strikes: this.p2pManager.profileManager.getStrikes(publicKey),
            suspended: this.p2pManager.isSuspended(publicKey),
            banCalls,
            refusedAtRegistration
        };
    }

    /**
     * A suspension bars both identities the peer has: its EVM address and its
     * Hyperswarm key, so neither a fresh handle for the same identity nor the
     * same handle for a fresh identity is admitted again.
     */
    public probeSuspensionBarsBothIdentities(
        address: string,
        publicKey: string
    ): DualIdentitySuspensionProbe {
        const { transport } = this.registeredHolepunchTransport(
            address,
            publicKey
        );
        this.p2pManager.addConnection(transport);
        this.p2pManager.disconnectConnection(
            transport,
            DisconnectPolicy.SUSPEND
        );
        const sameKey = this.holepunchTransport(publicKey);
        const sameKeyRefusedAtRegistration = sameKey.transport.isClosed;
        if (!sameKeyRefusedAtRegistration) {
            this.p2pManager.disconnectConnection(
                sameKey.transport,
                DisconnectPolicy.ALLOW
            );
        }
        return {
            addressSuspended: this.p2pManager.isSuspended(address),
            keySuspended: this.p2pManager.isSuspended(publicKey),
            sameKeyRefusedAtRegistration,
            sameAddressRefusedAtAuthentication:
                !this.readmitHolepunchTransport(address)
        };
    }

    /**
     * A blacklist verdict is recorded in storage with its reason. A fresh
     * manager sharing that storage refuses the identity without ever having
     * held its profile, and an unblacklist removes the record.
     */
    public probeBlacklistStorage(address: string): BlacklistStorageProbe {
        const { transport } = this.registeredHolepunchTransport(address);
        this.p2pManager.addConnection(transport);
        this.p2pManager.disconnectConnection(
            transport,
            DisconnectPolicy.BLACKLIST,
            "probe verdict"
        );
        const storage = this.p2pManager.stateManager.storage.blacklist;
        const recordedReason = storage.get(address)?.reason ?? null;
        const freshManager = new ProfileManager(storage);
        const admits = () => {
            const { transport: fresh } = this.holepunchTransport();
            const profile = freshManager.authenticateTransport(fresh, address);
            if (profile) freshManager.removeTransport(fresh);
            return profile !== undefined;
        };
        const freshManagerRefuses =
            freshManager.isBlacklisted(address) && !admits();
        this.p2pManager.profileManager.unblacklistPeer(address);
        return {
            recordedReason,
            freshManagerRefuses,
            freshManagerAdmitsAfterUnblacklist: admits(),
            entryRemovedAfterUnblacklist: !storage.has(address)
        };
    }

    /**
     * Retry-tier closes addressed to an identity with no profile at all still
     * count, and the close that reaches the bound bars the identity so a later
     * authentication is refused.
     */
    public probeAddressStrikeWithoutProfile(
        address: string,
        maxRetries: number
    ): AddressStrikeProbe {
        for (let close = 0; close < maxRetries - 1; close++) {
            this.p2pManager.disconnectConnection(
                address,
                DisconnectPolicy.allowRetry(maxRetries)
            );
        }
        const strikesBelowBound =
            this.p2pManager.profileManager.getStrikes(address);
        this.p2pManager.disconnectConnection(
            address,
            DisconnectPolicy.allowRetry(maxRetries)
        );
        return {
            strikesBelowBound,
            suspendedAtBound: this.p2pManager.isSuspended(address),
            laterAuthenticationRefused: !this.readmitHolepunchTransport(address)
        };
    }

    /**
     * The responder-side request-time filter on a transport keyed by
     * `publicKey`, optionally already proven as `authenticatedAddress`. The
     * request carries the local time plus `offsetSeconds`.
     */
    public async probeHandshakeRequestSkew(
        publicKey: string,
        offsetSeconds: number,
        authenticatedAddress: string | null
    ): Promise<HandshakeRequestSkewProbe> {
        const { transport } = authenticatedAddress
            ? this.registeredHolepunchTransport(authenticatedAddress, publicKey)
            : this.holepunchTransport(publicKey);
        if (!authenticatedAddress) this.p2pManager.addConnection(transport);
        const capture = this.captureScheduledTasks();
        // one clock reading for both sides: a second ticking between the
        // request time and the responder's own reading would shift the skew.
        // The pin is process-wide, so callers isolate their peers
        const originalClock = Clock.getTimeInSeconds;
        const now = originalClock();
        Clock.getTimeInSeconds = () => now;
        let responded = false;
        let threw = false;
        try {
            const response = await this.p2pManager.localRpc.initHandshakeService
                .createRPCMethods(transport)
                .onInitHandshakeRequest(
                    ethers.keccak256(ethers.randomBytes(32)),
                    now + offsetSeconds
                );
            responded = ethers.isHexString(response.signature);
        } catch {
            threw = true;
        } finally {
            Clock.getTimeInSeconds = originalClock;
            capture.restore();
        }
        return {
            responded,
            threw,
            ...this.finishHandshakeProbe(
                transport,
                authenticatedAddress ?? publicKey,
                capture.scheduled
            )
        };
    }

    /**
     * The initiator-side response checks. The local runtime sends the real
     * challenge over a recording socket; the probe answers it as a random
     * wallet with the response time skewed by `offsetSeconds`, with the local
     * clock moved by `offsetSeconds` for the round-trip check, as a rejection,
     * or as a valid response.
     */
    public async probeHandshakeResponseTiming(
        publicKey: string,
        kind: HandshakeResponseTimingKind,
        offsetSeconds: number
    ): Promise<HandshakeResponseTimingProbe> {
        const { transport, socket } = this.holepunchTransport(publicKey);
        this.p2pManager.addConnection(transport);
        const capture = this.captureScheduledTasks();
        try {
            await this.answerHandshakeRequest(
                transport,
                socket,
                ethers.Wallet.createRandom(),
                kind,
                offsetSeconds
            );
        } finally {
            capture.restore();
        }
        return {
            acked: socket.writes.some((frame) =>
                frame.includes("onInitHandshakeAck")
            ),
            ...this.finishHandshakeProbe(
                transport,
                publicKey,
                capture.scheduled
            )
        };
    }

    /**
     * `rounds` handshakes on fresh transports of the same key, each answered
     * validly by the same wallet and then left without an acknowledgement, so
     * the local acknowledgement timeout fires every time.
     */
    public async probeHandshakeAckTimeout(
        publicKey: string,
        rounds: number
    ): Promise<HandshakeAckTimeoutProbe> {
        const wallet = ethers.Wallet.createRandom();
        const strikesPerRound: number[] = [];
        for (let round = 0; round < rounds; round++) {
            const { transport, socket } = this.holepunchTransport(publicKey);
            this.p2pManager.addConnection(transport);
            if (transport.isClosed) {
                strikesPerRound.push(
                    this.p2pManager.profileManager.getStrikes(publicKey)
                );
                continue;
            }
            const capture = this.captureScheduledTasks();
            try {
                await this.answerHandshakeRequest(
                    transport,
                    socket,
                    wallet,
                    "valid",
                    0
                );
                const ackTimeout = capture.scheduled.find(
                    (entry) =>
                        entry.taskName ===
                        InitHandshakeService.HANDSHAKE_ACK_TIMEOUT_TASK
                );
                if (!ackTimeout) {
                    throw new Error("Handshake ack timeout was not scheduled");
                }
                this.cancelHandshakeAckTimeouts(capture.scheduled);
                await ackTimeout.task();
                await this.settleMicrotasks();
            } finally {
                capture.restore();
            }
            strikesPerRound.push(
                this.p2pManager.profileManager.getStrikes(publicKey)
            );
            if (!transport.isClosed) {
                this.p2pManager.disconnectConnection(
                    transport,
                    DisconnectPolicy.ALLOW
                );
            }
        }
        return {
            strikesPerRound,
            keySuspended: this.p2pManager.isSuspended(publicKey),
            verifiedAddressSuspended: this.p2pManager.isSuspended(
                wallet.address
            )
        };
    }

    /**
     * A suspension is session state on the manager, so a fresh manager holding
     * the very same profile knows nothing about it.
     */
    public probeSuspensionScope(address: string): ExclusionScopeProbe {
        const freshManager = this.excludeThenRehomeProfile(
            address,
            DisconnectPolicy.SUSPEND
        );
        return {
            barredInCurrentSession: this.p2pManager.isSuspended(address),
            barredInFreshSession: freshManager.isSuspended(address)
        };
    }

    /**
     * A blacklist is a verdict recorded on the profile, so it travels with the
     * profile into a fresh manager.
     */
    public probeBlacklistScope(address: string): ExclusionScopeProbe {
        const freshManager = this.excludeThenRehomeProfile(
            address,
            DisconnectPolicy.BLACKLIST
        );
        return {
            barredInCurrentSession: this.p2pManager.isBlacklisted(address),
            barredInFreshSession:
                freshManager.getProfileByEvmAddress(address)?.isBlackListed ??
                false
        };
    }

    /** Exclude one peer under `policy`, then hand its profile to a fresh manager. */
    private excludeThenRehomeProfile(
        address: string,
        policy: DisconnectPolicy
    ): ProfileManager {
        const { transport, profile } =
            this.registeredHolepunchTransport(address);
        this.p2pManager.addConnection(transport);
        this.p2pManager.disconnectConnection(transport, policy);

        const freshManager = new ProfileManager(new BlacklistStorage());
        freshManager.registerProfile(profile);
        return freshManager;
    }

    /**
     * Dial back on a fresh Holepunch handle and report whether admission took
     * it. The handle is dropped again so the probe leaves no live transport.
     */
    private readmitHolepunchTransport(address: string): boolean {
        const { transport } = this.holepunchTransport();
        const profile = this.p2pManager.profileManager.authenticateTransport(
            transport,
            address
        );
        this.p2pManager.disconnectConnection(transport, DisconnectPolicy.ALLOW);
        return profile !== undefined;
    }

    public probeUpgradeBanPolicy(address: string): UpgradeBanPolicyProbe {
        const { peerInfo } = this.registeredHolepunchTransport(address);
        const firstWebRTC = new WebRTCTransport(
            new RecordingWebRTCDataChannel(),
            this.p2pManager.rpcRouter
        );
        this.authenticateTransport(firstWebRTC, address);
        const banCallsAfterUpgrade = [...peerInfo.banCalls];

        const secondWebRTC = new WebRTCTransport(
            new RecordingWebRTCDataChannel(),
            this.p2pManager.rpcRouter
        );
        this.authenticateTransport(secondWebRTC, address);
        this.p2pManager.profileManager.releaseHolepunchBanOnWebRtcClose(
            firstWebRTC
        );
        const banCallsAfterStaleClose = [...peerInfo.banCalls];

        this.p2pManager.profileManager.releaseHolepunchBanOnWebRtcClose(
            secondWebRTC
        );
        const banCallsAfterCurrentClose = [...peerInfo.banCalls];
        const fallback = this.holepunchTransport().transport;
        this.p2pManager.profileManager.updateTransport(address, fallback);
        return {
            banCallsAfterUpgrade,
            banCallsAfterStaleClose,
            banCallsAfterCurrentClose,
            banCallsAfterFallback: [...peerInfo.banCalls]
        };
    }

    /**
     * Opens a WebRTC connection to `address` through a stand-in connection
     * factory and, unless `hasDataChannel` is false, hands the setup service
     * a recording data channel, so the service creates and owns the
     * transport. Plays `steps`: each reports a connection state or waits.
     * With `shouldReplace`, a second connection for the same peer replaces
     * the first after the steps. Then waits `waitMs` and records whether each
     * transport's channel is open, the factory closes, the peers the service
     * still tracks and the setup service's log messages. The waits run on
     * fake timers, installed for the host's whole thread from the first
     * step to the record; a timer still pending at the record is dropped.
     */
    public async probeWebRTCConnectionStates(
        address: string,
        {
            steps,
            waitMs,
            shouldReplace = false,
            hasDataChannel = true
        }: WebRTCConnectionStatesScenario
    ): Promise<WebRTCConnectionStatesProbe> {
        const service = this.p2pManager.localRpc.webRTCSetupService;
        const connections: WebRTCConnectionCallbacks[] = [];
        const factoryCloses: string[] = [];
        service.setConnectionFactory({
            createOffer: async () => ({}),
            acceptOffer: async (_peer, _offer, callbacks) => {
                connections.push(callbacks);
                return {};
            },
            applyAnswer: async () => undefined,
            addIceCandidate: async () => undefined,
            close: async (peer) => {
                factoryCloses.push(String(peer));
            },
            getState: () => UNKNOWN_STATE
        });
        const logger = Reflect.get(service, "logger") as Logger;
        const warn = sinon.spy(logger, "warn");
        const info = sinon.spy(logger, "info");
        const connect = async (isChannelOpened: boolean) => {
            await service.acceptWebRTCOffer(address, {});
            const channel = new RecordingWebRTCDataChannel();
            const callbacks = connections.at(-1)!;
            if (isChannelOpened) callbacks.onDataChannel(channel);
            return { channel, callbacks, isChannelOpened };
        };
        let clock: sinon.SinonFakeTimers | undefined;
        try {
            const first = await connect(hasDataChannel);
            clock = sinon.useFakeTimers({
                toFake: ["setTimeout", "clearTimeout"]
            });
            for (const step of steps) {
                if ("waitMs" in step) await clock.tickAsync(step.waitMs);
                else first.callbacks.onConnectionStateChange(step);
            }
            const replacement = shouldReplace ? await connect(true) : undefined;
            await clock.tickAsync(waitMs);
            const trackedPeers = [
                ...(
                    Reflect.get(service, "currentWatches") as Map<
                        string,
                        unknown
                    >
                ).keys()
            ];
            return {
                transportOpen: first.isChannelOpened && !first.channel.closed,
                replacementOpen: replacement && !replacement.channel.closed,
                factoryCloses,
                trackedPeers,
                warnings: warn.args.map(([message]) => String(message)),
                infos: info.args.map(([message]) => String(message))
            };
        } finally {
            clock?.restore();
            warn.restore();
            info.restore();
        }
    }

    /**
     * Two connections negotiate without a data channel; the network cut
     * runs, the second one's data channel arrives, then the setup
     * service's release runs as the root's disposal does.
     */
    public async probeWebRTCNegotiatingAtDispose(
        negotiating: string,
        late: string
    ): Promise<WebRTCNegotiatingAtDisposeProbe> {
        const service = this.p2pManager.localRpc.webRTCSetupService;
        const callbacksByPeer = new Map<string, WebRTCConnectionCallbacks>();
        const factoryCloses: string[] = [];
        service.setConnectionFactory({
            createOffer: async () => ({}),
            acceptOffer: async (peer, _offer, callbacks) => {
                callbacksByPeer.set(getChecksumAddress(peer), callbacks);
                return {};
            },
            applyAnswer: async () => undefined,
            addIceCandidate: async () => undefined,
            close: async (peer) => {
                factoryCloses.push(String(peer));
            },
            getState: () => UNKNOWN_STATE
        });
        await service.acceptWebRTCOffer(negotiating, {});
        await service.acceptWebRTCOffer(late, {});
        await this.p2pManager.dispose();
        const lateChannel = new RecordingWebRTCDataChannel();
        callbacksByPeer
            .get(getChecksumAddress(late))!
            .onDataChannel(lateChannel);
        const factoryClosesAfterCut = [...factoryCloses];
        service.dispose();
        return {
            factoryClosesAfterCut,
            factoryClosesAfterRelease: [...factoryCloses],
            lateChannelClosed: lateChannel.closed,
            trackedPeers: [
                ...(
                    Reflect.get(service, "currentWatches") as Map<
                        string,
                        unknown
                    >
                ).keys()
            ]
        };
    }

    public probeExplicitBlacklist(address: string): BanPolicyProbe {
        const { peerInfo, socket, profile } =
            this.registeredHolepunchTransport(address);
        const webRTC = new WebRTCTransport(
            new RecordingWebRTCDataChannel(),
            this.p2pManager.rpcRouter
        );
        this.authenticateTransport(webRTC, address);
        peerInfo.banCalls.length = 0;

        this.p2pManager.disconnectAndBlacklistPeerByEvmAddress(address);

        return {
            banCalls: [...peerInfo.banCalls],
            socketDestroyed: socket.destroyed,
            profileBlacklisted: profile.isBlackListed
        };
    }

    public probeUnblacklistBanPolicy(
        address: string,
        scenario: UnblacklistBanPolicyScenario
    ): UnblacklistBanPolicyProbe {
        const { peerInfo, profile } =
            this.registeredHolepunchTransport(address);
        const webRTC = new WebRTCTransport(
            new RecordingWebRTCDataChannel(),
            this.p2pManager.rpcRouter
        );
        this.authenticateTransport(webRTC, address);

        if (scenario !== "selected-webrtc") {
            const fallback = this.holepunchTransport().transport;
            profile.attachTransport(fallback);
            if (scenario === "selected-holepunch-without-live-webrtc") {
                profile.detachTransport(webRTC);
                webRTC.close(true);
            }
        }

        peerInfo.banCalls.length = 0;
        this.p2pManager.profileManager.blacklistPeer(address);
        const profileBlacklistedAfterBlacklist = profile.isBlackListed;
        this.p2pManager.profileManager.unblacklistPeer(address);

        return {
            selectedTransportType:
                profile.getTransport()?.transportType ?? null,
            liveWebRtcCount: profile
                .getLiveTransports()
                .filter(
                    (transport) =>
                        transport.transportType === TransportType.WEBRTC
                ).length,
            profileBlacklistedAfterBlacklist,
            profileBlacklistedAfterUnblacklist: profile.isBlackListed,
            banCalls: [...peerInfo.banCalls]
        };
    }

    public async probeHealthyWebRtcRejectsHolepunch(
        address: string
    ): Promise<RelayAdmissionProbe> {
        const { peerInfo: originalPeerInfo, profile } =
            this.registeredHolepunchTransport(address);
        const webRTC = new WebRTCTransport(
            new RecordingWebRTCDataChannel(),
            this.p2pManager.rpcRouter
        );
        this.authenticateTransport(webRTC, address);
        this.p2pManager.addConnection(webRTC);

        const {
            transport: attempted,
            peerInfo: attemptedPeerInfo,
            socket: attemptedSocket
        } = this.holepunchTransport();
        const disconnectionHookCalls =
            await this.finalizeAndCountDisconnections(attempted, address);
        const admitted = this.isAuthenticatedCurrentTransport(attempted);

        return this.relayAdmissionResult({
            address,
            admitted,
            attempted,
            attemptedPeerInfo,
            attemptedSocket,
            originalPeerInfo,
            profile,
            disconnectionHookCalls
        });
    }

    public async probeWebRtcCloseAcceptsHolepunch(
        address: string
    ): Promise<RelayAdmissionProbe> {
        const { peerInfo: originalPeerInfo, profile } =
            this.registeredHolepunchTransport(address);
        const webRTC = new WebRTCTransport(
            new RecordingWebRTCDataChannel(),
            this.p2pManager.rpcRouter
        );
        this.authenticateTransport(webRTC, address);
        this.p2pManager.addConnection(webRTC);
        webRTC.close();

        const {
            transport: attempted,
            peerInfo: attemptedPeerInfo,
            socket: attemptedSocket
        } = this.holepunchTransport();
        const disconnectionHookCalls =
            await this.finalizeAndCountDisconnections(attempted, address);
        const admitted = this.isAuthenticatedCurrentTransport(attempted);
        if (admitted) {
            attempted.send({
                service: "probe",
                method: "ordinaryTraffic",
                params: ["usable"]
            });
        }

        return this.relayAdmissionResult({
            address,
            admitted,
            attempted,
            attemptedPeerInfo,
            attemptedSocket,
            originalPeerInfo,
            profile,
            disconnectionHookCalls
        });
    }

    public async probeBlacklistRejectsHolepunch(
        address: string
    ): Promise<RelayAdmissionProbe> {
        const { peerInfo: originalPeerInfo, profile } =
            this.registeredHolepunchTransport(address);
        const webRTC = new WebRTCTransport(
            new RecordingWebRTCDataChannel(),
            this.p2pManager.rpcRouter
        );
        this.authenticateTransport(webRTC, address);
        this.p2pManager.addConnection(webRTC);
        this.p2pManager.disconnectAndBlacklistPeerByEvmAddress(address);

        const {
            transport: attempted,
            peerInfo: attemptedPeerInfo,
            socket: attemptedSocket
        } = this.holepunchTransport();
        const disconnectionHookCalls =
            await this.finalizeAndCountDisconnections(attempted, address);
        const admitted = this.isAuthenticatedCurrentTransport(attempted);

        return this.relayAdmissionResult({
            address,
            admitted,
            attempted,
            attemptedPeerInfo,
            attemptedSocket,
            originalPeerInfo,
            profile,
            disconnectionHookCalls
        });
    }

    private relayAdmissionResult({
        address,
        admitted,
        attempted,
        attemptedPeerInfo,
        attemptedSocket,
        originalPeerInfo,
        profile,
        disconnectionHookCalls
    }: {
        address: string;
        admitted: boolean;
        attempted: HolepunchTransport;
        attemptedPeerInfo: RecordingBannablePeerInfo;
        attemptedSocket: RecordingHolepunchSocket;
        originalPeerInfo: RecordingBannablePeerInfo;
        profile: PeerProfile;
        disconnectionHookCalls: number;
    }): RelayAdmissionProbe {
        const current =
            this.p2pManager.profileManager.getTransportByEvmAddress(address);
        const usableTrafficSent = attemptedSocket.writes.some((frame) => {
            const rpc = JSON.parse(frame) as Partial<Rpc>;
            return (
                rpc.service === "probe" &&
                rpc.method === "ordinaryTraffic" &&
                rpc.params?.[0] === "usable"
            );
        });
        return {
            admitted,
            attemptedClosed: attempted.isClosed,
            attemptedSocketDestroyed: attemptedSocket.destroyed,
            currentTransportType: current?.transportType ?? null,
            activePeerConnections: this.p2pManager.openConnections.filter(
                (transport) =>
                    !transport.isClosed &&
                    transport.peerAddress === getChecksumAddress(address)
            ).length,
            originalBanCalls: [...originalPeerInfo.banCalls],
            attemptedBanCalls: [...attemptedPeerInfo.banCalls],
            profileBlacklisted: profile.isBlackListed,
            handshakeCompleted: this.isAuthenticatedCurrentTransport(attempted),
            usableTrafficSent,
            disconnectionHookCalls
        };
    }

    private async finalizeAndCountDisconnections(
        transport: NetworkTransport,
        address: string
    ): Promise<number> {
        let disconnectionHookCalls = 0;
        const unsubscribe = this.p2pManager.stateManager.events.on(
            "p2pEventHooks",
            "onDisconnection",
            () => {
                disconnectionHookCalls += 1;
            }
        );
        try {
            await this.finalizeTransportIdentity(transport, address);
            return disconnectionHookCalls;
        } finally {
            unsubscribe();
        }
    }

    private async finalizeTransportIdentity(
        transport: NetworkTransport,
        address: string
    ): Promise<void> {
        const initHandshake = this.p2pManager.localRpc.initHandshakeService;
        initHandshake.markHandshakeInFlight(transport);
        initHandshake.recordVerifiedPeerAddress(transport, address);
        initHandshake.markAcked(transport);
        initHandshake.setRemotePreferredTransport(
            transport,
            TransportType.HOLEPUNCH
        );
        await initHandshake.maybeFinalizeHandshakeOnceFromTransport(transport);
    }

    private isAuthenticatedCurrentTransport(
        transport: NetworkTransport
    ): boolean {
        const profile =
            this.p2pManager.profileManager.getProfileByTransport(transport);
        return (
            profile?.getTransport() === transport &&
            transport.peerAddress !== undefined
        );
    }

    public async probeHolepunchJoinAndEqualLeave(): Promise<HolepunchTopicProbe> {
        const swarm = new RecordingSwarm();
        const previousSwarm = this.p2pManager.holepunch.swarm;
        this.p2pManager.holepunch.swarm = swarm;
        try {
            await this.p2pManager.holepunch.join(Buffer.from("topic-a"));
            await this.p2pManager.holepunch.leave(Buffer.from("topic-a"));
            return this.holepunchTopicProbe(swarm);
        } finally {
            this.p2pManager.holepunch.swarm = previousSwarm;
            this.p2pManager.holepunch.topics = [];
        }
    }

    public async probeHolepunchDuplicateLeave(): Promise<HolepunchTopicProbe> {
        const swarm = new RecordingSwarm();
        const previousSwarm = this.p2pManager.holepunch.swarm;
        this.p2pManager.holepunch.swarm = swarm;
        try {
            await this.p2pManager.holepunch.join(Buffer.from("topic-a"));
            await this.p2pManager.holepunch.join(Buffer.from("topic-a"));
            await this.p2pManager.holepunch.leave(Buffer.from("topic-a"));
            return this.holepunchTopicProbe(swarm);
        } finally {
            this.p2pManager.holepunch.swarm = previousSwarm;
            this.p2pManager.holepunch.topics = [];
        }
    }

    public async probeHolepunchAbsentLeave(): Promise<HolepunchTopicProbe> {
        const swarm = new RecordingSwarm();
        const previousSwarm = this.p2pManager.holepunch.swarm;
        this.p2pManager.holepunch.swarm = swarm;
        try {
            await this.p2pManager.holepunch.join(Buffer.from("topic-a"));
            await this.p2pManager.holepunch.leave(Buffer.from("topic-b"));
            return this.holepunchTopicProbe(swarm);
        } finally {
            this.p2pManager.holepunch.swarm = previousSwarm;
            this.p2pManager.holepunch.topics = [];
        }
    }

    public async probeHolepunchLeaveBeforeSwarm(): Promise<HolepunchTopicProbe> {
        const previousSwarm = this.p2pManager.holepunch.swarm;
        this.p2pManager.holepunch.swarm = undefined;
        try {
            await this.p2pManager.holepunch.leave(Buffer.from("topic-a"));
            return {
                joinedTopics: this.p2pManager.holepunch.topics.map((topic) =>
                    topic.toString("hex")
                ),
                joinCalls: [],
                leaveCalls: []
            };
        } finally {
            this.p2pManager.holepunch.swarm = previousSwarm;
            this.p2pManager.holepunch.topics = [];
        }
    }

    public async probeHolepunchRejoinAfterLeave(
        duplicate = false
    ): Promise<HolepunchTopicProbe> {
        const initialSwarm = new RecordingSwarm();
        const replacementSwarm = new RecordingSwarm();
        const previousSwarm = this.p2pManager.holepunch.swarm;
        const previousInjectedSwarm = Object.getOwnPropertyDescriptor(
            globalThis,
            "Hyperswarm"
        );
        this.p2pManager.holepunch.swarm = initialSwarm;
        try {
            await this.p2pManager.holepunch.join(Buffer.from("topic-a"));
            await this.p2pManager.holepunch.join(Buffer.from("topic-b"));
            if (duplicate)
                await this.p2pManager.holepunch.join(Buffer.from("topic-b"));
            await this.p2pManager.holepunch.leave(Buffer.from("topic-a"));
            Object.defineProperty(globalThis, "Hyperswarm", {
                configurable: true,
                value: replacementSwarm
            });
            this.p2pManager.holepunch.swarm = undefined;
            await this.p2pManager.holepunch.join(Buffer.from("topic-c"));
            return this.holepunchTopicProbe(replacementSwarm);
        } finally {
            if (previousInjectedSwarm) {
                Object.defineProperty(
                    globalThis,
                    "Hyperswarm",
                    previousInjectedSwarm
                );
            } else {
                Reflect.deleteProperty(globalThis, "Hyperswarm");
            }
            this.p2pManager.holepunch.swarm = previousSwarm;
            this.p2pManager.holepunch.topics = [];
        }
    }

    private holepunchTopicProbe(swarm: RecordingSwarm): HolepunchTopicProbe {
        return {
            joinedTopics: this.p2pManager.holepunch.topics.map((topic) =>
                topic.toString("hex")
            ),
            joinCalls: [...swarm.joinCalls],
            leaveCalls: [...swarm.leaveCalls]
        };
    }

    /**
     * Join one topic on a recording swarm, end its announce as `scenario`
     * says, and record the topic lookups and the Holepunch log messages.
     */
    public async probeHolepunchAnnounceLookup(
        scenario: HolepunchAnnounceScenario
    ): Promise<HolepunchAnnounceLookupProbe> {
        const holepunch = this.p2pManager.holepunch;
        const logger = this.p2pManager.logger;
        const swarm = new RecordingSwarm();
        const previousSwarm = holepunch.swarm;
        const debug = sinon.spy(logger, "debug");
        const warn = sinon.spy(logger, "warn");
        const error = sinon.spy(logger, "error");
        holepunch.swarm = swarm;
        try {
            const topic = Buffer.from("topic-a");
            await holepunch.join(topic);
            if (scenario === "left-before-flush") await holepunch.leave(topic);
            if (scenario === "duplicate-left-once") {
                await holepunch.join(topic);
                await holepunch.leave(topic);
            }
            if (scenario === "destroyed-before-flush") swarm.destroyed = true;
            if (scenario === "lookup-failed")
                swarm.refreshError = new Error("lookup failed");
            await settleCallbacks();
            const lookupsBeforeFlush = [...swarm.refreshCalls];
            if (scenario === "flush-failed")
                swarm.rejectFlush(0, new Error("announce failed"));
            else swarm.resolveFlush(0);
            await settleCallbacks();
            return {
                lookupsBeforeFlush,
                lookupsAfterFlush: swarm.refreshCalls.slice(
                    lookupsBeforeFlush.length
                ),
                debugs: holepunchMessages(debug),
                warningsAndErrors: [
                    ...holepunchMessages(warn),
                    ...holepunchMessages(error)
                ],
                debugTimings: debug.args
                    .filter(
                        ([message, metadata]) =>
                            String(message).startsWith("Holepunch") &&
                            Object.prototype.hasOwnProperty.call(
                                metadata ?? {},
                                "sinceJoinMs"
                            )
                    )
                    .map(([message, metadata]) => ({
                        message: String(message),
                        sinceJoinMs: metadata.sinceJoinMs ?? null
                    }))
            };
        } finally {
            debug.restore();
            warn.restore();
            error.restore();
            holepunch.swarm = previousSwarm;
            holepunch.topics = [];
        }
    }

    /**
     * Inject a recording swarm that already has another owner's `update`
     * listener, join a topic so Holepunch sets the swarm up, start dials,
     * then dispose Holepunch.
     */
    public async probeHolepunchConnectionAttempts(): Promise<HolepunchConnectionAttemptProbe> {
        const holepunch = this.p2pManager.holepunch;
        const swarm = new RecordingSwarm();
        const debug = sinon.spy(this.p2pManager.logger, "debug");
        const previousSwarm = holepunch.swarm;
        const previousInjectedSwarm = Object.getOwnPropertyDescriptor(
            globalThis,
            "Hyperswarm"
        );
        let foreignUpdateCalls = 0;
        swarm.on("update", () => {
            foreignUpdateCalls += 1;
        });
        Object.defineProperty(globalThis, "Hyperswarm", {
            configurable: true,
            value: swarm
        });
        holepunch.swarm = undefined;
        const attemptLogs = () =>
            holepunchMessages(debug).filter(
                (message) => message === "Holepunch connection attempt started"
            ).length;
        try {
            await holepunch.join(Buffer.from("topic-a"));
            swarm.emitUpdate();
            const attemptLogsAfterUpdateWithoutDial = attemptLogs();
            swarm.startDial();
            const attemptLogsAfterOneDial = attemptLogs();
            swarm.emitUpdate();
            const attemptLogsAfterUpdateWithoutDialAgain = attemptLogs();
            swarm.startDial();
            swarm.startDial();
            const attemptLogsAfterTwoDials = attemptLogs();
            const updateListenersWhileJoined = swarm.updateListenerCount;
            await holepunch.dispose();
            return {
                attemptLogsAfterUpdateWithoutDial,
                attemptLogsAfterOneDial,
                attemptLogsAfterUpdateWithoutDialAgain,
                attemptLogsAfterTwoDials,
                foreignUpdateCalls,
                updateListenersWhileJoined,
                updateListenersAfterDispose: swarm.updateListenerCount
            };
        } finally {
            debug.restore();
            if (previousInjectedSwarm) {
                Object.defineProperty(
                    globalThis,
                    "Hyperswarm",
                    previousInjectedSwarm
                );
            } else {
                Reflect.deleteProperty(globalThis, "Hyperswarm");
            }
            holepunch.swarm = previousSwarm;
            holepunch.topics = [];
        }
    }

    /**
     * Join two topics, let both announces complete, then call `ban(value)`
     * on the peer info Holepunch hands to a new connection's transport.
     */
    public async probeHolepunchBanReleaseLookup(
        value: boolean
    ): Promise<HolepunchBanReleaseProbe> {
        const holepunch = this.p2pManager.holepunch;
        const swarm = new RecordingSwarm();
        const setPeerInfo = sinon.spy(
            this.p2pManager.profileManager,
            "setBannablePeerInfo"
        );
        const previousSwarm = holepunch.swarm;
        const previousInjectedSwarm = Object.getOwnPropertyDescriptor(
            globalThis,
            "Hyperswarm"
        );
        // Holepunch wires its connection listener only on a swarm it creates.
        Object.defineProperty(globalThis, "Hyperswarm", {
            configurable: true,
            value: swarm
        });
        holepunch.swarm = undefined;
        try {
            await holepunch.join(Buffer.from("topic-a"));
            await holepunch.join(Buffer.from("topic-b"));
            swarm.resolveFlush(0);
            swarm.resolveFlush(1);
            await settleCallbacks();
            const lookupsBeforeBan = swarm.refreshCalls.length;
            const info = new RecordingBannablePeerInfo(`0x${"5b".repeat(32)}`);
            swarm.emitConnection(new RecordingHolepunchSocket(), info);
            const [transport, peerInfo] = setPeerInfo.firstCall.args;
            peerInfo.ban(value);
            await settleCallbacks();
            transport.close();
            return {
                banCalls: [...info.banCalls],
                lookups: swarm.refreshCalls.slice(lookupsBeforeBan)
            };
        } finally {
            setPeerInfo.restore();
            if (previousInjectedSwarm) {
                Object.defineProperty(
                    globalThis,
                    "Hyperswarm",
                    previousInjectedSwarm
                );
            } else {
                Reflect.deleteProperty(globalThis, "Hyperswarm");
            }
            holepunch.swarm = previousSwarm;
            holepunch.topics = [];
        }
    }

    /**
     * Join `channelId` as a Holepunch topic on a real Hyperswarm whose DHT
     * node bootstraps from the local testnet at `bootstrapPort`.
     */
    public async joinHolepunchOnLocalDht(
        channelId: string,
        bootstrapPort: number
    ): Promise<void> {
        await this.p2pManager.stateManager.setChannelId(channelId as ChannelId);
        const swarm = new Hyperswarm({
            dht: new HyperDHT({
                host: "127.0.0.1",
                ephemeral: false,
                firewalled: false,
                bootstrap: [`127.0.0.1:${String(bootstrapPort)}`]
            })
        });
        // Record each verdict of Hyperswarm's own firewall (which refuses a
        // banned peer) without changing it.
        const firewall = swarm.server.firewall;
        swarm.server.firewall = async (...args: unknown[]) => {
            await this.incomingHold;
            const refused = Boolean(firewall(...args));
            this.firewallVerdicts.push(refused);
            for (const wake of this.firewallVerdictWaiters.splice(0)) wake();
            return refused;
        };
        const previousInjectedSwarm = Object.getOwnPropertyDescriptor(
            globalThis,
            "Hyperswarm"
        );
        // Holepunch takes the injected swarm when join creates its swarm;
        // that happens before join's first await.
        Object.defineProperty(globalThis, "Hyperswarm", {
            configurable: true,
            value: swarm
        });
        try {
            const join = this.p2pManager.holepunch.join(
                Buffer.from(channelId.slice(2), "hex")
            );
            if (this.p2pManager.holepunch.swarm !== swarm)
                throw new Error("Holepunch did not take the local DHT swarm");
            await join;
        } finally {
            if (previousInjectedSwarm) {
                Object.defineProperty(
                    globalThis,
                    "Hyperswarm",
                    previousInjectedSwarm
                );
            } else {
                Reflect.deleteProperty(globalThis, "Hyperswarm");
            }
        }
    }

    /**
     * Look every joined Holepunch topic up once. The swarm dials each peer
     * found that it may dial before the lookup resolves.
     */
    public async lookUpHolepunchTopics(): Promise<void> {
        const holepunch = this.p2pManager.holepunch;
        for (const topic of holepunch.topics)
            await holepunch.swarm.status(topic).refresh();
    }

    /**
     * Resolve once the announce of every joined Holepunch topic and the one
     * lookup Holepunch runs after it are done.
     */
    public async waitForHolepunchAnnounced(): Promise<void> {
        const holepunch = this.p2pManager.holepunch;
        for (const topic of holepunch.topics) {
            const discovery = holepunch.swarm.status(topic);
            await discovery.flushed();
            await discovery.refresh();
        }
    }

    /** Leave `channelId` as a Holepunch topic; resolves once the unannounce is done. */
    public async leaveHolepunchOnLocalDht(channelId: string): Promise<void> {
        await this.p2pManager.holepunch.leave(
            Buffer.from(channelId.slice(2), "hex")
        );
    }

    /** Close every open swarm connection and wait until each one closed. */
    public async closeHolepunchSwarmConnections(): Promise<void> {
        const connections: Set<NodeJS.EventEmitter & { destroy(): void }> =
            this.p2pManager.holepunch.swarm.connections;
        await Promise.all(
            [...connections].map(
                (connection) =>
                    new Promise<void>((closed) => {
                        connection.once("close", closed);
                        connection.destroy();
                    })
            )
        );
    }

    /** Resolve once the swarm has exactly `count` open connections. */
    public async waitForOpenSwarmConnections(count: number): Promise<void> {
        const swarm = this.p2pManager.holepunch.swarm;
        while (swarm.connections.size !== count)
            await new Promise<void>((update) => swarm.once("update", update));
    }

    /**
     * Run a DHT lookup of `channelId` and return the public key (hex) of each
     * announced peer it found. It dials nothing.
     */
    public async lookUpHolepunchPeerKeys(channelId: string): Promise<string[]> {
        const keys: string[] = [];
        const query = this.p2pManager.holepunch.swarm.dht.lookup(
            Buffer.from(channelId.slice(2), "hex")
        );
        for await (const data of query)
            for (const peer of data.peers)
                keys.push(Buffer.from(peer.publicKey).toString("hex"));
        return keys;
    }

    /**
     * Hold every incoming connection of the local DHT swarm until this swarm
     * dials once more. When both swarms of a pair hold, neither accepts the
     * other's dial before it dialed too, so the two dials cross.
     */
    public holdIncomingUntilOwnDial(): void {
        const swarm = this.p2pManager.holepunch.swarm;
        const dialsBefore = swarm.stats.connects.client.attempted;
        this.incomingHold = new Promise<void>((release) => {
            const onUpdate = () => {
                if (swarm.stats.connects.client.attempted === dialsBefore)
                    return;
                swarm.off("update", onUpdate);
                this.incomingHold = undefined;
                release();
            };
            swarm.on("update", onUpdate);
        });
    }

    /** Resolve with every firewall verdict once there are `count` of them. */
    public async waitForFirewallVerdicts(count: number): Promise<boolean[]> {
        while (this.firewallVerdicts.length < count)
            await new Promise<void>((wake) =>
                this.firewallVerdictWaiters.push(wake)
            );
        return [...this.firewallVerdicts];
    }

    public holepunchSwarmState(peerAddress: string): HolepunchSwarmProbe {
        const holepunch = this.p2pManager.holepunch;
        const peer = getChecksumAddress(peerAddress);
        return {
            swarmConnections: holepunch.connectionCount,
            openSwarmConnections: holepunch.swarm.connections.size,
            authenticatedToPeer: this.p2pManager
                .getOpenConnections()
                .filter(
                    (connection) =>
                        connection.peerAddress === peer &&
                        connection.transportType === TransportType.HOLEPUNCH
                ).length,
            dialAttempts: holepunch.swarm.stats.connects.client.attempted,
            firewallVerdicts: [...this.firewallVerdicts],
            publicKey: Buffer.from(holepunch.swarm.keyPair.publicKey).toString(
                "hex"
            )
        };
    }

    /** One request/response to `peerAddress` over its current transport. */
    public async requestSumFrom(peerAddress: string): Promise<number> {
        const response = await this.p2pManager.remoteRpc.pingService
            .sum(1, 2, "holepunch")
            .request(getChecksumAddress(peerAddress));
        return response.sum;
    }

    /**
     * Destroy this runtime's own chain provider: every later chain read of
     * this runtime fails as a read on a closed provider.
     */
    public async closeChainProvider(): Promise<void> {
        await this.p2pManager.stateManager.stateChannelManagerContract.runner!.provider!.destroy();
    }

    /**
     * The next read whether a peer can participate in disputes runs on a
     * closed chain provider, at once or only once the initial sync's deadline
     * passed. Its failure carries PARTICIPANT_READ_FAILURE, which tells it
     * from a background read that the same close ends.
     */
    public failNextParticipantRead(
        moment: "at once" | "after the initial sync's deadline"
    ): void {
        const contract =
            this.p2pManager.stateManager.stateChannelManagerContract;
        const read = contract.canParticipateInDisputes;
        const initialSync = this.p2pManager["initialSync"];
        contract.canParticipateInDisputes = (async (
            ...args: Parameters<typeof read>
        ) => {
            contract.canParticipateInDisputes = read;
            if (moment !== "at once")
                await waitForPlain(() => initialSync["isExpired"], 60_000, 50);
            await this.closeChainProvider();
            try {
                return await read(...args);
            } catch (error) {
                throw new Error(
                    `${PARTICIPANT_READ_FAILURE}${(error as Error).message}`
                );
            }
        }) as typeof read;
    }

    /** Waits until the work this runtime started in the background has ended. */
    public async settleDetachedWork(): Promise<void> {
        await DetachedPromises.awaitAllAndClear();
    }

    /**
     * On the next completed handshake, abort the runtime and close its chain
     * provider. This listener runs after the P2PManager listener, so the
     * participant read is already in flight and fails during the teardown.
     */
    public abortOnNextHandshake(): void {
        const stateManager = this.p2pManager.stateManager;
        const unsubscribe = stateManager.events.on(
            "p2pEventHooks",
            "handshakeCompleted",
            () => {
                unsubscribe();
                stateManager.abort();
                void this.closeChainProvider();
            }
        );
    }

    public async probeMissingHandshake(
        address: string
    ): Promise<LateHandshakeProbe> {
        const stateManager = this.p2pManager.stateManager;
        let hookCount = 0;
        const connectionCount = this.p2pManager.openConnections.length;
        const unsubscribeConnection = stateManager.events.on(
            "p2pEventHooks",
            "onConnection",
            () => {
                hookCount += 1;
            }
        );

        try {
            stateManager.p2pEventHooks.handshakeCompleted?.(
                getChecksumAddress(address)
            );
            await Promise.resolve();
            return {
                connected:
                    this.p2pManager.openConnections.length > connectionCount,
                hookCount
            };
        } finally {
            unsubscribeConnection();
        }
    }

    public async probeClosedHandshake(
        address: string
    ): Promise<LateHandshakeProbe> {
        const stateManager = this.p2pManager.stateManager;
        const transport = this.transport(getChecksumAddress(address));

        const profile = this.registerProfile(
            transport,
            getChecksumAddress(address)
        );
        let hookCount = 0;
        const unsubscribeConnection = stateManager.events.on(
            "p2pEventHooks",
            "onConnection",
            () => {
                hookCount += 1;
            }
        );

        try {
            transport.close();
            stateManager.p2pEventHooks.handshakeCompleted?.(
                getChecksumAddress(address)
            );
            await Promise.resolve();
            return {
                connected: this.p2pManager.openConnections.includes(transport),
                hookCount
            };
        } finally {
            unsubscribeConnection();
        }
    }

    public async probeDisposedHandshake(
        address: string
    ): Promise<LateHandshakeProbe> {
        const stateManager = this.p2pManager.stateManager;
        const transport = this.transport(getChecksumAddress(address));

        const profile = this.registerProfile(
            transport,
            getChecksumAddress(address)
        );
        let hookCount = 0;
        const unsubscribeConnection = stateManager.events.on(
            "p2pEventHooks",
            "onConnection",
            () => {
                hookCount += 1;
            }
        );

        try {
            await this.p2pManager.dispose();
            stateManager.p2pEventHooks.handshakeCompleted?.(
                getChecksumAddress(address)
            );
            await Promise.resolve();
            return {
                connected: this.p2pManager.openConnections.includes(transport),
                hookCount
            };
        } finally {
            unsubscribeConnection();
        }
    }

    /**
     * Cuts the network, then a Holepunch connection and an open WebRTC
     * channel arrive through the real transport constructors, and each
     * receives a dispatch frame.
     */
    public async probeTransportsAfterCut(): Promise<TransportsAfterCutProbe> {
        await this.p2pManager.dispose();
        const callsBefore = this.dispatchCalls;
        const holepunch = this.holepunchTransport(`0x${"5c".repeat(32)}`);
        const channel = new RecordingWebRTCDataChannel();
        channel.readyState = "open";
        const webRTC = new WebRTCTransport(channel, this.p2pManager.rpcRouter);
        const frame = JSON.stringify({
            service: "p2pManagerProbe",
            method: "recordDispatch",
            params: []
        });
        holepunch.socket.emit("data", Buffer.from(frame));
        channel.onmessage?.({ data: frame });
        await settleCallbacks();
        return {
            closed: [holepunch.transport.isClosed, webRTC.isClosed],
            socketsClosed: [holepunch.socket.destroyed, channel.closed],
            framesSent: holepunch.socket.writes.length + channel.sent.length,
            dispatches: this.dispatchCalls - callsBefore,
            openConnections: this.p2pManager.openConnections.length
        };
    }

    /**
     * Starts the first Holepunch join, then cuts the network while the join
     * loads the swarm module.
     */
    public async probeHolepunchCutDuringSwarmLoad() {
        const holepunch = this.p2pManager.holepunch;
        const swarmBeforeJoin = holepunch.swarm !== undefined;
        const join = holepunch.join(Buffer.from("topic-a"));
        await this.p2pManager.dispose();
        await join;
        return {
            swarmBeforeJoin,
            swarmAfterJoin: holepunch.swarm !== undefined
        };
    }

    /** Joins a Holepunch topic after the network cut. */
    public async probeHolepunchJoinAfterCut() {
        const holepunch = this.p2pManager.holepunch;
        const swarmBeforeCut = holepunch.swarm !== undefined;
        await this.p2pManager.dispose();
        await holepunch.join(Buffer.from("topic-a"));
        return {
            swarmBeforeCut,
            swarmAfterJoin: holepunch.swarm !== undefined,
            joinedTopics: holepunch.topics.map((topic) => topic.toString("hex"))
        };
    }

    public async probeReplacementHandshake(
        address: string
    ): Promise<ReplacementHandshakeProbe> {
        const stateManager = this.p2pManager.stateManager;
        stateManager.setStatus(Status.SYNCED);
        const normalizedAddress = getChecksumAddress(address);
        const first = this.transport(normalizedAddress);
        const profile = this.registerProfile(first, normalizedAddress);
        let hookCount = 0;
        const unsubscribeConnection = stateManager.events.on(
            "p2pEventHooks",
            "onConnection",
            () => {
                hookCount += 1;
            }
        );

        try {
            let connection = stateManager.events.next(
                "p2pEventHooks",
                "onConnection"
            );
            stateManager.p2pEventHooks.handshakeCompleted?.(normalizedAddress);
            await connection;
            const replacement = this.transport(normalizedAddress);
            this.p2pManager.profileManager.updateTransport(
                normalizedAddress,
                replacement
            );
            connection = stateManager.events.next(
                "p2pEventHooks",
                "onConnection"
            );
            stateManager.p2pEventHooks.handshakeCompleted?.(normalizedAddress);
            await connection;
            this.p2pManager.profileManager.removeTransport(first, true);

            return {
                connectedCount: this.p2pManager.openConnections.filter(
                    (transport) => transport.peerAddress === normalizedAddress
                ).length,
                replacementConnected:
                    this.p2pManager.openConnections.includes(replacement),
                hookCount
            };
        } finally {
            unsubscribeConnection();
        }
    }

    public probeProfileDisconnectLifecycle(
        address: string
    ): ProfileDisconnectLifecycleProbe {
        const unauthenticated = this.transport();
        const unauthenticatedProfile =
            this.p2pManager.profileManager.getProfileByTransport(
                unauthenticated
            )!;
        let unauthenticatedFinalCount = 0;
        unauthenticatedProfile.onDisconnected(() => {
            unauthenticatedFinalCount += 1;
        });
        this.p2pManager.profileManager.removeTransport(unauthenticated);

        const normalizedAddress = getChecksumAddress(address);
        const rebinding = this.transport();
        const temporaryProfile =
            this.p2pManager.profileManager.getProfileByTransport(rebinding)!;
        let authenticatedRebindCount = 0;
        temporaryProfile.onDisconnected(() => {
            authenticatedRebindCount += 1;
        });
        this.p2pManager.profileManager.authenticateTransport(
            rebinding,
            normalizedAddress
        );
        this.p2pManager.profileManager.removeTransport(rebinding);

        const fallback = this.transport(normalizedAddress);
        const profile = this.registerProfile(fallback, normalizedAddress);
        const replacement = this.transport(normalizedAddress);
        this.p2pManager.profileManager.updateTransport(
            normalizedAddress,
            replacement
        );
        let upgradeFinalCount = 0;
        const unsubscribe = profile.onDisconnected(() => {
            upgradeFinalCount += 1;
        });
        let unsubscribeCount = 0;
        const removeUnsubscribed = profile.onDisconnected(() => {
            unsubscribeCount += 1;
        });
        removeUnsubscribed();

        this.p2pManager.profileManager.removeTransport(replacement);
        const upgradeCountBeforeFinal = upgradeFinalCount;
        const fallbackWasPromoted = profile.getTransport() === fallback;
        this.p2pManager.profileManager.removeTransport(fallback);
        this.p2pManager.profileManager.removeTransport(fallback);
        const repeatedCloseCount = upgradeFinalCount;
        unsubscribe();

        return {
            unauthenticatedFinalCount,
            authenticatedRebindCount,
            upgradeCountBeforeFinal,
            fallbackWasPromoted,
            upgradeFinalCount,
            repeatedCloseCount,
            unsubscribeCount
        };
    }

    public async probeLobbyProtocol(): Promise<LobbyProtocolProbe> {
        const service = this.p2pManager.localRpc.lobbyMatchingService;
        const topic = `0x${"ab".repeat(32)}`;
        const firstAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const secondAddress = getChecksumAddress(
            "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
        );
        const first = this.transport(firstAddress);
        const second = this.transport(secondAddress);
        this.registerProfile(first, firstAddress);
        this.registerProfile(second, secondAddress);
        let ordinaryHookCount = 0;
        const unsubscribeConnection = this.p2pManager.stateManager.events.on(
            "p2pEventHooks",
            "onConnection",
            () => {
                ordinaryHookCount += 1;
            }
        );
        const matchPromise = service.match(topic, 200);
        await Promise.resolve();
        service.onAuthenticatedTransport(first);
        service.onAuthenticatedTransport(second);
        const lobbyTransportsExcludedBeforeCommit =
            !this.p2pManager.openConnections.includes(first) &&
            !this.p2pManager.openConnections.includes(second);
        const ordinaryHookCountBeforeCommit = ordinaryHookCount;
        service.receiveAvailability(first, {
            topic,
            role: "none",
            roleEpoch: 0,
            available: false
        });
        const role = service.getAvailability().role;
        service.receiveAvailability(second, {
            topic,
            role: "advertiser",
            roleEpoch: 2,
            available: true
        });
        service.receiveAvailability(second, {
            topic,
            role: "advertiser",
            roleEpoch: 2,
            available: false
        });
        const candidateCountAfterSameEpochUnavailable =
            service.getAvailability().candidateCount;
        service.receiveAvailability(second, {
            topic,
            role: "advertiser",
            roleEpoch: 2,
            available: true
        });
        const candidateCountAfterSameEpochReadvertisement =
            service.getAvailability().candidateCount;
        service.receiveAvailability(second, {
            topic,
            role: "advertiser",
            roleEpoch: 1,
            available: false
        });
        const candidateCountAfterStaleAvailability =
            service.getAvailability().candidateCount;
        const attemptNonce = `0x${"01".repeat(32)}`;
        const selectorChallenge = `0x${"02".repeat(32)}`;
        const firstPick = service.receivePick(
            first,
            attemptNonce,
            1,
            selectorChallenge
        );
        const concurrentPick = service.receivePick(
            second,
            `0x${"03".repeat(32)}`,
            1,
            `0x${"04".repeat(32)}`
        );
        if (firstPick.status !== "accepted") {
            throw new Error("Expected the first lobby pick to be accepted");
        }
        const malformedCommit = service.receiveCommit(
            first,
            attemptNonce,
            1,
            selectorChallenge,
            `0x${"05".repeat(32)}`
        );
        const validCommit = service.receiveCommit(
            first,
            attemptNonce,
            1,
            selectorChallenge,
            firstPick.advertiserChallenge
        );
        const match = await matchPromise;
        if (!match) throw new Error("Expected a committed lobby match");
        const matchHasChannelId = Object.prototype.hasOwnProperty.call(
            match,
            "channelId"
        );
        const selectedTransportPromotedAtCommit =
            this.p2pManager.openConnections.includes(first) &&
            service.isHandedOffTransport(first);
        await new Promise((resolve) => setTimeout(resolve, 225));
        const selectedTransportHeldAfterExpiredTimeout =
            !first.isClosed && service.isHandedOffTransport(first);
        const nonSelectedTransportClosed = second.isClosed;
        const ordinaryHookCountAfterCommit = ordinaryHookCount;
        const selectedFramesBeforeBroadcast = first.frames.length;
        const discardedFramesBeforeBroadcast = second.frames.length;
        this.p2pManager.rpcRouter.broadcastRpc({
            service: "pingService",
            method: "recordPing",
            params: ["post-lobby"]
        });
        const selectedPeerReceivedOrdinaryBroadcast =
            first.frames.length > selectedFramesBeforeBroadcast;
        const discardedPeerMissedOrdinaryBroadcast =
            second.frames.length === discardedFramesBeforeBroadcast;
        await service.completeLobby(topic);
        const selectedTransportConnectedAfterCompletion =
            this.p2pManager.openConnections.includes(first);
        const ordinaryHookCountAfterCompletion = ordinaryHookCount;
        unsubscribeConnection();
        return {
            role,
            firstStatus: firstPick.status,
            concurrentStatus: concurrentPick.status,
            malformedCommitStatus: malformedCommit.status,
            validCommitStatus: validCommit.status,
            candidateCountAfterSameEpochUnavailable,
            candidateCountAfterSameEpochReadvertisement,
            candidateCountAfterStaleAvailability,
            matchPeer: String(match.peerAddress),
            matchHasChannelId,
            localChannelId: String(this.p2pManager.stateManager.channelId),
            lobbyTransportsExcludedBeforeCommit,
            ordinaryHookCountBeforeCommit,
            selectedTransportPromotedAtCommit,
            selectedTransportHeldAfterExpiredTimeout,
            selectedTransportConnectedAfterCompletion,
            nonSelectedTransportClosed,
            ordinaryHookCountAfterCommit,
            ordinaryHookCountAfterCompletion,
            selectedPeerReceivedOrdinaryBroadcast,
            discardedPeerMissedOrdinaryBroadcast
        };
    }

    /**
     * Commit one lobby match, optionally authenticate a replacement transport
     * of the selected peer twice, then end the handoff as `exit` says.
     */
    public async probeLobbyHandoffExit(
        exit: LobbyHandoffExit,
        withReplacement: boolean
    ): Promise<LobbyHandoffExitProbe> {
        const service = this.p2pManager.localRpc.lobbyMatchingService;
        const topic = `0x${"ac".repeat(32)}`;
        const peerAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const selected = this.transport(peerAddress);
        this.registerProfile(selected, peerAddress);
        let ordinaryHookCount = 0;
        const reportedConnections: string[][] = [];
        const unsubscribeConnection = this.p2pManager.stateManager.events.on(
            "p2pEventHooks",
            "onConnection",
            () => {
                ordinaryHookCount += 1;
            }
        );
        const unsubscribeConnectionsChanged =
            this.p2pManager.stateManager.events.on(
                "p2pEventHooks",
                "onConnectionsChanged",
                (connections) => {
                    reportedConnections.push(
                        connections.map((connection) =>
                            String(connection.peerAddress)
                        )
                    );
                }
            );
        try {
            const matchPromise = service.match(topic);
            await Promise.resolve();
            service.onAuthenticatedTransport(selected);
            service.receiveAvailability(selected, {
                topic,
                role: "none",
                roleEpoch: 0,
                available: false
            });
            const attemptNonce = `0x${"ad".repeat(32)}`;
            const selectorChallenge = `0x${"ae".repeat(32)}`;
            const pick = service.receivePick(
                selected,
                attemptNonce,
                1,
                selectorChallenge
            );
            if (pick.status !== "accepted") {
                throw new Error("Expected the lobby pick to be accepted");
            }
            service.receiveCommit(
                selected,
                attemptNonce,
                1,
                selectorChallenge,
                pick.advertiserChallenge
            );
            if (!(await matchPromise)) {
                throw new Error("Expected a committed lobby match");
            }
            const selectedPromotedAtCommit =
                this.p2pManager.openConnections.includes(selected);
            const handedOff = [selected];
            let replacementPromoted: boolean | undefined;
            if (withReplacement) {
                const replacement = this.transport(peerAddress);
                this.p2pManager.profileManager.updateTransport(
                    peerAddress,
                    replacement
                );
                service.onAuthenticatedTransport(replacement);
                service.onAuthenticatedTransport(replacement);
                replacementPromoted =
                    this.p2pManager.openConnections.includes(replacement);
                handedOff.push(replacement);
            }
            const ordinaryHookCountBeforeExit = ordinaryHookCount;
            const reportsBeforeExit = reportedConnections.length;
            const reportedConnectionsAfterCommit =
                reportedConnections.at(-1) ?? [];
            if (exit === "release") {
                await service.releaseNegotiationHandoff(topic);
            } else {
                service.disconnectLobbyTransports();
            }
            return {
                selectedPromotedAtCommit,
                replacementPromoted,
                ordinaryHookCountBeforeExit,
                handedOffTransportsRemovedAfterExit: handedOff.every(
                    (transport) =>
                        transport.isClosed &&
                        !this.p2pManager.openConnections.includes(transport)
                ),
                reportedConnectionsAfterCommit,
                reportsDuringExit:
                    reportedConnections.length - reportsBeforeExit,
                lastReportedConnections: reportedConnections.at(-1) ?? []
            };
        } finally {
            unsubscribeConnection();
            unsubscribeConnectionsChanged();
        }
    }

    public async probeLobbyRecovery(): Promise<LobbyRecoveryProbe> {
        const service = this.p2pManager.localRpc.lobbyMatchingService;
        const topic = `0x${"31".repeat(32)}`;
        const peerAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const transport = this.transport(peerAddress);
        const profile = this.registerProfile(transport, peerAddress);
        void service.match(topic);
        await Promise.resolve();
        service.receiveAvailability(transport, {
            topic,
            role: "none",
            roleEpoch: 0,
            available: false
        });
        const pick = service.receivePick(
            transport,
            `0x${"32".repeat(32)}`,
            1,
            `0x${"33".repeat(32)}`
        );
        this.p2pManager.profileManager.removeTransport(transport);
        await Promise.resolve();
        const afterLoss = service.getAvailability();
        const blacklistedAtLoss = profile.isBlackListed;
        // An accepted pick keeps its bound running through the loss; the
        // absent selector is blacklisted when the bound fires. The test reads
        // that later state through probeLobbyRecoveryBound.
        this.lobbyRecoveryProfile = profile;

        const abusiveAddress = getChecksumAddress(
            "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
        );
        const abusive = this.transport(abusiveAddress);
        const abusiveProfile = this.registerProfile(abusive, abusiveAddress);
        const wrongTopicRpc: Rpc = {
            service: "lobbyMatchingService",
            method: "advertise",
            params: [`0x${"34".repeat(32)}`, "advertiser", 1, true]
        };
        const framesBefore = abusive.frames.length;
        for (let rejected = 0; rejected < 8; rejected += 1) {
            await service.runRPC(wrongTopicRpc, abusive);
        }
        const openAtRejectionLimit = !abusive.isClosed;
        const notificationReplies = abusive.frames.length - framesBefore;
        await service.runRPC(wrongTopicRpc, abusive);

        return {
            reservationAccepted: pick.status === "accepted",
            reservedAfterFinalLoss: afterLoss.reserved,
            matchingAfterFinalLoss: afterLoss.matching,
            disconnectedPeerBlacklisted: blacklistedAtLoss,
            disconnectedPeerStrikes: this.strikesOf(profile),
            openAtRejectionLimit,
            notificationReplies,
            abusiveTransportClosed: abusive.isClosed,
            abusivePeerBlacklisted: abusiveProfile.isBlackListed
        };
    }

    /** Current readings for the reservation staged by probeLobbyRecovery. */
    public probeLobbyRecoveryBound(): LobbyRecoveryBoundProbe {
        const availability =
            this.p2pManager.localRpc.lobbyMatchingService.getAvailability();
        return {
            reserved: availability.reserved,
            matching: availability.matching,
            disconnectedPeerBlacklisted:
                this.lobbyRecoveryProfile?.isBlackListed ?? false,
            disconnectedPeerStrikes: this.strikesOf(this.lobbyRecoveryProfile)
        };
    }

    public async probeLobbyCommitCancellation(): Promise<LobbyCommitCancellationProbe> {
        const service = new LobbyMatchingService(this.p2pManager, {
            roleDurationMinMs: 10_000,
            roleDurationMaxMs: 10_000
        });
        const topic = `0x${"35".repeat(32)}`;
        const peerAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const transport = this.transport(peerAddress);
        const profile = this.registerProfile(transport, peerAddress);
        const match = service.match(topic);
        await Promise.resolve();
        service.receiveAvailability(transport, {
            topic,
            role: "advertiser",
            roleEpoch: 1,
            available: true
        });

        for (
            let retry = 0;
            retry < 50 && transport.frames.length === 0;
            retry += 1
        ) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        const pickRequestId = this.requestId(transport);
        this.p2pManager.rpcRouter.onRpc(
            JSON.stringify({
                rpcResponse: true,
                requestId: pickRequestId,
                ok: true,
                result: {
                    status: "accepted",
                    advertiserChallenge: `0x${"36".repeat(32)}`
                }
            }),
            transport
        );

        for (
            let retry = 0;
            retry < 50 && transport.frames.length < 2;
            retry += 1
        ) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        const commitRequestId = this.requestId(transport);
        const cancellation = service.cancelMatching(topic);
        this.p2pManager.profileManager.removeTransport(transport);
        this.p2pManager.rpcRouter.onRpc(
            JSON.stringify({
                rpcResponse: true,
                requestId: commitRequestId,
                ok: false,
                error: "selected peer disconnected"
            }),
            transport
        );

        const [cancellationResult, matchResult] = await Promise.all([
            cancellation,
            match
        ]);
        const availability = service.getAvailability();
        const result = {
            cancellationResult,
            matchResultMissing: matchResult === undefined,
            topicCleared: availability.topic === undefined,
            matchingCleared: !availability.matching,
            selectionCleared: !availability.inFlight,
            candidateCount: availability.candidateCount,
            transportClosed: transport.isClosed,
            peerBlacklisted: profile.isBlackListed
        };
        await this.endLobbySession(service);
        return result;
    }

    public async probeLobbyBootstrapAndValidation(): Promise<LobbyBootstrapValidationProbe> {
        const localAddress = getChecksumAddress(
            String(this.p2pManager.stateManager.signerAddress)
        );
        const peerAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const service = this.p2pManager.localRpc.lobbyMatchingService;
        const firstTopic = `0x${"41".repeat(32)}`;
        const first = this.transport(peerAddress);
        this.registerProfile(first, peerAddress);
        void service.match(firstTopic);
        await Promise.resolve();
        service.receiveAvailability(first, {
            topic: firstTopic,
            role: "none",
            roleEpoch: 0,
            available: false
        });
        const bothNoneRole = service.getAvailability().role;
        const bothNoneExpectedRole =
            compareAddresses(localAddress, peerAddress) < 0
                ? "advertiser"
                : "selector";
        await service.cancelMatching(firstTopic);

        const secondTopic = `0x${"42".repeat(32)}`;
        const second = this.transport(peerAddress);
        this.registerProfile(second, peerAddress);
        void service.match(secondTopic);
        await Promise.resolve();
        service.receiveAvailability(second, {
            topic: secondTopic,
            role: "advertiser",
            roleEpoch: 1,
            available: false
        });
        const oneNoneRole = service.getAvailability().role;
        service.receiveAvailability(second, {
            topic: secondTopic,
            role: "invalid" as "advertiser",
            roleEpoch: Number.NaN,
            available: true
        });
        const malformedCandidateCount =
            service.getAvailability().candidateCount;
        service.receiveAvailability(second, {
            topic: `0x${"43".repeat(32)}`,
            role: "advertiser",
            roleEpoch: 2,
            available: true
        });
        const wrongTopicCandidateCount =
            service.getAvailability().candidateCount;
        const unauthenticated = this.transport();
        service.receiveAvailability(unauthenticated, {
            topic: secondTopic,
            role: "advertiser",
            roleEpoch: 2,
            available: true
        });
        const unauthenticatedCandidateCount =
            service.getAvailability().candidateCount;
        await service.cancelMatching(secondTopic);

        const filteredTopic = `0x${"44".repeat(32)}`;
        const filtered = new LobbyMatchingService(this.p2pManager, {
            shouldMatchPeer: () => false
        });
        const filteredTransport = this.transport(peerAddress);
        this.registerProfile(filteredTransport, peerAddress);
        void filtered.match(filteredTopic);
        await Promise.resolve();
        filtered.receiveAvailability(filteredTransport, {
            topic: filteredTopic,
            role: "advertiser",
            roleEpoch: 1,
            available: true
        });
        const filteredCandidateCount =
            filtered.getAvailability().candidateCount;
        const filteredPickStatus = filtered.receivePick(
            filteredTransport,
            `0x${"45".repeat(32)}`,
            0,
            `0x${"46".repeat(32)}`
        ).status;
        await filtered.cancelMatching(filteredTopic);

        return {
            bothNoneRole,
            bothNoneExpectedRole,
            oneNoneRole,
            malformedCandidateCount,
            wrongTopicCandidateCount,
            unauthenticatedCandidateCount,
            filteredCandidateCount,
            filteredPickStatus
        };
    }

    public async probeLobbyRoleTimers(): Promise<LobbyRoleTimerProbe> {
        const timeoutManager = this.p2pManager.stateManager.timeoutManager;
        const originalScheduleTask =
            timeoutManager.scheduleTask.bind(timeoutManager);
        const scheduled: {
            delayMs: number;
            taskName?: string;
            task: () => void | Promise<void>;
        }[] = [];
        timeoutManager.scheduleTask = ((task, delayMs, taskName) => {
            scheduled.push({ delayMs, taskName, task });
            return originalScheduleTask(task, delayMs, taskName);
        }) as typeof timeoutManager.scheduleTask;
        try {
            const peerAddress = getChecksumAddress(
                "0xffffffffffffffffffffffffffffffffffffffff"
            );
            const defaultTopic = `0x${"51".repeat(32)}`;
            const defaultService = new LobbyMatchingService(this.p2pManager);
            const defaultPeer = this.transport(peerAddress);
            this.registerProfile(defaultPeer, peerAddress);
            void defaultService.match(defaultTopic);
            await Promise.resolve();
            defaultService.onAuthenticatedTransport(defaultPeer);
            defaultService.receiveAvailability(defaultPeer, {
                topic: defaultTopic,
                role: "none",
                roleEpoch: 0,
                available: false
            });
            const defaultRoleDelayMs = scheduled.find(
                (entry) => entry.taskName === "lobby role duration"
            )!.delayMs;
            await defaultService.cancelMatching(defaultTopic);

            scheduled.length = 0;
            const configuredTopic = `0x${"52".repeat(32)}`;
            const configuredService = new LobbyMatchingService(
                this.p2pManager,
                {
                    roleDurationMinMs: 37,
                    roleDurationMaxMs: 37
                }
            );
            const selector = this.transport(peerAddress);
            this.registerProfile(selector, peerAddress);
            void configuredService.match(configuredTopic);
            await Promise.resolve();
            configuredService.onAuthenticatedTransport(selector);
            configuredService.receiveAvailability(selector, {
                topic: configuredTopic,
                role: "none",
                roleEpoch: 0,
                available: false
            });
            const configuredRoleEntry = scheduled.find(
                (entry) => entry.taskName === "lobby role duration"
            )!;
            const configuredRoleDelayMs = configuredRoleEntry.delayMs;
            const pick = configuredService.receivePick(
                selector,
                `0x${"53".repeat(32)}`,
                1,
                `0x${"54".repeat(32)}`
            );
            await configuredRoleEntry.task();
            const roleWhileReservedAfterTimer =
                configuredService.getAvailability().role;
            if (pick.status !== "accepted") {
                throw new Error("Expected held advertiser reservation");
            }
            const commitAfterTimerStatus = configuredService.receiveCommit(
                selector,
                `0x${"53".repeat(32)}`,
                1,
                `0x${"54".repeat(32)}`,
                pick.advertiserChallenge
            ).status;
            await configuredService.completeLobby(configuredTopic);

            scheduled.length = 0;
            const expiryTopic = `0x${"55".repeat(32)}`;
            const expiryService = new LobbyMatchingService(this.p2pManager, {
                roleDurationMinMs: 5000,
                roleDurationMaxMs: 5000
            });
            const silentAddress = getChecksumAddress(
                "0xfffffffffffffffffffffffffffffffffffffffd"
            );
            const silent = this.transport(silentAddress);
            const silentProfile = this.registerProfile(silent, silentAddress);
            const expiryObserverAddress = getChecksumAddress(
                "0xcccccccccccccccccccccccccccccccccccccccc"
            );
            const expiryObserver = this.transport(expiryObserverAddress);
            this.registerProfile(expiryObserver, expiryObserverAddress);
            void expiryService.match(expiryTopic);
            await Promise.resolve();
            expiryService.onAuthenticatedTransport(silent);
            expiryService.onAuthenticatedTransport(expiryObserver);
            expiryService.receiveAvailability(silent, {
                topic: expiryTopic,
                role: "none",
                roleEpoch: 0,
                available: false
            });
            const expiryPick = expiryService.receivePick(
                silent,
                `0x${"56".repeat(32)}`,
                1,
                `0x${"57".repeat(32)}`
            );
            if (expiryPick.status !== "accepted") {
                throw new Error("Expected expiring advertiser reservation");
            }
            const roleTimerScheduleCount = scheduled.filter(
                (entry) => entry.taskName === "lobby role duration"
            ).length;
            const availabilityFramesBeforeExpiry = expiryObserver.frames.length;
            const expiry = scheduled.find(
                (entry) =>
                    entry.taskName === "lobby advertiser reservation expiry"
            )!;
            await expiry.task();
            const availabilityFramesAfterExpiry = expiryObserver.frames.length;
            const reservationExpiryBlacklisted = silentProfile.isBlackListed;
            const reservationExpiryStrikes = this.strikesOf(silentProfile);
            await expiryService.cancelMatching(expiryTopic);
            return {
                defaultRoleDelayMs,
                configuredRoleDelayMs,
                roleWhileReservedAfterTimer,
                commitAfterTimerStatus,
                reservationExpiryBlacklisted,
                reservationExpiryStrikes,
                roleTimerScheduleCount,
                availabilityFramesBeforeExpiry,
                availabilityFramesAfterExpiry
            };
        } finally {
            timeoutManager.scheduleTask = originalScheduleTask;
        }
    }

    public async probeLobbySessionCleanup(): Promise<LobbySessionCleanupProbe> {
        const timeoutManager = this.p2pManager.stateManager.timeoutManager;
        const originalScheduleTask =
            timeoutManager.scheduleTask.bind(timeoutManager);
        const scheduledTaskNames: string[] = [];
        timeoutManager.scheduleTask = ((task, delayMs, taskName) => {
            if (taskName) scheduledTaskNames.push(taskName);
            return originalScheduleTask(task, delayMs, taskName);
        }) as typeof timeoutManager.scheduleTask;
        const service = new LobbyMatchingService(this.p2pManager);
        const firstTopic = `0x${"61".repeat(32)}`;
        const secondTopic = `0x${"62".repeat(32)}`;
        const first = service.match(firstTopic);
        await Promise.resolve();
        const firstTransport = this.transport(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        this.registerProfile(
            firstTransport,
            getChecksumAddress(firstTransport.peerAddress!)
        );
        service.onAuthenticatedTransport(firstTransport);
        const defaultTimeoutScheduled = scheduledTaskNames.includes(
            "lobby match timeout"
        );
        const second = service.match(secondTopic);
        const replacementResolvedUndefined = (await first) === undefined;
        const replacementClosedOldTransport = firstTransport.isClosed;
        const secondTransport = this.transport(
            "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
        );
        this.registerProfile(
            secondTransport,
            getChecksumAddress(secondTransport.peerAddress!)
        );
        service.onAuthenticatedTransport(secondTransport);
        const replacementTopicActive =
            service.getAvailability().topic === secondTopic &&
            service.getAvailability().matching;
        await service.cancelMatching(`0x${"63".repeat(32)}`);
        await service.cancelMatching(secondTopic);
        const replacementResolvedOnLeave = (await second) === undefined;
        const leaveClosedSessionTransport = secondTransport.isClosed;
        await service.cancelMatching(secondTopic);

        scheduledTaskNames.length = 0;
        const nullTimeoutService = new LobbyMatchingService(this.p2pManager);
        const nullTimeoutTopic = `0x${"66".repeat(32)}`;
        const nullTimeoutPromise = nullTimeoutService.match(
            nullTimeoutTopic,
            null
        );
        await Promise.resolve();
        const nullTimeoutScheduled = scheduledTaskNames.includes(
            "lobby match timeout"
        );
        await nullTimeoutService.cancelMatching(nullTimeoutTopic);
        await nullTimeoutPromise;

        const timeoutService = new LobbyMatchingService(this.p2pManager);
        const timeoutPromise = timeoutService.match(`0x${"64".repeat(32)}`, 20);
        await Promise.resolve();
        const timeoutTransport = this.transport(
            "0xdddddddddddddddddddddddddddddddddddddddd"
        );
        this.registerProfile(
            timeoutTransport,
            getChecksumAddress(timeoutTransport.peerAddress!)
        );
        timeoutService.onAuthenticatedTransport(timeoutTransport);
        const timeoutResult = await timeoutPromise;
        const timeoutResolvedUndefined = timeoutResult === undefined;
        const timeoutClearedTopic =
            timeoutService.getAvailability().topic === undefined;
        const timeoutStatus = this.p2pManager.stateManager.status;
        const timeoutClosedSessionTransport = timeoutTransport.isClosed;

        const cancellationService = new LobbyMatchingService(this.p2pManager);
        const ordinaryTopic = `0x${"67".repeat(32)}`;
        const ordinaryMatch = cancellationService.match(ordinaryTopic);
        await Promise.resolve();
        const ordinaryCancellationSucceeded =
            await cancellationService.cancelMatching(ordinaryTopic);
        await ordinaryMatch;
        const targetedTopic = `0x${"68".repeat(32)}`;
        const targetedMatch = cancellationService.match(targetedTopic);
        await Promise.resolve();
        const targetedCancellationSucceeded =
            await cancellationService.cancelMatching(targetedTopic);
        await targetedMatch;

        const handoffTopic = `0x${"69".repeat(32)}`;
        const selectedTarget = `0x${"6c".repeat(32)}`;
        await this.p2pManager.stateManager.setChannelId(selectedTarget);
        const handoffMatch = cancellationService.match(handoffTopic);
        await Promise.resolve();
        const handoffAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const handoffTransport = this.transport(handoffAddress);
        this.registerProfile(handoffTransport, handoffAddress);
        cancellationService.onAuthenticatedTransport(handoffTransport);
        cancellationService.receiveAvailability(handoffTransport, {
            topic: handoffTopic,
            role: "none",
            roleEpoch: 0,
            available: false
        });
        const handoffNonce = `0x${"6a".repeat(32)}`;
        const handoffChallenge = `0x${"6b".repeat(32)}`;
        const handoffPick = cancellationService.receivePick(
            handoffTransport,
            handoffNonce,
            1,
            handoffChallenge
        );
        if (handoffPick.status !== "accepted") {
            throw new Error("Expected cancellation handoff reservation");
        }
        cancellationService.receiveCommit(
            handoffTransport,
            handoffNonce,
            1,
            handoffChallenge,
            handoffPick.advertiserChallenge
        );
        await handoffMatch;
        const cancellationNoopAfterHandoff =
            !(await cancellationService.cancelMatching(handoffTopic));
        const handedOffTransportPreservedByCancellationNoop =
            cancellationService.isHandedOffTransport(handoffTransport) &&
            !handoffTransport.isClosed;
        await cancellationService.releaseNegotiationHandoff(handoffTopic);
        const negotiationHandoffReleased =
            cancellationService.getAvailability().matching === false &&
            cancellationService.getAvailability().topic === undefined;
        const selectedTargetRetainedAfterRelease =
            String(this.p2pManager.stateManager.channelId) === selectedTarget;
        await this.p2pManager.stateManager.clearChannelId();
        timeoutManager.scheduleTask = originalScheduleTask;

        return {
            defaultTimeoutScheduled,
            nullTimeoutScheduled,
            replacementResolvedUndefined,
            replacementTopicActive,
            replacementResolvedOnLeave,
            timeoutResolvedUndefined,
            timeoutClearedTopic,
            timeoutStatus,
            replacementClosedOldTransport,
            leaveClosedSessionTransport,
            timeoutClosedSessionTransport,
            ordinaryCancellationSucceeded,
            targetedCancellationSucceeded,
            cancellationNoopAfterHandoff,
            handedOffTransportPreservedByCancellationNoop,
            negotiationHandoffReleased,
            selectedTargetRetainedAfterRelease
        };
    }

    /**
     * Two services meet in one session, both end it, and meet again in a
     * second session with the role epochs they still carry. Both must
     * bootstrap a role again from the other's first availability.
     */
    public async probeLobbySessionRestart(): Promise<LobbySessionRestartProbe> {
        const options = {
            roleDurationMinMs: 10_000,
            roleDurationMaxMs: 10_000
        };
        const first = new LobbyMatchingService(this.p2pManager, options);
        const second = new LobbyMatchingService(this.p2pManager, options);
        const topic = `0x${"73".repeat(32)}`;
        const firstAddress = getChecksumAddress(
            "0xdddddddddddddddddddddddddddddddddddddddd"
        );
        const secondAddress = getChecksumAddress(
            "0xcccccccccccccccccccccccccccccccccccccccc"
        );
        const firstTransport = this.transport(firstAddress);
        const secondTransport = this.transport(secondAddress);
        this.registerProfile(firstTransport, firstAddress);
        this.registerProfile(secondTransport, secondAddress);
        const exchangeBootstrap = () => {
            first.receiveAvailability(secondTransport, {
                topic,
                role: "none",
                roleEpoch: second.getAvailability().roleEpoch,
                available: false
            });
            const firstAvailability = first.getAvailability();
            second.receiveAvailability(firstTransport, {
                topic,
                role: firstAvailability.role,
                roleEpoch: firstAvailability.roleEpoch,
                available: firstAvailability.role === "advertiser"
            });
            return [
                first.getAvailability().role,
                second.getAvailability().role
            ];
        };
        const runSession = async () => {
            const matches = [first.match(topic), second.match(topic)];
            await Promise.resolve();
            const roles = exchangeBootstrap();
            await first.cancelMatching(topic);
            await second.cancelMatching(topic);
            await Promise.all(matches);
            return roles;
        };
        const firstRoles = await runSession();
        const secondRoles = await runSession();
        return { firstRoles, secondRoles };
    }

    public async probeLobbyRetryEpoch(): Promise<LobbyRetryEpochProbe> {
        const source = new LobbyMatchingService(this.p2pManager, {
            roleDurationMinMs: 10_000,
            roleDurationMaxMs: 10_000
        });
        const observer = new LobbyMatchingService(this.p2pManager, {
            roleDurationMinMs: 10_000,
            roleDurationMaxMs: 10_000
        });
        const topic = `0x${"71".repeat(32)}`;
        const bootstrapAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const sourceAddress = getChecksumAddress(
            "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
        );
        const bootstrapTransport = this.transport(bootstrapAddress);
        const sourceTransport = this.transport(sourceAddress);
        this.registerProfile(bootstrapTransport, bootstrapAddress);
        this.registerProfile(sourceTransport, sourceAddress);

        const observerMatch = observer.match(topic);
        const firstMatch = source.match(topic);
        await Promise.resolve();
        observer.receiveAvailability(bootstrapTransport, {
            topic,
            role: "selector",
            roleEpoch: 0,
            available: false
        });
        source.receiveAvailability(bootstrapTransport, {
            topic,
            role: "selector",
            roleEpoch: 0,
            available: false
        });
        const firstAvailability = source.getAvailability();
        const firstRoleEpoch = firstAvailability.roleEpoch;
        observer.receiveAvailability(sourceTransport, {
            topic,
            role: firstAvailability.role,
            roleEpoch: firstRoleEpoch,
            available: true
        });
        const observerCandidateCountAfterFirstSession =
            observer.getAvailability().candidateCount;
        await source.cancelMatching(topic);
        await firstMatch;

        const secondMatch = source.match(topic);
        await Promise.resolve();
        source.receiveAvailability(bootstrapTransport, {
            topic,
            role: "selector",
            roleEpoch: 1,
            available: false
        });
        const secondAvailability = source.getAvailability();
        const secondRoleEpoch = secondAvailability.roleEpoch;
        observer.receiveAvailability(sourceTransport, {
            topic,
            role: secondAvailability.role,
            roleEpoch: secondRoleEpoch,
            available: true
        });
        const observerCandidateCountAfterRetry =
            observer.getAvailability().candidateCount;
        await source.cancelMatching(topic);
        await secondMatch;
        await observer.cancelMatching(topic);
        await observerMatch;

        return {
            firstRoleEpoch,
            secondRoleEpoch,
            observerCandidateCountAfterFirstSession,
            observerCandidateCountAfterRetry
        };
    }

    public async probeLobbyExhaustionTimer(): Promise<LobbyExhaustionTimerProbe> {
        const timeoutManager = this.p2pManager.stateManager.timeoutManager;
        const originalScheduleTask =
            timeoutManager.scheduleTask.bind(timeoutManager);
        let roleTimerSchedules = 0;
        timeoutManager.scheduleTask = ((task, delayMs, taskName) => {
            if (taskName === "lobby role duration") roleTimerSchedules += 1;
            return originalScheduleTask(task, delayMs, taskName);
        }) as typeof timeoutManager.scheduleTask;
        const service = new LobbyMatchingService(this.p2pManager, {
            roleDurationMinMs: 10_000,
            roleDurationMaxMs: 10_000
        });
        const topic = `0x${"72".repeat(32)}`;
        const peerAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const transport = this.transport(peerAddress);
        this.registerProfile(transport, peerAddress);
        try {
            const match = service.match(topic);
            await Promise.resolve();
            service.receiveAvailability(transport, {
                topic,
                role: "advertiser",
                roleEpoch: 0,
                available: false
            });
            await Promise.resolve();
            const scheduledAfterExhaustion = roleTimerSchedules;
            for (let roleEpoch = 1; roleEpoch <= 5; roleEpoch += 1) {
                service.receiveAvailability(transport, {
                    topic,
                    role: "advertiser",
                    roleEpoch,
                    available: false
                });
            }
            await Promise.resolve();
            const scheduledAfterRepeatedAvailability = roleTimerSchedules;
            await service.cancelMatching(topic);
            await match;
            return {
                scheduledAfterExhaustion,
                scheduledAfterRepeatedAvailability
            };
        } finally {
            timeoutManager.scheduleTask = originalScheduleTask;
            await this.endLobbySession(service);
        }
    }

    public async probeLobbyLatePick(): Promise<LobbyLatePickProbe> {
        const service = new LobbyMatchingService(this.p2pManager, {
            roleDurationMinMs: 10_000,
            roleDurationMaxMs: 10_000
        });
        const topic = `0x${"73".repeat(32)}`;
        const selectorAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const selector = this.transport(selectorAddress);
        this.registerProfile(selector, selectorAddress);
        const lateRequesterAddress = getChecksumAddress(
            "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
        );
        const lateRequester = this.transport(lateRequesterAddress);
        const lateRequesterProfile = this.registerProfile(
            lateRequester,
            lateRequesterAddress
        );

        const match = service.match(topic);
        await Promise.resolve();
        service.receiveAvailability(selector, {
            topic,
            role: "none",
            roleEpoch: 0,
            available: false
        });
        const attemptNonce = `0x${"74".repeat(32)}`;
        const selectorChallenge = `0x${"75".repeat(32)}`;
        const pick = service.receivePick(
            selector,
            attemptNonce,
            service.getAvailability().roleEpoch,
            selectorChallenge
        );
        if (pick.status !== "accepted") {
            throw new Error("Expected the committed selector to be accepted");
        }
        service.receiveCommit(
            selector,
            attemptNonce,
            service.getAvailability().roleEpoch,
            selectorChallenge,
            pick.advertiserChallenge
        );
        await match;

        service.runRPC(
            {
                service: "lobbyMatchingService",
                method: "pick",
                params: [
                    topic,
                    `0x${"76".repeat(32)}`,
                    service.getAvailability().roleEpoch,
                    `0x${"77".repeat(32)}`
                ],
                requestId: "late-pick"
            },
            lateRequester
        );
        await Promise.resolve();
        const response = lateRequester.frames
            .map((frame) => JSON.parse(frame) as Record<string, unknown>)
            .find((frame) => frame.requestId === "late-pick");
        const result = response?.result as { status?: string } | undefined;
        await service.cancelMatching(topic);
        return {
            responseStatus: result?.status ?? "missing",
            requesterBlacklisted: lateRequesterProfile.isBlackListed
        };
    }

    public async probeMatchedNegotiationAdmission(): Promise<MatchedNegotiationAdmissionProbe> {
        const service = this.p2pManager.localRpc.openChannelNegotiationService;
        const peerAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const transport = this.transport(peerAddress);
        const profile = this.registerProfile(transport, peerAddress);
        this.p2pManager.stateManager.setStatus(Status.DISCOVERING);
        const lobby = this.p2pManager.localRpc.lobbyMatchingService;
        const topic = `0x${"10".repeat(32)}`;
        const attemptNonce = `0x${"11".repeat(32)}`;
        const selectorChallenge = `0x${"12".repeat(32)}`;
        const matchPromise = lobby.match(topic);
        await Promise.resolve();
        lobby.receiveAvailability(transport, {
            topic,
            role: "none",
            roleEpoch: 0,
            available: false
        });
        const pick = lobby.receivePick(
            transport,
            attemptNonce,
            1,
            selectorChallenge
        );
        if (pick.status !== "accepted") {
            throw new Error("Expected lobby reservation before negotiation");
        }
        lobby.receiveCommit(
            transport,
            attemptNonce,
            1,
            selectorChallenge,
            pick.advertiserChallenge
        );
        const match = await matchPromise;
        if (!match) throw new Error("Expected committed lobby match");
        const rpc: Rpc = {
            service: "openChannelNegotiationService",
            method: "exchangeTerms",
            params: [
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge,
                this.encodeBalance(1)
            ],
            requestId: "early-negotiation"
        };

        service.runRPC(rpc, transport);
        const responseBeforeInitialization = transport.frames.length > 0;
        const { outcome } = await this.startNegotiation(service, match);
        // The replayed request answers only after its balance check and
        // channel selection, which read the chain; wait for the answer for
        // as long as the deferred admission itself would wait.
        let deadline: ReturnType<typeof setTimeout> | undefined;
        const responseAfterInitialization = await Promise.race([
            transport
                .waitForFrame(
                    (frame) =>
                        (JSON.parse(frame) as { requestId?: string })
                            .requestId === "early-negotiation"
                )
                .then(() => true),
            new Promise<boolean>((expire) => {
                deadline = setTimeout(
                    () => expire(false),
                    this.p2pManager.stateManager.timeConfig.agreementTime *
                        2 *
                        1000
                );
            })
        ]);
        clearTimeout(deadline);
        const selectedChannelId = String(
            this.p2pManager.stateManager.channelId
        );

        this.p2pManager.profileManager.removeTransport(transport);
        await outcome;
        return {
            responseBeforeInitialization,
            responseAfterInitialization,
            selectedChannelId,
            peerBlacklistedAfterLoss:
                this.p2pManager.profileManager.getProfileByEvmAddress(
                    peerAddress
                )?.isBlackListed ?? false,
            peerStrikesAfterLoss:
                this.p2pManager.profileManager.getStrikes(peerAddress),
            channelIdAfterLoss: String(this.p2pManager.stateManager.channelId),
            statusAfterLoss: this.p2pManager.stateManager.status
        };
    }

    public async probeInvalidNegotiationAmount(
        zeroBalance = false
    ): Promise<InvalidNegotiationAmountProbe> {
        const service = this.p2pManager.localRpc.openChannelNegotiationService;
        const peerAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const transport = this.transport(peerAddress);
        const profile = this.registerProfile(transport, peerAddress);
        const lobby = this.p2pManager.localRpc.lobbyMatchingService;
        const topic = `0x${"24".repeat(32)}`;
        this.p2pManager.stateManager.setStatus(Status.DISCOVERING);
        const attemptNonce = `0x${"21".repeat(32)}`;
        const selectorChallenge = `0x${"22".repeat(32)}`;
        const matchPromise = lobby.match(topic);
        await Promise.resolve();
        lobby.receiveAvailability(transport, {
            topic,
            role: "none",
            roleEpoch: 0,
            available: false
        });
        const pick = lobby.receivePick(
            transport,
            attemptNonce,
            1,
            selectorChallenge
        );
        if (pick.status !== "accepted") {
            throw new Error("Expected lobby reservation before negotiation");
        }
        lobby.receiveCommit(
            transport,
            attemptNonce,
            1,
            selectorChallenge,
            pick.advertiserChallenge
        );
        const match = await matchPromise;
        if (!match) throw new Error("Expected committed lobby match");
        const { outcome: outcomePromise } = await this.startNegotiation(
            service,
            match
        );

        let error = "";
        try {
            await service.acceptTerms(
                transport,
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge,
                zeroBalance ? this.encodeBalance(0) : "0x"
            );
        } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
        }
        const outcome = await outcomePromise;
        if (outcome.status === "retry") {
            await lobby.releaseNegotiationHandoff(topic);
            this.p2pManager.stateManager.setStatus(Status.DISCOVERING);
            void lobby.match(topic);
        }
        for (let retry = 0; retry < 50; retry += 1) {
            if (lobby.getAvailability().matching) break;
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        const availability = lobby.getAvailability();
        return {
            error,
            peerBlacklisted: profile.isBlackListed,
            channelId: String(this.p2pManager.stateManager.channelId),
            status: this.p2pManager.stateManager.status,
            rendezvousTopic: availability.topic,
            matching: availability.matching,
            oldLobbyTransportClosed: transport.isClosed
        };
    }

    /**
     * The local runtime is the higher address. Valid terms arrive and the
     * committed peer is lost while `acceptTerms` checks the balance, or while
     * it selects the channel (the listener's removal is held for that). The
     * status is then reset to discovering as a lobby retry does.
     */
    public async probeAttemptClearedDuringTerms(
        phase: "balance" | "selection"
    ): Promise<AttemptClearedDuringTermsProbe> {
        const stub = this.p2pManager.localRpc.stub;
        const localAddress = getChecksumAddress(
            String(this.p2pManager.stateManager.signerAddress)
        );
        const peerAddress = getChecksumAddress(
            "0x0000000000000000000000000000000000000001"
        );
        const transport = this.transport(peerAddress);
        this.registerProfile(transport, peerAddress);
        const service = new OpenChannelNegotiationService(this.p2pManager);
        const match = this.makeMatch(
            peerAddress,
            "2b",
            localAddress,
            "2c",
            "2d"
        );
        try {
            const { outcome } = await this.startNegotiation(service, match);
            const channelId = String(service.state.attempt?.channelId);
            if (phase === "selection") stub.holdEventListenerRemoval();
            const accepted = service
                .acceptTerms(
                    transport,
                    match.attemptNonce,
                    match.selectorChallenge,
                    match.advertiserChallenge,
                    this.encodeBalance(1)
                )
                .then(
                    () => "",
                    (error: unknown) => errorMessage(error)
                );
            if (phase === "selection") {
                for (let retry = 0; retry < 500; retry += 1) {
                    if (stub.getHeldEventListenerRemovalCount() === 1) break;
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
                if (stub.getHeldEventListenerRemovalCount() !== 1) {
                    throw new Error("Channel selection never reached removal");
                }
            }
            // the peer loss clears the attempt before the pending step resumes
            this.p2pManager.profileManager.removeTransport(transport);
            if (service.state.attempt) {
                throw new Error("Expected the peer loss to clear the attempt");
            }
            await outcome;
            this.p2pManager.stateManager.setStatus(Status.DISCOVERING);
            stub.releaseEventListenerRemoval();
            const error = await accepted;
            await new Promise((resolve) => setTimeout(resolve, 0));
            return {
                error,
                status: this.p2pManager.stateManager.status,
                channelId: String(this.p2pManager.stateManager.channelId),
                subscriptionCounts:
                    await this.p2pManager.localRpc.validation.getChannelSubscriptionCounts(
                        channelId
                    )
            };
        } finally {
            stub.releaseEventListenerRemoval();
            await this.endNegotiation(service);
        }
    }

    /**
     * The local runtime is the lower address; the peer never answers its
     * terms request. Reads the selection while that request is pending.
     */
    public async probeLowerSelectionDuringTerms(): Promise<LowerTermsPendingProbe> {
        const localAddress = getChecksumAddress(
            String(this.p2pManager.stateManager.signerAddress)
        );
        const peerAddress = getChecksumAddress(
            "0xffffffffffffffffffffffffffffffffffffffff"
        );
        const transport = this.transport(peerAddress);
        this.registerProfile(transport, peerAddress);
        const service = new OpenChannelNegotiationService(this.p2pManager);
        const match = this.makeMatch(
            peerAddress,
            "3b",
            localAddress,
            "3c",
            "3d"
        );
        try {
            await this.startNegotiation(service, match);
            const channelId = String(service.state.attempt?.channelId);
            const requested = () =>
                transport.frames.some(
                    (frame) =>
                        (JSON.parse(frame) as { method?: string }).method ===
                        "exchangeTerms"
                );
            for (let retry = 0; retry < 500 && !requested(); retry += 1) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            if (!requested()) throw new Error("Terms request was never sent");
            return {
                channelId: String(this.p2pManager.stateManager.channelId),
                subscriptionCounts:
                    await this.p2pManager.localRpc.validation.getChannelSubscriptionCounts(
                        channelId
                    )
            };
        } finally {
            await this.endNegotiation(service);
            this.p2pManager.profileManager.removeTransport(transport);
        }
    }

    public async probeNegotiationFailure(
        scenario: NegotiationFailureScenario
    ): Promise<Partial<NegotiationFailureProbe>> {
        const localAddress = getChecksumAddress(
            String(this.p2pManager.stateManager.signerAddress)
        );
        const resetLifecycle = async () => {
            await this.p2pManager.stateManager.clearChannelId();
            this.p2pManager.stateManager.setStatus(Status.DISCOVERING);
        };

        if (scenario === "initiator-timeout") {
            await resetLifecycle();
            const timeoutPeer = getChecksumAddress(
                "0x0000000000000000000000000000000000000001"
            );
            const timeoutTransport = this.transport(timeoutPeer);
            const timeoutProfile = this.registerProfile(
                timeoutTransport,
                timeoutPeer
            );
            const timeoutService = new OpenChannelNegotiationService(
                this.p2pManager
            );
            const timeoutManager = this.p2pManager.stateManager.timeoutManager;
            const originalScheduleTask =
                timeoutManager.scheduleTask.bind(timeoutManager);
            let initiatorDeadline: (() => void | Promise<void>) | undefined;
            timeoutManager.scheduleTask = ((task, delayMs, taskName) => {
                if (taskName === "matched negotiation initiator deadline") {
                    initiatorDeadline = task;
                }
                return originalScheduleTask(task, delayMs, taskName);
            }) as typeof timeoutManager.scheduleTask;
            const timeoutMatch = this.makeMatch(
                timeoutPeer,
                "71",
                localAddress,
                "a1",
                "b1"
            );
            const { outcome: timeoutOutcome } = await this.startNegotiation(
                timeoutService,
                timeoutMatch
            );
            const channelIdAfterHigherInit = String(
                this.p2pManager.stateManager.channelId
            );
            await initiatorDeadline?.();
            await timeoutOutcome;
            await Promise.resolve();
            await Promise.resolve();
            timeoutManager.scheduleTask = originalScheduleTask;
            const initiatorTimeoutBlacklisted = timeoutProfile.isBlackListed;
            const initiatorTimeoutStrikes = this.strikesOf(timeoutProfile);
            const initiatorTimeoutCleared =
                !timeoutService.state.attempt &&
                String(this.p2pManager.stateManager.channelId) ===
                    `0x${"00".repeat(32)}`;
            return {
                channelIdAfterHigherInit,
                initiatorTimeoutBlacklisted,
                initiatorTimeoutStrikes,
                initiatorTimeoutCleared
            };
        }

        if (scenario === "wrong-peer") {
            await resetLifecycle();
            const selectedPeer = getChecksumAddress(
                "0x0000000000000000000000000000000000000002"
            );
            const wrongPeer = getChecksumAddress(
                "0x0000000000000000000000000000000000000003"
            );
            const selectedTransport = this.transport(selectedPeer);
            const wrongTransport = this.transport(wrongPeer);

            const selectedProfile = this.registerProfile(
                selectedTransport,
                selectedPeer
            );
            const wrongProfile = this.registerProfile(
                wrongTransport,
                wrongPeer
            );
            const wrongPeerService = new OpenChannelNegotiationService(
                this.p2pManager
            );
            const selectedMatch = this.makeMatch(
                selectedPeer,
                "72",
                localAddress,
                "a1",
                "b1"
            );
            await this.startNegotiation(wrongPeerService, selectedMatch);
            wrongPeerService.runRPC(
                {
                    service: "openChannelNegotiationService",
                    method: "exchangeTerms",
                    params: [
                        selectedMatch.attemptNonce,
                        selectedMatch.selectorChallenge,
                        selectedMatch.advertiserChallenge,
                        this.encodeBalance(1)
                    ]
                },
                wrongTransport
            );
            const wrongPeerBlacklisted = wrongProfile.isBlackListed;
            const wrongPeerLeftAttemptActive = !!wrongPeerService.state.attempt;
            await this.endNegotiation(wrongPeerService);
            return { wrongPeerBlacklisted, wrongPeerLeftAttemptActive };
        }

        if (scenario === "wrong-attempt") {
            await resetLifecycle();
            const wrongAttemptPeer = getChecksumAddress(
                "0x0000000000000000000000000000000000000004"
            );
            const wrongAttemptTransport = this.transport(wrongAttemptPeer);
            const wrongAttemptProfile = this.registerProfile(
                wrongAttemptTransport,
                wrongAttemptPeer
            );
            const wrongAttemptService = new OpenChannelNegotiationService(
                this.p2pManager
            );
            const wrongAttemptMatch = this.makeMatch(
                wrongAttemptPeer,
                "73",
                localAddress,
                "a1",
                "b1"
            );
            const { outcome: wrongAttemptOutcome } =
                await this.startNegotiation(
                    wrongAttemptService,
                    wrongAttemptMatch
                );
            wrongAttemptService.runRPC(
                {
                    service: "openChannelNegotiationService",
                    method: "exchangeTerms",
                    params: [
                        `0x${"74".repeat(32)}`,
                        wrongAttemptMatch.selectorChallenge,
                        wrongAttemptMatch.advertiserChallenge,
                        this.encodeBalance(1)
                    ]
                },
                wrongAttemptTransport
            );
            await Promise.resolve();
            await Promise.resolve();
            await wrongAttemptOutcome;
            const wrongAttemptBlacklistedSelectedPeer =
                wrongAttemptProfile.isBlackListed;
            const wrongAttemptCleared = !wrongAttemptService.state.attempt;
            return {
                wrongAttemptBlacklistedSelectedPeer,
                wrongAttemptCleared
            };
        }

        if (scenario === "terms") {
            await resetLifecycle();
            const duplicatePeer = getChecksumAddress(
                "0x0000000000000000000000000000000000000005"
            );
            const duplicateTransport = this.transport(duplicatePeer);
            const duplicateProfile = this.registerProfile(
                duplicateTransport,
                duplicatePeer
            );
            const duplicateService = new OpenChannelNegotiationService(
                this.p2pManager
            );
            const duplicateMatch = this.makeMatch(
                duplicatePeer,
                "75",
                localAddress,
                "a1",
                "b1"
            );
            const { outcome: duplicateOutcome } = await this.startNegotiation(
                duplicateService,
                duplicateMatch
            );
            const firstTerms = await duplicateService.acceptTerms(
                duplicateTransport,
                duplicateMatch.attemptNonce,
                duplicateMatch.selectorChallenge,
                duplicateMatch.advertiserChallenge,
                this.encodeBalance(7)
            );
            const repeatedTerms = await duplicateService.acceptTerms(
                duplicateTransport,
                duplicateMatch.attemptNonce,
                duplicateMatch.selectorChallenge,
                duplicateMatch.advertiserChallenge,
                this.encodeBalance(7)
            );
            const duplicateTermsIdempotent =
                firstTerms.encodedBalance === repeatedTerms.encodedBalance &&
                !!duplicateService.state.attempt;
            try {
                await duplicateService.acceptTerms(
                    duplicateTransport,
                    duplicateMatch.attemptNonce,
                    duplicateMatch.selectorChallenge,
                    duplicateMatch.advertiserChallenge,
                    this.encodeBalance(8)
                );
            } catch {}
            await Promise.resolve();
            await Promise.resolve();
            await duplicateOutcome;
            const conflictingTermsBlacklisted = duplicateProfile.isBlackListed;
            return { duplicateTermsIdempotent, conflictingTermsBlacklisted };
        }

        if (scenario === "malformed-proposal") {
            await resetLifecycle();
            const malformedPeer = getChecksumAddress(
                "0x0000000000000000000000000000000000000006"
            );
            const malformedTransport = this.transport(malformedPeer);
            const malformedProfile = this.registerProfile(
                malformedTransport,
                malformedPeer
            );
            const malformedService = new OpenChannelNegotiationService(
                this.p2pManager
            );
            const malformedMatch = this.makeMatch(
                malformedPeer,
                "76",
                localAddress,
                "a1",
                "b1"
            );
            const { outcome: malformedOutcome } = await this.startNegotiation(
                malformedService,
                malformedMatch
            );
            await malformedService.acceptTerms(
                malformedTransport,
                malformedMatch.attemptNonce,
                malformedMatch.selectorChallenge,
                malformedMatch.advertiserChallenge,
                this.encodeBalance(1)
            );
            try {
                await malformedService.acceptOpenProposal(
                    malformedTransport,
                    malformedMatch.attemptNonce,
                    malformedMatch.selectorChallenge,
                    malformedMatch.advertiserChallenge,
                    "0x",
                    "0x"
                );
            } catch {}
            await Promise.resolve();
            await Promise.resolve();
            await malformedOutcome;
            const malformedProposalBlacklisted = malformedProfile.isBlackListed;
            const malformedProposalCleared = !malformedService.state.attempt;
            return {
                malformedProposalBlacklisted,
                malformedProposalCleared
            };
        }

        throw new Error(`Unknown negotiation failure scenario: ${scenario}`);
    }

    /**
     * The peer ends a committed negotiation with the protocol's own abort
     * message. That is a lifecycle exit: the attempt ends (or, once signed,
     * stays observed), the transport closes, and the peer keeps its standing
     * with no verdict and no strike.
     */
    public async probeNegotiationAbort(
        scenario: NegotiationAbortScenario
    ): Promise<NegotiationAbortProbe> {
        const localAddress = getChecksumAddress(
            String(this.p2pManager.stateManager.signerAddress)
        );
        const targetChannelId = `0x${"92".repeat(32)}`;
        await this.p2pManager.stateManager.clearChannelId();
        if (scenario === "targeted") {
            // A targeted attempt negotiates the channel the runtime already
            // selected.
            await this.p2pManager.stateManager.setChannelId(targetChannelId);
            this.p2pManager.stateManager.setStatus(Status.NOT_OPENED);
        } else {
            this.p2pManager.stateManager.setStatus(Status.DISCOVERING);
        }
        const peerAddress = getChecksumAddress(
            "0x0000000000000000000000000000000000000abc"
        );
        const transport = this.transport(peerAddress);
        const profile = this.registerProfile(transport, peerAddress);
        const service = new OpenChannelNegotiationService(this.p2pManager);
        const match = this.makeMatch(
            peerAddress,
            "91",
            localAddress,
            "e1",
            "f1"
        );
        const options: MatchedNegotiationOptions =
            scenario === "targeted"
                ? { mode: "targeted", channelId: targetChannelId }
                : {};
        const { outcome } = await this.startNegotiation(
            service,
            match,
            options
        );
        if (scenario === "signed") {
            service.state.attempt!.localOpeningSignatureIssued = true;
        }
        const abort = () =>
            service.acceptAbort(
                transport,
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge,
                "peer left the negotiation"
            );
        abort();
        let duplicateRejected = false;
        if (scenario === "duplicate") {
            try {
                abort();
            } catch {
                duplicateRejected = true;
            }
        }
        await Promise.resolve();
        await Promise.resolve();
        const attemptCleared = !service.state.attempt;
        let outcomeStatus = "pending";
        if (attemptCleared) {
            outcomeStatus = (await outcome).status;
        } else {
            // A signed attempt keeps observing the chain; end it here so the
            // probe leaves no attempt behind.
            await this.endNegotiation(service);
            outcomeStatus = (await outcome).status;
        }
        await this.p2pManager.stateManager.clearChannelId();
        return {
            attemptCleared,
            outcomeStatus,
            peerBlacklisted: profile.isBlackListed,
            strikes: this.strikesOf(profile),
            transportClosed: transport.isClosed,
            duplicateRejected
        };
    }

    /**
     * Runs a lower-address attempt's opening payload expiry observation at
     * once, through the real task runner, while its `read` fails once:
     * with a chain read no provider answered, or with `isLocalFailure`, a
     * plain local error. For `getParticipants` the attempt is targeted and the
     * chain reports its channel open, so the observation reads who opened it.
     * Returns after the
     * task ended, with whether the attempt is still in place.
     */
    public async probeDeadlineObservationReadFailure(
        read: DeadlineObservationFailingRead,
        isLocalFailure: boolean
    ): Promise<DeadlineObservationReadFailureProbe> {
        const stateManager = this.p2pManager.stateManager;
        const localAddress = getChecksumAddress(
            String(stateManager.signerAddress)
        );
        await stateManager.clearChannelId();
        stateManager.setStatus(Status.DISCOVERING);
        let wallet = ethers.Wallet.createRandom();
        while (compareAddresses(localAddress, wallet.address) >= 0) {
            wallet = ethers.Wallet.createRandom();
        }
        const peerAddress = getChecksumAddress(wallet.address);
        this.registerProfile(this.transport(peerAddress), peerAddress);
        const service = new OpenChannelNegotiationService(this.p2pManager);
        const isTargeted = read === "getParticipants";
        const channelId = `0x${"8a".repeat(32)}`;
        if (isTargeted) await stateManager.setChannelId(channelId);
        const { outcome } = await this.startNegotiation(
            service,
            this.makeMatch(peerAddress, "87", localAddress, "c1", "d1"),
            isTargeted ? { mode: "targeted", channelId } : {}
        );
        const attempt = service.state.attempt!;
        const timeoutManager = stateManager.timeoutManager;
        const originalScheduleTask =
            timeoutManager.scheduleTask.bind(timeoutManager);
        let markEnded!: () => void;
        const ended = new Promise<void>((resolve) => {
            markEnded = resolve;
        });
        timeoutManager.scheduleTask = ((task, delayMs, taskName) =>
            taskName === "opening payload expiry observation"
                ? originalScheduleTask(
                      async () => {
                          try {
                              await task();
                          } finally {
                              markEnded();
                          }
                      },
                      0,
                      taskName
                  )
                : originalScheduleTask(
                      task,
                      delayMs,
                      taskName
                  )) as typeof timeoutManager.scheduleTask;
        if (isTargeted)
            service["readOpening"] = async () => ({
                isOpen: true,
                blockTimestamp: Clock.getTimeInSeconds()
            });
        const stub = this.p2pManager.localRpc.stub;
        stub.stubFailChainReads(read, 1, { isLocalFailure });
        try {
            service["scheduleDeadlineObservation"](
                attempt,
                Clock.getTimeInSeconds()
            );
            await ended;
            return {
                failedReads: stub.getChainReadObservation().failed,
                attemptRetained: service.state.attempt === attempt
            };
        } finally {
            stub.restoreChainReadFailures();
            timeoutManager.scheduleTask = originalScheduleTask;
            await this.endNegotiation(service);
            await outcome;
        }
    }

    /**
     * A lower-address attempt observes its opening deadline once, its
     * channel unopened. The deadline is set against the chain's own time:
     * after its latest block (`before`), that block's timestamp (`at`) or
     * one second below it (`after`). A chain block mined between the
     * deadline's choice and the observation starts the probe again.
     */
    public async probeOpeningDeadlineAgainstChainTime(
        chainTime: ChainTimeAtOpeningDeadline
    ): Promise<OpeningDeadlineProbe> {
        const stateManager = this.p2pManager.stateManager;
        const localAddress = getChecksumAddress(
            String(stateManager.signerAddress)
        );
        const deadlineOffset = { before: 60, at: 0, after: -1 }[chainTime];
        const timeoutManager = stateManager.timeoutManager;
        const originalScheduleTask = timeoutManager.scheduleTask;
        for (;;) {
            await stateManager.clearChannelId();
            stateManager.setStatus(Status.DISCOVERING);
            let wallet = ethers.Wallet.createRandom();
            while (compareAddresses(localAddress, wallet.address) >= 0)
                wallet = ethers.Wallet.createRandom();
            const peerAddress = getChecksumAddress(wallet.address);
            this.registerProfile(this.transport(peerAddress), peerAddress);
            const service = new OpenChannelNegotiationService(this.p2pManager);
            const { outcome } = await this.startNegotiation(
                service,
                this.makeMatch(peerAddress, "88", localAddress, "c1", "d1")
            );
            const attempt = service.state.attempt!;
            const readOpening = service["readOpening"].bind(service);
            const chosenAt = (await readOpening(attempt.channelId))
                .blockTimestamp;
            let observedAt: number | undefined;
            service["readOpening"] = async (channelId) => {
                const opening = await readOpening(channelId);
                observedAt = opening.blockTimestamp;
                return opening;
            };
            let isReadAgain = false;
            timeoutManager.scheduleTask = (task, delayMs, taskName) => {
                isReadAgain ||=
                    taskName === "opening payload expiry observation";
                return originalScheduleTask.call(
                    timeoutManager,
                    task,
                    delayMs,
                    taskName
                );
            };
            try {
                await service["observeOpeningDeadline"](
                    attempt,
                    chosenAt + deadlineOffset
                );
                if (observedAt === chosenAt)
                    return {
                        attemptRetained: service.state.attempt === attempt,
                        isReadAgain
                    };
            } finally {
                timeoutManager.scheduleTask = originalScheduleTask;
                await this.endNegotiation(service);
                await outcome;
            }
        }
    }

    public async probeSignedAttemptObservation(): Promise<SignedAttemptObservationProbe> {
        const localAddress = getChecksumAddress(
            String(this.p2pManager.stateManager.signerAddress)
        );
        const resetLifecycle = async () => {
            await this.p2pManager.stateManager.clearChannelId();
            this.p2pManager.stateManager.setStatus(Status.DISCOVERING);
        };
        const lowerWallet = () => {
            let wallet = ethers.Wallet.createRandom();
            while (compareAddresses(wallet.address, localAddress) >= 0) {
                wallet = ethers.Wallet.createRandom();
            }
            return wallet;
        };

        await resetLifecycle();
        const wallet = lowerWallet();
        const peerAddress = getChecksumAddress(wallet.address);
        const transport = this.transport(peerAddress);
        const profile = this.registerProfile(transport, peerAddress);
        const service = new OpenChannelNegotiationService(this.p2pManager);
        const timeoutManager = this.p2pManager.stateManager.timeoutManager;
        const originalScheduleTask =
            timeoutManager.scheduleTask.bind(timeoutManager);
        let expiryTask: (() => void | Promise<void>) | undefined;
        timeoutManager.scheduleTask = ((task, delayMs, taskName) => {
            if (taskName === "opening payload expiry observation") {
                expiryTask = task;
            }
            return originalScheduleTask(task, delayMs, taskName);
        }) as typeof timeoutManager.scheduleTask;
        const match = this.makeMatch(
            peerAddress,
            "81",
            localAddress,
            "c1",
            "d1"
        );
        const { outcome: serviceOutcome } = await this.startNegotiation(
            service,
            match
        );
        await service.acceptTerms(
            transport,
            match.attemptNonce,
            match.selectorChallenge,
            match.advertiserChallenge,
            this.encodeBalance(500)
        );
        const channelId = service.state.attempt!.channelId;
        const proposalTerms = {
            channelId,
            salt: service.state.attempt!.salt,
            participants: [peerAddress, localAddress],
            balances: [
                { amount: 500, data: "0x" },
                { amount: 500, data: "0x" }
            ],
            deadlineTimestamp: Clock.getTimeInSeconds() + 60,
            data: "0x"
        };
        const proposal = await buildOpenChannel(
            this.p2pManager.stateManager.stateChannelManagerContract,
            proposalTerms
        );
        const signed = await SignatureUtils.signOpenChannel(proposal, wallet);
        const manager =
            this.p2pManager.stateManager.stateChannelManagerContract;
        const originalOpen = manager.open;
        let submittedOpen:
            | { encodedOpenChannel: string; signatures: string[] }
            | undefined;
        manager.open = openStub<typeof manager.open>(
            async (request: unknown) => {
                submittedOpen = request as {
                    encodedOpenChannel: string;
                    signatures: string[];
                };
                throw new Error("forced opening submission failure");
            }
        );
        let submissionFailureThrew = false;
        try {
            await service.acceptOpenProposal(
                transport,
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge,
                signed.encoded.toString(),
                signed.signature.toString()
            );
        } catch {
            submissionFailureThrew = true;
        } finally {
            manager.open = originalOpen;
        }
        const higherSubmittedExactPayload =
            submittedOpen?.encodedOpenChannel === signed.encoded.toString();
        const higherSubmittedBothSignatures =
            submittedOpen?.signatures.length === 2 &&
            submittedOpen.signatures[0] === signed.signature.toString() &&
            getChecksumAddress(
                SignatureUtils.getSignerAddress(
                    signed.encoded,
                    submittedOpen.signatures[1]
                ).toString()
            ) === localAddress;
        const signedAttemptRetainedAfterSubmissionFailure =
            !!service.state.attempt;
        const submissionFailureDidNotReportOpen = !service.state.channelOpened;
        const higherDidNotBlacklistLowerAfterSubmissionFailure =
            !profile.isBlackListed;
        // the chain's time is past this deadline: the unopened channel expires
        service["scheduleDeadlineObservation"](service.state.attempt!, 0);
        await expiryTask?.();
        await Promise.resolve();
        await Promise.resolve();
        const higherDidNotBlacklistLowerAfterExpiry = !profile.isBlackListed;
        timeoutManager.scheduleTask = originalScheduleTask;
        const signedAttemptClearedAfterExpiry = !service.state.attempt;
        const signedAttemptIdClearedAfterExpiry =
            String(this.p2pManager.stateManager.channelId) === ethers.ZeroHash;
        await serviceOutcome;

        await resetLifecycle();
        const lossWallet = lowerWallet();
        const lossPeer = getChecksumAddress(lossWallet.address);
        const lossTransport = this.transport(lossPeer);
        const lossProfile = this.registerProfile(lossTransport, lossPeer);
        const lossService = new OpenChannelNegotiationService(this.p2pManager);
        const lossMatch = this.makeMatch(
            lossPeer,
            "86",
            localAddress,
            "c1",
            "d1"
        );
        const { outcome: lossOutcome } = await this.startNegotiation(
            lossService,
            lossMatch
        );
        lossService.state.attempt!.localOpeningSignatureIssued = true;
        this.p2pManager.profileManager.removeTransport(lossTransport);
        await Promise.resolve();
        const signedPeerBlacklistedOnFinalLoss = lossProfile.isBlackListed;
        const signedAttemptRetainedAfterFinalLoss = !!lossService.state.attempt;
        await this.endNegotiation(lossService);
        await lossOutcome;

        await resetLifecycle();
        let higherWallet = ethers.Wallet.createRandom();
        while (compareAddresses(localAddress, higherWallet.address) >= 0) {
            higherWallet = ethers.Wallet.createRandom();
        }
        const higherPeer = getChecksumAddress(higherWallet.address);
        const higherTransport = this.transport(higherPeer);
        const higherProfile = this.registerProfile(higherTransport, higherPeer);
        const lowerService = new OpenChannelNegotiationService(this.p2pManager);
        const lowerMatch = this.makeMatch(
            higherPeer,
            "84",
            localAddress,
            "c1",
            "d1"
        );
        const { outcome: lowerOutcome } = await this.startNegotiation(
            lowerService,
            lowerMatch
        );
        const lowerAttempt = lowerService.state.attempt!;
        lowerAttempt.localOpeningSignatureIssued = true;
        let lowerExpiryTask: (() => void | Promise<void>) | undefined;
        timeoutManager.scheduleTask = ((task, delayMs, taskName) => {
            if (taskName === "opening payload expiry observation") {
                lowerExpiryTask = task;
            }
            return originalScheduleTask(task, delayMs, taskName);
        }) as typeof timeoutManager.scheduleTask;
        lowerService["scheduleDeadlineObservation"](lowerAttempt, 0);
        const lowerDidNotBlacklistHigherBeforeExpiry =
            !higherProfile.isBlackListed;
        await lowerExpiryTask?.();
        await Promise.resolve();
        const lowerBlacklistedHigherAfterExpiry = higherProfile.isBlackListed;
        const expiredWindowStrikes = this.strikesOf(higherProfile);
        timeoutManager.scheduleTask = originalScheduleTask;
        await lowerOutcome;

        await resetLifecycle();
        const openWallet = lowerWallet();
        const openPeer = getChecksumAddress(openWallet.address);
        const openTransport = this.transport(openPeer);
        this.registerProfile(openTransport, openPeer);
        const openService = new OpenChannelNegotiationService(this.p2pManager);
        const openMatch = this.makeMatch(
            openPeer,
            "82",
            localAddress,
            "c1",
            "d1"
        );
        const { outcome: openOutcome } = await this.startNegotiation(
            openService,
            openMatch
        );
        await openService.acceptTerms(
            openTransport,
            openMatch.attemptNonce,
            openMatch.selectorChallenge,
            openMatch.advertiserChallenge,
            this.encodeBalance(500)
        );
        const openChannelId = openService.state.attempt!.channelId;
        const openProposalTerms = {
            channelId: openChannelId,
            salt: openService.state.attempt!.salt,
            participants: [openPeer, localAddress],
            balances: [
                { amount: 500, data: "0x" },
                { amount: 500, data: "0x" }
            ],
            deadlineTimestamp: Clock.getTimeInSeconds() + 60,
            data: "0x"
        };
        const openProposal = await buildOpenChannel(
            this.p2pManager.stateManager.stateChannelManagerContract,
            openProposalTerms
        );
        const signedOpenProposal = await SignatureUtils.signOpenChannel(
            openProposal,
            openWallet
        );
        let outcomeResolved = false;
        const outcome = openOutcome.then((result) => {
            outcomeResolved = true;
            return result;
        });
        manager.open = openStub<typeof manager.open>(async () => ({
            wait: async () => undefined
        }));
        await openService.acceptOpenProposal(
            openTransport,
            openMatch.attemptNonce,
            openMatch.selectorChallenge,
            openMatch.advertiserChallenge,
            signedOpenProposal.encoded.toString(),
            signedOpenProposal.signature.toString()
        );
        manager.open = originalOpen;
        await Promise.resolve();
        const submissionStayedPendingUntilObservation =
            !outcomeResolved && !!openService.state.attempt;
        this.p2pManager.stateManager.events.emit(
            "eventHandler",
            "onChannelOpened",
            [`0x${"83".repeat(32)}`]
        );
        const wrongOpenEventIgnored = !!openService.state.attempt;
        this.p2pManager.stateManager.events.emit(
            "eventHandler",
            "onChannelOpened",
            [openChannelId]
        );
        await outcome;
        const matchingOpenEventClearedAttempt = !openService.state.attempt;
        const matchingOpenEventRetainedChannelId =
            String(this.p2pManager.stateManager.channelId) === openChannelId;

        return {
            submissionFailureThrew,
            higherSubmittedExactPayload,
            higherSubmittedBothSignatures,
            signedAttemptRetainedAfterSubmissionFailure,
            submissionFailureDidNotReportOpen,
            higherDidNotBlacklistLowerAfterSubmissionFailure,
            higherDidNotBlacklistLowerAfterExpiry,
            lowerDidNotBlacklistHigherBeforeExpiry,
            lowerBlacklistedHigherAfterExpiry,
            expiredWindowStrikes,
            signedPeerBlacklistedOnFinalLoss,
            signedAttemptRetainedAfterFinalLoss,
            signedAttemptClearedAfterExpiry,
            signedAttemptIdClearedAfterExpiry,
            wrongOpenEventIgnored,
            submissionStayedPendingUntilObservation,
            matchingOpenEventClearedAttempt,
            matchingOpenEventRetainedChannelId
        };
    }

    public async probeTargetedNegotiationRaces(): Promise<TargetedNegotiationRaceProbe> {
        const stateManager = this.p2pManager.stateManager;
        const localAddress = getChecksumAddress(
            String(stateManager.signerAddress)
        );
        const lowerWallet = () => {
            let wallet = ethers.Wallet.createRandom();
            while (compareAddresses(wallet.address, localAddress) >= 0) {
                wallet = ethers.Wallet.createRandom();
            }
            return wallet;
        };
        const prepare = async (seed: string) => {
            const wallet = lowerWallet();
            const peerAddress = getChecksumAddress(wallet.address);
            const transport = this.transport(peerAddress);
            const profile = this.registerProfile(transport, peerAddress);
            const channelId = `0x${seed.repeat(32)}`;
            await stateManager.clearChannelId();
            await stateManager.setChannelId(channelId);
            stateManager.setStatus(Status.NOT_OPENED);
            const service = new OpenChannelNegotiationService(this.p2pManager);
            const match = this.makeMatch(
                peerAddress,
                seed === "91" ? "93" : "94",
                localAddress,
                "e1",
                "f1"
            );
            const { outcome } = await this.startNegotiation(service, match, {
                mode: "targeted",
                channelId,
                balance: { amount: 500n, data: "0x1234" }
            });
            await service.acceptTerms(
                transport,
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge,
                this.encodeBalance(500, "0x5678")
            );
            const proposalTerms = {
                channelId,
                salt: service.state.attempt!.salt,
                participants: [peerAddress, localAddress],
                balances: [
                    { amount: 500n, data: "0x5678" },
                    { amount: 500n, data: "0x1234" }
                ],
                deadlineTimestamp: Clock.getTimeInSeconds() + 60,
                data: "0x"
            };
            const proposal = await buildOpenChannel(
                this.p2pManager.stateManager.stateChannelManagerContract,
                proposalTerms
            );
            const signed = await SignatureUtils.signOpenChannel(
                proposal,
                wallet
            );
            return {
                wallet,
                peerAddress,
                transport,
                profile,
                channelId,
                service,
                match,
                outcome,
                signed
            };
        };

        const signature = await prepare("91");
        const manager = stateManager.stateChannelManagerContract;
        const originalOpen = manager.open;
        let signatureSubmitCalls = 0;
        manager.open = openStub<typeof manager.open>(async () => {
            signatureSubmitCalls += 1;
            return { wait: async () => undefined };
        });
        const originalSign = SignatureUtils.signOpenChannel;
        let releaseSign!: () => void;
        const signGate = new Promise<void>((resolve) => {
            releaseSign = resolve;
        });
        let signEntered = false;
        const originalGetParticipants = manager.getParticipants;
        let releaseParticipantLookup!: () => void;
        const participantLookupGate = new Promise<void>((resolve) => {
            releaseParticipantLookup = resolve;
        });
        let participantLookupEntered = false;
        manager.getParticipants = (async (channelId: string) => {
            if (channelId === signature.channelId) {
                participantLookupEntered = true;
                await participantLookupGate;
                return [];
            }
            return originalGetParticipants(channelId);
        }) as unknown as typeof manager.getParticipants;
        SignatureUtils.signOpenChannel = (async (
            ...args: Parameters<typeof originalSign>
        ) => {
            if (args[1] === stateManager.signer) {
                signEntered = true;
                await signGate;
            }
            return originalSign.call(SignatureUtils, ...args);
        }) as typeof originalSign;
        const accepting = signature.service.acceptOpenProposal(
            signature.transport,
            signature.match.attemptNonce,
            signature.match.selectorChallenge,
            signature.match.advertiserChallenge,
            signature.signed.encoded.toString(),
            signature.signed.signature.toString()
        );
        for (let index = 0; index < 100 && !signEntered; index += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        stateManager.events.emit("eventHandler", "onChannelOpened", [
            signature.channelId
        ]);
        for (
            let index = 0;
            index < 100 && !participantLookupEntered;
            index += 1
        ) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        releaseSign();
        await Promise.resolve();
        await Promise.resolve();
        const signatureLookupBlockedBeforeRelease =
            participantLookupEntered && signatureSubmitCalls === 0;
        releaseParticipantLookup();
        const signatureOutcome = (await signature.outcome).status;
        const signatureTargetRetained =
            String(stateManager.channelId) === signature.channelId;
        await accepting;
        SignatureUtils.signOpenChannel = originalSign;
        manager.getParticipants = originalGetParticipants;
        manager.open = originalOpen;

        // A mined opening whose receipt failed: the proven failure ethers
        // reports from `wait()`.
        const minedFailure = (message: string) =>
            Object.assign(new Error(message), {
                code: "CALL_EXCEPTION",
                receipt: { status: 0 }
            });
        const receipt = await prepare("92");
        let receiptSubmitCalls = 0;
        manager.open = openStub<typeof manager.open>(async () => {
            receiptSubmitCalls += 1;
            return {
                wait: async () => {
                    throw minedFailure("injected targeted receipt failure");
                }
            };
        });
        const originalRefresh =
            stateManager.refreshOpenedStatusFromChain.bind(stateManager);
        stateManager.refreshOpenedStatusFromChain = async () => {
            stateManager.setStatus(Status.OPENED);
            return Status.OPENED;
        };
        await receipt.service.acceptOpenProposal(
            receipt.transport,
            receipt.match.attemptNonce,
            receipt.match.selectorChallenge,
            receipt.match.advertiserChallenge,
            receipt.signed.encoded.toString(),
            receipt.signed.signature.toString()
        );
        const settled = await DetachedPromises.awaitAllAndClear();
        const receiptOutcome = (await receipt.outcome).status;
        const receiptTargetRetained =
            String(stateManager.channelId) === receipt.channelId;
        stateManager.refreshOpenedStatusFromChain = originalRefresh;
        manager.open = originalOpen;

        const unopenedReceipt = await prepare("95");
        const unopenedReceiptWarn = sinon.spy(
            Reflect.get(unopenedReceipt.service, "logger") as Logger,
            "warn"
        );
        manager.open = openStub<typeof manager.open>(async () => ({
            wait: async () => {
                throw minedFailure("targeted receipt failed while unopened");
            }
        }));
        await unopenedReceipt.service.acceptOpenProposal(
            unopenedReceipt.transport,
            unopenedReceipt.match.attemptNonce,
            unopenedReceipt.match.selectorChallenge,
            unopenedReceipt.match.advertiserChallenge,
            unopenedReceipt.signed.encoded.toString(),
            unopenedReceipt.signed.signature.toString()
        );
        const unopenedSettled = await DetachedPromises.awaitAllAndClear();
        const unopenedOutcome = await unopenedReceipt.outcome;
        const unopenedReceiptOutcome = unopenedOutcome.status;
        const unopenedReceiptOutcomeError =
            "error" in unopenedOutcome && unopenedOutcome.error !== undefined
                ? String(unopenedOutcome.error)
                : "";
        const unopenedRejected = unopenedSettled.find(
            (entry): entry is PromiseRejectedResult =>
                entry.status === "rejected"
        );
        const unopenedReceiptError = unopenedRejected
            ? String(unopenedRejected.reason)
            : "";
        const unopenedReceiptTargetRetained =
            String(stateManager.channelId) === unopenedReceipt.channelId;
        manager.open = originalOpen;

        // An ordinary attempt signed by this (higher) peer: `simulate` answers
        // the opening's simulation and `wait` the sent opening's receipt.
        const startOrdinary = async (
            seed: string,
            wait: () => Promise<unknown>,
            simulate?: () => Promise<unknown>
        ) => {
            const wallet = lowerWallet();
            const peer = getChecksumAddress(wallet.address);
            const transport = this.transport(peer);
            const profile = this.registerProfile(transport, peer);
            await stateManager.clearChannelId();
            stateManager.setStatus(Status.DISCOVERING);
            const service = new OpenChannelNegotiationService(this.p2pManager);
            const warn = sinon.spy(
                Reflect.get(service, "logger") as Logger,
                "warn"
            );
            const match = this.makeMatch(peer, seed, localAddress, "e1", "f1");
            const { outcome } = await this.startNegotiation(service, match);
            await service.acceptTerms(
                transport,
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge,
                this.encodeBalance(500, "0x5678")
            );
            const proposal = await buildOpenChannel(manager, {
                channelId: service.state.attempt!.channelId,
                salt: service.state.attempt!.salt,
                participants: [peer, localAddress],
                balances: [
                    { amount: 500n, data: "0x5678" },
                    { amount: 500n, data: "0x" }
                ],
                deadlineTimestamp: Clock.getTimeInSeconds() + 60,
                data: "0x"
            });
            const signed = await SignatureUtils.signOpenChannel(
                proposal,
                wallet
            );
            let sent = 0;
            manager.open = openStub<typeof manager.open>(async () => {
                sent += 1;
                return { wait };
            }, simulate);
            const accepting = service.acceptOpenProposal(
                transport,
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge,
                signed.encoded.toString(),
                signed.signature.toString()
            );
            return {
                peer,
                profile,
                transport,
                service,
                outcome,
                warn,
                accepting,
                sent: () => sent
            };
        };
        const submitOrdinary = async (
            ...args: Parameters<typeof startOrdinary>
        ) => {
            const started = await startOrdinary(...args);
            await started.accepting;
            return started;
        };
        const revert = (message: string, data?: string) =>
            Object.assign(new Error(message), { code: "CALL_EXCEPTION", data });
        const revertWarnings = (warn: sinon.SinonSpy) =>
            warn.args
                .filter(([message]) => message === "Our opening reverted")
                .map(([, metadata]) => metadata as Record<string, unknown>);
        const firstRejection = (settled: PromiseSettledResult<unknown>[]) => {
            const rejected = settled.find(
                (entry): entry is PromiseRejectedResult =>
                    entry.status === "rejected"
            );
            return rejected ? String(rejected.reason) : "";
        };

        // The sent terms can land until their deadline, so the attempt goes
        // on after the mined failure and ends at its expiry check.
        const ordinaryCapture = this.captureScheduledTasks();
        const ordinary = await submitOrdinary("96", async () => {
            throw minedFailure("ordinary receipt failure");
        }).finally(() => ordinaryCapture.restore());
        const ordinarySettled = await DetachedPromises.awaitAllAndClear();
        const ordinaryReceiptAttemptRetained = Boolean(
            ordinary.service.state.attempt
        );
        const ordinaryReceiptTransportClosed = ordinary.transport.isClosed;
        await this.expireOpening(ordinary.service, ordinaryCapture.scheduled);
        const ordinaryReceiptOutcome = (await ordinary.outcome).status;
        const ordinaryReceiptChannelCleared =
            String(stateManager.channelId) === ethers.ZeroHash;

        // The attempt ends at its payload expiry while its receipt is still
        // pending; the receipt then fails on an attempt that is no longer
        // current.
        const capture = this.captureScheduledTasks();
        let failStaleReceipt!: () => void;
        const staleWait = new Promise<void>((resolve) => {
            failStaleReceipt = resolve;
        });
        const stale = await submitOrdinary("97", async () => {
            await staleWait;
            throw minedFailure("stale receipt failure");
        }).finally(() => capture.restore());
        await this.expireOpening(stale.service, capture.scheduled);
        const staleReceiptExpiryOutcome = (await stale.outcome).status;
        failStaleReceipt();
        const staleSettled = await DetachedPromises.awaitAllAndClear();

        // The counterparty's deposit cannot be pulled: the simulation
        // reverts, so nothing is sent.
        const unfunded = await submitOrdinary(
            "98",
            async () => undefined,
            async () => {
                throw revert("simulated deposit failure");
            }
        );
        const unfundedSettled = await DetachedPromises.awaitAllAndClear();

        // The simulation reports the channel already open: nothing is sent and
        // the attempt goes on.
        const alreadyOpenData = new ethers.Interface([
            "error RaceConditionChannelAlreadyOpen(bytes32 channelId)"
        ]).encodeErrorResult("RaceConditionChannelAlreadyOpen", [
            ethers.ZeroHash
        ]);
        const simulatedOpen = await submitOrdinary(
            "99",
            async () => undefined,
            async () => {
                throw revert("simulated already open", alreadyOpenData);
            }
        );
        await DetachedPromises.awaitAllAndClear();
        // The signed attempt keeps observing the chain; end it here.
        const simulatedOpenAttemptRetained = Boolean(
            simulatedOpen.service.state.attempt
        );
        const simulatedOpenTransportClosed = simulatedOpen.transport.isClosed;
        await this.endNegotiation(simulatedOpen.service);

        // A simulation that fails without an answer of the chain is an
        // internal failure: it is reported as fatal (recorded here, so this
        // runtime stays up), and nothing is sent.
        const transientFatals: unknown[] = [];
        const originalToFatal = stateManager.toFatal;
        stateManager.toFatal = (error) => {
            transientFatals.push(error);
            return error;
        };
        const transient = await startOrdinary(
            "9c",
            async () => undefined,
            async () => {
                throw new Error("simulation transport failure");
            }
        );
        const transientRejection = await transient.accepting.then(
            () => "",
            (error: unknown) => errorMessage(error)
        );
        stateManager.toFatal = originalToFatal;
        await DetachedPromises.awaitAllAndClear();
        const transientAttemptRetained = Boolean(
            transient.service.state.attempt?.localOpeningSignatureIssued
        );
        await this.endNegotiation(transient.service);

        // A receipt wait that fails without proof is an internal failure: it is
        // left to the runtime's fatal handling.
        const unproven = await submitOrdinary("9d", async () => {
            throw new ChainReadFailedError(new Error("no node answered"));
        });
        const unprovenSettled = await DetachedPromises.awaitAllAndClear();
        const unprovenAttemptRetained = Boolean(unproven.service.state.attempt);
        await this.endNegotiation(unproven.service);

        // The attempt ends at its payload expiry while its simulation is in
        // flight: the passing simulation sends nothing for the ended attempt.
        const inFlightCapture = this.captureScheduledTasks();
        let passSimulation!: () => void;
        const simulationGate = new Promise<void>((resolve) => {
            passSimulation = resolve;
        });
        let enterSimulation!: () => void;
        const simulationEntered = new Promise<void>((resolve) => {
            enterSimulation = resolve;
        });
        const inFlight = await startOrdinary(
            "9a",
            async () => undefined,
            async () => {
                enterSimulation();
                await simulationGate;
            }
        );
        await simulationEntered;
        inFlightCapture.restore();
        await this.expireOpening(inFlight.service, inFlightCapture.scheduled);
        passSimulation();
        await inFlight.accepting;
        await DetachedPromises.awaitAllAndClear();

        // A targeted attempt whose simulation reverts while the target stays
        // unopened carries the revert to its connect call, unsent.
        const targetedUnfunded = await prepare("9b");
        let targetedUnfundedSent = 0;
        manager.open = openStub<typeof manager.open>(
            async () => {
                targetedUnfundedSent += 1;
                return { wait: async () => undefined };
            },
            async () => {
                throw revert("simulated targeted deposit failure");
            }
        );
        await targetedUnfunded.service.acceptOpenProposal(
            targetedUnfunded.transport,
            targetedUnfunded.match.attemptNonce,
            targetedUnfunded.match.selectorChallenge,
            targetedUnfunded.match.advertiserChallenge,
            targetedUnfunded.signed.encoded.toString(),
            targetedUnfunded.signed.signature.toString()
        );
        const targetedUnfundedSettled =
            await DetachedPromises.awaitAllAndClear();
        const targetedUnfundedOutcome = await targetedUnfunded.outcome;
        manager.open = originalOpen;

        return {
            signatureOutcome,
            signatureSubmitCalls,
            signaturePeerBlacklisted: signature.profile.isBlackListed,
            signatureAttemptCleared: !signature.service.state.attempt,
            signatureTargetRetained,
            signatureLookupBlockedBeforeRelease,
            receiptOutcome,
            receiptSubmitCalls,
            receiptPeerBlacklisted: receipt.profile.isBlackListed,
            receiptAttemptCleared: !receipt.service.state.attempt,
            receiptTargetRetained,
            detachedErrors: settled.filter(
                (entry) => entry.status === "rejected"
            ).length,
            unopenedReceiptOutcome,
            unopenedReceiptOutcomeError,
            unopenedReceiptError,
            unopenedReceiptWarnings: revertWarnings(unopenedReceiptWarn),
            unopenedReceiptPeerAddress: unopenedReceipt.peerAddress,
            unopenedReceiptPeerBlacklisted:
                unopenedReceipt.profile.isBlackListed,
            unopenedReceiptTargetRetained,
            ordinaryReceiptOutcome,
            ordinaryReceiptError: firstRejection(ordinarySettled),
            ordinaryReceiptWarnings: revertWarnings(ordinary.warn),
            ordinaryReceiptPeerAddress: ordinary.peer,
            ordinaryReceiptPeerBlacklisted: ordinary.profile.isBlackListed,
            ordinaryReceiptStrikes: this.strikesOf(ordinary.profile),
            ordinaryReceiptAttemptRetained,
            ordinaryReceiptTransportClosed,
            ordinaryReceiptChannelCleared,
            staleReceiptExpiryOutcome,
            staleReceiptAttemptCleared: !stale.service.state.attempt,
            staleReceiptError: firstRejection(staleSettled),
            staleReceiptWarnings: revertWarnings(stale.warn),
            staleReceiptPeerAddress: stale.peer,
            unfundedOutcome: (await unfunded.outcome).status,
            unfundedOpeningsSent: unfunded.sent(),
            unfundedError: firstRejection(unfundedSettled),
            unfundedWarnings: revertWarnings(unfunded.warn),
            unfundedPeerAddress: unfunded.peer,
            unfundedPeerBlacklisted: unfunded.profile.isBlackListed,
            unfundedStrikes: this.strikesOf(unfunded.profile),
            unfundedTransportClosed: unfunded.transport.isClosed,
            simulatedOpenAttemptRetained,
            simulatedOpenSent: simulatedOpen.sent(),
            simulatedOpenPeerBlacklisted: simulatedOpen.profile.isBlackListed,
            simulatedOpenTransportClosed,
            transientRejection,
            transientFatals: transientFatals.map(errorMessage),
            transientSent: transient.sent(),
            transientAttemptRetained,
            transientTransportClosed: transient.transport.isClosed,
            transientPeerBlacklisted: transient.profile.isBlackListed,
            transientStrikes: this.strikesOf(transient.profile),
            unprovenError: firstRejection(unprovenSettled),
            unprovenWarnings: revertWarnings(unproven.warn),
            unprovenAttemptRetained,
            unprovenPeerBlacklisted: unproven.profile.isBlackListed,
            unprovenStrikes: this.strikesOf(unproven.profile),
            inFlightOutcome: (await inFlight.outcome).status,
            inFlightSent: inFlight.sent(),
            targetedUnfundedOutcome: targetedUnfundedOutcome.status,
            targetedUnfundedOutcomeError:
                "error" in targetedUnfundedOutcome &&
                targetedUnfundedOutcome.error !== undefined
                    ? String(targetedUnfundedOutcome.error)
                    : "",
            targetedUnfundedSent,
            targetedUnfundedError: firstRejection(targetedUnfundedSettled),
            targetedUnfundedPeerBlacklisted:
                targetedUnfunded.profile.isBlackListed,
            targetedUnfundedStrikes: this.strikesOf(targetedUnfunded.profile)
        };
    }

    /**
     * This (higher) peer signs a real proposal of a fresh lower peer, and its
     * opening fails as `failure` says. Only the manager's `open` is stubbed.
     */
    public async probeOpeningDepositFailure(
        failure: OpeningDepositFailure
    ): Promise<OpeningDepositFailureProbe> {
        const { stateManager } = this.p2pManager;
        const manager = stateManager.stateChannelManagerContract;
        const own = getChecksumAddress(String(stateManager.signerAddress));
        let wallet = ethers.Wallet.createRandom();
        while (compareAddresses(wallet.address, own) >= 0)
            wallet = ethers.Wallet.createRandom();
        const peer = getChecksumAddress(wallet.address);
        const transport = this.transport(peer);
        const profile = this.registerProfile(transport, peer);
        await stateManager.clearChannelId();
        const isTargeted = failure.mode === "targeted";
        const channelId = `0x${"9e".repeat(32)}`;
        if (isTargeted) await stateManager.setChannelId(channelId);
        stateManager.setStatus(
            isTargeted ? Status.NOT_OPENED : Status.DISCOVERING
        );
        const service = new OpenChannelNegotiationService(this.p2pManager);
        const match = this.makeMatch(peer, "9f", own, "e1", "f1");
        const { outcome } = await this.startNegotiation(
            service,
            match,
            isTargeted ? { mode: "targeted", channelId } : {}
        );
        await service.acceptTerms(
            transport,
            match.attemptNonce,
            match.selectorChallenge,
            match.advertiserChallenge,
            this.encodeBalance(500, "0x5678")
        );
        const proposal = await buildOpenChannel(manager, {
            channelId: service.state.attempt!.channelId,
            salt: service.state.attempt!.salt,
            participants: [peer, own],
            balances: [
                { amount: 500n, data: "0x5678" },
                { amount: 500n, data: "0x" }
            ],
            deadlineTimestamp: Clock.getTimeInSeconds() + 60,
            data: "0x"
        });
        const signed = await SignatureUtils.signOpenChannel(proposal, wallet);

        let sent = 0;
        let failReceipt!: () => void;
        const receiptGate = new Promise<void>((resolve) => {
            failReceipt = resolve;
        });
        const originalOpen = manager.open;
        manager.open = openStub<typeof manager.open>(
            async () => {
                sent += 1;
                if (failure.attemptEnds === "duringSend")
                    await this.endNegotiation(service);
                return {
                    wait: async () => {
                        await receiptGate;
                        throw Object.assign(new Error("mined failure"), {
                            code: "CALL_EXCEPTION",
                            receipt: { status: 0 }
                        });
                    }
                };
            },
            async () => {
                const isBeforeSend = sent === 0;
                if (isBeforeSend && failure.attemptEnds === "duringSimulation")
                    await this.endNegotiation(service);
                if (failure.step === "mined" && isBeforeSend) return;
                if (failure.named === "none") return;
                if (failure.named === "alreadyOpen")
                    throw Object.assign(new Error("already open"), {
                        code: "CALL_EXCEPTION",
                        data: new ethers.Interface(errorAbis).encodeErrorResult(
                            "RaceConditionChannelAlreadyOpen",
                            [proposal.channelId]
                        )
                    });
                const participant = failure.named === "peer" ? peer : own;
                throw Object.assign(new Error("deposit failure"), {
                    code: "CALL_EXCEPTION",
                    data: new ethers.Interface(errorAbis).encodeErrorResult(
                        "ErrorJoinChannelAtomicFailure",
                        [participant === peer ? 0 : 1, participant, "0x"]
                    )
                });
            }
        );
        const capture = this.captureScheduledTasks();
        try {
            await service.acceptOpenProposal(
                transport,
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge,
                signed.encoded.toString(),
                signed.signature.toString()
            );
            if (failure.attemptEnds === "afterSend")
                await this.endNegotiation(service);
            failReceipt();
            const settled = await DetachedPromises.awaitAllAndClear();
            const attempt = service.state.attempt;
            const isPending =
                attempt !== undefined &&
                attempt.channelId === String(stateManager.channelId);
            const transportClosed = transport.isClosed;
            if (isPending) await this.expireOpening(service, capture.scheduled);
            const { status } = await outcome;
            return {
                sent,
                ...(isPending
                    ? { outcome: "pending", outcomeAtDeadline: status }
                    : { outcome: status }),
                standing: profile.isBlackListed
                    ? "blacklisted"
                    : this.p2pManager.isSuspended(peer)
                      ? "suspended"
                      : this.strikesOf(profile) > 0
                        ? "struck"
                        : "clean",
                transportClosed,
                detachedErrors: settled.filter(
                    ({ status }) => status === "rejected"
                ).length
            };
        } finally {
            capture.restore();
            manager.open = originalOpen;
            await this.endNegotiation(service);
            if (!transport.isClosed)
                this.p2pManager.disconnectConnection(
                    transport,
                    DisconnectPolicy.ALLOW
                );
        }
    }

    /**
     * The peer repeats its terms, and sends a second proposal, while the first
     * ones still run. A conflicting proposal has another deadline.
     */
    public async probeOverlappingNegotiationMessages(
        secondProposal: "same" | "conflicting"
    ): Promise<OverlappingNegotiationProbe> {
        const stateManager = this.p2pManager.stateManager;
        const manager = stateManager.stateChannelManagerContract;
        const own = getChecksumAddress(String(stateManager.signerAddress));
        let wallet = ethers.Wallet.createRandom();
        while (compareAddresses(wallet.address, own) >= 0)
            wallet = ethers.Wallet.createRandom();
        const peer = getChecksumAddress(wallet.address);
        const transport = this.transport(peer);
        const profile = this.registerProfile(transport, peer);
        await stateManager.clearChannelId();
        stateManager.setStatus(Status.DISCOVERING);
        const service = new OpenChannelNegotiationService(this.p2pManager);
        const match = this.makeMatch(peer, "9e", own, "e1", "f1");
        await this.startNegotiation(service, match);
        const terms = () =>
            service.acceptTerms(
                transport,
                match.attemptNonce,
                match.selectorChallenge,
                match.advertiserChallenge,
                this.encodeBalance(500, "0x5678")
            );
        let sent = 0;
        const originalOpen = manager.open;
        manager.open = openStub<typeof manager.open>(async () => {
            sent += 1;
            return { wait: async () => undefined };
        });
        // the first terms wait at their channel selection
        const selectAttemptChannel =
            service["selectAttemptChannel"].bind(service);
        let releaseFirstTerms!: () => void;
        const firstTermsGate = new Promise<void>((resolve) => {
            releaseFirstTerms = resolve;
        });
        let selections = 0;
        service["selectAttemptChannel"] = async (attempt) => {
            const isFirst = selections++ === 0;
            await selectAttemptChannel(attempt);
            if (isFirst) await firstTermsGate;
        };
        try {
            const firstTerms = terms();
            while (selections === 0) await settleCallbacks();
            await terms();
            const attempt = service.state.attempt!;
            const deadline = Clock.getTimeInSeconds() + 60;
            const propose = async (deadlineTimestamp: Timestamp) => {
                const signed = await SignatureUtils.signOpenChannel(
                    await buildOpenChannel(manager, {
                        channelId: attempt.channelId,
                        salt: attempt.salt,
                        participants: [peer, own],
                        balances: [
                            { amount: 500n, data: "0x5678" },
                            { amount: 500n, data: "0x" }
                        ],
                        deadlineTimestamp,
                        data: "0x"
                    }),
                    wallet
                );
                return () =>
                    service.acceptOpenProposal(
                        transport,
                        match.attemptNonce,
                        match.selectorChallenge,
                        match.advertiserChallenge,
                        signed.encoded.toString(),
                        signed.signature.toString()
                    );
            };
            const first = await propose(deadline);
            const second = await propose(
                secondProposal === "same" ? deadline : deadline + 5
            );
            await Promise.allSettled([first(), second()]);
            const armedDeadline = attempt.timeoutHandle;
            releaseFirstTerms();
            await firstTerms;
            return {
                openingsSent: sent,
                peerBlacklisted: profile.isBlackListed,
                deadlineReadStaysArmed:
                    armedDeadline !== undefined &&
                    attempt.timeoutHandle === armedDeadline
            };
        } finally {
            releaseFirstTerms();
            manager.open = originalOpen;
            await this.endNegotiation(service);
            if (!transport.isClosed)
                this.p2pManager.disconnectConnection(
                    transport,
                    DisconnectPolicy.ALLOW
                );
        }
    }

    /** Records every task scheduled while the capture is active. */
    private captureScheduledTasks(): {
        scheduled: ScheduledTaskCapture[];
        restore: () => void;
    } {
        const timeoutManager = this.p2pManager.stateManager.timeoutManager;
        const originalScheduleTask =
            timeoutManager.scheduleTask.bind(timeoutManager);
        const scheduled: ScheduledTaskCapture[] = [];
        timeoutManager.scheduleTask = ((task, delayMs, taskName) => {
            const handle = originalScheduleTask(task, delayMs, taskName);
            scheduled.push({ taskName, task, handle });
            return handle;
        }) as typeof timeoutManager.scheduleTask;
        return {
            scheduled,
            restore: () => {
                timeoutManager.scheduleTask = originalScheduleTask;
            }
        };
    }

    /**
     * The shared end of a handshake probe: read the peer's standing under
     * `key`, cancel the acknowledgement timer the probe left armed, and
     * release the transport when the checked path did not close it.
     */
    private finishHandshakeProbe(
        transport: HolepunchTransport,
        key: string,
        scheduled: ScheduledTaskCapture[]
    ): {
        closed: boolean;
        strikes: number;
        suspended: boolean;
        blacklisted: boolean;
    } {
        const standing = {
            closed: transport.isClosed,
            strikes: this.p2pManager.profileManager.getStrikes(key),
            suspended: this.p2pManager.isSuspended(key),
            blacklisted:
                this.p2pManager.profileManager.getProfileByTransport(transport)
                    ?.isBlackListed ?? false
        };
        this.cancelHandshakeAckTimeouts(scheduled);
        if (!transport.isClosed) {
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.ALLOW
            );
        }
        return standing;
    }

    /** A probe transport never acks, so its real timer must not fire later. */
    private cancelHandshakeAckTimeouts(
        scheduled: ScheduledTaskCapture[]
    ): void {
        const timeoutManager = this.p2pManager.stateManager.timeoutManager;
        for (const entry of scheduled) {
            if (
                entry.taskName ===
                InitHandshakeService.HANDSHAKE_ACK_TIMEOUT_TASK
            ) {
                timeoutManager.cancelTask(entry.handle);
            }
        }
    }

    private async settleMicrotasks(): Promise<void> {
        for (let tick = 0; tick < 10; tick++) await Promise.resolve();
    }

    /**
     * Starts the local handshake toward `transport`, reads the challenge it
     * wrote to `socket`, and injects the peer's answer as `wallet` would sign
     * it. The initiator's checks then run on the real response path.
     */
    private async answerHandshakeRequest(
        transport: HolepunchTransport,
        socket: RecordingHolepunchSocket,
        wallet: ethers.HDNodeWallet,
        kind: HandshakeResponseTimingKind,
        offsetSeconds: number
    ): Promise<void> {
        this.p2pManager.localRpc.initHandshakeService.initHandshake(transport);
        let request:
            | { requestId?: string; method?: string; params?: unknown[] }
            | undefined;
        for (let tick = 0; tick < 10 && !request; tick++) {
            await Promise.resolve();
            request = socket.writes
                .map(
                    (frame) =>
                        JSON.parse(frame) as {
                            requestId?: string;
                            method?: string;
                            params?: unknown[];
                        }
                )
                .find((frame) => frame.method === "onInitHandshakeRequest");
        }
        if (!request?.requestId || !Array.isArray(request.params)) {
            throw new Error("Handshake request was not written to the socket");
        }
        const [challengeHash, initTime] = request.params as [string, number];
        const signature = await wallet.signMessage(
            InitHandshakeService.buildHandshakeChallengeMessage(challengeHash)
        );
        const response =
            kind === "rejected"
                ? {
                      rpcResponse: true,
                      requestId: request.requestId,
                      ok: false,
                      error: "handshake refused"
                  }
                : {
                      rpcResponse: true,
                      requestId: request.requestId,
                      ok: true,
                      result: {
                          signature,
                          responseTime:
                              kind === "responseSkew"
                                  ? initTime + offsetSeconds
                                  : initTime,
                          preferredTransport: TransportType.HOLEPUNCH
                      }
                  };
        const originalClock = Clock.getTimeInSeconds;
        if (kind === "roundTrip") {
            Clock.getTimeInSeconds = () => initTime + offsetSeconds;
        }
        try {
            await this.p2pManager.rpcRouter.onRpc(
                JSON.stringify(response),
                transport
            );
            await this.settleMicrotasks();
        } finally {
            Clock.getTimeInSeconds = originalClock;
        }
    }

    /** Strikes this manager holds against the profile's identity. */
    private strikesOf(profile: PeerProfile | undefined): number {
        const key = profile
            ? this.p2pManager.profileManager.profileKey(profile)
            : undefined;
        return key ? this.p2pManager.profileManager.getStrikes(key) : 0;
    }

    private async startNegotiation(
        service: OpenChannelNegotiationService,
        match: LobbyMatch,
        options: MatchedNegotiationOptions = {}
    ): Promise<{ outcome: Promise<NegotiationOutcome> }> {
        const outcome = service.initMatchedNegotiation(match, options);
        // Initialization awaits a chain read; give it real time, and surface
        // its own failure instead of a bare timeout.
        let failure: unknown;
        let settled = false;
        outcome.then(
            () => {
                settled = true;
            },
            (error: unknown) => {
                failure = error;
                settled = true;
            }
        );
        for (let attempt = 0; attempt < 500; attempt += 1) {
            if (service.state.attempt) return { outcome };
            if (settled) break;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error(
            `Negotiation attempt did not initialize${failure ? `: ${errorMessage(failure)}` : ""}`
        );
    }

    private encodeBalance(amount: bigint | number, data = "0x"): string {
        return String(Codec.encode({ amount, data }, Type.Balance));
    }
}
