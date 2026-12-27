import SpectateServiceRpcMethods from "./SpectateRpcMethods";
import SyncDryRun, { type VerifiedSync } from "./SyncDryRun";
import {
    isResponderSyncingResponse,
    RESPONDER_SYNCING,
    type SpectateResponse,
    type SyncRequest
} from "./syncMessages";
import SyncPayloadGenerator from "./SyncPayloadGenerator";
import SyncPayloadVerifier from "./SyncPayloadVerifier";
import {
    ABORTED,
    abstain,
    reject,
    RESPONDER_SYNCING_RESULT,
    suspect,
    type SyncResult,
    SyncVerdict,
    verified
} from "./syncVerdict";
import { DisconnectPolicy } from "@/DisconnectPolicy";
import { StateSnapshot } from "@/models";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import { HandshakeCompletedGuard } from "@/rpc/network/guards";
import { MergeOutcome, type MergeResult } from "@/stateProof/StateProofModule";
import NetworkTransport from "@/transport/NetworkTransport";
import { Status, SyncPayload } from "@/types";
import type { ChecksumAddress } from "@/types/types";
import { Address, Bytes, ChannelId, ForkId } from "@/types/types";
import { getChecksumAddress } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";

/**
 * The sync service, the single entry of the spectate RPC. It asks peers
 * for sync payloads and applies a verified sync to the canonical state proof. Its steps know
 * no roles: each returns a verdict (`SyncVerdict`), and only the top
 * level (`requestSync`) decides what that means for the peer and for this
 * node. The responder's payload is built by `SyncPayloadGenerator`; the
 * requester's chain checks are `SyncPayloadVerifier`'s, the dry run of the
 * tail is `SyncDryRun`'s.
 */
class SpectateService extends ANetworkRpcService<SpectateServiceRpcMethods> {
    // aborted by `dispose`: every wait for the chain head ends
    private readonly disposal = new AbortController();
    // connections whose loss or suspicion was counted against the peer
    private readonly countedTransports = new WeakSet<NetworkTransport>();
    private readonly generator: SyncPayloadGenerator;
    private readonly verifier: SyncPayloadVerifier;
    private readonly dryRun: SyncDryRun;

    constructor(p2pManager: P2PManager) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "SpectateService"
            })
        );
        this.guards = [new HandshakeCompletedGuard(this)];
        this.generator = new SyncPayloadGenerator(
            p2pManager,
            this.logger.child({ component: "SyncPayloadGenerator" })
        );
        this.verifier = new SyncPayloadVerifier(
            p2pManager,
            this.logger.child({ component: "SyncPayloadVerifier" }),
            this.disposal.signal
        );
        this.dryRun = new SyncDryRun(
            p2pManager,
            this.logger.child({ component: "SyncDryRun" })
        );
    }

    public createRPCMethods(
        transport: NetworkTransport
    ): SpectateServiceRpcMethods {
        return new SpectateServiceRpcMethods(transport, this);
    }

    /**
     * Syncs the latest fork from `peerAddress`: any proven state, or, with
     * `blockHeight`, a specific block or newer when `forkId` is the latest
     * fork. Concurrent requests run independently: each dry-runs on its
     * own detached proof and the canonical merge resolves them. The top
     * level decides on the result: a rejected peer goes to `onRejected`;
     * a suspected or silent one loses its connection and spends its retry
     * bound. An aborted sync has no verdict on the peer: this node left the
     * channel.
     */
    public async requestSync(
        peerAddress: Address,
        channelId: ChannelId,
        forkId?: ForkId,
        blockHeight?: number,
        // Two agreement windows: a busy honest peer builds its proof in that time, and a
        // timeout cuts the peer's connection.
        timeoutMs = this.p2pManager.stateManager.timeConfig.agreementTime *
            2 *
            1000
    ): Promise<SyncResult> {
        const normalizedPeerAddress = getChecksumAddress(peerAddress);
        const syncRequest: SyncRequest = { channelId, forkId, blockHeight };
        const transport =
            this.p2pManager.profileManager.getTransportByEvmAddress(
                normalizedPeerAddress
            );
        const result = await this.sync(
            normalizedPeerAddress,
            syncRequest,
            timeoutMs
        );
        if (result.verdict === SyncVerdict.Rejected)
            await this.onRejected(normalizedPeerAddress, result.reason!);
        else if (result.verdict === SyncVerdict.Suspected)
            this.onSuspected(normalizedPeerAddress, transport, result.reason!);
        return result;
    }

    /**
     * Generate payload to prove the latest possible snapshot
     * (but don't send it on-chain - send it to the spectator).
     */
    public generateSyncPayload(
        syncRequest: SyncRequest
    ): Promise<SyncPayload | typeof RESPONDER_SYNCING | undefined> {
        return this.generator.generate(syncRequest);
    }

    /** End every pending wait for the chain head. */
    public dispose(): void {
        this.disposal.abort();
    }

    /**
     * Asks the peer for its proof and judges the answer: the chain checks
     * (`SyncPayloadVerifier`), the dry run of the tail (`SyncDryRun`), then
     * the merge into the canonical proof. The channel is taken from our own
     * `syncRequest`, never from the peer's echo. A throw is an internal
     * failure, no verdict on the peer.
     */
    private async sync(
        peerAddress: ChecksumAddress,
        syncRequest: SyncRequest,
        timeoutMs: number
    ): Promise<SyncResult> {
        this.logger.debug("spectateSync - starting", {
            peerAddress,
            syncRequest,
            timeoutMs
        });
        // the fork this node is on when the sync starts: a merge after this
        // node moved to another fork meanwhile takes nothing
        const startForkId = this.p2pManager.stateManager.forkId;
        let response: SpectateResponse;
        try {
            response = await this.remoteRpc.spectateService
                .onSpectateRequest(syncRequest)
                .request(peerAddress, { timeoutMs });
        } catch (error) {
            // Silence, a refusal, or a lost transport is not proven
            // misbehaviour
            return suspect(`request failed: ${errorMessage(error)}`);
        }
        if (isResponderSyncingResponse(response)) {
            // a peer that sent the requested block owes its proof
            if (syncRequest.blockHeight !== undefined)
                return reject("still syncing against the requested height");
            // the peer has no state to prove yet: no verdict
            return RESPONDER_SYNCING_RESULT;
        }
        // a successful RPC answer can still be null or carry no payload
        const encodedSyncPayload = (
            response as { encodedSyncPayload?: Bytes } | null
        )?.encodedSyncPayload;
        if (!encodedSyncPayload) return reject("answer without a payload");
        const checked = await this.verifier.verify(
            peerAddress,
            syncRequest,
            encodedSyncPayload
        );
        if (!checked.payload) return checked;
        const verification = await this.dryRun.run(
            peerAddress,
            checked.payload
        );
        if (!verification.sync) return verification;
        return this.applySync(peerAddress, verification.sync, startForkId);
    }

    /**
     * Brings a verified sync into the canonical proof under the validation
     * mutex. The proof passed every check: a node that does not take it
     * has no verdict on the peer (abstained), and the result still names
     * the fork the proof proved latest, so a caller can judge the peer by
     * it. A conflict is judged by the conflicting-histories check alone.
     * - a node whose channel closed or aborted during the verification
     *   takes nothing, not even outbound message blocks.
     * - otherwise the payload's outbound message blocks are always kept.
     * - a fork deleted at its cleanup boundary (its reduction is final on
     *   chain) is never installed again.
     * - a node that moved to another fork during the verification takes
     *   nothing else.
     * - the verified inputs are stored (`storeVerifiedInputs`), then the
     *   canonical proof merges the detached one (`StateProofModule.merge`),
     *   checked against every block accepted since the dry run started.
     *   `Conflict`: nothing is taken; the conflicting runs and the retained
     *   one captured under the mutex go to the conflicting-histories check
     *   (`SyncDryRun.onConflictingHistory`). `Frozen`: the fork is
     *   disputed here; nothing is taken, the canonical view stays frozen
     *   and the peer is not blamed (abstained). `Install`:
     *   unless the fork is one this node left, the detached proof is
     *   installed (`StateApplicationService.installLatestState`, which
     *   replays this signer's membership changes of the newly canonical
     *   blocks, signs and relays each one by its own participant union,
     *   and publishes their contract events before the turn notice);
     *   an install that no longer applies takes nothing.
     *   `Merged`: the merge took the signatures.
     * After the mutex: the reduced forks of served final windows are
     * deleted, and the chain's snapshot the proof was verified against is
     * handled as its event is (`EventHandler.onStateSnapshotUpdated`): a spectator that
     * cannot follow it (above or against the supplied history) aborts; for
     * a committed peer either is an internal failure. A later snapshot is
     * the chain event's. A verified tail that passes the milestone bound is
     * taken up to the bound; the sync abstains on the rest, with no blame:
     * when the canonical last milestone is still full, a spectator aborts
     * (the merge's growth triggers request the bound dispute).
     */
    private async applySync(
        peerAddress: string,
        sync: VerifiedSync,
        startForkId: ForkId
    ): Promise<SyncResult> {
        const stateManager = this.p2pManager.stateManager;
        const { forkId, detached } = sync;
        const merged = await stateManager.withMutex(
            async (): Promise<MergeResult | undefined> => {
                // the channel closed or aborted during the verification:
                // nothing of the proof reaches the canonical store
                if (!stateManager.validationService.isChannelEngaged())
                    return undefined;
                // outbound message blocks are not dropped: the payload's
                // and the dry run's are kept whatever the sync takes
                stateManager.stateProof.keepOutboundMessageBlocks(detached);
                // this node moved to another fork: the verified lineage did
                // not start from it
                if (
                    stateManager.forkId !== startForkId &&
                    stateManager.forkId !== forkId
                )
                    return undefined;
                this.storeVerifiedInputs(sync);
                const result = stateManager.stateProof.merge(detached, forkId);
                if (
                    result.outcome === MergeOutcome.Frozen ||
                    result.outcome === MergeOutcome.Conflict
                ) {
                    this.logger.info("Sync takes nothing of the proof", {
                        peerAddress,
                        forkId,
                        outcome: result.outcome
                    });
                    return result;
                }
                // a fork this node left (a successor is installed) is never
                // active again, also before its cleanup boundary
                if (
                    result.outcome === MergeOutcome.Install &&
                    stateManager.isLeftFork(forkId)
                )
                    return undefined;
                if (result.outcome === MergeOutcome.Merged) return result;
                if (
                    !(await stateManager.stateApplicationService.installLatestState(
                        detached.toInstall(forkId)
                    ))
                )
                    return undefined;
                return result;
            },
            { taskName: "applySync" }
        );
        if (!merged)
            return stateManager.abortFlush !== undefined
                ? ABORTED
                : abstain(forkId);
        if (merged.outcome === MergeOutcome.Conflict)
            return this.dryRun.onConflictingHistory(
                peerAddress,
                merged.conflictingRuns,
                merged.retained
            );
        // the left forks whose reduction the sync found final on chain
        // reached their cleanup boundary
        for (const finalForkId of sync.finalForkIds)
            stateManager.reductionManager.deleteReducedFork(finalForkId);
        const isFrozen = merged.outcome === MergeOutcome.Frozen;
        if (isFrozen && !stateManager.stateProof.hasProof(forkId))
            return abstain(forkId);
        // the chain's snapshot after the merge, handled as its
        // event is: anchor adoption, on-chain membership, exit, close. A
        // spectator that cannot follow it aborts.
        await stateManager.eventHandler.onStateSnapshotUpdated(
            stateManager.channelId,
            sync.chainSnapshot
        );
        if (stateManager.abortFlush !== undefined) return ABORTED;
        if (isFrozen || stateManager.status === Status.NOT_OPENED)
            return abstain(forkId);
        if (sync.isTailCutAtBound) return this.onTailCutAtBound(forkId);
        this.logger.debug(
            "Spectator successfully synced to latest proven state"
        );
        return verified(forkId);
    }

    /**
     * A sync whose verified tail passes the milestone bound, after its merge:
     * when the canonical last milestone is still full after finality and
     * compaction, a spectator aborts (the canonical proof's growth
     * triggers already requested the bound dispute at the merge). The rest
     * of the tail is not applied: no verdict on the peer.
     */
    private onTailCutAtBound(forkId: ForkId): SyncResult {
        const stateManager = this.p2pManager.stateManager;
        if (stateManager.stateProof.isAtMilestoneBound(forkId)) {
            stateManager.abortSpectator(
                "the milestone limit stops the sync replay"
            );
            if (stateManager.abortFlush !== undefined) return ABORTED;
        }
        return abstain(forkId);
    }

    /**
     * Stores on the canonical side the verified inputs of each window this
     * sync reduced itself (an unresolved reduction still needs its
     * execution inputs): the reduction's latest state and inbound blocks.
     * A fork deleted meanwhile at its cleanup boundary needs no inputs.
     */
    private storeVerifiedInputs({
        disputeWindows,
        selfReducedForkIds
    }: VerifiedSync): void {
        const stateManager = this.p2pManager.stateManager;
        for (const window of disputeWindows) {
            const [reduction] = window.reduction;
            const windowForkId = String(window.forkId) as ForkId;
            if (
                !reduction ||
                !selfReducedForkIds.has(windowForkId) ||
                stateManager.reductionManager.isDeletedReducedFork(windowForkId)
            )
                continue;
            stateManager.stateProof.keepReductionState(
                StateSnapshot.from(reduction.latestStateSnapshot),
                reduction.latestEncodedStateMachineState as Bytes
            );
            for (const inboundBlock of reduction.inboundMessageBlocksAppliedInReduce)
                stateManager.storage.inboundMessages.store(inboundBlock);
        }
    }

    /**
     * The top-level decision on a suspected or silent peer: no proven
     * misbehaviour, but the peer may have caused it. It loses its connection
     * and spends its shared retry bound, so a repeat ends in a cut. Requests
     * that ran at once over one connection (`transport`) count once.
     */
    private onSuspected(
        peerAddress: ChecksumAddress,
        transport: NetworkTransport | null,
        reason: string
    ): void {
        if (transport) {
            if (this.countedTransports.has(transport)) return;
            this.countedTransports.add(transport);
        }
        this.logger.debug("spectateSync - peer suspected", {
            peerAddress,
            reason
        });
        this.p2pManager.disconnectConnection(
            peerAddress,
            DisconnectPolicy.allowRetry()
        );
    }

    /**
     * The top-level decision on a rejected peer, also for an owed block:
     * it is punished as any offending sender is (`MembershipService.punishOffenders`):
     * blacklisted, and a spectator aborts only when the peer is a
     * participant or pending participant.
     */
    private async onRejected(
        peerAddress: ChecksumAddress,
        reason: string
    ): Promise<void> {
        this.logger.debug("spectateSync - peer rejected", {
            peerAddress,
            reason
        });
        await this.p2pManager.stateManager.membershipService.punishOffenders(
            new Set([peerAddress]),
            `sync rejected: ${reason}`
        );
    }
}

export default SpectateService;
