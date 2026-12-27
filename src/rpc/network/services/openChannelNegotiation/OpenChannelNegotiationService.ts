import {
    DEFAULT_JOIN_AMOUNT,
    OPEN_CHANNEL_DEADLINE_SECONDS,
    OPEN_CHANNEL_MIN_REMAINING_SECONDS,
    compareAddresses,
    deriveNegotiatedChannel,
    getOpenChannelProposalMismatch,
    openChannelJoins,
    type Address,
    type OpeningTerms
} from "./OpenChannelNegotiationHelpers";
import OpenChannelNegotiationRpcMethods, {
    type OpenChannelNegotiationP2PManager
} from "./OpenChannelNegotiationRpcMethods";
import Clock from "@/Clock";
import { DisconnectPolicy } from "@/DisconnectPolicy";

import {
    isExecutionFailure,
    isRevert
} from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import {
    DeferredAdmissionGuard,
    HandshakeCompletedGuard,
    type DeferredAdmissionPolicy
} from "@/rpc/network/guards";
import type {
    LobbyMatch,
    LobbyJoinResult
} from "@/rpc/network/services/lobbyMatching/LobbyMatchingTypes";
import type Rpc from "@/rpc/Rpc";
import type NetworkTransport from "@/transport/NetworkTransport";
import { Status } from "@/types";
import type { Bytes, ChannelId, Hash, Timestamp } from "@/types/types";
import {
    Codec,
    DetachedPromises,
    EventBarrier,
    SignatureUtils,
    Type,
    getChecksumAddress,
    isProvenSubmissionFailure,
    tryDecodeCustomError
} from "@/utils";
import { requireBytes32 } from "@/utils/bytes32";
import { channelKey } from "@/utils/channelKey";
import { errorMessage } from "@/utils/errorMessage";
import type {
    BalanceStruct,
    OpenChannelStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ethers, ZeroHash, type BytesLike } from "ethers";

type MatchedAttempt = LobbyMatch & {
    mode: NegotiationMode;
    channelId: string;
    /** The opening salt; zero for a chosen channel ID, which has none. */
    salt: string;
    peerAddress: Address;
    myBalance: BalanceStruct;
    theirBalance?: BalanceStruct;
    acceptedProposal?: {
        encodedOpenChannel: string;
        lowerSignature: string;
        higherSignature: string;
    };
    localOpeningSignatureIssued: boolean;
    proposalRequestInFlight: boolean;
    openingSubmissionStarted: boolean;
    observedOpenHandoff: boolean;
    /** This runtime's ChannelOpened handling (genesis install) finished. */
    ownGenesisInstalled: boolean;
    classifyObservedOpening?: Promise<void>;
    timeoutHandle?: ReturnType<typeof setTimeout>;
    unsubscribeDisconnected?: () => void;
    unsubscribeChannelOpened?: () => void;
    outcomePromise: Promise<NegotiationOutcome>;
    resolveOutcome: (outcome: NegotiationOutcome) => void;
};

export type NegotiationOutcome =
    | { status: "opened"; result: LobbyJoinResult }
    | { status: "observed-target-open"; channelId: string }
    /**
     * `error` is set only when a targeted attempt's own opening failed while
     * the target stayed unopened; the connect call rethrows it.
     */
    | { status: "retry" | "targeted-failed"; error?: unknown };

export type NegotiationMode = "ordinary" | "targeted";

const OPEN_GAS_LIMIT = 3_000_000;

/** What `open` takes: the encoded terms with both peers' signatures. */
type SignedOpening = readonly [
    encodedOpenChannel: string,
    lowerSignature: string,
    higherSignature: string
];

export type MatchedNegotiationOptions = {
    mode?: NegotiationMode;
    balance?: BalanceStruct;
    channelId?: string;
};

export type NegotiationState = {
    myBalance: BalanceStruct;
    attempt?: MatchedAttempt;
    channelOpened: boolean;
};

class NegotiationAdmissionPolicy implements DeferredAdmissionPolicy {
    constructor(
        private readonly service: OpenChannelNegotiationService,
        private readonly readiness: EventBarrier
    ) {}

    isReady(rpc: Rpc, transport: NetworkTransport): boolean {
        return this.service.isRpcAdmitted(rpc, transport);
    }

    canDefer(_rpc: Rpc, transport: NetworkTransport): boolean {
        return (
            !!transport.peerAddress &&
            this.service.p2pManager.localRpc.lobbyMatchingService.ownsNegotiationPeer(
                transport
            ) &&
            !this.service.state.attempt
        );
    }

    async waitUntilReady(
        transport: NetworkTransport,
        timeoutMs: number
    ): Promise<boolean> {
        try {
            await this.readiness.waitFor(
                () => !!this.service.state.attempt && !transport.isClosed,
                {
                    timeoutMs,
                    timeoutMessage: "Matched negotiation was not initialized",
                    label: "OpenChannelNegotiation deferred admission"
                }
            );
            return true;
        } catch {
            return false;
        }
    }

    onRejected(_rpc: Rpc, transport: NetworkTransport): void {
        this.service.rejectProtocolTransport(transport);
    }

    onExpired(_rpc: Rpc, transport: NetworkTransport): void {
        this.service.rejectProtocolTransport(transport);
    }
}

export default class OpenChannelNegotiationService extends ANetworkRpcService<
    OpenChannelNegotiationRpcMethods,
    OpenChannelNegotiationP2PManager
> {
    public state: NegotiationState = {
        myBalance: { amount: DEFAULT_JOIN_AMOUNT, data: "0x" },
        channelOpened: false
    };
    private readonly readiness: EventBarrier;

    constructor(p2pManager: OpenChannelNegotiationP2PManager) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "OpenChannelNegotiationService"
            })
        );
        this.readiness = new EventBarrier(this.logger);
        this.guards = [
            new HandshakeCompletedGuard(this),
            new DeferredAdmissionGuard(
                this,
                new NegotiationAdmissionPolicy(this, this.readiness)
            )
        ];
    }

    public createRPCMethods(
        transport: NetworkTransport
    ): OpenChannelNegotiationRpcMethods {
        return new OpenChannelNegotiationRpcMethods(transport, this);
    }

    /**
     * Application opening data placed in `OpenChannel.data` and handed to the
     * consumer facet's genesis hook, which every participant and observer
     * runs locally. The default root opens with no data. The data goes on
     * chain, so it must not carry the genesis state: a custom root overrides
     * this only for a value that the hook cannot take from the joins or from
     * its own code, or to prepare its runtime: both peers await this before
     * they sign. The result
     * MUST be a pure function of the agreed channel, participants, and
     * balances, because the lower address builds the proposal with it and the
     * higher address rebuilds it independently and rejects any proposal whose
     * data differs.
     */
    protected async buildOpeningData(
        _terms: Pick<
            OpenChannelStruct,
            "channelId" | "participants" | "balances"
        >
    ): Promise<BytesLike> {
        return "0x";
    }

    public async initMatchedNegotiation(
        match: LobbyMatch,
        options: MatchedNegotiationOptions = {}
    ): Promise<NegotiationOutcome> {
        if (this.state.attempt) {
            throw new Error("A matched negotiation is already active");
        }
        const me = this.p2pManager.stateManager.checksumSignerAddress;
        const peer = getChecksumAddress(match.peerAddress);
        if (peer === me) throw new Error("Cannot negotiate with self");
        const mode = options.mode ?? "ordinary";
        const balance = options.balance ?? {
            amount: DEFAULT_JOIN_AMOUNT,
            data: "0x"
        };
        await this.p2pManager.stateManager.diamondStateMachine.requirePositiveBalance(
            balance,
            "local opening balance"
        );
        this.state.myBalance = balance;
        const { channelId, salt } =
            mode === "targeted"
                ? {
                      channelId: this.requireTargetChannelId(options.channelId),
                      salt: ethers.ZeroHash
                  }
                : deriveNegotiatedChannel(match);
        // only this attempt can open a negotiated ID; a target may be open
        if (mode === "targeted") {
            const [isTargetOpen] =
                await this.p2pManager.stateManager.stateChannelManagerContract.isChannelOpen(
                    channelId
                );
            if (isTargetOpen)
                return { status: "observed-target-open", channelId };
        }

        const profile =
            this.p2pManager.profileManager.getProfileByEvmAddress(peer);
        if (!profile) throw new Error("Matched peer is not connected");
        let resolveOutcome!: (outcome: NegotiationOutcome) => void;
        const outcomePromise = new Promise<NegotiationOutcome>((resolve) => {
            resolveOutcome = resolve;
        });
        const attempt: MatchedAttempt = {
            ...match,
            mode,
            peerAddress: peer,
            channelId,
            salt,
            myBalance: balance,
            localOpeningSignatureIssued: false,
            proposalRequestInFlight: false,
            openingSubmissionStarted: false,
            observedOpenHandoff: false,
            ownGenesisInstalled: false,
            outcomePromise,
            resolveOutcome
        };
        attempt.unsubscribeDisconnected = profile.onDisconnected(() =>
            this.onCommittedPeerDisconnected(attempt)
        );
        this.state.attempt = attempt;
        // Reuse the runtime's accepted, deduplicated chain-event pipeline.
        // A second ethers subscription here would duplicate filtering,
        // replay, ordering, and lifecycle cleanup already owned by
        // StateChannelEventListener and EventSyncService.
        attempt.unsubscribeChannelOpened =
            this.p2pManager.stateManager.events.on(
                "eventHandler",
                "onChannelOpened",
                (openedChannelId) =>
                    this.observeChannelOpened(String(openedChannelId))
            );
        this.state.channelOpened = false;
        void this.readiness.signal();

        if (compareAddresses(me, peer) < 0) {
            DetachedPromises.observeFatal(
                this.runLowerAddressNegotiation(attempt)
            );
        } else {
            this.startInitiatorDeadline(attempt);
        }
        return attempt.outcomePromise;
    }

    /** Whether an opening attempt of `channelId` is live (not yet ended). */
    public hasLiveAttempt(channelId: ChannelId): boolean {
        const attempt = this.state.attempt;
        return (
            attempt !== undefined &&
            channelKey(attempt.channelId) === channelKey(channelId)
        );
    }

    private observeChannelOpened(channelId: string): void {
        const attempt = this.state.attempt;
        if (!attempt || attempt.channelId !== channelId) return;
        this.state.channelOpened = true;
        attempt.ownGenesisInstalled = true;
        attempt.classifyObservedOpening = this.classifyObservedOpening(attempt);
    }

    public isRpcAdmitted(rpc: Rpc, transport: NetworkTransport): boolean {
        return (
            this.findCommittedAttempt(
                transport,
                rpc.params[0],
                rpc.params[1],
                rpc.params[2]
            ) !== undefined
        );
    }

    public async acceptTerms(
        transport: NetworkTransport,
        attemptNonce: string,
        selectorChallenge: string,
        advertiserChallenge: string,
        encodedBalance: string
    ): Promise<{ encodedBalance: string }> {
        const attempt = this.requireAttempt(
            transport,
            attemptNonce,
            selectorChallenge,
            advertiserChallenge
        );
        let balance: BalanceStruct;
        try {
            balance = Codec.decode(encodedBalance, Type.Balance);
            await this.p2pManager.stateManager.diamondStateMachine.requirePositiveBalance(
                balance,
                "remote opening balance"
            );
        } catch {
            this.protocolFailure(attempt, "invalid opening balance");
            throw new Error("Invalid opening balance");
        }
        // a call that overlaps this one can accept its terms during the wait
        await this.selectAttemptChannel(attempt);
        if (attempt.theirBalance !== undefined) {
            if (!this.balancesMatch(attempt.theirBalance, balance)) {
                this.protocolFailure(attempt, "conflicting opening balance");
                throw new Error("Conflicting opening balance");
            }
            return {
                encodedBalance: String(
                    Codec.encode(attempt.myBalance, Type.Balance)
                )
            };
        }
        attempt.theirBalance = balance;
        this.clearAttemptTimeout(attempt);
        return {
            encodedBalance: String(
                Codec.encode(attempt.myBalance, Type.Balance)
            )
        };
    }

    public async acceptOpenProposal(
        transport: NetworkTransport,
        attemptNonce: string,
        selectorChallenge: string,
        advertiserChallenge: string,
        encodedOpenChannel: string,
        lowerSignature: string
    ): Promise<{ status: "submitted" }> {
        const attempt = this.requireAttempt(
            transport,
            attemptNonce,
            selectorChallenge,
            advertiserChallenge
        );
        const peer = attempt.peerAddress;
        const me = this.p2pManager.stateManager.checksumSignerAddress;
        if (
            compareAddresses(me, peer) < 0 ||
            attempt.theirBalance === undefined
        ) {
            this.protocolFailure(attempt, "proposal arrived in invalid state");
            throw new Error("Proposal arrived in invalid state");
        }
        if (
            this.isAcceptedProposal(attempt, encodedOpenChannel, lowerSignature)
        )
            return { status: "submitted" };

        const { participants, balances, lower } =
            this.getParticipantsAndBalances(attempt);
        let expectedData: BytesLike;
        try {
            expectedData = await this.buildOpeningData({
                channelId: attempt.channelId,
                participants,
                balances
            });
        } catch (error) {
            // A local failure to derive the terms is not the peer's fault.
            await this.clearAttempt(
                attempt,
                `opening data unavailable: ${errorMessage(error)}`,
                this.failureOutcome(attempt)
            );
            throw new Error("Opening data unavailable");
        }
        if (this.state.attempt !== attempt) {
            return { status: "submitted" };
        }
        let decoded: OpenChannelStruct;
        let recovered: Address;
        try {
            decoded = Codec.decode(
                encodedOpenChannel,
                Type.OpenChannel
            ) as OpenChannelStruct;
            recovered = getChecksumAddress(
                SignatureUtils.getSignerAddress(
                    encodedOpenChannel,
                    lowerSignature
                ).toString()
            );
        } catch {
            this.protocolFailure(attempt, "malformed open proposal");
            throw new Error("Malformed open proposal");
        }
        if (recovered !== lower) {
            this.protocolFailure(attempt, "invalid lower signature");
            throw new Error("Invalid lower signature");
        }
        const nowSeconds = Clock.getTimeInSeconds();
        const mismatch = getOpenChannelProposalMismatch(
            decoded,
            {
                channelId: attempt.channelId,
                salt: attempt.salt,
                participants,
                balances,
                data: expectedData
            },
            {
                minSeconds: nowSeconds + OPEN_CHANNEL_MIN_REMAINING_SECONDS,
                maxSeconds: nowSeconds + OPEN_CHANNEL_DEADLINE_SECONDS * 2
            }
        );
        if (mismatch) {
            this.protocolFailure(attempt, `proposal mismatch: ${mismatch}`);
            throw new Error(`Proposal mismatch: ${mismatch}`);
        }
        const genesisStateHash = await this.deriveSignableGenesisHash(attempt, {
            channelId: attempt.channelId,
            salt: attempt.salt,
            participants,
            balances,
            deadlineTimestamp: decoded.deadlineTimestamp,
            data: expectedData
        });
        if (genesisStateHash === undefined)
            throw new Error("Genesis hook rejects the opening terms");
        if (this.state.attempt !== attempt) {
            return { status: "submitted" };
        }
        if (ethers.hexlify(decoded.genesisStateHash) !== genesisStateHash) {
            this.protocolFailure(attempt, "genesis state hash mismatch");
            throw new Error("Genesis state hash mismatch");
        }

        const { signature } = await SignatureUtils.signOpenChannel(
            decoded,
            this.p2pManager.stateManager.signer
        );
        if (this.state.channelOpened) {
            await attempt.classifyObservedOpening;
        }
        if (
            this.state.attempt !== attempt ||
            attempt.observedOpenHandoff ||
            // a call that overlaps this one sends the opening
            this.isAcceptedProposal(attempt, encodedOpenChannel, lowerSignature)
        ) {
            return { status: "submitted" };
        }
        attempt.localOpeningSignatureIssued = true;
        attempt.acceptedProposal = {
            encodedOpenChannel,
            lowerSignature,
            higherSignature: signature.toString()
        };
        this.scheduleDeadlineObservation(
            attempt,
            Number(decoded.deadlineTimestamp)
        );
        attempt.openingSubmissionStarted = true;
        const opening: SignedOpening = [
            encodedOpenChannel,
            lowerSignature,
            attempt.acceptedProposal.higherSignature
        ];
        try {
            // An opening that reverts in simulation would revert when mined,
            // at this node's cost: it is not sent.
            const revert = await this.simulateOpening(...opening);
            if (revert !== undefined) {
                if (this.isAlreadyOpen(revert)) throw revert;
                this.closeUnfundedPeer(
                    attempt,
                    revert,
                    DisconnectPolicy.SUSPEND
                );
                await this.ownOpeningFailed(attempt, revert);
                // Nothing was sent, so the attempt can end now. A new peer
                // would meet the same failure of our own deposit: that
                // attempt waits for its deadline read.
                if (
                    this.getUnfundedParticipant(revert) !==
                    this.p2pManager.stateManager.checksumSignerAddress
                )
                    await this.clearAttempt(
                        attempt,
                        "opening simulation failed",
                        this.failureOutcome(attempt)
                    );
                return { status: "submitted" };
            }
            if (this.state.attempt !== attempt || attempt.observedOpenHandoff) {
                return { status: "submitted" };
            }
            const tx = await this.submitOpening(...opening);
            // also for an attempt that ended meanwhile: the failure may be
            // the peer's fault
            DetachedPromises.collect(
                this.observeOpeningReceipt(attempt, tx, opening)
            );
        } catch (error) {
            if (this.isAlreadyOpen(error)) {
                if (attempt.mode === "targeted") {
                    await this.completeObservedTargetOpen(attempt);
                } else {
                    this.protocolFailure(
                        attempt,
                        "ordinary negotiated channel opened before submission"
                    );
                }
            } else {
                throw error;
            }
        }
        return { status: "submitted" };
    }

    public acceptAbort(
        transport: NetworkTransport,
        attemptNonce: string,
        selectorChallenge: string,
        advertiserChallenge: string,
        reason: string
    ): void {
        const attempt = this.requireAttempt(
            transport,
            attemptNonce,
            selectorChallenge,
            advertiserChallenge
        );
        this.remoteAbort(attempt, `remote abort: ${reason}`);
    }

    public rejectProtocolTransport(transport: NetworkTransport): void {
        const profile =
            this.p2pManager.profileManager.getProfileByTransport(transport);
        if (
            transport.isClosed ||
            (profile && !profile.hasLiveTransport(transport))
        ) {
            return;
        }
        this.p2pManager.disconnectConnection(
            transport,
            DisconnectPolicy.BLACKLIST
        );
    }

    /**
     * Whether the attempt already accepted this proposal. A different one
     * after it is the peer's fault: it is punished, and this throws.
     */
    private isAcceptedProposal(
        attempt: MatchedAttempt,
        encodedOpenChannel: string,
        lowerSignature: string
    ): boolean {
        const accepted = attempt.acceptedProposal;
        if (!accepted) return false;
        if (
            accepted.encodedOpenChannel !== encodedOpenChannel ||
            accepted.lowerSignature !== lowerSignature
        ) {
            this.protocolFailure(attempt, "conflicting open proposal");
            throw new Error("Conflicting open proposal");
        }
        return true;
    }

    /**
     * The hash of the genesis the consumer facet's hook derives for `terms`,
     * or `undefined` when the hook rejects them; without a hash the attempt
     * ends. A hook that fails to run is this runtime's own (fatal)
     * failure, with no blame for the peer.
     */
    private async deriveSignableGenesisHash(
        attempt: MatchedAttempt,
        terms: OpeningTerms
    ): Promise<Hash | undefined> {
        let encodedGenesisState: Bytes | undefined;
        try {
            encodedGenesisState =
                await this.p2pManager.stateManager.diamondStateMachine.deriveGenesisState(
                    openChannelJoins(terms),
                    terms.data
                );
        } catch (error) {
            const fatal = this.p2pManager.stateManager.toFatal(error);
            await this.clearAttempt(
                attempt,
                "the genesis hook failed to run",
                this.failureOutcome(attempt)
            );
            throw fatal;
        }
        if (encodedGenesisState !== undefined)
            return ethers.keccak256(encodedGenesisState);
        await this.rejectTerms(attempt);
        return undefined;
    }

    /**
     * The genesis hook rejects the agreed terms. Neither peer is proven wrong,
     * but the same two peers would agree the same terms again, so an ordinary
     * match bars the peer for this session, with no verdict. A targeted
     * attempt never rematches on its own and bars nobody.
     */
    private async rejectTerms(attempt: MatchedAttempt): Promise<void> {
        const reason = "no genesis derives from the opening terms";
        if (this.state.attempt === attempt && attempt.mode === "ordinary")
            this.closeAttemptPeer(attempt, DisconnectPolicy.SUSPEND, reason);
        await this.clearAttempt(attempt, reason, this.failureOutcome(attempt));
    }

    private async runLowerAddressNegotiation(
        attempt: MatchedAttempt
    ): Promise<void> {
        try {
            const terms = await this.remoteRpc.openChannelNegotiationService
                .exchangeTerms(
                    attempt.attemptNonce,
                    attempt.selectorChallenge,
                    attempt.advertiserChallenge,
                    String(Codec.encode(attempt.myBalance, Type.Balance))
                )
                .request(attempt.peerAddress, {
                    timeoutMs:
                        this.p2pManager.stateManager.timeConfig.agreementTime *
                        2 *
                        1000
                });
            if (this.state.attempt !== attempt) return;
            let theirBalance: BalanceStruct;
            try {
                theirBalance = Codec.decode(terms.encodedBalance, Type.Balance);
                await this.p2pManager.stateManager.diamondStateMachine.requirePositiveBalance(
                    theirBalance,
                    "remote opening balance"
                );
            } catch {
                this.protocolFailure(attempt, "invalid opening balance");
                return;
            }
            attempt.theirBalance = theirBalance;
            const { participants, balances } =
                this.getParticipantsAndBalances(attempt);
            let data: BytesLike;
            try {
                // the ID is selected only once the exchanged terms validate
                await this.selectAttemptChannel(attempt);
                data = await this.buildOpeningData({
                    channelId: attempt.channelId,
                    participants,
                    balances
                });
            } catch (error) {
                // A local failure to select the channel or derive the terms is
                // not the peer's fault.
                await this.clearAttempt(
                    attempt,
                    `opening terms unavailable: ${errorMessage(error)}`,
                    this.failureOutcome(attempt)
                );
                return;
            }
            if (this.state.attempt !== attempt) return;
            const deadlineTimestamp =
                Clock.getTimeInSeconds() + OPEN_CHANNEL_DEADLINE_SECONDS;
            const openingTerms: OpeningTerms = {
                channelId: attempt.channelId,
                salt: attempt.salt,
                participants,
                balances,
                deadlineTimestamp,
                data
            };
            const genesisStateHash = await this.deriveSignableGenesisHash(
                attempt,
                openingTerms
            );
            if (genesisStateHash === undefined) return;
            if (this.state.attempt !== attempt) return;
            const openChannel: OpenChannelStruct = {
                ...openingTerms,
                genesisStateHash
            };
            const { encoded, signature } = await SignatureUtils.signOpenChannel(
                openChannel,
                this.p2pManager.stateManager.signer
            );
            attempt.localOpeningSignatureIssued = true;
            this.scheduleDeadlineObservation(attempt, deadlineTimestamp);
            attempt.proposalRequestInFlight = true;
            await this.remoteRpc.openChannelNegotiationService
                .openProposal(
                    attempt.attemptNonce,
                    attempt.selectorChallenge,
                    attempt.advertiserChallenge,
                    encoded.toString(),
                    signature.toString()
                )
                .request(attempt.peerAddress, {
                    timeoutMs:
                        this.p2pManager.stateManager.timeConfig.agreementTime *
                        2 *
                        1000
                });
            attempt.proposalRequestInFlight = false;
            if (this.state.attempt === attempt && this.state.channelOpened) {
                await this.classifyObservedOpening(attempt);
            }
        } catch (error) {
            attempt.proposalRequestInFlight = false;
            if (this.state.attempt === attempt) {
                if (this.state.channelOpened && attempt.mode === "targeted") {
                    await this.completeObservedTargetOpen(attempt);
                    return;
                }
                if (attempt.localOpeningSignatureIssued) {
                    this.logger.warn(
                        "Opening proposal request failed after local signing; awaiting chain observation",
                        {
                            peerAddress: attempt.peerAddress,
                            error: errorMessage(error)
                        }
                    );
                } else {
                    if (attempt.mode === "targeted") {
                        await this.clearAttempt(
                            attempt,
                            errorMessage(error),
                            "targeted-failed"
                        );
                    } else {
                        this.protocolFailure(attempt, errorMessage(error));
                    }
                }
            }
        }
    }

    private startInitiatorDeadline(attempt: MatchedAttempt): void {
        this.clearAttemptTimeout(attempt);
        attempt.timeoutHandle =
            this.p2pManager.stateManager.timeoutManager.scheduleTask(
                () => {
                    if (
                        this.state.attempt === attempt &&
                        attempt.theirBalance === undefined
                    ) {
                        this.lifecycleFailure(
                            attempt,
                            "lower-address initiator stayed silent"
                        );
                    }
                },
                this.p2pManager.stateManager.timeConfig.agreementTime *
                    2 *
                    1000,
                "matched negotiation initiator deadline"
            );
    }

    private async selectAttemptChannel(attempt: MatchedAttempt): Promise<void> {
        if (this.state.attempt !== attempt) return;
        const selected = String(this.p2pManager.stateManager.channelId);
        if (selected === attempt.channelId) return;
        if (selected !== ZeroHash) {
            throw new Error("A different channel is already selected");
        }
        await this.p2pManager.stateManager.setChannelId(attempt.channelId);
        // cleared while selecting -> the clear owns channel and status
        if (this.state.attempt !== attempt) return;
        this.p2pManager.stateManager.setStatus(Status.NOT_OPENED);
    }

    /**
     * Simulates the opening and returns the chain's reason to fail it (a
     * revert or out of gas), if any. Any other failure is no answer about
     * the opening but an internal failure: fatal.
     */
    private async simulateOpening(
        encodedOpenChannel: string,
        lowerSignature: string,
        higherSignature: string
    ): Promise<unknown> {
        try {
            await this.p2pManager.stateManager.stateChannelManagerContract.open.staticCall(
                {
                    encodedOpenChannel,
                    signatures: [lowerSignature, higherSignature]
                },
                { gasLimit: OPEN_GAS_LIMIT }
            );
            return undefined;
        } catch (error) {
            if (!isRevert(error) && !isExecutionFailure(error))
                throw this.p2pManager.stateManager.toFatal(error);
            return error;
        }
    }

    private isAlreadyOpen(error: unknown): boolean {
        return (
            tryDecodeCustomError(error)?.name ===
            "RaceConditionChannelAlreadyOpen"
        );
    }

    private async submitOpening(
        encodedOpenChannel: string,
        lowerSignature: string,
        higherSignature: string
    ) {
        return this.p2pManager.stateManager.stateChannelManagerContract.open(
            {
                encodedOpenChannel,
                signatures: [lowerSignature, higherSignature]
            },
            { gasLimit: OPEN_GAS_LIMIT }
        );
    }

    /**
     * Reads the opening one block time after its deadline, or after now when
     * the deadline passed: the first chain block past the deadline decides.
     * The local clock decides only when to read; the chain's own time
     * decides the expiry (`observeOpeningDeadline`). An internal error in
     * the read is fatal.
     */
    private scheduleDeadlineObservation(
        attempt: MatchedAttempt,
        deadlineTimestamp: Timestamp
    ): void {
        this.clearAttemptTimeout(attempt);
        attempt.timeoutHandle =
            this.p2pManager.stateManager.timeoutManager.scheduleTask(
                () =>
                    this.observeOpeningDeadline(
                        attempt,
                        deadlineTimestamp
                    ).catch((error) => {
                        throw this.p2pManager.stateManager.toFatal(error);
                    }),
                Math.max(deadlineTimestamp - Clock.getTimeInSeconds(), 0) *
                    1000 +
                    Clock.getBlockSpanMs(1),
                "opening payload expiry observation"
            );
    }

    /**
     * The opening can land up to its deadline inclusive: an unopened
     * channel at a chain block at or before it is inconclusive and is read
     * again; after it the opening can no longer land.
     */
    private async observeOpeningDeadline(
        attempt: MatchedAttempt,
        deadlineTimestamp: Timestamp
    ): Promise<void> {
        if (this.state.attempt !== attempt) return;
        const { isOpen, blockTimestamp } = await this.readOpening(
            attempt.channelId
        );
        if (this.state.attempt !== attempt) return;
        if (isOpen) {
            this.state.channelOpened = true;
            await this.classifyObservedOpening(attempt);
            return;
        }
        if (blockTimestamp <= deadlineTimestamp) {
            this.scheduleDeadlineObservation(attempt, deadlineTimestamp);
            return;
        }
        // blocks sent for a channel that never opened. Another pair can still
        // open a targeted channel: its blocks stay queued, with no verdict
        if (attempt.mode === "ordinary")
            this.p2pManager.stateManager.blockQueueManager.rejectPendingOpening();
        const me = this.p2pManager.stateManager.checksumSignerAddress;
        if (compareAddresses(me, attempt.peerAddress) < 0) {
            // A burned opening window is not proven misbehaviour: it spends
            // the higher peer's shared retry bound.
            this.closeAttemptPeer(attempt, DisconnectPolicy.allowRetry());
        }
        await this.clearAttempt(
            attempt,
            "opening payload expired",
            this.failureOutcome(attempt)
        );
    }

    /** Whether the channel is open, with the time of the chain block that says so (one call). */
    private async readOpening(
        channelId: ChannelId
    ): Promise<{ isOpen: boolean; blockTimestamp: Timestamp }> {
        const contract =
            this.p2pManager.stateManager.stateChannelManagerContract;
        const [openResult, timestampResult] =
            await contract.multicall.staticCall([
                contract.interface.encodeFunctionData("isChannelOpen", [
                    channelId
                ]),
                contract.interface.encodeFunctionData("getBlockTimestamp")
            ]);
        const [isOpen] = contract.interface.decodeFunctionResult(
            "isChannelOpen",
            openResult
        );
        const [blockTimestamp] = contract.interface.decodeFunctionResult(
            "getBlockTimestamp",
            timestampResult
        );
        return { isOpen, blockTimestamp: Number(blockTimestamp) };
    }

    private onCommittedPeerDisconnected(attempt: MatchedAttempt): void {
        if (this.state.attempt !== attempt) return;
        if (attempt.mode === "ordinary") {
            // Losing the committed peer mid-negotiation is a lifecycle event
            // (closed tab, lost link): one strike against its identity, no
            // verdict. There is no transport left to close.
            this.p2pManager.disconnectConnection(
                attempt.peerAddress,
                DisconnectPolicy.allowRetry()
            );
        }
        if (!attempt.localOpeningSignatureIssued) {
            void this.clearAttempt(
                attempt,
                "committed peer disconnected",
                this.failureOutcome(attempt)
            );
        }
    }

    /**
     * Every close this service makes against the committed peer goes through
     * here: the close is ours, not a loss of the peer, so the disconnect
     * observer is detached first and cannot turn it into a second strike.
     */
    private closeAttemptPeer(
        attempt: MatchedAttempt,
        policy: DisconnectPolicy,
        reason?: string
    ): void {
        attempt.unsubscribeDisconnected?.();
        attempt.unsubscribeDisconnected = undefined;
        this.p2pManager.disconnectConnection(
            attempt.peerAddress,
            policy,
            reason
        );
    }

    /** A negotiation step the peer got wrong. Objective fault: blacklist. */
    private protocolFailure(attempt: MatchedAttempt, reason: string): void {
        this.logger.warn("Matched negotiation failed", {
            peerAddress: attempt.peerAddress,
            reason
        });
        this.closeAttemptPeer(attempt, DisconnectPolicy.BLACKLIST, reason);
        this.endFailedAttempt(attempt, reason);
    }

    /**
     * The peer failed a negotiation obligation without proving misbehaviour
     * (silence, a burned window). It spends the peer's shared retry bound.
     */
    private lifecycleFailure(attempt: MatchedAttempt, reason: string): void {
        this.logger.warn("Matched negotiation failed without fault", {
            peerAddress: attempt.peerAddress,
            reason
        });
        this.closeAttemptPeer(attempt, DisconnectPolicy.allowRetry());
        this.endFailedAttempt(attempt, reason);
    }

    /**
     * The peer ended the negotiation with the protocol's own abort message.
     * That is lifecycle, not fault: the connection closes with no strike.
     */
    private remoteAbort(attempt: MatchedAttempt, reason: string): void {
        this.logger.warn("Matched negotiation aborted by peer", {
            peerAddress: attempt.peerAddress,
            reason
        });
        this.closeAttemptPeer(attempt, DisconnectPolicy.ALLOW);
        this.endFailedAttempt(attempt, reason);
    }

    /** Shared tail of both failure paths; a signed attempt keeps running. */
    private endFailedAttempt(attempt: MatchedAttempt, reason: string): void {
        if (!attempt.localOpeningSignatureIssued) {
            void this.clearAttempt(
                attempt,
                reason,
                this.failureOutcome(attempt)
            );
        }
    }

    private detachAttempt(attempt: MatchedAttempt): void {
        this.clearAttemptTimeout(attempt);
        attempt.unsubscribeDisconnected?.();
        attempt.unsubscribeChannelOpened?.();
        this.state.attempt = undefined;
    }

    private failureOutcome(
        attempt: MatchedAttempt
    ): "retry" | "targeted-failed" {
        return attempt.mode === "targeted" ? "targeted-failed" : "retry";
    }

    /**
     * Ends `attempt` only while it is still the current attempt. A failure
     * that settles after its attempt was cancelled or replaced must not
     * clear the newer attempt or resolve it with the old outcome.
     */
    private async clearAttempt(
        attempt: MatchedAttempt,
        reason: string,
        outcome: "retry" | "targeted-failed",
        error?: unknown
    ): Promise<void> {
        if (this.state.attempt !== attempt) return;
        this.logger.info("Negotiation attempt cleared", { reason });
        this.detachAttempt(attempt);
        // a targeted channel stays selected, and so do its queued blocks
        if (attempt.mode === "ordinary") {
            this.p2pManager.stateManager.blockQueueManager.onOpeningAttemptEnded();
            await this.p2pManager.stateManager.clearChannelId();
            this.p2pManager.stateManager.setStatus(
                this.p2pManager.localRpc.lobbyMatchingService.rendezvousTopic
                    ? Status.DISCOVERING
                    : Status.NOT_OPENED
            );
        }
        attempt.resolveOutcome({ status: outcome, error });
    }

    private completeOpenedAttempt(attempt: MatchedAttempt): void {
        if (this.state.attempt !== attempt) return;
        this.detachAttempt(attempt);
        attempt.resolveOutcome({
            status: "opened",
            result: {
                channelId: attempt.channelId,
                peerAddress: attempt.peerAddress
            }
        });
    }

    private async completeObservedTargetOpen(
        attempt: MatchedAttempt
    ): Promise<void> {
        if (
            this.state.attempt !== attempt ||
            attempt.mode !== "targeted" ||
            attempt.observedOpenHandoff
        ) {
            return;
        }
        attempt.observedOpenHandoff = true;
        this.detachAttempt(attempt);
        attempt.resolveOutcome({
            status: "observed-target-open",
            channelId: attempt.channelId
        });
    }

    private async classifyObservedOpening(
        attempt: MatchedAttempt
    ): Promise<void> {
        if (this.state.attempt !== attempt) return;
        // another pair can open a chosen ID first, never a negotiated one
        if (
            attempt.mode === "targeted" &&
            !(await this.isOpenedByAttemptPair(attempt))
        ) {
            await this.completeObservedTargetOpen(attempt);
            return;
        }
        // A founder completes, and so announces, only after its own
        // genesis is installed; before that its runtime would act as an
        // observer and wait for an initial sync. The ChannelOpened
        // handling classifies again once the genesis is in.
        if (attempt.ownGenesisInstalled) this.completeOpenedAttempt(attempt);
    }

    private async isOpenedByAttemptPair(
        attempt: MatchedAttempt
    ): Promise<boolean> {
        const participants = (
            await this.p2pManager.stateManager.stateChannelManagerContract.getParticipants(
                attempt.channelId
            )
        ).map((participant) => getChecksumAddress(String(participant)));
        return (
            participants.includes(
                this.p2pManager.stateManager.checksumSignerAddress
            ) && participants.includes(attempt.peerAddress)
        );
    }

    private async observeOpeningReceipt(
        attempt: MatchedAttempt,
        tx: { wait(): Promise<unknown> },
        opening: SignedOpening
    ): Promise<void> {
        try {
            await tx.wait();
            // The landed opening completes from this runtime's ChannelOpened
            // handling; marking the founder OPENED here would make it an
            // observer.
        } catch (error) {
            // no proof that the opening failed: an internal failure, fatal
            if (!isProvenSubmissionFailure(error, tryDecodeCustomError(error)))
                throw error;
            // a mined failure carries no revert data: a simulation at the
            // latest block names the reason, if it still holds
            const revert = await this.simulateOpening(...opening);
            // the sent terms are public: the peer's copy landed first,
            // so ChannelOpened or the deadline read decides the attempt
            if (
                attempt.mode === "ordinary" &&
                revert !== undefined &&
                this.isAlreadyOpen(revert)
            ) {
                this.logger.warn("Our opening lost to an open channel", {
                    peerAddress: attempt.peerAddress,
                    channelId: attempt.channelId
                });
                return;
            }
            this.closeUnfundedPeer(attempt, revert, DisconnectPolicy.BLACKLIST);
            await this.ownOpeningFailed(attempt, error);
        }
    }

    /**
     * This node's own opening reverted, in simulation or when mined. The
     * failure is logged, also when its attempt already ended. A current
     * targeted attempt whose target stayed unopened ends and carries the
     * error to the connect call. A current ordinary attempt closes its peer
     * and goes on: sent terms can land until their deadline, so
     * `ChannelOpened` or the deadline read ends it.
     */
    private async ownOpeningFailed(
        attempt: MatchedAttempt,
        error: unknown
    ): Promise<void> {
        const isAttemptCurrent = this.state.attempt === attempt;
        this.logger.warn("Our opening reverted", {
            peerAddress: attempt.peerAddress,
            mode: attempt.mode,
            isAttemptCurrent,
            error: errorMessage(error)
        });
        if (!isAttemptCurrent) return;
        if (attempt.mode === "targeted") {
            await this.p2pManager.stateManager.refreshOpenedStatusFromChain();
            if (this.p2pManager.stateManager.status !== Status.NOT_OPENED) {
                await this.completeObservedTargetOpen(attempt);
                return;
            }
            await this.clearAttempt(
                attempt,
                "targeted opening failed",
                "targeted-failed",
                error
            );
            return;
        }
        // The revert may come from this node's own view or funds, so the
        // peer is closed without a strike.
        this.closeAttemptPeer(attempt, DisconnectPolicy.ALLOW);
    }

    /**
     * Closes the peer with `policy` when `revert` names its deposit as the one
     * that failed: it signed an opening it does not fund (a double spend).
     * The attempt may have ended already.
     */
    private closeUnfundedPeer(
        attempt: MatchedAttempt,
        revert: unknown,
        policy: DisconnectPolicy
    ): void {
        if (this.getUnfundedParticipant(revert) !== attempt.peerAddress) return;
        this.closeAttemptPeer(
            attempt,
            policy,
            "the peer's deposit failed the opening it signed"
        );
    }

    /** The participant whose deposit failed the opening, when `revert` names one. */
    private getUnfundedParticipant(revert: unknown): Address | undefined {
        const custom = revert ? tryDecodeCustomError(revert) : null;
        return custom?.name === "ErrorJoinChannelAtomicFailure"
            ? getChecksumAddress(
                  String(custom.errorDescription.args.participant)
              )
            : undefined;
    }

    private findCommittedAttempt(
        transport: NetworkTransport,
        attemptNonce: unknown,
        selectorChallenge: unknown,
        advertiserChallenge: unknown
    ): MatchedAttempt | undefined {
        const attempt = this.state.attempt;
        const peer = transport.peerAddress
            ? getChecksumAddress(transport.peerAddress)
            : undefined;
        return attempt &&
            peer === attempt.peerAddress &&
            attemptNonce === attempt.attemptNonce &&
            selectorChallenge === attempt.selectorChallenge &&
            advertiserChallenge === attempt.advertiserChallenge
            ? attempt
            : undefined;
    }

    private requireAttempt(
        transport: NetworkTransport,
        attemptNonce: string,
        selectorChallenge: string,
        advertiserChallenge: string
    ): MatchedAttempt {
        const attempt = this.findCommittedAttempt(
            transport,
            attemptNonce,
            selectorChallenge,
            advertiserChallenge
        );
        if (!attempt) {
            throw new Error("Negotiation attempt does not match commitment");
        }
        return attempt;
    }

    private getParticipantsAndBalances(attempt: MatchedAttempt): {
        participants: [Address, Address];
        balances: OpenChannelStruct["balances"];
        lower: Address;
    } {
        const me = this.p2pManager.stateManager.checksumSignerAddress;
        const peer = attempt.peerAddress;
        const [lower, higher] =
            compareAddresses(me, peer) < 0 ? [me, peer] : [peer, me];
        const theirBalance = attempt.theirBalance ?? {
            amount: DEFAULT_JOIN_AMOUNT,
            data: "0x"
        };
        return {
            participants: [lower, higher],
            balances: [
                lower === me ? attempt.myBalance : theirBalance,
                higher === me ? attempt.myBalance : theirBalance
            ],
            lower
        };
    }

    private balancesMatch(a: BalanceStruct, b: BalanceStruct): boolean {
        return (
            BigInt(a.amount) === BigInt(b.amount) &&
            ethers.hexlify(a.data) === ethers.hexlify(b.data)
        );
    }

    private requireTargetChannelId(channelId?: string): string {
        requireBytes32(
            channelId,
            "Targeted negotiation requires a bytes32 channel ID"
        );
        const normalized = ethers.hexlify(channelId);
        if (
            ethers.hexlify(String(this.p2pManager.stateManager.channelId)) !==
            normalized
        ) {
            throw new Error(
                "Targeted negotiation channel does not match selection"
            );
        }
        return normalized;
    }

    private clearAttemptTimeout(attempt: MatchedAttempt): void {
        if (!attempt.timeoutHandle) return;
        this.p2pManager.stateManager.timeoutManager.cancelTask(
            attempt.timeoutHandle
        );
        attempt.timeoutHandle = undefined;
    }
}
