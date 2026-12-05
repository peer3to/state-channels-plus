// @spec-test-coverage-ignore: restorable timing controls exercised by mapped lobby and negotiation tests
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import type { Status } from "@/types";
import type { ForkId, Hash } from "@/types/types";
import { Logger } from "@/utils";
import type {
    HarnessControlRpc,
    HarnessControlRpcShape
} from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import type {
    EvidenceComparisonFault,
    HeldEvidenceComparisonRelease,
    RecordedEvidenceAudit,
    RecordedEvidenceComparison
} from "@test/fixtures/customRpc/harnessControl/services/stub/node/EvidenceComparisonRecorder";
import type {
    BlockWorkHoldPoint,
    DisputeSubmissionFailureSpec,
    FraudProofsAloneHoldPoint,
    RecordedBestEffortEstimate,
    RecordedDisputeSubmission,
    RecordedFraudProofApply,
    RecordedGasEstimate,
    RecordedReplayGasRead,
    ReductionSimulationErrorName,
    RefusedUploadKind,
    ReplayGasEstimateMethod,
    HeldLobbyReplyKind,
    HeldMembershipReceiptKind,
    HeldNegotiationReplyKind,
    HeldOpenedStatusRead,
    ReductionApplicationControl,
    ReductionAttemptHoldPoint,
    ReductionAttemptResume,
    SnapshotPostHoldPoint,
    SpectateSyncSettle,
    FailedRestoreRecord
} from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { PeerTestHarness } from "@test/fixtures/PeerTestHarness";
import { SLOT_STRIDE, slotAccountIndex } from "@test/harness/core/slotAccounts";
import { waitFor } from "@test/utils/waitFor";

/** A held join send: wait until it is held, then let it broadcast. */
export type JoinSendHold = {
    waitUntilHeld: () => Promise<void>;
    release: () => Promise<void>;
};

/** Client handle on one peer's evidence-comparison recorder. */
export type EvidenceComparisonRecording = {
    comparisons: () => Promise<RecordedEvidenceComparison[]>;
    /** The `shouldAddOwnEvidence` calls, in call order. */
    audits: () => Promise<RecordedEvidenceAudit[]>;
    /** The `constructDispute` calls outside a comparison (builds of `dispute`). */
    disputeBuilds: () => Promise<number>;
    /** Wait until `count` comparisons have settled. */
    waitUntilSettled: (count: number, timeoutMs?: number) => Promise<void>;
    /** Wait until `count` audits have asked for a comparison. */
    waitUntilAudited: (count: number, timeoutMs?: number) => Promise<void>;
    /** Wait until the `hold` or `holdBuilt` fault parks a comparison. */
    waitUntilHeld: (timeoutMs?: number) => Promise<void>;
    /** Continue the held comparison for real, or fail it. */
    releaseHeld: (release: HeldEvidenceComparisonRelease) => Promise<void>;
    /** Ask `shouldAddOwnEvidence` again with the last audited dispute. */
    repeatLastAudit: () => Promise<RecordedEvidenceAudit>;
    restore: () => Promise<void>;
};

/** Client handle on one peer's held state-manager mutex. */
export type StateMutexHold = {
    entered: () => Promise<number>;
    release: () => Promise<void>;
};

/** Client handle on one peer's held timer tasks. */
export type HeldScheduledTasks = {
    heldCount: () => Promise<number>;
    /** Held tasks their owner cancelled; a cancelled task stays held. */
    cancelledCount: () => Promise<number>;
    release: (runHeld: boolean) => Promise<void>;
    /** Release and run every held task to completion: count and errors. */
    runHeld: () => Promise<{ ran: number; errors: string[] }>;
};

/** Client handle on one peer's dispute submission recorder. */
export type DisputeSubmissionRecording = {
    submissions: () => Promise<RecordedDisputeSubmission[]>;
    /** Sends parked at the hold so far. */
    heldCount: () => Promise<number>;
    waitUntilHeld: (timeoutMs?: number) => Promise<void>;
    release: () => Promise<void>;
    restore: () => Promise<void>;
};

/** Client handle on one peer's `constructDispute` parked at its state proof read. */
export type ConstructDisputeHold = {
    waitUntilParked: (timeoutMs?: number) => Promise<void>;
    parkedCount: () => Promise<number>;
    /** Constructions `dispute()` started for `forkId`, held or not. */
    uploadConstructions: () => Promise<number>;
    /** Let held and later constructions run; counting goes on. */
    resume: () => Promise<void>;
    release: () => Promise<void>;
};

/**
 * RPC-method stubs that wrap a service's `createRPCMethods` host-side.
 *
 * The original generic `stubServiceCreateRpcMethod(fn)` shipped an arbitrary
 * main-thread function into the RPC layer; that can't cross the runtime port
 * (the stub needs the host's `this.senderTransport`/`this.service`/`this.remoteRpc`
 * and SDK imports). Each distinct stub is therefore a concrete, named host-side
 * behavior selected here.
 */
export class RpcStubActions<
    THost extends
        P2pRuntimeHostRoot<HarnessControlRpcShape> = P2pRuntimeHostRoot<HarnessControlRpc>
> {
    constructor(
        private harness: PeerTestHarness<THost>,
        private logger: Logger
    ) {}

    private peerStub(peerIndex: number) {
        return this.harness.control(this.harness.getPeer(peerIndex)).stub;
    }

    async holdLobbyReply(
        peerIndex: number,
        kind: HeldLobbyReplyKind,
        rejectOnRelease = false
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.holdLobbyReply(kind, rejectOnRelease)
            .request();
        return async () =>
            await this.harness.control(peer).stub.releaseLobbyReply().request();
    }

    /**
     * Hold every timer task on the peer whose name starts with `prefix`
     * (for example `lobby advertiser reservation expiry` or
     * `rpcRequest:lobbyMatchingService.commit`). Held tasks never fire until
     * `release(true)` runs them.
     */
    async holdScheduledTasks(
        peerIndex: number,
        prefix: string
    ): Promise<HeldScheduledTasks> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubHoldScheduledTasks(prefix).request();
        return {
            heldCount: async () =>
                await ctl().getHeldScheduledTaskCount(prefix).request(),
            cancelledCount: async () =>
                await ctl()
                    .getCancelledHeldScheduledTaskCount(prefix)
                    .request(),
            release: async (runHeld: boolean) => {
                await ctl()
                    .restoreHeldScheduledTasks(prefix, runHeld)
                    .request();
            },
            runHeld: async () =>
                await ctl().runHeldScheduledTasks(prefix).request()
        };
    }

    /**
     * Pause or fail one VM call inside the real reduction genesis application
     * on the peer. `entered()` reports how many calls reached the control;
     * `release()` lets a held call continue and restores the host methods.
     */
    async holdReductionGenesisApplication(
        peerIndex: number,
        control: ReductionApplicationControl
    ): Promise<{
        entered: () => Promise<number>;
        release: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().holdReductionGenesisApplication(control).request();
        return {
            entered: async () =>
                await ctl().getHeldReductionGenesisApplicationCount().request(),
            release: async () => {
                await ctl().restoreReductionGenesisApplication().request();
            }
        };
    }

    /**
     * Hold the subscribed calldata-posted delivery on every peer except the
     * leader that will post, so no other peer can ingest, sign, and gossip the
     * posted block to an observer that must not hold it yet.
     */
    async holdCalldataPostedEventsExceptLeader(
        leaderIndex: number
    ): Promise<() => Promise<void>> {
        const held = this.harness.peers.filter(
            (peer) => peer.index !== leaderIndex
        );
        for (const peer of held) {
            await this.harness
                .control(peer)
                .stub.stubHoldCalldataPostedEvents()
                .request();
        }
        return async () => {
            for (const peer of held) {
                await this.harness
                    .control(peer)
                    .stub.restoreCalldataPostedEvents()
                    .request();
            }
        };
    }

    /** Pause one reduction attempt stage on the peer until released. */
    async holdReductionAttempt(
        peerIndex: number,
        at: ReductionAttemptHoldPoint,
        resumeWith?: ReductionAttemptResume
    ): Promise<{
        entered: () => Promise<number>;
        release: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().holdReductionAttempt(at, resumeWith).request();
        return {
            entered: async () =>
                await ctl().getHeldReductionAttemptCount().request(),
            release: async () => {
                await ctl().restoreReductionAttempt().request();
            }
        };
    }

    /** Tasks parked on this peer's state mutex behind its current holder. */
    async getStateMutexWaitingCount(peerIndex: number): Promise<number> {
        return await this.peerStub(peerIndex)
            .getStateMutexWaitingCount()
            .request();
    }

    /**
     * Hold the runtime disposal a real abort or dispose starts on this peer
     * right after its cut, at `point` (see `stubHoldRuntimeDisposal`), so its
     * control RPC stays reachable after the cut. Returns the release.
     */
    async holdRuntimeDisposal(
        peerIndex: number,
        point: "release" | "providerRelease" = "release"
    ): Promise<() => Promise<void>> {
        await this.peerStub(peerIndex).stubHoldRuntimeDisposal(point).request();
        return async () => {
            await this.peerStub(peerIndex).releaseRuntimeDisposal().request();
        };
    }

    /** Hold the peer's state-manager mutex until released. */
    async holdStateMutex(peerIndex: number): Promise<StateMutexHold> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().holdStateMutex().request();
        return {
            entered: async () => await ctl().getStateMutexHeldCount().request(),
            release: async () => {
                await ctl().releaseStateMutex().request();
            }
        };
    }

    /**
     * Run `staging` while the named negotiation reply is held on every
     * listed peer, releasing the holds afterwards. A parked terms exchange
     * keeps both sides' negotiation attempts observable: on a fast host the
     * open otherwise lands inside one poll interval and the attempts are
     * cleared with the opening receipt.
     */
    async withHeldNegotiationReplies<T>(
        peerIndices: number[],
        kind: HeldNegotiationReplyKind,
        staging: () => Promise<T>
    ): Promise<T> {
        const releases = await Promise.all(
            peerIndices.map((index) => this.holdNegotiationReply(index, kind))
        );
        try {
            return await staging();
        } finally {
            await Promise.all(releases.map((release) => release()));
        }
    }

    async holdNegotiationReply(
        peerIndex: number,
        kind: HeldNegotiationReplyKind
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.holdNegotiationReply(kind)
            .request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseNegotiationReply()
                .request();
    }

    async holdMatchedNegotiation(
        peerIndex: number,
        fail = false
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.holdMatchedNegotiation(fail)
            .request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseMatchedNegotiation()
                .request();
    }

    /** Holds the peer's `completeLobby` after the open; the returned call releases it. */
    async holdLobbyCompletion(
        peerIndex: number
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness.control(peer).stub.holdLobbyCompletion().request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseLobbyCompletion()
                .request();
    }

    /** Waits until each peer has one matched negotiation parked by holdMatchedNegotiation. */
    async waitForHeldMatchedNegotiation(
        peerIndices: number[],
        timeoutMs = this.harness.event.protocolEventTimeoutMs({
            withFirstBlockGrace: true
        })
    ): Promise<void> {
        await waitFor(
            async () =>
                (
                    await Promise.all(
                        peerIndices.map((index) =>
                            this.harness
                                .control(this.harness.getPeer(index))
                                .stub.getHeldMatchedNegotiationCount()
                                .request()
                        )
                    )
                ).every((count) => count === 1),
            timeoutMs
        );
    }

    async failNextMatchedNegotiation(peerIndex: number): Promise<void> {
        await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.failNextMatchedNegotiation()
            .request();
    }

    async holdSpectateResponses(
        peerIndex: number,
        fail = false,
        beforeAnswer = false
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.holdSpectateResponses(fail, beforeAnswer)
            .request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseSpectateResponses()
                .request();
    }

    async holdOpenedStatusRefresh(
        peerIndex: number,
        heldRead: HeldOpenedStatusRead
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.holdOpenedStatusRefresh(heldRead)
            .request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseOpenedStatusRefresh()
                .request();
    }

    async holdMembershipReceipt(
        peerIndex: number,
        kind: HeldMembershipReceiptKind,
        fail = false
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.holdMembershipReceipt(kind, fail)
            .request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseMembershipReceipt()
                .request();
    }

    async holdMembershipSubmission(
        peerIndex: number,
        kind: HeldMembershipReceiptKind
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.holdMembershipSubmission(kind)
            .request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseMembershipReceipt()
                .request();
    }

    /**
     * Holds the peer's first `kind` send (a join by default) between its gas
     * estimate and its broadcast. Returns a wait until the send is held, and
     * its release.
     */
    async holdFirstJoinSendAfterEstimate(
        peerIndex: number,
        kind: HeldMembershipReceiptKind = "joinChannel"
    ): Promise<JoinSendHold> {
        const stub = this.peerStub(peerIndex);
        await stub.holdFirstJoinSendAfterEstimate(kind).request();
        return {
            waitUntilHeld: () =>
                waitFor(
                    async () =>
                        (await stub
                            .getHeldJoinSendAfterEstimateCount()
                            .request()) > 0,
                    this.harness.event.protocolEventTimeoutMs()
                ),
            release: async () => {
                await stub.releaseJoinSendAfterEstimate().request();
            }
        };
    }

    /** Lets the peer's held membership submissions run and keeps holding later ones. */
    async releaseOneMembershipSubmission(peerIndex: number): Promise<number> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.releaseOneMembershipSubmission()
            .request();
    }

    /**
     * Fail the peer's `kind` submissions with a mined, failed receipt (with
     * `once` only the first; later ones run for real). Its replay reverts
     * with no data, or with `isReplayPassing` runs on the real chain. Each
     * submission is counted in `getHeldMembershipReceiptCount`. Returns the
     * restore.
     */
    async failMembershipReceipt(
        peerIndex: number,
        kind: HeldMembershipReceiptKind,
        options: { once?: boolean; isReplayPassing?: boolean } = {}
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.failMembershipReceipt(
                kind,
                options.once ?? false,
                options.isReplayPassing ?? false
            )
            .request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseMembershipReceipt()
                .request();
    }

    async holdSetChannelId(peerIndex: number): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness.control(peer).stub.holdSetChannelId().request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseSetChannelId()
                .request();
    }

    async holdEventListenerRemoval(
        peerIndex: number
    ): Promise<() => Promise<number>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.holdEventListenerRemoval()
            .request();
        return async () =>
            await this.harness
                .control(peer)
                .stub.releaseEventListenerRemoval()
                .request();
    }

    async overrideLobbyRoleDuration(
        peerIndex: number,
        durationMs: number
    ): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.overrideLobbyRoleDuration(durationMs)
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.restoreLobbyRoleDuration()
                .request();
        };
    }

    async failMembershipSubmissionUncertain(
        peerIndex: number,
        kind: HeldMembershipReceiptKind
    ): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.failMembershipSubmissionUncertain(kind)
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.releaseMembershipReceipt()
                .request();
        };
    }

    /**
     * Make the given peers answer every spectate request with a proof at
     * `staleBlockHeight` (stale-proof guard test). Returns a teardown.
     */
    async stubSpectateStaleProof(
        peerIndices: number[],
        staleBlockHeight: number
    ): Promise<() => Promise<void>> {
        await Promise.all(
            peerIndices.map((i) =>
                this.harness
                    .control(this.harness.getPeer(i))
                    .stub.stubSpectateStaleProof(staleBlockHeight)
                    .request()
            )
        );
        this.logger.debug(
            `Stubbed spectate stale proof (height ${staleBlockHeight}) on peers [${peerIndices.join(", ")}]`
        );
        return async () => {
            await Promise.all(
                peerIndices.map((i) =>
                    this.harness
                        .control(this.harness.getPeer(i))
                        .stub.restoreSpectateStaleProof()
                        .request()
                )
            );
        };
    }

    /**
     * Make the given peers answer every spectate request with undecodable junk
     * bytes (a peer returning data that isn't a valid encoded SyncPayload).
     * Returns a teardown.
     */
    async stubSpectateJunkPayload(
        peerIndices: number[]
    ): Promise<() => Promise<void>> {
        await Promise.all(
            peerIndices.map((i) =>
                this.harness
                    .control(this.harness.getPeer(i))
                    .stub.stubSpectateJunkPayload()
                    .request()
            )
        );
        this.logger.debug(
            `Stubbed spectate junk payload on peers [${peerIndices.join(", ")}]`
        );
        return async () => {
            await Promise.all(
                peerIndices.map((i) =>
                    this.harness
                        .control(this.harness.getPeer(i))
                        .stub.restoreSpectateJunkPayload()
                        .request()
                )
            );
        };
    }

    /**
     * Replace a peer's `onDisputeAcknowledgmentRequest` with a no-op that records
     * the call. Returns a teardown.
     */
    async stubRecordDisputeAckRequest(
        peerIndex: number
    ): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubRecordDisputeAckRequest()
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.restoreRecordDisputeAckRequest()
                .request();
        };
    }

    async wasDisputeAckRequestCalled(peerIndex: number): Promise<boolean> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.wasDisputeAckRequestCalled()
            .request();
    }

    async holdDisputeCommittedEvents(
        peerIndex: number,
        options: {
            /**
             * Let the first new dispute event reach the peer, then drop later
             * events. Defaults to true so the peer validates the original
             * dispute while missing replacement evidence; false drops the
             * original event as well.
             */
            passFirst?: boolean;
        } = {}
    ): Promise<(replay: boolean) => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubHoldDisputeCommittedEvents(options.passFirst ?? true)
            .request();
        return async (replay: boolean) => {
            await this.harness
                .control(peer)
                .stub.restoreDisputeCommittedEvents(replay)
                .request();
        };
    }

    /**
     * Make this peer's provider lag the chain: its head and `latest` reads
     * stay at `atBlock` (default: the current block). `holdLogs` (default
     * true): its streamed logs above that block are held too; false models
     * another node that keeps streaming them. `release` lets it catch up and
     * announces nothing.
     */
    async lagChainView(
        peerIndex: number,
        options: { holdLogs?: boolean; atBlock?: number } = {}
    ): Promise<{
        pinnedBlock: number;
        headReads: () => Promise<number>;
        chainHeadWaitsEntered: () => Promise<number>;
        chainHeadWaitsSettled: () => Promise<number>;
        release: () => Promise<boolean>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        const pinnedBlock = await ctl()
            .stubLagChainView(options.holdLogs ?? true, options.atBlock)
            .request();
        return {
            pinnedBlock,
            headReads: () => ctl().getLaggedHeadReads().request(),
            chainHeadWaitsEntered: () =>
                ctl().getChainHeadWaitsEntered().request(),
            chainHeadWaitsSettled: () =>
                ctl().getChainHeadWaitsSettled().request(),
            release: () => ctl().restoreChainView().request()
        };
    }

    /**
     * Mine one block with a plain transfer that touches no channel state, from
     * the slot's last participant account, which no staged peer uses.
     */
    async mineTransferBlock(): Promise<void> {
        const signer = this.harness.signerFor(
            slotAccountIndex(SLOT_STRIDE - 2)
        );
        await (
            await signer.sendTransaction({ to: signer.address, value: 0n })
        ).wait();
    }

    async getHeldDisputeCommittedCount(peerIndex: number): Promise<number> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.getHeldDisputeCommittedCount()
            .request();
    }

    /**
     * Make this peer's state machine refuse every inbound message. Returns an
     * async teardown that restores the real processing.
     */
    async refuseInboundMessages(
        peerIndex: number
    ): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubRefuseInboundMessages()
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.restoreInboundMessageProcessing()
                .request();
        };
    }

    /**
     * Make this peer's state machine refuse every inbound message and abort
     * the runtime while it refuses.
     */
    async refuseInboundAndAbort(peerIndex: number): Promise<void> {
        await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.stubRefuseInboundAndAbort()
            .request();
    }

    /**
     * Make this peer's next `leaveChannelService.onBlockCommitted` throw once:
     * a post-commit step fails after the block is stored. One-shot by design.
     */
    async throwOnceAfterBlockCommit(peerIndex: number): Promise<void> {
        await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.stubThrowOnceFromLeaveOnBlockCommitted()
            .request();
    }

    /**
     * Fail this peer's next local state restore and hold the runtime abort it
     * triggers. `read` returns what the snapshot assembly logged and how many
     * aborts are held; `releaseAbort` lets the held abort run.
     */
    async failNextRestoreAndHoldAbort(peerIndex: number): Promise<{
        read: () => Promise<FailedRestoreRecord | null>;
        releaseAbort: () => Promise<void>;
    }> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubFailNextRestoreAndHoldAbort()
            .request();
        return {
            read: async () =>
                await this.harness
                    .control(peer)
                    .stub.getFailedRestore()
                    .request(),
            releaseAbort: async () => {
                await this.harness
                    .control(peer)
                    .stub.releaseHeldAbort()
                    .request();
            }
        };
    }

    async failNextFinalDisputePreparation(
        peerIndex: number
    ): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubFailNextFinalDisputePreparation()
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.restoreFinalDisputePreparation()
                .request();
        };
    }

    /**
     * Count `onSpectateRequest` calls reaching the given peer (real handler still
     * runs). Returns a teardown. Pair with `getSpectateRequestCount`.
     */
    async stubCountSpectateRequests(
        peerIndex: number
    ): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubCountSpectateRequests()
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.restoreCountSpectateRequests()
                .request();
        };
    }

    async getSpectateRequestCount(peerIndex: number): Promise<number> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.getSpectateRequestCount()
            .request();
    }

    /**
     * Make a peer reply to handshake challenges with a faulty response so the
     * initiator rejects it. `delayMs` forces a request timeout; `responseTime
     * OffsetSeconds` skews the response timestamp. Returns a teardown.
     */
    async stubHandshakeResponse(
        peerIndex: number,
        options: {
            delayMs?: number;
            responseTimeOffsetSeconds?: number;
            corruptSignature?: boolean;
        } = {}
    ): Promise<() => Promise<void>> {
        const {
            delayMs = 0,
            responseTimeOffsetSeconds = 0,
            corruptSignature = false
        } = options;
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubHandshakeResponse(
                delayMs,
                responseTimeOffsetSeconds,
                corruptSignature
            )
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.restoreHandshakeResponse()
                .request();
        };
    }

    /**
     * Disarm a peer's pending reduction timers. Call it before a test that
     * staged reductions ends: an armed timer fires into teardown and leaks its
     * `tryReduce` into the detached-promise drain.
     */
    async cancelScheduledReductions(peerIndex: number): Promise<void> {
        await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.cancelScheduledReductions()
            .request();
    }

    /**
     * Hold every reduction entry point on a peer — the `reduction-*` timers,
     * the StateSnapshotUpdated handler, and the DisputeReducedResultCommitted
     * handler (which reduces on the spot once the challenge period expires) —
     * so a staged race can outrun the peer's own fork transition.
     */
    async holdReductionRace(peerIndex: number): Promise<{
        /** Held StateSnapshotUpdated events so far (chain-event arrival). */
        heldSnapshotEventCount: () => Promise<number>;
        /**
         * Restore all three entry points. Held events replay through the real
         * handlers in chain order (reduced-commit first) unless
         * `replayEvents: false`; held timer tasks are discarded unless
         * `runHeldTasks`.
         */
        release: (options?: {
            replayEvents?: boolean;
            runHeldTasks?: boolean;
            /**
             * Leave `reduction-*` timer scheduling stubbed out. Use it when the
             * test is done driving reductions: restoring scheduling lets a
             * fresh timer arm and fire into teardown, and its `tryReduce` then
             * hangs the detached-promise drain.
             */
            keepTasksHeld?: boolean;
        }) => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubHoldReductionTasks().request();
        await ctl().stubHoldSnapshotUpdatedEvents().request();
        await ctl().stubHoldReducedCommitEvents().request();
        this.logger.debug(
            `Holding reduction race entry points on peer ${peerIndex}`
        );
        return {
            heldSnapshotEventCount: async () =>
                await ctl().getHeldSnapshotUpdatedCount().request(),
            release: async (options = {}) => {
                const {
                    replayEvents = true,
                    runHeldTasks = false,
                    keepTasksHeld = false
                } = options;
                if (keepTasksHeld) {
                    await ctl().dropHeldReductionTasks().request();
                } else {
                    await ctl().restoreReductionTasks(runHeldTasks).request();
                }
                await ctl().restoreReducedCommitEvents(replayEvents).request();
                await ctl()
                    .restoreSnapshotUpdatedEvents(replayEvents)
                    .request();
            }
        };
    }

    /**
     * Blind a peer's log recovery: every `provider.getLogs` throws, so no
     * recovery query can succeed. Subscribed deliveries are unaffected - they
     * arrive over `eth_subscribe`, never through `getLogs`.
     */
    /**
     * Record the manager function of every chain call (eth_call) a peer
     * makes; each call still reaches the chain. A multicall lists
     * "multicall", then "multicall:<name>" per inner call.
     */
    async recordChainCalls(peerIndex: number): Promise<{
        calls: () => Promise<string[]>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().recordChainCalls().request();
        return {
            calls: async () => await ctl().getRecordedChainCalls().request(),
            restore: async () => {
                await ctl().restoreChainCalls().request();
            }
        };
    }

    /**
     * Peer `peerIndex` cannot prove its final point at `blockHeight`. Each
     * call adds one height; `restore` clears them all.
     */
    async makeFinalPointUnprovable(
        peerIndex: number,
        blockHeight: number
    ): Promise<{ restore: () => Promise<void> }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubUnprovableFinalPointAt(blockHeight).request();
        return {
            restore: async () => {
                await ctl().restoreUnprovableFinalPoint().request();
            }
        };
    }

    /** A peer's getLogs answer no logs, as a node that has not indexed them. */
    async hideChainLogs(peerIndex: number): Promise<{
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubHideChainLogs().request();
        this.logger.debug(`Hiding chain logs from peer ${peerIndex}`);
        return {
            restore: async () => {
                await ctl().restoreChainLogQueries().request();
            }
        };
    }

    /**
     * Make a peer's onDisputeCommitted throw -> every dispute log dispatched
     * to it fails, a recovery's re-dispatch included.
     */
    async failDisputeCommittedHandler(peerIndex: number): Promise<{
        /** Dispatches that reached the failing handler so far. */
        handlerCalls: () => Promise<number>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubFailDisputeCommittedHandler().request();
        this.logger.debug(`Failing onDisputeCommitted on peer ${peerIndex}`);
        return {
            handlerCalls: async () =>
                await ctl()
                    .getFailedDisputeCommittedHandlerCallCount()
                    .request(),
            restore: async () => {
                await ctl().restoreDisputeCommittedHandler().request();
            }
        };
    }

    /**
     * Hold a peer's onDisputeCommitted until its next chain log query for
     * dispute logs has answered: a dispute log streamed meanwhile stays in
     * flight, so a window recovery finds its handling scheduled and joins it.
     * The held handlings then run the real handler.
     */
    async holdDisputeCommittedHandlingUntilLogQuery(
        peerIndex: number
    ): Promise<{
        /** Wait until a dispute log's handling is held in flight. */
        waitUntilHeld: (timeoutMs?: number) => Promise<void>;
        /** Run the held handlings now, if no log query released them yet. */
        release: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubHoldDisputeCommittedHandlingUntilLogQuery().request();
        this.logger.debug(`Holding onDisputeCommitted on peer ${peerIndex}`);
        return {
            waitUntilHeld: (
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) =>
                waitFor(
                    async () =>
                        (await ctl()
                            .getHeldDisputeCommittedHandlingCount()
                            .request()) > 0,
                    timeoutMs
                ),
            release: async () => {
                await ctl().releaseDisputeCommittedHandling().request();
            }
        };
    }

    /**
     * Hold a peer's InboundMessagesProcessed handler -> its chain view of the
     * inbound chain stops advancing while block ingest keeps running. Models a
     * lagging chain event: everything downstream of the handler is unapplied.
     *
     * This disables the handler, so on-demand inbound recovery cannot heal it
     * either - recovery re-dispatches the log into the same held handler. Use
     * it to stage the abstain; use `dropInboundMessageLogs` to stage recovery.
     */
    async holdInboundMessageEvents(peerIndex: number): Promise<{
        /** Chain events held so far. */
        heldCount: () => Promise<number>;
        /** Restore the handler; held events replay unless `replay: false`. */
        release: (options?: { replay?: boolean }) => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubHoldInboundMessageEvents().request();
        this.logger.debug(
            `Holding InboundMessagesProcessed on peer ${peerIndex}`
        );
        return {
            heldCount: async () =>
                await ctl().getHeldInboundMessageCount().request(),
            release: async (options = {}) => {
                const { replay = true } = options;
                await ctl().restoreInboundMessageEvents(replay).request();
            }
        };
    }

    /**
     * Hold only the inbound storage write of a peer's InboundMessagesProcessed
     * handler: its local diamond still applies the event, while inbound
     * storage lags it.
     */
    async holdInboundMessageStorage(peerIndex: number): Promise<{
        /** Restore the storage write; held writes replay unless `replay: false`. */
        release: (options?: { replay?: boolean }) => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubHoldInboundMessageStorage().request();
        this.logger.debug(
            `Holding inbound storage writes on peer ${peerIndex}`
        );
        return {
            release: async (options = {}) => {
                const { replay = true } = options;
                await ctl().restoreInboundMessageStorage(replay).request();
            }
        };
    }

    /**
     * Fault injection: a peer loses the inbound block `messageBlockHash` from
     * its inbound storage; `arrive` delivers it again through the peer's
     * inbound-message handler.
     */
    async forgetInboundMessageBlock(
        peerIndex: number,
        messageBlockHash: string
    ): Promise<{ arrive: () => Promise<void> }> {
        const ctl = () => this.peerStub(peerIndex);
        if (
            !(await ctl()
                .stubForgetInboundMessageBlock(messageBlockHash)
                .request())
        )
            throw new Error(
                `Peer ${peerIndex} holds no inbound block ${messageBlockHash}`
            );
        return {
            arrive: async () => {
                await ctl().restoreForgottenInboundMessageBlocks().request();
            }
        };
    }

    /**
     * Record, at each of a peer's inbound-run loads (they can recover the run
     * from the chain), the state-mutex task held then (null: none).
     * `chainLoadMutexTasks` keeps only the loads whose run local storage
     * lacked then: those read the chain.
     */
    async recordInboundRunLoads(peerIndex: number): Promise<{
        mutexTasks: () => Promise<(string | null)[]>;
        chainLoadMutexTasks: () => Promise<(string | null)[]>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubRecordInboundRunLoads().request();
        return {
            mutexTasks: () => ctl().getInboundRunLoadMutexTasks().request(),
            chainLoadMutexTasks: () =>
                ctl().getInboundRunChainLoadMutexTasks().request(),
            restore: async () => {
                await ctl().restoreInboundRunLoads().request();
            }
        };
    }

    /**
     * Park a peer's stored-proof write queue: every write and advance its
     * blocks or signatures queue from now on waits until `release`.
     */
    async holdStoredProofWrites(
        peerIndex: number
    ): Promise<{ release: () => Promise<void> }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().holdStoredProofWrites().request();
        return {
            release: async () => {
                await ctl().releaseStoredProofWrites().request();
            }
        };
    }

    /**
     * Record the block hash of each entry a peer holds for an inbound run
     * from now on; the holds themselves run.
     */
    async recordInboundRunHolds(peerIndex: number): Promise<{
        holds: () => Promise<Hash[]>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubRecordInboundRunHolds().request();
        return {
            holds: () => ctl().getInboundRunHolds().request(),
            restore: async () => {
                await ctl().restoreInboundRunHolds().request();
            }
        };
    }

    async dropSlashLogs(peerIndex: number) {
        return this.dropEventLogs(peerIndex, ["ChainSlashed", "DisputeKilled"]);
    }

    /**
     * Lose a peer's subscribed InboundMessagesProcessed deliveries before the
     * event scheduler records them. The handler stays live, so an explicit
     * query of the same log still applies it - this is the fixture on-demand
     * inbound recovery can heal, unlike `holdInboundMessageEvents`.
     *
     * `dropCount: 1` loses one log and lets the next land, which moves the
     * store head above the hole (`MessageBlockStorage.store` advances on any
     * height >= the current one).
     */
    async dropInboundMessageLogs(
        peerIndex: number,
        options: { dropCount?: number } = {}
    ) {
        return this.dropEventLogs(
            peerIndex,
            ["InboundMessagesProcessed"],
            options
        );
    }

    /**
     * Lose a peer's subscribed deliveries of the named events. One selection
     * per peer: a later call replaces it.
     */
    async dropEventLogs(
        peerIndex: number,
        eventNames: (
            | "InboundMessagesProcessed"
            | "ChainSlashed"
            | "DisputeKilled"
        )[],
        options: { dropCount?: number } = {}
    ): Promise<{
        /** Distinct logs dropped so far. */
        droppedCount: () => Promise<number>;
        /**
         * Wait until `count` deliveries have been lost. The subscription
         * delivers to this peer independently of the peers a join waits on, so
         * a test that needs the gap staged must wait for it.
         */
        waitUntilDropped: (count?: number, timeoutMs?: number) => Promise<void>;
        /** Stop dropping; already-dropped logs stay recoverable by query. */
        release: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubDropEventLogs(eventNames, options.dropCount).request();
        this.logger.debug(`Dropping selected event logs on peer ${peerIndex}`, {
            eventNames,
            dropCount: options.dropCount
        });
        const droppedCount = async () =>
            await ctl().getDroppedEventLogCount().request();
        return {
            droppedCount,
            waitUntilDropped: (
                count = 1,
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) =>
                waitFor(async () => (await droppedCount()) >= count, timeoutMs),
            release: async () => {
                await ctl().restoreEventLogs().request();
            }
        };
    }

    async holdBlockWork(peerIndex: number, point: BlockWorkHoldPoint) {
        const ctl = this.harness.control(this.harness.getPeer(peerIndex)).stub;
        await ctl.holdBlockWork(point).request();
        return {
            waitUntilEntered: () =>
                waitFor(
                    async () =>
                        (await ctl.getBlockWorkHoldEntered().request()) > 0,
                    this.harness.event.protocolEventTimeoutMs()
                ),
            release: () => ctl.releaseBlockWorkHold().request()
        };
    }

    /**
     * Record what `dispute()` uploads on a peer without sending it. With
     * `hold: true` every recorded send parks until `release`, so a second
     * `dispute()` can be observed queueing behind the dispute mutex. With
     * `forward`, `refuseUpload` rewrites a best-effort multicall's upload so
     * the chain refuses it (see RefusedUploadKind), and `refuseKill` rewrites
     * its leading kill so the chain refuses the whole multicall.
     */
    async recordDisputeSubmissions(
        peerIndex: number,
        options: {
            hold?: boolean;
            forward?: boolean;
            failWith?: DisputeSubmissionFailureSpec;
            refuseUpload?: RefusedUploadKind;
            refuseKill?: boolean;
        } = {}
    ): Promise<DisputeSubmissionRecording> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl()
            .stubRecordDisputeSubmissions(
                options.hold ?? false,
                options.failWith,
                options.forward ?? false,
                options.refuseUpload,
                options.refuseKill ?? false
            )
            .request();
        const recorded = () => ctl().getRecordedDisputeSubmissions().request();
        const heldCount = async () => (await recorded()).held;
        return {
            submissions: async () => (await recorded()).submissions,
            heldCount,
            waitUntilHeld: (
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) => waitFor(async () => (await heldCount()) > 0, timeoutMs),
            release: async () => {
                await ctl().releaseDisputeSubmissions().request();
            },
            restore: async () => {
                await ctl().restoreDisputeSubmissions().request();
            }
        };
    }

    /**
     * Record `killDispute`'s on-chain apply on a peer (the real transaction
     * still runs). With `hold: true` every send parks until `release`, so
     * several kills can be staged inside one live kill window.
     */
    async recordDisputeFraudProofApplies(
        peerIndex: number,
        options: {
            hold?: boolean;
            failWith?: DisputeSubmissionFailureSpec;
        } = {}
    ): Promise<{
        applies: () => Promise<RecordedFraudProofApply[]>;
        /** Sends parked at the hold so far. */
        heldCount: () => Promise<number>;
        waitUntilHeld: (count: number, timeoutMs?: number) => Promise<void>;
        release: () => Promise<void>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl()
            .stubRecordDisputeFraudProofApplies(
                options.hold ?? false,
                options.failWith
            )
            .request();
        const recorded = () =>
            ctl().getRecordedDisputeFraudProofApplies().request();
        const heldCount = async () => (await recorded()).held;
        return {
            applies: async () => (await recorded()).applies,
            heldCount,
            waitUntilHeld: (
                count,
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) => waitFor(async () => (await heldCount()) >= count, timeoutMs),
            release: async () => {
                await ctl().releaseDisputeFraudProofApplies().request();
            },
            restore: async () => {
                await ctl().restoreDisputeFraudProofApplies().request();
            }
        };
    }

    /**
     * Fault on peer `peerIndex`: its stored dispute fraud proofs are read with
     * an undecodable encoded proof, so the chain refuses every kill it sends,
     * alone or in a multicall, for a reason that is not moot.
     */
    async undecodableDisputeFraudProofs(
        peerIndex: number
    ): Promise<{ restore: () => Promise<void> }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubUndecodableDisputeFraudProofs().request();
        return {
            restore: async () => {
                await ctl().restoreUndecodableDisputeFraudProofs().request();
            }
        };
    }

    /**
     * Fail a peer's chain estimates of a lone kill as `failure` says: with
     * its custom error (the chain refuses the kill) or its message (a
     * transport failure); only the first `failure.times` when given.
     * `count` is the number of lone-kill estimates seen.
     */
    async failKillEstimates(
        peerIndex: number,
        failure: Omit<DisputeSubmissionFailureSpec, "at">
    ): Promise<{
        count: () => Promise<number>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubKillEstimateFailure(failure).request();
        return {
            count: () => ctl().getKillEstimateCount().request(),
            restore: async () => {
                await ctl().restoreKillEstimateFailure().request();
            }
        };
    }

    /**
     * Answer a peer's chain-signer estimates for the manager `methods` scaled
     * by `numerator / denominator` (the real estimate is still taken and
     * recorded). Stands in for an estimator that reports a smaller or larger
     * figure for the same fraud-proof transaction. With `times`, only the
     * first `times` estimates are scaled.
     */
    async scaleReplayGasEstimates(
        peerIndex: number,
        options: {
            methods: ReplayGasEstimateMethod[];
            numerator: number;
            denominator: number;
            times?: number;
        }
    ): Promise<{
        estimates: () => Promise<RecordedGasEstimate[]>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl()
            .stubScaleReplayGasEstimates(
                options.methods,
                options.numerator,
                options.denominator,
                options.times
            )
            .request();
        return {
            estimates: () => ctl().getRecordedReplayGasEstimates().request(),
            restore: async () => {
                await ctl().restoreScaleReplayGasEstimates().request();
            }
        };
    }

    /**
     * Answer a peer's best-effort dispute multicall estimate so its gas limit
     * is the least at which the call succeeds; the all-or-nothing estimate
     * before it is recorded with its refusal.
     */
    async answerMinimumBestEffortEstimate(peerIndex: number): Promise<{
        estimates: () => Promise<RecordedBestEffortEstimate[]>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubMinimumBestEffortEstimate().request();
        return {
            estimates: () => ctl().getRecordedBestEffortEstimates().request(),
            restore: async () => {
                await ctl().restoreMinimumBestEffortEstimate().request();
            }
        };
    }

    /**
     * Count a peer's local outbound-run verdicts in its dispute audits.
     * `holdFirst` parks the first until `release`; `answerInvalid` answers
     * every verdict with an invalid run.
     */
    async probeOutboundRunVerification(
        peerIndex: number,
        options: { holdFirst?: boolean; answerInvalid?: boolean }
    ): Promise<{
        calls: () => Promise<number>;
        waitUntilHeld: (timeoutMs?: number) => Promise<void>;
        release: () => Promise<void>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl()
            .stubOutboundRunVerification(
                options.holdFirst ?? false,
                options.answerInvalid ?? false
            )
            .request();
        const calls = () => ctl().getOutboundRunVerificationCount().request();
        return {
            calls,
            waitUntilHeld: (
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) => waitFor(async () => (await calls()) > 0, timeoutMs),
            release: async () => {
                await ctl().releaseOutboundRunVerification().request();
            },
            restore: async () => {
                await ctl().restoreOutboundRunVerification().request();
            }
        };
    }

    /**
     * Record each `applyFraudProofs` a peer sends alone, ahead of a dispute
     * upload that does not fit with it (the real transaction still runs).
     * With `failWith` the send fails as that spec says instead. `holdAt`
     * parks the first send before it is sent, or after it landed, until
     * `release`. `limitToFirstProofs` sets the peer's calldata limit to the
     * first `applyFraudProofs` calldata it builds, until `restore`.
     */
    async recordFraudProofsAlone(
        peerIndex: number,
        options: {
            failWith?: DisputeSubmissionFailureSpec;
            holdAt?: FraudProofsAloneHoldPoint;
            limitToFirstProofs?: boolean;
        } = {}
    ): Promise<{
        applies: () => Promise<RecordedFraudProofApply[]>;
        waitUntilHeld: (timeoutMs?: number) => Promise<void>;
        release: () => Promise<void>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl()
            .stubRecordFraudProofsAlone(
                options.failWith,
                options.holdAt,
                options.limitToFirstProofs
            )
            .request();
        const recorded = () => ctl().getRecordedFraudProofsAlone().request();
        return {
            applies: async () => (await recorded()).applies,
            waitUntilHeld: (
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) => waitFor(async () => (await recorded()).held > 0, timeoutMs),
            release: async () => {
                await ctl().releaseFraudProofsAlone().request();
            },
            restore: async () => {
                await ctl().restoreFraudProofsAlone().request();
                if (options.limitToFirstProofs)
                    await ctl().restoreMaxTransactionBytes().request();
            }
        };
    }

    /**
     * Record a peer's reads of the manager's replay requirement (still
     * forwarded to the chain); the first `failFirst` reads reject instead.
     * `hold` parks each read, recorded as pending, until `release`.
     */
    async recordReplayGasReads(
        peerIndex: number,
        options: { failFirst?: number; hold?: boolean } = {}
    ): Promise<{
        reads: () => Promise<RecordedReplayGasRead[]>;
        waitUntilHeld: (count: number, timeoutMs?: number) => Promise<void>;
        release: () => Promise<void>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl()
            .stubRecordReplayGasReads(
                options.failFirst ?? 0,
                options.hold ?? false
            )
            .request();
        return {
            reads: () => ctl().getRecordedReplayGasReads().request(),
            waitUntilHeld: (
                count,
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) =>
                waitFor(
                    async () =>
                        (await ctl().getHeldReplayGasReadCount().request()) >=
                        count,
                    timeoutMs
                ),
            release: async () => {
                await ctl().releaseReplayGasReads().request();
            },
            restore: async () => {
                await ctl().restoreReplayGasReads().request();
            }
        };
    }

    /**
     * Park the peer's audit proof walks (after the audit's pre-walk checks,
     * before the walk, its replay and persistence). `waitUntilHeld` resolves
     * once walks of proofs ending at every given block hash are parked (a
     * hash listed twice needs two parked walks); `release` lets one of them
     * continue; `restore` releases the rest. With `firstOnly` the walks
     * after the first one run unheld. With `afterWalkStart` a walk is parked
     * after its first tier is walked, before that tier's replay.
     */
    async holdProofWalks(
        peerIndex: number,
        options: { firstOnly?: boolean; afterWalkStart?: boolean } = {}
    ): Promise<{
        waitUntilHeld: (latestBlockHashes: string[]) => Promise<void>;
        release: (latestBlockHash: string) => Promise<void>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl()
            .stubHoldProofWalks(
                options.firstOnly ?? false,
                options.afterWalkStart ?? false
            )
            .request();
        return {
            waitUntilHeld: (latestBlockHashes) =>
                waitFor(async () => {
                    const held = await ctl()
                        .getHeldProofWalkBlockHashes()
                        .request();
                    return latestBlockHashes.every(
                        (hash) =>
                            held.filter((parked) => parked === hash).length >=
                            latestBlockHashes.filter(
                                (wanted) => wanted === hash
                            ).length
                    );
                }, this.harness.event.protocolEventTimeoutMs()),
            release: async (latestBlockHash) => {
                if (
                    !(await ctl()
                        .releaseHeldProofWalk(latestBlockHash)
                        .request())
                )
                    throw new Error(
                        `No parked proof walk ends at ${latestBlockHash}`
                    );
            },
            restore: async () => {
                await ctl().restoreProofWalks().request();
            }
        };
    }

    /**
     * Park a peer's auditing-data rebuilds until `release`; `waitUntilHeld`
     * resolves once a rebuild is parked.
     */
    async holdAuditingDataRebuild(
        peerIndex: number,
        at: "output" | "auditingData" = "output"
    ): Promise<{
        waitUntilHeld: (timeoutMs?: number) => Promise<number>;
        release: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubHoldAuditingDataRebuild(at).request();
        return {
            waitUntilHeld: (
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) => ctl().waitForHeldAuditingDataRebuild().request({ timeoutMs }),
            release: async () => {
                await ctl().restoreAuditingDataRebuild().request();
            }
        };
    }

    /**
     * Park a peer's snapshot post at its contract send until `release`, after
     * the post was prepared against the chain; `waitUntilHeld` resolves once
     * a post is parked there. With `at: "broadcast"` it parks later, after
     * its gas estimate passed, so at release it is mined against the chain
     * state then.
     */
    async holdSnapshotPostSend(
        peerIndex: number,
        options?: { adoptionOnly?: boolean; at?: SnapshotPostHoldPoint }
    ): Promise<{
        waitUntilHeld: (timeoutMs?: number) => Promise<number>;
        /** Resolves with the first parked send's revert name, or null when it was mined or nothing was parked. */
        release: () => Promise<string | null>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl()
            .stubHoldSnapshotPostSend(options?.adoptionOnly, options?.at)
            .request();
        return {
            waitUntilHeld: (
                timeoutMs = this.harness.event.protocolEventTimeoutMs({
                    withFirstBlockGrace: true
                })
            ) => ctl().waitForHeldSnapshotPostSend().request({ timeoutMs }),
            // the released send's outcome waits for its block
            release: () =>
                ctl().restoreSnapshotPostSend().request({
                    timeoutMs: this.harness.event.protocolEventTimeoutMs()
                })
        };
    }

    /**
     * Fail a peer's first `failures` adopt-only snapshot posts at their send;
     * later sends run for real. `restore` returns every multicall's call names.
     */
    async failFirstAdoptionPost(
        peerIndex: number,
        failures: number = 1
    ): Promise<{
        recorded: () => Promise<string[][]>;
        restore: () => Promise<string[][]>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubFailFirstAdoptionPost(failures).request();
        return {
            recorded: () => ctl().getRecordedMulticallNames().request(),
            restore: () => ctl().restoreAdoptionPost().request()
        };
    }

    /**
     * Send a peer's first reduce with too little gas, so it is mined and
     * reverts out of gas; later sends run for real.
     */
    async underfundFirstReducePost(peerIndex: number): Promise<{
        /** Mined status of each reduce send: 1 success, 0 failure, null not mined. */
        sendStatuses: () => Promise<(number | null)[]>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubUnderfundFirstReducePost().request();
        return {
            sendStatuses: async () =>
                await ctl().getReduceSendStatuses().request(),
            restore: async () => {
                await ctl().restoreUnderfundedReducePost().request();
            }
        };
    }

    async restoreDisputeInitiationAndDispute(
        peerIndex: number,
        forkId: ForkId
    ): Promise<void> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.restoreDisputeInitiation()
            .request();
        await this.harness.execOnHost(
            peer,
            (sm, args) => sm.disputeManager.dispute(args.forkId),
            { forkId }
        );
    }

    /**
     * Record a peer's dispute audits instead of running them: each counts and
     * answers valid, so the window persists without the audit's replay.
     */
    async recordDisputeAudits(peerIndex: number): Promise<{
        auditCount: () => Promise<number>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubRecordDisputeAudits().request();
        return {
            auditCount: () => ctl().getRecordedDisputeAuditCount().request(),
            restore: async () => {
                await ctl().restoreDisputeAudits().request();
            }
        };
    }

    async suppressDisputeKill(peerIndex: number): Promise<{
        skippedCount: () => Promise<number>;
        /** The first skipped kill also marks the proof as stored. */
        waitUntilSkipped: (timeoutMs?: number) => Promise<void>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubSuppressDisputeKill().request();
        const skippedCount = () =>
            ctl().getSuppressedDisputeKillCount().request();
        return {
            skippedCount,
            waitUntilSkipped: (
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) => waitFor(async () => (await skippedCount()) > 0, timeoutMs),
            restore: async () => {
                await ctl().restoreDisputeKill().request();
            }
        };
    }

    /** Count peer `peerIndex`'s full state-proof builds; `failFirst` fails the first. */
    async countStateProofBuilds(
        peerIndex: number,
        options: { failFirst: boolean } = { failFirst: false }
    ): Promise<{ count: () => Promise<number> }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubCountStateProofBuilds(options).request();
        return { count: () => ctl().getStateProofBuildCount().request() };
    }

    /** Record-only: count a peer's direct final-dispute reductions (`completeWithGenesis`). */
    async countCompleteWithGenesis(
        peerIndex: number
    ): Promise<{ count: () => Promise<number> }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubCountCompleteWithGenesis().request();
        return { count: () => ctl().getCompleteWithGenesisCount().request() };
    }

    private async disputeMutexWaiterCount(peerIndex: number): Promise<number> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.getDisputeMutexWaiterCount()
            .request();
    }

    /** Resolve once a second `dispute()` caller is queued behind the mutex. */
    async waitUntilDisputeMutexContended(
        peerIndex: number,
        timeoutMs = this.harness.event.protocolEventTimeoutMs()
    ): Promise<void> {
        await waitFor(
            async () => (await this.disputeMutexWaiterCount(peerIndex)) > 0,
            timeoutMs
        );
    }

    /**
     * Resolve once no `dispute()` holds or waits on the peer's dispute mutex
     * and no dispute event is still being handled.
     */
    async waitUntilDisputeMutexIdle(
        peerIndex: number,
        timeoutMs = this.harness.event.protocolEventTimeoutMs()
    ): Promise<void> {
        await waitFor(
            () => this.peerStub(peerIndex).isDisputeMutexIdle().request(),
            timeoutMs
        );
    }

    /**
     * Park a peer's `constructDispute` at its first async boundary (the state
     * proof read) for `forkId`. `waitUntilParked` resolves once a construction
     * is actually held, so a test can land a real fraud proof inside the window
     * and then `release` it.
     */
    async holdConstructDisputeAtStateProof(
        peerIndex: number,
        forkId: ForkId
    ): Promise<ConstructDisputeHold> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubPauseConstructDisputeAtStateProof(forkId).request();
        this.logger.debug(
            `Holding constructDispute at the state proof read on peer ${peerIndex}`
        );
        const parkedCount = async () =>
            (await ctl().getPausedConstructDisputeStatus().request()).entered;
        return {
            parkedCount,
            uploadConstructions: async () =>
                (await ctl().getPausedConstructDisputeStatus().request())
                    .uploadConstructions,
            waitUntilParked: (
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) => waitFor(async () => (await parkedCount()) > 0, timeoutMs),
            resume: async () => {
                await ctl().releasePausedConstructDispute().request();
            },
            release: async () => {
                await ctl().restorePausedConstructDispute().request();
            }
        };
    }

    /** Make `ReductionManager.tryReduce` a counted no-op. Returns a teardown. */
    async reduceNoop(peerIndex: number): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness.control(peer).stub.stubReduceNoop().request();
        return async () => {
            await this.harness.control(peer).stub.restoreReduce().request();
        };
    }

    /** Count `ReductionManager.tryReduce` calls while forwarding to the real one. */
    async recordReduce(peerIndex: number): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness.control(peer).stub.stubRecordReduce().request();
        return async () => {
            await this.harness.control(peer).stub.restoreReduce().request();
        };
    }

    async reduceCallCount(peerIndex: number): Promise<number> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.getReduceCallCount()
            .request();
    }

    async releaseReductionWithSimulationError(
        peerIndex: number,
        errorName: ReductionSimulationErrorName
    ): Promise<void> {
        const stub = this.harness.control(this.harness.getPeer(peerIndex)).stub;
        await stub.stubNextReductionSimulationError(errorName).request();
        await stub.restoreReductionTasks(true).request();
    }

    /**
     * Record the peer's `spectateService.requestSync` calls; `forward: false`
     * records without running the real sync (keeps the sync-failure
     * punishment path quiet during staging). With `holdResults`, each
     * forwarded result is parked after its settle is recorded, until the
     * returned restore runs.
     */
    async recordSpectateSync(
        peerIndex: number,
        options: { forward: boolean; holdResults?: boolean }
    ): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubRecordSpectateSync(
                options.forward,
                options.holdResults ?? false
            )
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.restoreSpectateSync()
                .request();
        };
    }

    /**
     * Drop every network-delivered block confirmation on a peer while the
     * control port still ingests: blind to gossip, transports live. Returns
     * a teardown.
     */
    async dropNetworkConfirmations(
        peerIndex: number
    ): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubDropNetworkConfirmations()
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.restoreDropNetworkConfirmations()
                .request();
        };
    }

    /**
     * Hold a peer's own sync at its application step, keeping it in flight
     * toward its responder; with `responderIndex`, only that responder's
     * answers; with `fail`, each held application fails at release. Returns
     * the entered count, the held applications' results once they finish,
     * and a release.
     */
    async holdSpectateSyncApplication(
        peerIndex: number,
        responderIndex?: number,
        fail = false
    ): Promise<{
        entered: () => Promise<number>;
        results: () => Promise<boolean[]>;
        release: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl()
            .stubHoldSpectateSyncApplication(
                responderIndex === undefined
                    ? undefined
                    : this.harness.getPeer(responderIndex).address,
                fail
            )
            .request();
        return {
            entered: async () =>
                await ctl().getHeldSpectateSyncApplicationCount().request(),
            results: async () =>
                await ctl().getHeldSpectateSyncApplicationResults().request(),
            release: async () => {
                await ctl().restoreHoldSpectateSyncApplication().request();
            }
        };
    }

    /**
     * Hold every contract log of a peer, as a paused runtime that handles no
     * chain event. The returned release starts them in arrival order, running
     * concurrently as the resumed runtime does, and resolves with the error
     * message of each dispatch that failed. A release of named `events`
     * starts only their logs and keeps the rest held; a release without
     * events starts all and ends the hold.
     */
    async holdContractLogs(
        peerIndex: number
    ): Promise<(events?: string[]) => Promise<string[]>> {
        const ctl = () =>
            this.harness.control(this.harness.getPeer(peerIndex)).stub;
        await ctl().stubHoldContractLogs().request();
        return async (keptEvents = []) =>
            await ctl().releaseContractLogs(keptEvents).request({
                timeoutMs: this.harness.event.protocolEventTimeoutMs()
            });
    }

    /**
     * Lower peer `peerIndex`'s per-transaction calldata limit to
     * `maxTransactionBytes`. Returns the restore.
     */
    async limitTransactionBytes(
        peerIndex: number,
        maxTransactionBytes: number
    ): Promise<() => Promise<void>> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().limitTransactionBytes(maxTransactionBytes).request();
        return async () => {
            await ctl().restoreMaxTransactionBytes().request();
        };
    }

    /**
     * Raise the upload cap peer `peerIndex`'s dispute builder fits its
     * disputes against to `maxDisputeUploadBytes`; the chain keeps its own.
     * Returns the restore.
     */
    async raiseDisputeUploadCap(
        peerIndex: number,
        maxDisputeUploadBytes: number
    ): Promise<() => Promise<void>> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().raiseDisputeUploadCap(maxDisputeUploadBytes).request();
        return async () => {
            await ctl().restoreDisputeUploadCap().request();
        };
    }

    /**
     * Stop a peer running the participant-timeout check, so staging is not cut
     * short by a real timeout dispute. Returns a teardown.
     */
    async suppressTimeoutCheck(
        peerIndex: number
    ): Promise<() => Promise<void>> {
        const peer = this.harness.getPeer(peerIndex);
        await this.harness
            .control(peer)
            .stub.stubSuppressTimeoutCheck()
            .request();
        return async () => {
            await this.harness
                .control(peer)
                .stub.restoreSuppressTimeoutCheck()
                .request();
        };
    }

    /**
     * Record every scheduled task's label and delay on a peer; tasks matching
     * `suppressPrefix` are recorded without running.
     */
    async recordScheduledTasks(
        peerIndex: number,
        options: { suppressPrefix?: string } = {}
    ): Promise<{
        tasks: () => Promise<{ taskName: string; delayMs: number }[]>;
        restore: () => Promise<void>;
    }> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubRecordScheduledTasks(options.suppressPrefix).request();
        return {
            tasks: async () =>
                (await ctl().getRecordedScheduledTasks().request()).tasks,
            restore: async () => {
                await ctl().restoreRecordScheduledTasks().request();
            }
        };
    }

    /** Staging: force a peer's session status (fault injection). */
    async setPeerStatus(peerIndex: number, status: Status): Promise<void> {
        await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.setPeerStatus(status)
            .request();
    }

    /** Forwarded syncs of the recorder that settled, timed in the peer's runtime. */
    async spectateSyncSettles(
        peerIndex: number
    ): Promise<SpectateSyncSettle[]> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.getSpectateSyncSettles()
            .request();
    }

    async spectateSyncCallCount(peerIndex: number): Promise<number> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.getSpectateSyncCallCount()
            .request();
    }

    /**
     * Addresses this peer asked to sync from, once `count` sync calls have
     * landed. Resolved by the record stub, so no polling - but the request is
     * parked host-side for as long as that takes, so it needs a timeout well
     * past the queue window (the RPC default is 6s).
     */
    async spectateSyncTargetsWait(
        peerIndex: number,
        count: number,
        timeoutMs = this.harness.event.protocolEventTimeoutMs()
    ): Promise<string[]> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .stub.waitForSpectateSyncCalls(count)
            .request({ timeoutMs });
    }

    /**
     * Record the evidence comparisons a peer runs after its dispute audits
     * (each call is forwarded). `fault` fails only the next comparison.
     */
    async recordEvidenceComparisons(
        peerIndex: number,
        options: { fault?: EvidenceComparisonFault } = {}
    ): Promise<EvidenceComparisonRecording> {
        const ctl = () => this.peerStub(peerIndex);
        await ctl().stubRecordEvidenceComparisons(options.fault).request();
        const recorded = () => ctl().getRecordedEvidenceComparisons().request();
        const comparisons = async () => (await recorded()).comparisons;
        const audits = async () => (await recorded()).audits;
        return {
            comparisons,
            audits,
            disputeBuilds: async () => (await recorded()).disputeBuilds,
            waitUntilSettled: (
                count,
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) =>
                waitFor(
                    async () =>
                        (await comparisons()).filter(
                            (comparison) => comparison.outcome !== "pending"
                        ).length >= count,
                    timeoutMs
                ),
            waitUntilAudited: (
                count,
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) =>
                waitFor(
                    async () => (await audits()).length >= count,
                    timeoutMs
                ),
            waitUntilHeld: (
                timeoutMs = this.harness.event.protocolEventTimeoutMs()
            ) => waitFor(async () => (await recorded()).isHolding, timeoutMs),
            releaseHeld: async (release) => {
                if (
                    !(await ctl()
                        .releaseHeldEvidenceComparison(release)
                        .request())
                )
                    throw new Error("No evidence comparison is held");
            },
            repeatLastAudit: () => ctl().repeatLastEvidenceAudit().request(),
            restore: async () => {
                await ctl().restoreEvidenceComparisons().request();
            }
        };
    }
}
