import SpectateServiceRpcMethods from "./SpectateRpcMethods";
import { DisconnectPolicy } from "@/DisconnectPolicy";
import { END_OF_BLOCK_LOG_INDEX } from "@/eventHandlers/EventHandler";
import { StateSnapshot } from "@/models";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import { HandshakeCompletedGuard } from "@/rpc/network/guards";
import type { ReductionComputation } from "@/stateManager/reduction/ReductionComputationService";
import {
    ConflictLoser,
    type InstallableVerdict,
    MergeResult,
    type ProofVerdict,
    type ReceivedProof,
    type ReplayedPoint
} from "@/stateProof/types";
import NetworkTransport from "@/transport/NetworkTransport";
import { DisputeWindowVerification, SyncPayload } from "@/types";
import type { ChecksumAddress } from "@/types/types";
import {
    Address,
    BlockHeight,
    Bytes,
    ChannelId,
    Hash,
    ForkId
} from "@/types/types";
import { Codec, getChecksumAddress, hash, Type } from "@/utils";
import { channelKey } from "@/utils/channelKey";
import { errorMessage } from "@/utils/errorMessage";
import { isLocalEvmExecutionFailure } from "@/utils/evmErrorHandler";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { DisputeWindowStructOutput } from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { ZeroHash } from "ethers";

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
 * The prefix of `run` that links by hash from `lowerBlockHash` up to the
 * block with `upperBlockHash`: empty when the two are equal. Undefined when
 * the run does not link from the lower end or does not reach the upper one.
 */
export function getLinkedInboundRun(
    run: MessageBlockStruct[],
    lowerBlockHash: Hash,
    upperBlockHash: Hash
): MessageBlockStruct[] | undefined {
    if (upperBlockHash === lowerBlockHash) return [];
    let previousBlockHash = lowerBlockHash;
    for (const [index, messageBlock] of run.entries()) {
        if (messageBlock.previousBlockHash !== previousBlockHash)
            return undefined;
        previousBlockHash = hash(Codec.encode(messageBlock, Type.MessageBlock));
        if (previousBlockHash === upperBlockHash)
            return run.slice(0, index + 1);
    }
    return undefined;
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

    /**
     * Syncs to `snapshot` from a connected participant of it, one at a time
     * until one sync succeeds. False when none does.
     */
    public async syncToSnapshot(
        channelId: ChannelId,
        snapshot: StateSnapshot
    ): Promise<boolean> {
        const stateManager = this.p2pManager.stateManager;
        const connected = this.p2pManager.getConnectedPeers();
        for (const participant of snapshot.snapshotData.participants) {
            const peerAddress = getChecksumAddress(participant);
            if (
                peerAddress === stateManager.checksumSignerAddress ||
                !connected.has(peerAddress)
            )
                continue;
            const result = await this.requestSync(
                peerAddress,
                channelId,
                snapshot.forkID,
                snapshot.blockHeight
            );
            if (result === SyncResult.Synced) return true;
        }
        this.logger.warn("syncToSnapshot - no sync to the snapshot succeeded", {
            channelId,
            snapshot: LoggerUtils.getSnapshotMetadata(snapshot)
        });
        return false;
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
        const syncPayload = await this.decodeOnceChainViewReached(
            peerAddress,
            encodedSyncPayload
        );
        if ("synced" in syncPayload) return syncPayload;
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

        // 1) Fetch the onChainSnapshot and persist/update the local EVM with it
        const onChainSnapshot =
            await this.fetchAndPersistOnChainSnapshot(channelId);
        const windows = await this.verifyDisputeWindows(
            peerAddress,
            channelId,
            syncPayload,
            onChainSnapshot.forkID
        );
        if ("synced" in windows) return windows;
        const genesisSnapshot = await this.verifyLatestForkGenesis(
            peerAddress,
            syncPayload,
            onChainSnapshot,
            windows.currentForkId,
            windows.originKillPeriod
        );
        if ("synced" in genesisSnapshot) return genesisSnapshot;
        const preGenesis = await this.verifyPreGenesisOutbound(
            peerAddress,
            syncPayload,
            onChainSnapshot,
            genesisSnapshot,
            windows.adoptedWindowCount
        );
        if ("synced" in preGenesis) return preGenesis;
        const forkRejection = await this.verifySyncedFork(
            peerAddress,
            channelId,
            syncRequest,
            syncPayload,
            windows.currentForkId
        );
        if (forkRejection) return forkRejection;
        return this.installServedProof(peerAddress, syncRequest, syncPayload, {
            onChainSnapshot,
            genesisSnapshot,
            currentForkId: windows.currentForkId,
            linkedDisputeWindows: windows.linkedDisputeWindows,
            reducedByThisSync: windows.reducedByThisSync,
            outboundMessageBlocksUpToLatestGenesis:
                preGenesis.outboundMessageBlocksUpToLatestGenesis
        });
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
                ? latestComputation?.reducedEncodedStateMachineState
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
        // the fork's joiners: its inbound run from the genesis to the final point
        const inboundMessageBlocksOfTheLatestFork =
            await stateManager.eventSyncService.loadSynchronizedInboundRun(
                latestFinalizedSnapshot.latestInboundMessageBlockHash,
                latestForkGenesisSnapshot.latestInboundMessageBlockHash,
                latestForkGenesisSnapshot.timestamp
            );
        if (!inboundMessageBlocksOfTheLatestFork)
            throw new Error(
                `No inbound run of fork ${forkId} up to its final point`
            );
        // Return payload with all available data
        const syncPayload: SyncPayload = {
            disputeWindows,
            latestForkGenesisSnapshot: latestForkGenesisSnapshot.toStruct(),
            stateProof: latestStateProof,
            milestoneSnapshots,
            latestFinalizedEncodedState,
            outboundMessageBlocksUpToLatestGenesis,
            outboundMessageBlocksOfTheLatestFork,
            inboundMessageBlocksOfTheLatestFork,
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
     * The chain data of the verified sync: dispute windows, the genesis,
     * outbound runs. `StateProofModule.apply` writes it in the synchronous
     * step that stores the proof the walk gives, then installs the walk's
     * final point unless this peer's height on its fork is already at or
     * above it. Existing data is never overwritten.
     */
    public async persistSyncPayload(
        syncPayload: SyncPayload,
        received: ReceivedProof,
        selfReducedForkIds: Set<ForkId>
    ): Promise<(replayed: ReplayedPoint[]) => void> {
        const stateManager = this.p2pManager.stateManager;
        const storage = stateManager.storage;
        const persistChainData = (replayed: ReplayedPoint[]) => {
            for (const dw of syncPayload.disputeWindows) {
                // no reduction checks a confirmation's signatures, so the
                // window's disputes come from chain logs only. only this
                // sync's own reduction checked the rest of a window's reduce
                // input; a chain-final or early-return window ran no check
                if (!selfReducedForkIds.has(dw.forkId)) continue;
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
            const genesisSnapshot = received.genesis;
            if (
                !storage.stateSnapshots.getGenesisSnapshotByForkId(
                    genesisSnapshot.forkID
                )
            )
                storage.stateSnapshots.storeStateSnapshot(genesisSnapshot);
            for (const omb of syncPayload.outboundMessageBlocksUpToLatestGenesis)
                storage.outboundMessages.store(omb);
            for (const omb of syncPayload.outboundMessageBlocksOfTheLatestFork)
                storage.outboundMessages.store(omb);
            storage.inboundMessages.storeVerifiedRun(
                syncPayload.inboundMessageBlocksOfTheLatestFork,
                received.genesis.latestInboundMessageBlockHash
            );
            stateManager.blockQueueManager.onInboundRunStored();
            for (const { outboundMessageBlock } of replayed)
                if (outboundMessageBlock)
                    storage.outboundMessages.store(outboundMessageBlock);
        };
        this.logger.debug(`Persisting sync payload`, syncPayload);
        return persistChainData;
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
     * The decoded sync payload once this node's chain view has reached the
     * server's; else the sync's outcome.
     */
    private async decodeOnceChainViewReached(
        peerAddress: string,
        encodedSyncPayload: Bytes
    ) {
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
        return syncPayload;
    }

    /**
     * Steps 2 to 2.5: the served dispute windows, verified from the on-chain
     * fork up to the fork the payload proves; else the sync's outcome.
     */
    private async verifyDisputeWindows(
        peerAddress: string,
        channelId: ChannelId,
        syncPayload: SyncPayload,
        onChainForkId: ForkId
    ) {
        const {
            finalizedByFork,
            originKillPeriod,
            killPeriodEndedByFork,
            onChainDisputeWindows
        } = await this.readDisputeWindowsFromChain(channelId, syncPayload);
        const adoptedWindowCount = this.countAdoptedWindows(
            syncPayload,
            onChainForkId,
            finalizedByFork,
            onChainDisputeWindows
        );
        const linkedDisputeWindows =
            syncPayload.disputeWindows.slice(adoptedWindowCount);
        const reduced = await this.reduceLinkedDisputeWindows(
            peerAddress,
            channelId,
            linkedDisputeWindows,
            onChainForkId,
            finalizedByFork,
            killPeriodEndedByFork,
            onChainDisputeWindows
        );
        if ("synced" in reduced) return reduced;
        return {
            ...reduced,
            linkedDisputeWindows,
            adoptedWindowCount,
            originKillPeriod
        };
    }

    /**
     * The chain's view of the served windows: per fork whether its reduction
     * is chain-final and whether its kill period ended, the origin window's
     * kill period, and the windows themselves (persisted in the local EVM).
     */
    private async readDisputeWindowsFromChain(
        channelId: ChannelId,
        syncPayload: SyncPayload
    ) {
        const stateManager = this.p2pManager.stateManager;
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
                contract.interface.encodeFunctionData("isKillPeriodExpired", [
                    channelId,
                    forkId
                ])
            );
            const encodedFinalityResults = await contract.multicall.staticCall([
                ...encodedFinalityCalls,
                ...encodedKillPeriodCalls,
                contract.interface.encodeFunctionData("isKillPeriodExpired", [
                    channelId,
                    syncPayload.latestForkGenesisSnapshot.snapshotData
                        .originForkId
                ])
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
                killPeriodEndedByFork.set(forkId, windowExists && isExpired);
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
            await this.fetchAndPersistOnChainDisputeWindows(channelId, forkIds);
        return {
            finalizedByFork,
            originKillPeriod,
            killPeriodEndedByFork,
            onChainDisputeWindows
        };
    }

    /**
     * How many leading served windows the chain already adopted.
     * `finalizedByFork`: whether each fork's reduction is chain-final.
     */
    private countAdoptedWindows(
        syncPayload: SyncPayload,
        currentForkId: ForkId,
        finalizedByFork: Map<ForkId, boolean>,
        onChainDisputeWindows: DisputeWindowStructOutput[]
    ): number {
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
        return adoptedWindowCount;
    }

    /**
     * Steps 2.2 to 2.5 for each window after the adopted prefix: the fork
     * reached and the windows this sync reduced locally; else the sync's
     * outcome. `finalizedByFork`: whether each fork's reduction is
     * chain-final; `killPeriodEndedByFork`: whether each fork's kill period
     * ended on chain.
     */
    private async reduceLinkedDisputeWindows(
        peerAddress: string,
        channelId: ChannelId,
        linkedDisputeWindows: DisputeWindowVerification[],
        onChainForkId: ForkId,
        finalizedByFork: Map<ForkId, boolean>,
        killPeriodEndedByFork: Map<ForkId, boolean>,
        onChainDisputeWindows: DisputeWindowStructOutput[]
    ) {
        let currentForkId = onChainForkId;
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
                const reduction = await this.reduceServedWindow(
                    peerAddress,
                    channelId,
                    dw,
                    isReducedOnChain,
                    !!killPeriodEndedByFork.get(dw.forkId)
                );
                if ("synced" in reduction) return reduction;
                if (reduction.committedReduction)
                    reducedByThisSync.add(dw.forkId);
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
        return { currentForkId, reducedByThisSync };
    }

    /**
     * Step 2.3 for a window the chain has not made final: its disputes,
     * checked and reduced in the local EVM; else the sync's outcome.
     */
    private async reduceServedWindow(
        peerAddress: string,
        channelId: ChannelId,
        dw: DisputeWindowVerification,
        isReducedOnChain: boolean,
        isKillPeriodEnded: boolean
    ) {
        const diamondStateMachine =
            this.p2pManager.stateManager.diamondStateMachine;
        // the served window's disputes and reduce input are the
        // peer's: undecodable bytes or a reverting reduction reject it
        let disputes: DisputeStruct[];
        try {
            disputes = dw.disputeConfirmations.map((disputeConfirmation) =>
                Codec.decode(
                    disputeConfirmation.signedDispute.encodedDispute,
                    Type.Dispute
                )
            );
        } catch {
            return this.rejectSync(peerAddress, "dispute undecodable");
        }
        // the local reduce picks its window from the disputes, not from dw
        if (
            !disputes.every(
                (dispute) =>
                    dispute.input.channelId === channelId &&
                    dispute.input.forkId === dw.forkId
            )
        )
            return this.rejectSync(peerAddress, "dispute window mismatch");
        // with no block in the disputes the reduction pins only the genesis data, not its
        // timestamp -> every committed dispute signed the full genesis hash; trusted once
        // the chain's kill period ended (a local clock ahead of the chain is no proof)
        const windowSnapshot = StateSnapshot.from(dw.latestStateSnapshot);
        if (windowSnapshot.isGenesis) {
            if (!isKillPeriodEnded)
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
            return { committedReduction };
        } catch (e) {
            if (!isLocalEvmExecutionFailure(e)) throw e;
            this.logger.debug("applySyncResponse - served reduction reverts", {
                peerAddress,
                error: errorMessage(e)
            });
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
            return this.rejectSync(peerAddress, "served reduction reverts");
        }
    }

    /**
     * Step 2.6: the payload's genesis is the fork the windows reached and its
     * timestamp is bound to the chain; else the sync's outcome.
     */
    private async verifyLatestForkGenesis(
        peerAddress: string,
        syncPayload: SyncPayload,
        onChainSnapshot: StateSnapshot,
        currentForkId: ForkId,
        originKillPeriod: { isExpired: boolean; killPeriodEnd: bigint }
    ) {
        const diamondStateMachine =
            this.p2pManager.stateManager.diamondStateMachine;
        // 2.6) verify final genesisSnapshot is correct -> abort otherwise
        // Two checks: forkId resolves to this snapshot and forkId == keccak256(snapshotData).
        // The genesis state is not served: a proof without a block carries it as its final state.
        const finalForkIdMatchesGenesisForkId =
            currentForkId === syncPayload.latestForkGenesisSnapshot.forkId;
        const isGenesisValid =
            await diamondStateMachine.localDiamondContract.isGenesisSnapshotWithoutTimeCheck(
                syncPayload.latestForkGenesisSnapshot
            );
        const isCorrectGenesis =
            finalForkIdMatchesGenesisForkId && isGenesisValid;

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
        if (isChainAtGenesis && genesisSnapshot.hash !== onChainSnapshot.hash)
            return this.rejectSync(peerAddress, "genesis timestamp mismatch");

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
            originKillPeriod.killPeriodEnd !== BigInt(genesisSnapshot.timestamp)
        )
            return this.rejectSync(peerAddress, "genesis timestamp mismatch");
        // chain past genesis on this fork -> no chain value authenticates the timestamp; persistence keeps a held genesis
        return genesisSnapshot;
    }

    /** Step 2.7: the outbound run up to the payload's genesis; else the sync's outcome. */
    private async verifyPreGenesisOutbound(
        peerAddress: string,
        syncPayload: SyncPayload,
        onChainSnapshot: StateSnapshot,
        genesisSnapshot: StateSnapshot,
        adoptedWindowCount: number
    ) {
        const diamondStateMachine =
            this.p2pManager.stateManager.diamondStateMachine;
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
        return { outboundMessageBlocksUpToLatestGenesis };
    }

    /** Step 2.8: the fork the payload proves is the one the request wants; else the sync's outcome. */
    private async verifySyncedFork(
        peerAddress: string,
        channelId: ChannelId,
        syncRequest: SyncRequest,
        syncPayload: SyncPayload,
        currentForkId: ForkId
    ): Promise<SyncOutcome | undefined> {
        const stateManager = this.p2pManager.stateManager;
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
                return this.rejectSync(peerAddress, "latest fork is disputed");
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
        return undefined;
    }

    /**
     * Steps 2.9 to 6: the served proof's verdict, its latest-fork runs, the
     * install, the tail replay and the requested height.
     */
    private async installServedProof(
        peerAddress: string,
        syncRequest: SyncRequest,
        syncPayload: SyncPayload,
        verified: {
            onChainSnapshot: StateSnapshot;
            genesisSnapshot: StateSnapshot;
            currentForkId: ForkId;
            linkedDisputeWindows: DisputeWindowVerification[];
            reducedByThisSync: Set<ForkId>;
            outboundMessageBlocksUpToLatestGenesis: MessageBlockStruct[];
        }
    ): Promise<SyncOutcome> {
        const stateManager = this.p2pManager.stateManager;
        const { onChainSnapshot, genesisSnapshot, currentForkId } = verified;
        // 2.9) the verdict of the served proof against this node's
        // record (`StateProofModule.apply`), walked from the latest trusted
        // start; an installable one is checked and persisted (2.10 to 4)
        const received: ReceivedProof = {
            stateProof: syncPayload.stateProof,
            evidence: {
                genesisStateSnapshotData:
                    syncPayload.latestForkGenesisSnapshot.snapshotData,
                milestoneSnapshots: syncPayload.milestoneSnapshots
            },
            genesis: genesisSnapshot,
            encodedFinalizedState:
                syncPayload.latestFinalizedEncodedState as Bytes
        };
        // the sync's outcome when a check before the install ends it
        const declined: { outcome?: SyncOutcome } = {};
        const { verdict, merged } = await stateManager.stateProofModule.apply({
            kind: "proof",
            received,
            prepareInstall: async (installable) => {
                if (installable.kind === "lostOwnBlock")
                    this.logger.warn(
                        "applySyncResponse - the served proof holds a block this peer signed and does not hold",
                        { peerAddress, height: installable.height }
                    );
                const latestForkRuns = await this.verifyLatestForkRuns(
                    peerAddress,
                    syncRequest.channelId,
                    syncPayload,
                    onChainSnapshot,
                    genesisSnapshot,
                    installable
                );
                if ("synced" in latestForkRuns) {
                    declined.outcome = latestForkRuns;
                    return undefined;
                }
                // 4) Persist the verified material; existing data is kept
                return await this.persistSyncPayload(
                    {
                        ...syncPayload,
                        disputeWindows: verified.linkedDisputeWindows,
                        outboundMessageBlocksUpToLatestGenesis:
                            verified.outboundMessageBlocksUpToLatestGenesis,
                        ...latestForkRuns
                    },
                    received,
                    verified.reducedByThisSync
                );
            }
        });
        if (!("base" in verdict))
            return await this.actOnVerdict(peerAddress, verdict);
        if (declined.outcome) return declined.outcome;
        const persistRejection = this.judgeSyncMerge(peerAddress, merged);
        if (persistRejection) return persistRejection;
        const replayRejection = await this.replaySyncedTail(
            peerAddress,
            verdict,
            currentForkId
        );
        if (replayRejection) return replayRejection;
        const heightRejection = this.checkRequestedHeight(
            peerAddress,
            syncRequest,
            currentForkId,
            verdict.provenHeight
        );
        if (heightRejection) return heightRejection;
        this.logger.debug(
            "Spectator successfully synced to latest proven state"
        );
        return { synced: true };
    }

    /**
     * Steps 2.10 to 2.12: the latest fork's outbound and inbound runs and the
     * base's balance invariant; else the sync's outcome.
     */
    private async verifyLatestForkRuns(
        peerAddress: string,
        channelId: ChannelId,
        syncPayload: SyncPayload,
        onChainSnapshot: StateSnapshot,
        genesisSnapshot: StateSnapshot,
        verdict: InstallableVerdict
    ) {
        const stateManager = this.p2pManager.stateManager;
        const diamondStateMachine = stateManager.diamondStateMachine;
        const { walk, base } = verdict;
        const forkId = genesisSnapshot.forkID;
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

        // 2.12) the fork's joiners: the served inbound run must link from
        // the genesis inbound head and reach the final point's inbound head
        const inboundMessageBlocksOfTheLatestFork = getLinkedInboundRun(
            syncPayload.inboundMessageBlocksOfTheLatestFork,
            genesisSnapshot.latestInboundMessageBlockHash,
            walk.finalizedSnapshot.latestInboundMessageBlockHash
        );
        if (!inboundMessageBlocksOfTheLatestFork)
            return this.rejectSync(
                peerAddress,
                "latest-fork inbound blocks invalid"
            );
        return {
            outboundMessageBlocksOfTheLatestFork,
            inboundMessageBlocksOfTheLatestFork
        };
    }

    /** Step 4: the result of persisting the verified material; else the sync's outcome. */
    private judgeSyncMerge(
        peerAddress: string,
        merged: MergeResult | undefined
    ): SyncOutcome | undefined {
        this.logger.debug(`Finished persisting sync payload`, {
            merged
        });
        // a stored proof written meanwhile, or one this peer cannot store
        // yet, is no fault of the responder: no verdict, the sync retry
        // asks again
        if (merged === MergeResult.Stale) {
            this.logger.warn(
                "applySyncResponse - the proof cannot be stored now, no verdict",
                { peerAddress }
            );
            return { synced: false };
        }
        if (merged === MergeResult.Aborted)
            return this.rejectSync(peerAddress, "payload persistence aborted");
        return undefined;
    }

    /** Step 5: replays the last run from the installed point; else the sync's outcome. */
    private async replaySyncedTail(
        peerAddress: string,
        verdict: InstallableVerdict,
        currentForkId: ForkId
    ): Promise<SyncOutcome | undefined> {
        const stateManager = this.p2pManager.stateManager;
        const walk = verdict.walk;
        // 5) replay the last run from the installed point
        const tail = verdict.replay;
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
        return undefined;
    }

    /** Step 6: the proof reaches the requested height; else the sync's outcome. */
    private checkRequestedHeight(
        peerAddress: string,
        syncRequest: SyncRequest,
        currentForkId: ForkId,
        provenHeight: BlockHeight
    ): SyncOutcome | undefined {
        // 6) If state requested (forkId,blockHeight) - check if blockHeight reached
        if (
            syncRequest.blockHeight !== undefined &&
            !(
                syncRequest.forkId !== undefined &&
                currentForkId !== syncRequest.forkId
            )
        ) {
            if (provenHeight === -1)
                return this.rejectSync(peerAddress, "state proof has no block");
            if (provenHeight < syncRequest.blockHeight)
                return this.rejectSync(
                    peerAddress,
                    "proved height is below request"
                );
        }
        return undefined;
    }

    /**
     * The action on a verdict that installs nothing. `invalid`: the
     * responder is rejected. An old proof (`known` below the final point)
     * and a proof with no verdict (`undecided`) cost the responder nothing;
     * the next sync request asks again. An old proof with smaller agreeing
     * hops compacts the stored proof. A `conflict` is handed to the sync
     * pipeline's strategy (`syncedProofConflictDetected`) with every pair's
     * double signers (`findDoubleSigners`) and whether the served final
     * history kills this peer's own proof (it loses alone or with the
     * received one), with the fraud proof that the final histories
     * conflict when a kill holds against the received one: a participant
     * disputes at once on a proven double signer, that proof or a killed
     * own history, a spectator aborts. Nothing of the
     * proof is kept. The responder is rejected only when it signed both
     * histories, as a double signer of a pair or in a kill's slash set; a
     * peer that only relayed the proof is not penalized.
     */
    private async actOnVerdict(
        peerAddress: string,
        verdict: Exclude<ProofVerdict, InstallableVerdict>
    ): Promise<SyncOutcome> {
        if (verdict.kind === "invalid")
            return this.rejectSync(peerAddress, verdict.reason);
        const walk = verdict.walk;
        const metadata = {
            peerAddress,
            tier: walk.tier,
            finalized: LoggerUtils.getSnapshotMetadata(walk.finalizedSnapshot),
            localFinalized: walk.localFinalized
                ? LoggerUtils.getSnapshotMetadata(walk.localFinalized)
                : undefined
        };
        if (verdict.kind === "known") {
            // an agreeing proof with smaller hops below the final point
            // brings the stored proof to that smaller form
            const isCompacted =
                !!verdict.compaction &&
                (await this.p2pManager.stateManager.stateProofModule.apply({
                    kind: "compaction",
                    forkId: walk.finalizedSnapshot.forkID,
                    compaction: verdict.compaction
                }));
            this.logger.info(
                "applySyncResponse - the proof ends below the local final point and shows no conflict: not installed, no penalty",
                { ...metadata, isCompacted }
            );
            return { synced: false };
        }
        if (verdict.kind === "undecided") {
            this.logger.info(
                "applySyncResponse - the proof does not verify from the local final point and shows no conflict: not installed, no verdict",
                metadata
            );
            return { synced: false };
        }
        const stateManager = this.p2pManager.stateManager;
        const doubleSignedPairs = verdict.blockPairs;
        const bothHistoriesSigners = new Set<Address>([
            ...verdict.doubleSigners,
            ...doubleSignedPairs.flatMap(({ doubleSigners }) => [
                ...doubleSigners
            ])
        ]);
        const result =
            await stateManager.spectatingValidationStrategy.syncedProofConflictDetected(
                {
                    forkId: walk.finalizedSnapshot.forkID,
                    doubleSignedPairs,
                    isOwnHistoryKilled:
                        verdict.loser === ConflictLoser.Own ||
                        verdict.loser === ConflictLoser.Both,
                    finalHistoriesProof: verdict.finalHistoriesProof
                }
            );
        this.logger.warn(
            "applySyncResponse - the served proof conflicts with this peer's record: not installed, not kept",
            {
                ...metadata,
                basis: verdict.basis,
                loser: verdict.loser,
                result,
                ...LoggerUtils.getSlashSetMetadata([...bothHistoriesSigners])
            }
        );
        if (bothHistoriesSigners.has(getChecksumAddress(peerAddress)))
            return this.rejectSync(
                peerAddress,
                "both histories signed by the responder"
            );
        return { synced: false };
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
