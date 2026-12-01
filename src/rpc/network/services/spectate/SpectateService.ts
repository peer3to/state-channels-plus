import SpectateServiceRpcMethods from "./SpectateRpcMethods";
import { DisconnectPolicy } from "@/DisconnectPolicy";
import { END_OF_BLOCK_LOG_INDEX } from "@/eventHandlers/EventHandler";
import { Block, StateSnapshot } from "@/models";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import { HandshakeCompletedGuard } from "@/rpc/network/guards";
import type { ReductionComputation } from "@/stateManager/reduction/ReductionComputationService";
import { findDoubleSigners } from "@/stateManager/utils/findDoubleSigners";
import {
    ProofTier,
    type ProofTierWalk,
    type StatePoint,
    type StateProofEvidence
} from "@/stateProof/types";
import NetworkTransport from "@/transport/NetworkTransport";
import { DisputeWindowVerification, SyncPayload } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import type { ChecksumAddress } from "@/types/types";
import { Address, Bytes, ChannelId, Hash, ForkId } from "@/types/types";
import { Codec, getChecksumAddress, hash, Type } from "@/utils";
import { channelKey } from "@/utils/channelKey";
import { errorMessage } from "@/utils/errorMessage";
import { isLocalEvmExecutionFailure } from "@/utils/evmErrorHandler";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { ZeroHash } from "ethers";

/** The state a sync installs and where its last-run replay starts. */
type SyncReplayBase = StatePoint & {
    /** the blocks from the base's to the final point, replayed before the install */
    blocks: Block[];
};

type VerifiedSync = {
    walk: ProofTierWalk;
    evidence: StateProofEvidence;
    base: SyncReplayBase;
    /** windows this sync's own reduction verified: only their reduce input is stored */
    selfReducedForkIds: Set<ForkId>;
};

export interface SyncRequest {
    channelId: ChannelId;
    forkId?: ForkId;
    blockHeight?: number;
}

/**
 * The answer to a sync request: the encoded sync payload, or a note that the
 * responder is still in its own initial sync and cannot prove a state yet.
 */
export type SpectateResponse =
    | { encodedSyncPayload: Bytes }
    | { isResponderSyncing: true };

/** A malformed answer is no syncing note: the payload check rejects it. */
function isResponderSyncingResponse(
    response: SpectateResponse
): response is { isResponderSyncing: true } {
    return (
        (response as { isResponderSyncing?: unknown } | null)
            ?.isResponderSyncing === true
    );
}

/**
 * `walk` passed only from a trusted start below this peer's own final point
 * (the local diamond's or the chain's anchor, or the fork genesis), not from
 * that final point. An anchor at or above the final point is this peer's
 * start: a proof walked from it is walked from where this peer stands.
 */
function passedBelowOwnFinalPoint(walk: ProofTierWalk): boolean {
    const localFinalized = walk.localFinalized;
    if (!localFinalized || walk.tier === ProofTier.LocalFinalized) return false;
    return (walk.start?.blockHeight ?? -1) < localFinalized.blockHeight;
}

/**
 * `walk` passed from this peer's own final point, but the proof ends below
 * it (`provenHeight`): the walk skipped every milestone and checked nothing
 * of the proof.
 */
function checkedNothingBelowOwnFinalPoint(
    walk: ProofTierWalk,
    provenHeight: number
): boolean {
    return (
        walk.tier === ProofTier.LocalFinalized &&
        provenHeight < walk.localFinalized!.blockHeight
    );
}

/** A sync request's result for its caller. */
export enum SyncResult {
    Synced,
    Failed,
    /** the responder is still in its own initial sync: no verdict on it */
    ResponderSyncing
}

/**
 * An applied sync payload's result. `unsettledForkId`: the chain has not
 * reduced this fork's dispute window yet -> the sync failed with no verdict
 * and is provable once the chain has.
 */
export interface SyncOutcome {
    synced: boolean;
    unsettledForkId?: ForkId;
}

class SpectateService extends ANetworkRpcService<SpectateServiceRpcMethods> {
    private readonly inFlightByPeerAddress: Map<
        ChecksumAddress,
        { request: SyncRequest; result: Promise<SyncResult> }
    > = new Map();
    // per peer: how many `syncBlockSource` callers wait for its answer
    private readonly blockSourceWaitersByPeerAddress: Map<
        ChecksumAddress,
        number
    > = new Map();
    // aborted by `dispose`: every wait for a window's chain reduction ends
    private readonly disposal = new AbortController();

    constructor(p2pManager: P2PManager) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "SpectateService"
            })
        );
        this.guards = [new HandshakeCompletedGuard(this)];
    }

    public createRPCMethods(
        transport: NetworkTransport
    ): SpectateServiceRpcMethods {
        return new SpectateServiceRpcMethods(transport, this);
    }

    /**
     * `requestSync` of a block's source (intake and its source probes). A
     * source that answers it is still in its own initial sync has no block
     * to send: the answer is a failed request and takes a failed request's
     * counted close, once per answer however many callers share it. An
     * answer no block-source caller waits for gets no consequence.
     */
    public async syncBlockSource(
        peerAddress: Address,
        channelId: ChannelId,
        forkId: ForkId,
        blockHeight: number
    ): Promise<boolean> {
        const normalizedPeerAddress = getChecksumAddress(peerAddress);
        const waiters = this.blockSourceWaitersByPeerAddress;
        waiters.set(
            normalizedPeerAddress,
            (waiters.get(normalizedPeerAddress) ?? 0) + 1
        );
        try {
            const result = await this.requestSync(
                peerAddress,
                channelId,
                forkId,
                blockHeight
            );
            return result === SyncResult.Synced;
        } finally {
            const remaining = waiters.get(normalizedPeerAddress)! - 1;
            if (remaining === 0) waiters.delete(normalizedPeerAddress);
            else waiters.set(normalizedPeerAddress, remaining);
        }
    }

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
        const syncRequest: SyncRequest = {
            channelId,
            forkId,
            blockHeight
        };
        this.logger.debug("spectateSync - starting", {
            peerAddress,
            syncRequest,
            timeoutMs
        });
        const normalizedPeerAddress = getChecksumAddress(peerAddress);

        let inFlight = this.inFlightByPeerAddress.get(normalizedPeerAddress);
        while (inFlight) {
            const request = inFlight.request;
            const coversRequest =
                request.channelId === channelId &&
                request.forkId === forkId &&
                (request.blockHeight === blockHeight ||
                    (request.blockHeight !== undefined &&
                        blockHeight !== undefined &&
                        request.blockHeight >= blockHeight));
            const result = await inFlight.result;
            if (result !== SyncResult.Synced || coversRequest) return result;
            inFlight = this.inFlightByPeerAddress.get(normalizedPeerAddress);
        }

        const attempt = this.runSync(
            normalizedPeerAddress,
            syncRequest,
            timeoutMs
        );
        this.inFlightByPeerAddress.set(normalizedPeerAddress, {
            request: syncRequest,
            result: attempt
        });
        try {
            return await attempt;
        } finally {
            this.inFlightByPeerAddress.delete(normalizedPeerAddress);
        }
    }

    /** End every pending wait for a window's chain reduction. */
    public dispose(): void {
        this.disposal.abort();
    }

    private async runSync(
        normalizedPeerAddress: ChecksumAddress,
        syncRequest: SyncRequest,
        timeoutMs: number
    ): Promise<SyncResult> {
        let outcome = await this.requestAndApply(
            normalizedPeerAddress,
            syncRequest,
            timeoutMs
        );
        // a window the chain has not reduced -> wait for its reduction, then
        // ask the same peer again. a pass names only a window the chain had
        // not reduced, which the next pass finds reduced
        while (
            outcome !== SyncResult.ResponderSyncing &&
            outcome.unsettledForkId !== undefined
        ) {
            const reduced = await this.waitForChainReduction(
                normalizedPeerAddress,
                syncRequest.channelId,
                outcome.unsettledForkId
            );
            if (!reduced) break;
            outcome = await this.requestAndApply(
                normalizedPeerAddress,
                syncRequest,
                timeoutMs
            );
        }
        if (outcome === SyncResult.ResponderSyncing) return outcome;
        return outcome.synced ? SyncResult.Synced : SyncResult.Failed;
    }

    private async requestAndApply(
        normalizedPeerAddress: ChecksumAddress,
        syncRequest: SyncRequest,
        timeoutMs: number
    ): Promise<SyncOutcome | SyncResult.ResponderSyncing> {
        let response: SpectateResponse;
        try {
            response = await this.remoteRpc.spectateService
                .onSpectateRequest(syncRequest)
                .request(normalizedPeerAddress, { timeoutMs });
        } catch (error) {
            // Silence, a refusal, or a lost transport is not proven
            // misbehaviour: it spends the peer's shared retry bound.
            this.logger.debug("spectateSync - request failed", {
                peerAddress: normalizedPeerAddress,
                error: errorMessage(error)
            });
            this.p2pManager.disconnectConnection(
                normalizedPeerAddress,
                DisconnectPolicy.allowRetry()
            );
            return { synced: false };
        }
        if (isResponderSyncingResponse(response)) {
            // not a failure: the peer has no state to prove yet. a block's
            // source has no block to send either: see `syncBlockSource`
            this.logger.debug("spectateSync - responder still syncing", {
                peerAddress: normalizedPeerAddress
            });
            if (this.blockSourceWaitersByPeerAddress.has(normalizedPeerAddress))
                this.p2pManager.disconnectConnection(
                    normalizedPeerAddress,
                    DisconnectPolicy.allowRetry()
                );
            return SyncResult.ResponderSyncing;
        }
        try {
            return await this.applySyncResponse(
                normalizedPeerAddress,
                syncRequest,
                response.encodedSyncPayload
            );
        } catch (error) {
            // applySyncResponse rejects the peer's faults itself; a throw is an
            // internal failure, no verdict on the peer
            this.logger.error("spectateSync - failed", {
                peerAddress: normalizedPeerAddress,
                error: errorMessage(error)
            });
            throw error;
        }
    }

    /**
     * Resolves true once the chain has recorded the reduction of `forkId`'s
     * dispute window, false when the runtime stops first. A failed chain
     * read rejects.
     */
    private async waitForChainReduction(
        peerAddress: string,
        channelId: ChannelId,
        forkId: ForkId
    ): Promise<boolean> {
        if (this.disposal.signal.aborted) return false;
        const stateManager = this.p2pManager.stateManager;
        this.logger.debug(
            "spectateSync - waiting for the chain to reduce a dispute window",
            { peerAddress, forkId }
        );
        // ended by the wait's own exit or by `dispose`
        const ended = new AbortController();
        const endOnDispose = () => ended.abort();
        this.disposal.signal.addEventListener("abort", endOnDispose);
        const reducedEvent = stateManager.events
            .next(
                "eventHandler",
                "onDisputeReducedResultCommitted",
                (reducedChannelId, reducedWindowForkId) =>
                    channelKey(reducedChannelId) === channelKey(channelId) &&
                    reducedWindowForkId === forkId,
                ended.signal
            )
            .then((args) => args !== undefined);
        // a reduction mined between the window read and the subscription
        // fired an event this listener never saw
        const reducedBeforeSubscribe = stateManager.stateChannelManagerContract
            .getReducedResult(channelId, forkId)
            .then(({ reducedForkId }) =>
                reducedForkId !== ZeroHash ? true : reducedEvent
            );
        try {
            const reduced = await Promise.race([
                reducedEvent,
                reducedBeforeSubscribe
            ]);
            this.logger.debug("spectateSync - dispute window wait ended", {
                peerAddress,
                forkId,
                reduced
            });
            return reduced;
        } finally {
            this.disposal.signal.removeEventListener("abort", endOnDispose);
            ended.abort();
        }
    }

    /**
     * Validate and apply a sync payload returned by `onSpectateRequest`. Was the
     * body of the old `onSpectateResponse` endpoint; the request now lives in
     * `requestSync`'s closure, so the channel is taken from our own `syncRequest`
     * (never the peer's echo) and the previous channel-binding check is moot.
     * Validation failures reject the peer and return not synced. The caller
     * owns the lifecycle consequence of a failed sync. A disposed runtime
     * returns not synced with no verdict on the peer; so does a chain view that
     * does not reach the payload's `chainBlock` within one agreement window,
     * a served window
     * the chain has not reduced that this peer cannot reduce locally, or
     * (latest mode) an unreduced window on the final fork, naming the fork in
     * `unsettledForkId`.
     */
    public async applySyncResponse(
        peerAddress: string,
        syncRequest: SyncRequest,
        encodedSyncPayload: Bytes
    ): Promise<SyncOutcome> {
        const channelId = syncRequest.channelId;

        // A malicious/broken peer can return bytes that aren't a valid
        // Codec.encode(SyncPayload): that is the peer's fault. Any later throw
        // is an internal failure and propagates; it is no verdict on the peer.
        let syncPayload: SyncPayload;
        try {
            syncPayload = Codec.decode(encodedSyncPayload, Type.SyncPayload);
        } catch (e) {
            this.logger.warn(e);
            return this.rejectSync(peerAddress, "payload undecodable");
        }
        // every check below reads the chain: judge only once this node's chain
        // view has reached the server's. a view still behind it after one
        // agreement window is no verdict - a lagging provider and a server
        // naming a future block look the same
        const stateManager = this.p2pManager.stateManager;
        const reachedServerView =
            await stateManager.eventSyncService.waitForChainHead(
                Number(syncPayload.chainBlock),
                stateManager.timeConfig.agreementTime * 1000,
                this.disposal.signal
            );
        if (!reachedServerView) {
            this.logger.warn(
                "applySyncResponse - chain view behind the server's, no verdict",
                { peerAddress, chainBlock: String(syncPayload.chainBlock) }
            );
            return { synced: false };
        }
        {
            this.logger.debug(`Sync payload received`, { syncPayload });

            // What we ultimately want to do here is:
            // 1) Sync/Fetch all the relevant EVM storage data from the chain and persist it in our localEVM
            // 2) Run/reuse the 'updateStateSnapshotFork' & 'updateStateSnapshotSameFork' as a function of:
            //      2.1) The fetched/synced EVM on-chain state which we know is true
            //      2.2) The provided SyncPayload which will be verified against the fetched data
            // 3) While reusing 'updateStateSnapshotFork' & 'updateStateSnapshotSameFork' perform the call as `eth_call` would work on an RPC node
            // This essentially simulates a 'tx' (allows 'store' and other state mutating opcodes and creates logs), but does NOT persist the changes (so we keep our EVM state consistent to the one on-chain)
            // This verifies/proves to us that the payload is correct and that the state can really be 'teleported' to what the other peer is claiming to be the latest state and that the data provided to us is correct
            // 4) Deconstruct the SyncPayload and persist its component normally in our local 'storage'
            // This allows us to manually update the snapshot later at will AT LEAST to the state that we were synced (that's why we're reusing the solidity function, so we know that the TX will succeed)
            //
            // Up to this point we've verified the last finalized state given to us
            // What do we do next?
            // queue all the un-finalized stateProof blocks
            // (other blocks that we're incoming would also be queued while we sync)
            // set some syncFlag to true that will start executing the onBlockConfirmation pipeline with `SpectateStrategy`

            // So what we'll actually do here until the above stuff is implemented:
            // 1) Fetch the onChainSnapshot and persist/update the local EVM with it
            // 2) Fetch all disputeWindows that where provided in the SyncPayload:
            //      2.1) persist/update the localEVM with them
            //      2.2) verify that they're expired - if they're not expired abort
            //      2.3) reduce them if they're not already reduced (locally only) - this may be a divergence from the on-chain state, but the on-chain one will have to reduce to the same one if expired - think of it as a CRDT where this time we're leading/ahead locally and the chain will eventualy reflect the same state
            //      2.4) ** If more than 1  has to be reduced -> abort **
            //      2.5) verify that they reduce to the correct forks as given in the SyncPayload -> abort otherwise
            //      2.6) verify final genesisSnapshot is correct -> abort otherwise
            //      2.7) verify outboundMessageBlocks from onChainSnapshot to final genesisSnapshot | TODO - think do we need to verify joinChannelBlocks
            //      2.8) verify that genesisSnapshot.forkId is not disputed on-chain -> abort otherwise
            //      2.9) verify stateProof proves latest state -> abort otherwise
            //      2.10) verify outboundMessageBlocks from the on-chain snapshot when it is on the proven fork, else from final genesisSnapshot, to latestFinalizedSnapshot
            //      2.11) verify balance invariant of the latestFinalizedState -> abort otherwise
            // 3) no adoption is simulated against the live chain; the checks above are the verification
            // 4) Deconstruct the SyncPayload and persist its component normally in our local 'storage'
            //
            // 5) set some syncFlag to true that will start executing the onBlockConfirmation pipeline with `SpectateStrategy` from un-finalized blocks

            // ******* TODO - updateStateSnapshotFork/updateStateSnapshotSameFork need dummy contracts to process withdrawals
            const diamondStateMachine = stateManager.diamondStateMachine;

            // 1) Fetch the onChainSnapshot and persist/update the local EVM with it
            const onChainSnapshot =
                await this.fetchAndPersistOnChainSnapshot(channelId);
            let currentForkId = onChainSnapshot.forkID;

            // 2) & 2.1) Fetch all disputeWindows that where provided in the SyncPayload:
            const forkIds = syncPayload.disputeWindows.map(
                (disputeWindow) => disputeWindow.forkId
            );
            // Another sync may have finalized this window only in the shared
            // local EVM. Only chain finality can skip the local reduction.
            // Read finality first: a later window fetch includes any reduction that
            // lands between reads. A false decision then still checks the expected
            // fork locally, in the window the checked disputes name, but only a
            // reduction this sync runs checks its inputs.
            // Values indicate chain-final reduction for each requested fork.
            const finalizedByFork = new Map<ForkId, boolean>();
            // a successor fork's genesis timestamp is its origin window's kill period end, final once the chain says expired
            let originKillPeriod = { isExpired: false, killPeriodEnd: 0n };
            // a window's kill period ended on chain: its committed disputes are past their audit
            const killPeriodEndedByFork = new Map<ForkId, boolean>();
            if (forkIds.length > 0) {
                const contract = stateManager.stateChannelManagerContract;
                const encodedFinalityCalls = forkIds.map((forkId) =>
                    contract.interface.encodeFunctionData(
                        "isReduceChallengePeriodExpired",
                        [channelId, forkId]
                    )
                );
                const encodedKillPeriodCalls = forkIds.map((forkId) =>
                    contract.interface.encodeFunctionData(
                        "isKillPeriodExpired",
                        [channelId, forkId]
                    )
                );
                const encodedFinalityResults =
                    await contract.multicall.staticCall([
                        ...encodedFinalityCalls,
                        ...encodedKillPeriodCalls,
                        contract.interface.encodeFunctionData(
                            "isKillPeriodExpired",
                            [
                                channelId,
                                syncPayload.latestForkGenesisSnapshot
                                    .snapshotData.originForkId
                            ]
                        )
                    ]);
                forkIds.forEach((forkId, index) => {
                    const [isFinal] = contract.interface.decodeFunctionResult(
                        "isReduceChallengePeriodExpired",
                        encodedFinalityResults[index]
                    );
                    finalizedByFork.set(forkId, isFinal);
                    const [windowExists, isExpired] =
                        contract.interface.decodeFunctionResult(
                            "isKillPeriodExpired",
                            encodedFinalityResults[forkIds.length + index]
                        );
                    killPeriodEndedByFork.set(
                        forkId,
                        windowExists && isExpired
                    );
                });
                const [windowExists, isExpired, killPeriodEnd] =
                    contract.interface.decodeFunctionResult(
                        "isKillPeriodExpired",
                        encodedFinalityResults[2 * forkIds.length]
                    );
                originKillPeriod = {
                    isExpired: windowExists && isExpired,
                    killPeriodEnd
                };
            }
            const onChainDisputeWindows =
                await this.fetchAndPersistOnChainDisputeWindows(
                    channelId,
                    forkIds
                );

            // A responder whose local snapshot lags the chain serves windows the chain
            // already adopted. Skip that prefix only while its chain-final reductions
            // lead, window by window, to the on-chain fork.
            let adoptedWindowCount = 0;
            for (const [index, dw] of syncPayload.disputeWindows.entries()) {
                const onChainReducedForkId = onChainDisputeWindows.find(
                    (window) => window.forkId === dw.forkId
                )?.reducedResult.forkId;
                const linksToPrevious =
                    index === 0 ||
                    dw.forkId ===
                        syncPayload.disputeWindows[index - 1].reducedForkId;
                if (
                    dw.forkId === currentForkId ||
                    !finalizedByFork.get(dw.forkId) ||
                    onChainReducedForkId !== dw.reducedForkId ||
                    !linksToPrevious
                )
                    break;
                if (dw.reducedForkId === currentForkId) {
                    adoptedWindowCount = index + 1;
                    break;
                }
            }
            const linkedDisputeWindows =
                syncPayload.disputeWindows.slice(adoptedWindowCount);

            let notReducedCount = 0;
            // windows whose reduction this sync's own local call committed
            const reducedByThisSync = new Set<ForkId>();
            for (const dw of linkedDisputeWindows) {
                // each window must reduce the fork reached so far, starting at the on-chain fork
                if (dw.forkId !== currentForkId)
                    return this.rejectSync(
                        peerAddress,
                        "dispute window not linked"
                    );
                // 2.2) the window must exist on chain; whether the chain has
                // reduced it decides what a failing local reduction means.
                // Use this request's chain response; a competing persist may be older.
                const onChainDw = onChainDisputeWindows.find(
                    (window) => window.forkId === dw.forkId
                );
                if (!onChainDw || onChainDw.evidence.creationTimestamp == 0n)
                    return this.rejectSync(
                        peerAddress,
                        "dispute window not on chain"
                    );
                const isReducedOnChain =
                    onChainDw.reducedResult.forkId !== ZeroHash;

                // 2.3) reduce them if they're not already reduced
                const isReducedAndFinal = finalizedByFork.get(dw.forkId);
                if (!isReducedAndFinal) {
                    // the served window's disputes and reduce input are the
                    // peer's: undecodable bytes or a reverting reduction reject it
                    let disputes: DisputeStruct[];
                    try {
                        disputes = dw.disputeConfirmations.map(
                            (disputeConfirmation) =>
                                Codec.decode(
                                    disputeConfirmation.signedDispute
                                        .encodedDispute,
                                    Type.Dispute
                                )
                        );
                    } catch {
                        return this.rejectSync(
                            peerAddress,
                            "dispute undecodable"
                        );
                    }
                    // the local reduce picks its window from the disputes, not from dw
                    if (
                        !disputes.every(
                            (dispute) =>
                                dispute.input.channelId === channelId &&
                                dispute.input.forkId === dw.forkId
                        )
                    )
                        return this.rejectSync(
                            peerAddress,
                            "dispute window mismatch"
                        );
                    // with no block in the disputes the reduction pins only the genesis data, not its
                    // timestamp -> every committed dispute signed the full genesis hash; trusted once
                    // the chain's kill period ended (a local clock ahead of the chain is no proof)
                    const windowSnapshot = StateSnapshot.from(
                        dw.latestStateSnapshot
                    );
                    if (windowSnapshot.isGenesis) {
                        if (!killPeriodEndedByFork.get(dw.forkId))
                            return {
                                synced: false,
                                unsettledForkId: dw.forkId
                            };
                        if (
                            !disputes.every(
                                (dispute) =>
                                    dispute.input.latestStateSnapshotHash ===
                                    windowSnapshot.hash
                            )
                        )
                            return this.rejectSync(
                                peerAddress,
                                "window genesis timestamp mismatch"
                            );
                    }
                    try {
                        const committedReduction =
                            await diamondStateMachine.reduceAndFinalizeLocally(
                                disputes,
                                dw.latestStateSnapshot,
                                dw.latestEncodedStateMachineState,
                                dw.inboundMessageBlocksAppliedInReduce,
                                dw.reducedForkId
                            );
                        if (committedReduction)
                            reducedByThisSync.add(dw.forkId);
                    } catch (e) {
                        if (!isLocalEvmExecutionFailure(e)) throw e;
                        this.logger.debug(
                            "applySyncResponse - served reduction reverts",
                            { peerAddress, error: errorMessage(e) }
                        );
                        // the local mirror could not recompute an unreduced
                        // window (open kill period, or state it lacks: a fresh
                        // mirror has no inbound head) -> no verdict, the chain's
                        // reduction judges the claim. on a reduced window the
                        // call only checks the claimed fork against the chain's
                        // result, so a revert is the responder's
                        if (!isReducedOnChain)
                            return {
                                synced: false,
                                unsettledForkId: dw.forkId
                            };
                        return this.rejectSync(
                            peerAddress,
                            "served reduction reverts"
                        );
                    }
                    // 2.4) ** If more than 1  has to be reduced -> abort **
                    if (++notReducedCount > 1)
                        return this.rejectSync(
                            peerAddress,
                            "more than one unreduced window"
                        );
                }

                // A successful reduction already checks the expected fork in Solidity.
                // Another sync can overwrite that local result before a re-read.
                if (isReducedAndFinal) {
                    // 2.5) verify that they reduce to the correct forks as given in the SyncPayload
                    if (onChainDw.reducedResult.forkId != dw.reducedForkId)
                        return this.rejectSync(
                            peerAddress,
                            "reduced fork mismatch"
                        );
                }
                // if the above call fails -> local evm will throw -> catch and abort
                currentForkId = dw.reducedForkId;
            }

            // 2.6) verify final genesisSnapshot is correct -> abort otherwise
            // Three checks: forkId resolves to this snapshot, forkId == keccak256(snapshotData)
            // and encoded state matches the declared hash.
            const finalForkIdMatchesGenesisForkId =
                currentForkId === syncPayload.latestForkGenesisSnapshot.forkId;
            const isGenesisValid =
                await diamondStateMachine.localDiamondContract.isGenesisSnapshotWithoutTimeCheck(
                    syncPayload.latestForkGenesisSnapshot
                );
            const stateHashMatch =
                syncPayload.latestForkGenesisSnapshot.snapshotData
                    .stateMachineStateHash ===
                hash(syncPayload.latestForkGenesisEncodedState);
            const isCorrectGenesis =
                finalForkIdMatchesGenesisForkId &&
                isGenesisValid &&
                stateHashMatch;

            if (!isCorrectGenesis)
                return this.rejectSync(peerAddress, "genesis snapshot invalid");

            // the timestamp sits outside snapshotData -> bind it to chain values read in this sync
            const genesisSnapshot = StateSnapshot.from(
                syncPayload.latestForkGenesisSnapshot
            );
            const isSuccessorFork =
                genesisSnapshot.forkID !== onChainSnapshot.forkID;

            // chain still at genesis -> the payload genesis must be exactly that snapshot.
            // block 0's posted snapshot also has height 0 but is not a genesis
            const isChainAtGenesis =
                genesisSnapshot.forkID === onChainSnapshot.forkID &&
                onChainSnapshot.isGenesis;
            if (
                isChainAtGenesis &&
                genesisSnapshot.hash !== onChainSnapshot.hash
            )
                return this.rejectSync(
                    peerAddress,
                    "genesis timestamp mismatch"
                );

            // successor fork -> its timestamp must be the origin kill period end, once the chain says expired.
            // before that the chain has not reduced the origin window -> no verdict, wait for its reduction
            if (isSuccessorFork && !originKillPeriod.isExpired)
                return {
                    synced: false,
                    unsettledForkId:
                        syncPayload.latestForkGenesisSnapshot.snapshotData
                            .originForkId
                };
            if (
                isSuccessorFork &&
                originKillPeriod.killPeriodEnd !==
                    BigInt(genesisSnapshot.timestamp)
            )
                return this.rejectSync(
                    peerAddress,
                    "genesis timestamp mismatch"
                );
            // chain past genesis on this fork -> no chain value authenticates the timestamp; persistence keeps a held genesis

            // 2.7) verify outboundMessageBlocks from onChainSnapshot (lower/older) to final genesisSnapshot (upper/newer)
            // the skipped prefix's blocks are already below the on-chain outbound tip
            const outboundMessageBlocksUpToLatestGenesis =
                adoptedWindowCount > 0
                    ? await diamondStateMachine.localDiamondContract.pruneOutboundMessageBlocks(
                          syncPayload.outboundMessageBlocksUpToLatestGenesis,
                          onChainSnapshot.latestOutboundMessageBlockHash
                      )
                    : syncPayload.outboundMessageBlocksUpToLatestGenesis;
            let areValidExitBlocks =
                outboundMessageBlocksUpToLatestGenesis.length === 0;
            if (onChainSnapshot.forkID !== genesisSnapshot.forkID) {
                const { lowerOutboundSnapshot, upperOutboundSnapshot } =
                    SpectateService.orderOutboundSnapshots(
                        onChainSnapshot,
                        genesisSnapshot
                    );
                areValidExitBlocks =
                    await diamondStateMachine.localDiamondContract.verifyOutboundMessageBlocks(
                        outboundMessageBlocksUpToLatestGenesis,
                        lowerOutboundSnapshot.toStruct().snapshotData,
                        upperOutboundSnapshot.toStruct().snapshotData
                    );
            }

            if (!areValidExitBlocks)
                return this.rejectSync(
                    peerAddress,
                    "pre-genesis outbound blocks invalid"
                );

            // 2.8) Depending are we syncing to the 'latest state' (spectating) or some requested state (forkId,blockHeight), verify that:
            // 2.8.1) (spectating) genesisSnapshot.forkId is not disputed on-chain -> abort otherwise
            // 2.8.2) (requested) prove the pinned fork or a successor whose verified lineage contains it.
            if (!syncRequest.forkId) {
                // 2.8.1) (spectating)
                const [latestWindow] =
                    await stateManager.stateChannelManagerContract.getDisputeWindows(
                        channelId,
                        [currentForkId]
                    );
                const windowExists =
                    latestWindow !== undefined &&
                    latestWindow.evidence.creationTimestamp != 0n;
                // a window the chain has not reduced can have opened after the
                // payload was served; served, it would be judged no better than
                // by 2.2, so omitting it gains a responder nothing -> no
                // verdict, the sync waits for the reduction. a
                // reduced window stays a verification failure, which also cuts
                // an honest payload older than the reduction (stale-response
                // policy, OQ-SPEC-SYNC-STALE-1)
                if (
                    windowExists &&
                    latestWindow.reducedResult.forkId === ZeroHash
                ) {
                    this.logger.debug(
                        "applySyncResponse - latest fork disputed, window not reduced yet, no verdict",
                        { peerAddress, forkId: currentForkId }
                    );
                    return { synced: false, unsettledForkId: currentForkId };
                }
                if (windowExists)
                    return this.rejectSync(
                        peerAddress,
                        "latest fork is disputed"
                    );
            } else {
                // 2.8.2) (requested)
                if (
                    currentForkId != syncRequest.forkId &&
                    !syncPayload.disputeWindows.some(
                        (window) => window.forkId === syncRequest.forkId
                    )
                )
                    return this.rejectSync(
                        peerAddress,
                        "requested fork is not the latest"
                    );
            }

            // 2.9) verify stateProof from the latest trusted start: the local
            // finalized state, the local diamond's anchor, then the chain's
            const forkId = genesisSnapshot.forkID;
            const agreementManager = stateManager.agreementManager;
            const evidence = {
                genesisStateSnapshotData:
                    syncPayload.latestForkGenesisSnapshot.snapshotData,
                milestoneSnapshots: syncPayload.milestoneSnapshots
            };
            const tierWalk = await agreementManager.verifyStateProof(
                forkId,
                syncPayload.stateProof,
                evidence
            );
            // fails from every start: a broken proof
            if (!tierWalk.valid)
                return this.rejectSync(peerAddress, "milestones invalid");
            const milestones = syncPayload.stateProof.milestones;
            // blocks below the anchor are unchecked and may not decode
            const lastRun = (milestones.at(-1)?.blockConfirmations ?? []).map(
                (bc) => Block.tryFromBlockConfirmation(bc) ?? undefined
            );
            // the walk decoded the last block
            const provenHeight = lastRun.at(-1)?.height ?? -1;
            // a pass from the local final point that checked nothing is
            // walked from the anchor tiers: a pass there is judged against
            // the final history below, so a kill below that point is seen
            const anchorWalk = checkedNothingBelowOwnFinalPoint(
                tierWalk,
                provenHeight
            )
                ? await agreementManager.verifyStateProof(
                      forkId,
                      syncPayload.stateProof,
                      evidence,
                      ProofTier.LocalDiamond
                  )
                : undefined;
            const walk = anchorWalk?.valid ? anchorWalk : tierWalk;
            // a valid proof ending below this peer's finalized state is too old
            const localFinalized = walk.localFinalized;
            const knownFinalHeight = Math.max(
                localFinalized?.blockHeight ?? -1,
                walk.start?.blockHeight ?? -1
            );
            // a pass from a start below this peer's own final point alone
            // never installs: it keeps its stored proof and state
            if (passedBelowOwnFinalPoint(walk))
                return await this.declineUncheckedProof(
                    peerAddress,
                    forkId,
                    syncPayload,
                    { evidence, walk },
                    provenHeight < knownFinalHeight
                );
            if (provenHeight < knownFinalHeight)
                return this.rejectSync(
                    peerAddress,
                    "proof ends below the finalized state"
                );

            const base = this.getReplayBase(syncPayload, walk, lastRun);
            if (!base)
                return this.rejectSync(
                    peerAddress,
                    "served state does not reach the final point"
                );

            // 2.10) verify outboundMessageBlocks of the latest fork from the on-chain anchor (1) when it is on
            // this fork, else from the fork genesis (2.6), to the base. Only the run above the
            // anchor is kept: a later snapshot post and a dispute carry nothing below it. An anchor above
            // the base leaves nothing to keep; the replay adds the later blocks.
            const outboundStart =
                onChainSnapshot.forkID === forkId
                    ? onChainSnapshot
                    : genesisSnapshot;
            const {
                isValid: areValidLatestForkExitBlocks,
                aboveAnchor: outboundMessageBlocksOfTheLatestFork
            } =
                await diamondStateMachine.localDiamondContract.verifyOutboundRunAboveAnchor(
                    syncPayload.outboundMessageBlocksOfTheLatestFork,
                    outboundStart.snapshotData,
                    base.snapshot.snapshotData
                );
            if (!areValidLatestForkExitBlocks)
                return this.rejectSync(
                    peerAddress,
                    "latest-fork outbound blocks invalid"
                );

            // 2.11) verify balance invariant of the base's state -> abort otherwise
            const isValidBalance =
                await stateManager.stateChannelManagerContract.verifyBalanceInvariantCheckSnapshot.staticCall(
                    channelId,
                    base.snapshot.snapshotData,
                    base.encodedState
                );
            if (!isValidBalance)
                return this.rejectSync(peerAddress, "balance invariant failed");

            // 4) Persist the verified material; existing data is kept
            const { shouldAbort, isStale } = await this.persistSyncPayload(
                {
                    ...syncPayload,
                    disputeWindows: linkedDisputeWindows,
                    outboundMessageBlocksUpToLatestGenesis,
                    outboundMessageBlocksOfTheLatestFork
                },
                {
                    walk,
                    evidence,
                    base,
                    selfReducedForkIds: reducedByThisSync
                }
            );
            // a stored proof written meanwhile, or one this peer cannot store
            // yet, is no fault of the responder: no verdict, the sync retry
            // asks again
            if (isStale) {
                this.logger.warn(
                    "applySyncResponse - the proof cannot be stored now, no verdict",
                    { peerAddress }
                );
                return { synced: false };
            }
            if (shouldAbort)
                return this.rejectSync(
                    peerAddress,
                    "payload persistence aborted"
                );

            // 5) replay the last run from the installed point
            // from the final point on, every block is decoded and linked
            const tail = lastRun.slice(walk.replayBlockIndex) as Block[];
            this.logger.debug(
                `Spectate sync - BlockConfirmation pipeline for ${tail.length} blocks from height ${walk.finalizedSnapshot.blockHeight + 1}`
            );
            for (const block of tail) {
                const isOk =
                    await stateManager.blockIngestService.onBlockConfirmationStruct(
                        block.blockConfirmationStruct,
                        {
                            validationStrategy:
                                stateManager.spectatingValidationStrategy
                        }
                    );
                if (!isOk)
                    return this.rejectSync(
                        peerAddress,
                        "block confirmation rejected"
                    );
            }
            this.logger.debug(
                `Spectate sync - next block height after pipeline ${stateManager.stateProofModule.nextHeight(currentForkId)}`
            );
            // 6) If state requested (forkId,blockHeight) - check if blockHeight reached
            if (
                syncRequest.blockHeight !== undefined &&
                !(
                    syncRequest.forkId !== undefined &&
                    currentForkId !== syncRequest.forkId
                )
            ) {
                if (provenHeight === -1)
                    return this.rejectSync(
                        peerAddress,
                        "state proof has no block"
                    );
                if (provenHeight < syncRequest.blockHeight)
                    return this.rejectSync(
                        peerAddress,
                        "proved height is below request"
                    );
            }
            this.logger.debug(
                "Spectator successfully synced to latest proven state"
            );
            return { synced: true };
        }
    }

    /**
     * Generate payload to prove the latest possible snapshot
     * (but don't send it on-chain - send it to the spectator)
     */
    public async generateSyncPayload(
        channelId: ChannelId,
        _forkId?: ForkId,
        _blockHeight?: number
    ): Promise<SyncPayload | undefined> {
        const stateManager = this.p2pManager.stateManager;
        const agreementManager = stateManager.agreementManager;
        const diamondStateMachine = stateManager.diamondStateMachine;

        // Reject malformed heights up front, before any chain reads: a
        // non-finite / unsafe / negative target would otherwise walk dispute
        // windows and hang the responder's event loop. Returning undefined lets
        // the caller cut the requester (a spammer of invalid requests).
        if (
            _blockHeight !== undefined &&
            (!Number.isSafeInteger(_blockHeight) || _blockHeight < 0)
        ) {
            this.logger.warn("generateSyncPayload - invalid requested height", {
                blockHeight: _blockHeight
            });
            return undefined;
        }

        // -------- Collect what is needed to prove the latestForkGenesisSnapshot starting from the onChainSnapshot --------
        // We'll do all the computation on our local state.
        // If our local state is not synced we shouldn't even be syncing the spectator and we probably have bigger problems

        const currentOnChainSnapshot = StateSnapshot.from(
            await diamondStateMachine.localDiamondContract.getStateSnapshot(
                channelId
            )
        );

        const disputeWindows: DisputeWindowVerification[] = [];
        let latestComputation: ReductionComputation | undefined;
        let computedGenesisSnapshot: StateSnapshot | undefined;
        let currentForkId = currentOnChainSnapshot.forkID;
        // the disputed flag comes from the same owner as the window below. the
        // local EVM only knows the dispute events we've processed, so reading
        // it there while reading the window from the chain would skip the walk
        // entirely for a fork whose events haven't arrived - and serve a proof
        // for a fork that is disputed and already reduced on-chain
        let isDisputed =
            await stateManager.stateChannelManagerContract.isForkDisputed(
                channelId,
                currentForkId
            );

        while (isDisputed) {
            // Collect all disputes for this dispute window.
            // A commitment can land on-chain before its dispute event is
            // processed locally; recover it before reading storage so a
            // still-pending event doesn't abort the sync.
            const currentWindowCommitments =
                await stateManager.eventSyncService.loadSynchronizedWindowCommitments(
                    channelId,
                    currentForkId
                );
            if (!currentWindowCommitments) {
                // the window's disputes are on-chain but not locally readable
                // yet, so we cannot prove the tip -> fail the request; our lag
                // is no verdict on the requester
                throw new Error(
                    `generateSyncPayload - dispute window unavailable for fork ${currentForkId}`
                );
            }
            const currentWindowDisputeConfirmations =
                agreementManager.getForkDisputeConfirmations(
                    currentWindowCommitments
                );

            const currentWindowDisputes =
                await agreementManager.getForkDisputes(
                    currentWindowCommitments
                );

            // After collecting disputes for this window, reduce to get the next fork
            const computation =
                await stateManager.reductionManager.computeReductionLocally(
                    currentForkId,
                    currentWindowDisputes
                );
            if (!computation) {
                // we cannot rebuild the run this window's reduce consumed, so we
                // cannot prove the tip -> fail the request; our lag is no
                // verdict on the requester
                throw new Error(
                    `generateSyncPayload - reduce data unavailable for disputed fork ${currentForkId}`
                );
            }
            const { reduceData, reducedForkId } = computation;
            latestComputation = computation;
            const computedGenesisTimestamp = (
                await stateManager.reductionManager.isKillPeriodExpiredCached(
                    currentForkId
                )
            ).killPeriodEnd;
            // Reuse the outbound-chain owner before building the proof range.
            // Background genesis installation persists this same block idempotently.
            computedGenesisSnapshot =
                stateManager.reductionManager.prepareReducedGenesis(
                    computation,
                    computedGenesisTimestamp
                ).genesisSnapshot;

            // Move to the next fork using local EVM
            disputeWindows.push({
                disputeConfirmations: currentWindowDisputeConfirmations,
                forkId: currentForkId as Hash,
                latestStateSnapshot: reduceData.latestStateSnapshot,
                latestEncodedStateMachineState:
                    reduceData.encodedStateMachineState,
                inboundMessageBlocksAppliedInReduce:
                    reduceData.inboundMessageBlocks,
                reducedForkId
            });
            currentForkId = reducedForkId;
            isDisputed =
                await stateManager.stateChannelManagerContract.isForkDisputed(
                    channelId,
                    currentForkId
                );
        }

        // A request without a fork asks for the latest state: the fork derived
        // above, not this responder's own fork, which can lag it (a computed
        // reduction not installed yet); the mismatch below would wrongly cut
        // the requester.
        let forkId = _forkId ?? currentForkId;

        if (
            currentForkId !== forkId &&
            disputeWindows.some((window) => window.forkId === forkId)
        ) {
            // A proved reduction supersedes the requested block's fork. The
            // request accepts the successor without requiring an absent old block.
            forkId = currentForkId;
            _blockHeight = undefined;
        }

        if (currentForkId != forkId) {
            // The requested fork isn't the tip we derive from our own reductions,
            // so we can't prove it. Return undefined → the caller cuts the
            // requester; the requester counts a close against us. A sync
            // requester only ever asks peers expected to prove the target - the
            // peers that sent the block, for the block's fork, or a
            // participant for the latest - so a peer that can't prove it failed
            // to cooperate.
            this.logger.debug(
                `generateSyncPayload - requested fork ${forkId} is not the derived latest fork ${currentForkId}`
            );
            return undefined;
        }

        // -------- Collect what is needed to prove the latest possible state in the latest fork ---------

        // Get the latest fork genesis snapshot to include in the payload
        const latestForkGenesisSnapshot =
            stateManager.storage.stateSnapshots.getGenesisSnapshotByForkId(
                forkId
            ) ??
            (computedGenesisSnapshot?.forkID === forkId
                ? computedGenesisSnapshot
                : undefined);
        const hasInstalledGenesis =
            !!stateManager.storage.stateSnapshots.getGenesisSnapshotByForkId(
                forkId
            );
        if (!latestForkGenesisSnapshot) {
            throw new Error(`No genesis snapshot found for fork ${forkId}`);
        }
        const latestForkGenesisEncodedState =
            stateManager.storage.stateMachineStates.getStateMachineState(
                latestForkGenesisSnapshot.snapshotData.stateMachineStateHash
            ) ?? latestComputation?.reducedEncodedStateMachineState;
        if (!latestForkGenesisEncodedState) {
            throw new Error(
                `No encoded state found for latest fork genesis state hash ${latestForkGenesisSnapshot.snapshotData.stateMachineStateHash}`
            );
        }

        let outboundMessageBlocksUpToLatestGenesis: SyncPayload["outboundMessageBlocksUpToLatestGenesis"] =
            [];
        if (
            currentOnChainSnapshot.forkID !== latestForkGenesisSnapshot.forkID
        ) {
            const { lowerOutboundSnapshot, upperOutboundSnapshot } =
                SpectateService.orderOutboundSnapshots(
                    currentOnChainSnapshot,
                    latestForkGenesisSnapshot
                );
            outboundMessageBlocksUpToLatestGenesis =
                stateManager.storage.outboundMessages.getMessageBlocksInRange({
                    upperBlockHash:
                        upperOutboundSnapshot.latestOutboundMessageBlockHash,
                    lowerBlockHash:
                        lowerOutboundSnapshot.latestOutboundMessageBlockHash
                });
        }

        const latestBlockHeight =
            stateManager.stateProofModule.nextHeight(forkId) - 1;

        // A pinned height is a minimum. Serve the newest proof available, but
        // refuse a target above it rather than silently returning older state.
        if (_blockHeight !== undefined && _blockHeight > latestBlockHeight) {
            return undefined;
        }
        // A computed, uninstalled successor has no local blocks or milestones:
        // its proof is empty and its genesis is the final point.
        const built = hasInstalledGenesis
            ? await stateManager.stateProofModule.buildStateProof(forkId)
            : undefined;
        const latestStateProof: StateProofStruct = built?.stateProof ?? {
            milestones: []
        };
        const milestoneSnapshots = built?.evidence.milestoneSnapshots ?? [];
        // From the final point the peer replays and validates each later block.
        const latestFinalizedSnapshot =
            built?.finalizedSnapshot ?? latestForkGenesisSnapshot;

        const stateHash =
            latestFinalizedSnapshot.snapshotData.stateMachineStateHash;
        const latestFinalizedEncodedState =
            built?.encodedFinalizedState ??
            stateManager.storage.stateMachineStates.getStateMachineState(
                stateHash
            ) ??
            (stateHash ===
            latestForkGenesisSnapshot.snapshotData.stateMachineStateHash
                ? latestForkGenesisEncodedState
                : undefined);
        if (!latestFinalizedEncodedState) {
            throw new Error(
                `No encoded state found for state hash ${stateHash}`
            );
        }

        // the run above the local diamond's anchor when it is on this fork:
        // the requester judges only once its chain head reaches `chainBlock`,
        // so its chain anchor is not behind this one, and nothing below it
        // is kept. An anchor at or above the final point leaves nothing.
        const outboundStart =
            currentOnChainSnapshot.forkID === forkId
                ? currentOnChainSnapshot
                : latestForkGenesisSnapshot;
        const outboundMessageBlocksOfTheLatestFork =
            outboundStart.latestOutboundMessageBlockHeight >=
            latestFinalizedSnapshot.latestOutboundMessageBlockHeight
                ? []
                : stateManager.storage.outboundMessages.getMessageBlocksInRange(
                      {
                          upperBlockHash:
                              latestFinalizedSnapshot.latestOutboundMessageBlockHash,
                          lowerBlockHash:
                              outboundStart.latestOutboundMessageBlockHash
                      }
                  );
        // Return payload with all available data
        const syncPayload: SyncPayload = {
            disputeWindows,
            latestForkGenesisSnapshot: latestForkGenesisSnapshot.toStruct(),
            latestForkGenesisEncodedState,
            stateProof: latestStateProof,
            milestoneSnapshots,
            latestFinalizedEncodedState,
            outboundMessageBlocksUpToLatestGenesis,
            outboundMessageBlocksOfTheLatestFork,
            // read after every chain read above, and covering logs a faster
            // node streamed into the local diamond: the payload reflects no
            // chain state past it
            chainBlock:
                await stateManager.eventSyncService.readViewBlock(channelId)
        };
        this.logger.debug(`Generated syncpayload`, syncPayload);
        return syncPayload;
    }

    /**
     * Fetch the onChainSnapshot, pinned to one chain block, and persist it to
     * the local diamond as that block's last log. Logs arrive from every RPC
     * node but the fetch goes to one, which can be behind a snapshot log
     * already applied; its older answer then loses the event ordering, so the
     * local diamond never moves back.
     */
    public async fetchAndPersistOnChainSnapshot(
        channelId: ChannelId
    ): Promise<StateSnapshot> {
        const stateManager = this.p2pManager.stateManager;
        const { blockNumber, value: read } =
            await stateManager.eventSyncService.readAtHead((blockTag) =>
                stateManager.stateChannelManagerContract.getStateSnapshot(
                    channelId,
                    { blockTag }
                )
            );
        await stateManager.eventHandler.onStateSnapshotUpdated(
            channelId,
            read,
            { blockNumber, logIndex: END_OF_BLOCK_LOG_INDEX }
        );
        return StateSnapshot.from(read);
    }

    /**
     * Fetch relevant disputeWindows
     */
    public async fetchAndPersistOnChainDisputeWindows(
        channelId: ChannelId,
        forkIds: ForkId[]
    ) {
        const disputeWindows =
            await this.p2pManager.stateManager.stateChannelManagerContract.getDisputeWindows(
                channelId,
                forkIds
            );

        for (const dw of disputeWindows) {
            await this.p2pManager.stateManager.diamondStateMachine.localDiamondContract.persistDisputeWindow(
                channelId,
                dw
            );
        }
        return disputeWindows;
    }

    /**
     * The verified point with a held state: the walk's final point with this
     * peer's own state or the served state, else an earlier point of the
     * last run (or the genesis before block 0) whose served state the run's
     * next blocks carry to the final point. An earlier point must link by
     * hash to the verified final block, so the replay can only reach the
     * verified state. A later point would skip unfinalized blocks: none.
     */
    private getReplayBase(
        syncPayload: SyncPayload,
        walk: ProofTierWalk,
        lastRun: (Block | undefined)[]
    ): SyncReplayBase | undefined {
        const finalized = walk.finalizedSnapshot;
        const ownState =
            this.p2pManager.stateManager.storage.getStateIncludingEvidence(
                finalized.stateMachineStateHash
            );
        const servedState = syncPayload.latestFinalizedEncodedState as Bytes;
        const servedHash = hash(servedState);
        if (ownState !== undefined || finalized.commitsToState(servedState))
            return {
                snapshot: finalized,
                encodedState: ownState ?? servedState,
                blocks: []
            };
        // the verified final block is the one before the walk's tail
        const finalIndex = walk.replayBlockIndex - 1;
        const linksToFinal = (from: number) => {
            for (let i = from; i < finalIndex; i++) {
                const [lower, upper] = [lastRun[i], lastRun[i + 1]];
                if (!lower || !upper || upper.previousBlockHash !== lower.hash)
                    return false;
            }
            return true;
        };
        // every block of a linked run decoded
        const getRun = (from: number) =>
            lastRun.slice(from, finalIndex + 1) as Block[];
        const genesis = StateSnapshot.from(
            syncPayload.latestForkGenesisSnapshot
        );
        const first = lastRun[0];
        if (
            genesis.stateMachineStateHash === servedHash &&
            first?.height === 0 &&
            first.previousBlockHash === genesis.hash &&
            linksToFinal(0)
        )
            return {
                snapshot: genesis,
                encodedState: servedState,
                blocks: getRun(0)
            };
        for (const struct of syncPayload.milestoneSnapshots) {
            const snapshot = StateSnapshot.from(struct);
            if (snapshot.stateMachineStateHash !== servedHash) continue;
            const index = lastRun.findIndex(
                (block) => block?.stateSnapshotHash === snapshot.hash
            );
            if (index !== -1 && index < finalIndex && linksToFinal(index))
                return {
                    snapshot,
                    encodedState: servedState,
                    blocks: getRun(index + 1)
                };
        }
        return undefined;
    }

    /**
     * Persists the verified sync: dispute windows, the genesis, outbound
     * runs, the stored proof the walk gives, then installs the walk's final
     * point unless this peer's height on its fork is already at or above it.
     * From an earlier base the blocks up to the final point are replayed
     * first. Existing data is never overwritten. The stored proof is stored
     * in the same synchronous step that installs its final point, so no task
     * sees it before the fork swap. `isStale`: the install aborted because
     * the stored proof changed after it was staged or cannot be stored now
     * (no fault of the responder).
     */
    public async persistSyncPayload(
        syncPayload: SyncPayload,
        verified: VerifiedSync
    ): Promise<{ shouldAbort: boolean; isStale: boolean }> {
        const stateManager = this.p2pManager.stateManager;
        const { walk, evidence, base } = verified;
        return await stateManager.withMutex(
            async () => {
                this.logger.debug(`Persisting sync payload`, syncPayload);
                const storage = stateManager.storage;
                const finalized = walk.finalizedSnapshot;
                const forkId = finalized.forkID;
                // verified history conflicting with what this peer executed: abort
                if (
                    stateManager.agreementManager.conflictsWithExecuted(
                        syncPayload.stateProof,
                        walk
                    )
                )
                    return { shouldAbort: true, isStale: false };
                const replayed =
                    await stateManager.snapshotAssemblyService.unsafeReplay(
                        base,
                        base.blocks
                    );
                if (!replayed) return { shouldAbort: true, isStale: false };
                const { encodedState } = replayed.at(-1) ?? base;
                // the stored proof the walk proves, written with the install
                const storedProof =
                    await stateManager.stateProofModule.stageSyncedStoredProof(
                        syncPayload.stateProof,
                        evidence,
                        walk,
                        StateSnapshot.from(
                            syncPayload.latestForkGenesisSnapshot
                        ),
                        encodedState
                    );
                if (!storedProof) return { shouldAbort: false, isStale: true };
                let isStale = false;
                const persistHistory = () => {
                    // the stored proof changed since it was staged: abort
                    // rather than install without it
                    if (storedProof.isStale()) {
                        isStale = true;
                        return false;
                    }
                    for (const dw of syncPayload.disputeWindows) {
                        // no reduction checks a confirmation's signatures, so the
                        // window's disputes come from chain logs only. only this
                        // sync's own reduction checked the rest of a window's reduce
                        // input; a chain-final or early-return window ran no check
                        if (!verified.selfReducedForkIds.has(dw.forkId))
                            continue;
                        storage.stateSnapshots.storeStateSnapshot(
                            StateSnapshot.from(dw.latestStateSnapshot)
                        );
                        storage.stateMachineStates.storeStateMachineState(
                            dw.latestEncodedStateMachineState
                        );
                        for (const inboundBlock of dw.inboundMessageBlocksAppliedInReduce) {
                            storage.inboundMessages.store(inboundBlock);
                        }
                    }
                    // a held genesis is trusted; past genesis on chain the payload's timestamp is unchecked
                    const genesisSnapshot = StateSnapshot.from(
                        syncPayload.latestForkGenesisSnapshot
                    );
                    if (
                        !storage.stateSnapshots.getGenesisSnapshotByForkId(
                            genesisSnapshot.forkID
                        )
                    )
                        storage.stateSnapshots.storeStateSnapshot(
                            genesisSnapshot
                        );
                    storage.stateMachineStates.storeStateMachineState(
                        syncPayload.latestForkGenesisEncodedState,
                        {
                            hash: syncPayload.latestForkGenesisSnapshot
                                .snapshotData.stateMachineStateHash
                        }
                    );
                    for (const omb of syncPayload.outboundMessageBlocksUpToLatestGenesis)
                        storage.outboundMessages.store(omb);
                    for (const omb of syncPayload.outboundMessageBlocksOfTheLatestFork)
                        storage.outboundMessages.store(omb);
                    for (const { outboundMessageBlock } of replayed)
                        if (outboundMessageBlock)
                            storage.outboundMessages.store(
                                outboundMessageBlock
                            );
                    storedProof.write();
                    return true;
                };

                // the install is monotonic: on the same fork it never moves
                // the height the live pipeline executes at down
                const finalHeight = finalized.isGenesis
                    ? -1
                    : finalized.blockHeight;
                const localLatestHeight =
                    stateManager.stateProofModule.nextHeight(forkId) - 1;
                const holdsFinalPoint =
                    stateManager.forkId === forkId &&
                    localLatestHeight >= finalHeight;
                if (holdsFinalPoint) {
                    if (!persistHistory())
                        return { shouldAbort: true, isStale };
                    this.logger.info(
                        "Sync keeps the local state: it already holds the installed point or a later one",
                        { forkId, finalHeight, localLatestHeight }
                    );
                    return { shouldAbort: false, isStale: false };
                }
                // an abort after the VM write restores the VM
                const installed =
                    await stateManager.stateApplicationService.unsafeSetLatestState(
                        finalized.toStruct(),
                        encodedState,
                        undefined,
                        persistHistory
                    );
                this.logger.debug(`Finished persisting sync payload`);
                return { shouldAbort: !installed, isStale };
            },
            { taskName: "persistSyncPayload" }
        );
    }

    public static orderOutboundSnapshots(
        a: StateSnapshot,
        b: StateSnapshot
    ): {
        lowerOutboundSnapshot: StateSnapshot;
        upperOutboundSnapshot: StateSnapshot;
    } {
        return a.latestOutboundMessageBlockHeight <=
            b.latestOutboundMessageBlockHeight
            ? { lowerOutboundSnapshot: a, upperOutboundSnapshot: b }
            : { lowerOutboundSnapshot: b, upperOutboundSnapshot: a };
    }

    /**
     * A proof that verified only from a start below this peer's own final
     * point is not installed: the peer keeps its stored proof and state.
     * When a final-history kill holds with this peer's final history as F,
     * the proof is a side chain: it is kept as sync evidence, and the
     * responder is rejected only when a kill's slash set shows it signed
     * both histories; a peer that only relayed it is not penalized.
     * In the reverse direction the proof's final history kills this peer's
     * own proof: its own history is the side chain. When only that holds,
     * the proof is kept as sync evidence, this peer stops signing on the
     * fork for good (`stopSigning`), and no dispute is opened and no
     * responder penalized for it. When both directions hold, the proof is
     * a side chain as above and this peer keeps signing.
     * Otherwise the proof shows no conflict but cannot be checked from the
     * final point: no verdict and no close, and the next sync request asks
     * again. A proof ending below the final point (`isTooOld`) stays a
     * too-old proof.
     * Before any record is written, every signer of both a checked block
     * of the proof and this peer's stored block at that coordinate gets a
     * double-sign proof (`storeDoubleSignProofs`). A participant then
     * disputes the fork at once, except when only the reverse direction
     * holds: there the proofs are only stored.
     */
    private async declineUncheckedProof(
        peerAddress: string,
        forkId: ForkId,
        syncPayload: SyncPayload,
        { evidence, walk }: Pick<VerifiedSync, "evidence" | "walk">,
        isTooOld: boolean
    ): Promise<SyncOutcome> {
        const stateManager = this.p2pManager.stateManager;
        const doubleSigners = this.storeDoubleSignProofs(
            forkId,
            syncPayload.stateProof,
            walk
        );
        const disputeOnDoubleSign = () => {
            if (
                doubleSigners.length > 0 &&
                isCommittedParticipantStatus(stateManager.status)
            )
                stateManager.disputeManager.requestDispute(forkId);
        };
        const disputeValidation = stateManager.disputeValidationService;
        const kills = await disputeValidation.findFinalHistoryKills(
            forkId,
            syncPayload.stateProof,
            evidence
        );
        const reverseKills =
            await disputeValidation.findReverseFinalHistoryKills(
                forkId,
                syncPayload.stateProof,
                evidence,
                walk
            );
        const metadata = {
            peerAddress,
            tier: walk.tier,
            finalized: LoggerUtils.getSnapshotMetadata(walk.finalizedSnapshot),
            localFinalized: LoggerUtils.getSnapshotMetadata(
                walk.localFinalized!
            )
        };
        if (kills.length === 0 && reverseKills.length === 0) {
            disputeOnDoubleSign();
            if (isTooOld)
                return this.rejectSync(
                    peerAddress,
                    "proof ends below the finalized state"
                );
            this.logger.info(
                "applySyncResponse - the proof does not verify from the local final point and shows no conflict: not installed, no verdict",
                metadata
            );
            return { synced: false };
        }
        const evidenceKey = stateManager.agreementManager.persistSyncEvidence(
            forkId,
            syncPayload.stateProof,
            evidence,
            walk,
            syncPayload.latestFinalizedEncodedState as Bytes,
            await stateManager.disputeManager.getMaxDisputeUploadBytes()
        );
        // only the served final history kills this peer's proof: its own
        // history is the side chain; the fork choice decides once disputed
        if (kills.length === 0) {
            stateManager.storage.stopSigning(forkId);
            this.logger.warn(
                "applySyncResponse - the served final history kills the stored proof: signing stopped on the fork, kept as sync evidence",
                {
                    ...metadata,
                    evidenceKey,
                    ...LoggerUtils.getSlashSetMetadata([
                        ...new Set(reverseKills.flat())
                    ])
                }
            );
            return { synced: false };
        }
        disputeOnDoubleSign();
        const signers = [...new Set(kills.flat())];
        this.logger.warn(
            "applySyncResponse - side chain served: not installed, kept as sync evidence",
            {
                ...metadata,
                evidenceKey,
                ...LoggerUtils.getSlashSetMetadata(signers)
            }
        );
        if (signers.includes(getChecksumAddress(peerAddress)))
            return this.rejectSync(
                peerAddress,
                "side chain signed by the responder"
            );
        return { synced: false };
    }

    /**
     * A double-sign proof against every signer, other than this peer, of
     * both a block `walk` checked in `stateProof` (above its start) and this
     * peer's stored block at that coordinate (`findDoubleSigners`), stored
     * in the fraud proofs. Returns those signers.
     */
    private storeDoubleSignProofs(
        forkId: ForkId,
        stateProof: StateProofStruct,
        walk: ProofTierWalk
    ): Address[] {
        const stateManager = this.p2pManager.stateManager;
        const fraudProofService =
            stateManager.blockValidationStrategy.fraudProofService;
        const startHeight = walk.start?.blockHeight ?? -1;
        const doubleSigners = new Set<Address>();
        for (const { blockConfirmations } of stateProof.milestones)
            for (const confirmation of blockConfirmations) {
                const block = Block.tryFromBlockConfirmation(confirmation);
                if (
                    !block ||
                    block.forkId !== forkId ||
                    block.height <= startHeight
                )
                    continue;
                const stored = stateManager.stateProofModule.heldBlock(
                    forkId,
                    block.height
                );
                if (!stored) continue;
                const signers = findDoubleSigners(
                    stored,
                    block,
                    stateManager.checksumSignerAddress
                );
                fraudProofService.createDoubleSignProofs(
                    stored,
                    block,
                    signers
                );
                for (const signer of signers) doubleSigners.add(signer);
            }
        if (doubleSigners.size > 0)
            this.logger.warn(
                "applySyncResponse - the served proof and this peer's blocks are double signed: proofs stored",
                LoggerUtils.getSlashSetMetadata([...doubleSigners])
            );
        return [...doubleSigners];
    }

    private rejectSync(peerAddress: string, reason: string): SyncOutcome {
        this.logger.debug("applySyncResponse - rejecting sync", {
            peerAddress,
            reason
        });
        this.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
            peerAddress,
            `sync payload rejected: ${reason}`
        );
        return { synced: false };
    }
}

export default SpectateService;
