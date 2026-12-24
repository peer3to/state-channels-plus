import { RESPONDER_SYNCING, type SyncRequest } from "./syncMessages";
import { StateSnapshot } from "@/models";
import type P2PManager from "@/P2PManager";
import type { ReductionComputation } from "@/stateManager/reduction/ReductionComputationService";
import {
    DisputeWindowReduction,
    DisputeWindowVerification,
    SyncPayload
} from "@/types";
import { ChannelId, ForkId, Hash } from "@/types/types";
import { Logger } from "@/utils";
import { config } from "@/utils/config";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

/**
 * The lower and the upper of two snapshots by their outbound message block
 * height: the range a sync payload's outbound run covers.
 */
export function orderOutboundSnapshots(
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
 * The responder side of a sync: builds the payload that proves the latest
 * state from the chain's snapshot. It walks the disputed forks to the
 * latest one, then serves that fork's maintained proof, the full state at
 * its final point and the outbound runs the requester checks.
 */
export default class SyncPayloadGenerator {
    constructor(
        private readonly p2pManager: P2PManager,
        private readonly logger: Logger
    ) {}

    /**
     * The payload that proves the latest state of the requested channel. A
     * request pinned to another fork than the latest gets the latest view
     * without its height. `RESPONDER_SYNCING`: this node cannot prove its proof yet
     * (no verdict on it). Undefined: the requested height is malformed or
     * above the served proof (the requester is cut). Throws when this
     * node's own view lags the chain.
     */
    public async generate(
        request: SyncRequest
    ): Promise<SyncPayload | typeof RESPONDER_SYNCING | undefined> {
        const stateManager = this.p2pManager.stateManager;
        const { channelId, forkId: requestedForkId, blockHeight } = request;

        // Reject malformed heights up front, before any chain reads: a
        // non-finite / unsafe / negative target would otherwise walk dispute
        // windows and hang the responder's event loop. Returning undefined lets
        // the caller cut the requester (a spammer of invalid requests).
        if (
            blockHeight !== undefined &&
            (!Number.isSafeInteger(blockHeight) || blockHeight < 0)
        ) {
            this.logger.warn("generateSyncPayload - invalid requested height", {
                blockHeight
            });
            return undefined;
        }

        // -------- Collect what is needed to prove the latestForkGenesisSnapshot starting from the onChainSnapshot --------
        // We'll do all the computation on our local state, starting from the
        // chain's snapshot.
        // If our local state is not synced we shouldn't even be syncing the spectator and we probably have bigger problems

        const onChain =
            await stateManager.agreementManager.readChainSnapshotAndOwnForkDispute(
                channelId
            );
        const currentOnChainSnapshot = onChain.snapshot;

        const disputeWindows: DisputeWindowVerification[] = [];
        let latestComputation: ReductionComputation | undefined;
        let computedGenesisSnapshot: StateSnapshot | undefined;
        let currentForkId = currentOnChainSnapshot.forkID;
        // the disputed flag comes from the same owner as the window below. the
        // local EVM only knows the dispute events we've processed, so reading
        // it there while reading the window from the chain would skip the walk
        // entirely for a fork whose events haven't arrived - and serve a proof
        // for a fork that is disputed and already reduced on-chain
        let isDisputed = onChain.isForkDisputed;

        while (isDisputed) {
            // a reduction final on chain is authoritative: follow its result
            // without the old fork's execution inputs, which cleanup deleted
            const finalReducedForkId =
                await stateManager.reductionManager.readFinalReducedForkId(
                    channelId,
                    currentForkId
                );
            if (finalReducedForkId) {
                disputeWindows.push({
                    forkId: currentForkId as Hash,
                    reducedForkId: finalReducedForkId,
                    reduction: []
                });
                // a successor this node has not installed yet is served from
                // the left fork's inputs while it still holds them
                const isSuccessorHeld =
                    !!stateManager.stateProof.getGenesis(finalReducedForkId);
                const window =
                    isSuccessorHeld ||
                    stateManager.reductionManager.isDeletedReducedFork(
                        currentForkId
                    )
                        ? undefined
                        : await this.computeWindow(channelId, currentForkId);
                if (window?.computation?.reducedForkId === finalReducedForkId) {
                    latestComputation = window.computation;
                    computedGenesisSnapshot = window.genesisSnapshot;
                } else {
                    latestComputation = undefined;
                    computedGenesisSnapshot = undefined;
                }
                currentForkId = finalReducedForkId;
            } else {
                const window = await this.computeWindow(
                    channelId,
                    currentForkId
                );
                // the window was cleared on chain after the disputed read (a
                // later snapshot post): the chain moved on, so the answer
                // starts again from its fresh snapshot
                if (window === null) return this.generate(request);
                // the reduction turned final on chain after the finality
                // read, and its cleanup deleted the window's inputs: follow
                // the final result instead
                if (
                    !window?.computation &&
                    stateManager.reductionManager.isDeletedReducedFork(
                        currentForkId
                    )
                )
                    continue;
                if (!window) {
                    // the window's disputes are on-chain but not locally
                    // readable yet, so we cannot prove the tip -> fail the
                    // request; our lag is no verdict on the requester
                    throw new Error(
                        `generateSyncPayload - dispute window unavailable for fork ${currentForkId}`
                    );
                }
                const { computation, disputeConfirmations } = window;
                if (!computation) {
                    // we cannot rebuild the run this window's reduce
                    // consumed, or no surviving dispute reduces it, so we
                    // cannot prove the tip -> fail the request; our lag is no
                    // verdict on the requester
                    throw new Error(
                        `generateSyncPayload - reduce data unavailable for disputed fork ${currentForkId}`
                    );
                }
                const { reduceData, reducedForkId } = computation;
                latestComputation = computation;
                computedGenesisSnapshot = window.genesisSnapshot;

                // Move to the next fork using local EVM
                disputeWindows.push({
                    forkId: currentForkId as Hash,
                    reducedForkId,
                    reduction: [
                        {
                            disputeConfirmations,
                            latestStateSnapshot: reduceData.latestStateSnapshot,
                            latestEncodedStateMachineState:
                                reduceData.encodedStateMachineState,
                            inboundMessageBlocksAppliedInReduce:
                                reduceData.inboundMessageBlocks
                        }
                    ]
                });
                currentForkId = reducedForkId;
            }
            isDisputed =
                await stateManager.stateChannelManagerContract.isForkDisputed(
                    channelId,
                    currentForkId
                );
        }

        // The answer is always the latest state: the fork derived above, not
        // this responder's own fork, which can lag it (a computed reduction
        // not installed yet). A request pinned to another fork (one a served
        // reduction supersedes, or one the chain no longer links, e.g. its
        // window cleared by a snapshot post on the successor) gets this
        // latest view without its height: the requester judges the fork
        // mismatch
        const forkId = currentForkId;
        // a fork this node left is undisputed on chain only once a
        // successor's snapshot post cleared its window: that post landed
        // after the snapshot read, so the answer follows the successor from
        // the chain's fresh snapshot, never the left (maybe pruned) fork
        if (stateManager.validationService.isKnownStaleForkLocally(forkId))
            return this.generate(request);
        // a requester refuses this many windows: the post moves the chain's
        // snapshot past them
        if (disputeWindows.length > config.MAX_SYNC_DISPUTE_WINDOWS) {
            this.logger.warn(
                "generateSyncPayload - too many dispute windows above the chain's snapshot: posting the latest fork's snapshot, answering still syncing",
                { forkId, disputeWindows: disputeWindows.length }
            );
            stateManager.reductionManager.adoptActiveFork(forkId);
            return RESPONDER_SYNCING;
        }
        const requestedHeight =
            requestedForkId === undefined || requestedForkId === forkId
                ? blockHeight
                : undefined;

        // -------- Collect what is needed to prove the latest possible state in the latest fork ---------

        // The latest fork's genesis (held, else the computed successor of an
        // unresolved window), the maintained proof and the full state at its
        // final point, the requester's replay base. A computed, uninstalled
        // successor has no maintained proof: block zero of its genesis is the
        // final point. The tail the requester dry-runs holds only blocks this
        // node's pipeline accepted. A proof the held signatures do not prove:
        // answer as a responder that is still syncing. Read in one
        // synchronous step
        const stateProof = stateManager.stateProof;
        const latestForkGenesisSnapshot =
            stateProof.getGenesis(forkId) ??
            (computedGenesisSnapshot?.forkID === forkId
                ? computedGenesisSnapshot
                : undefined);
        if (!latestForkGenesisSnapshot) {
            // a served window whose reduction is final on chain leads to a fork
            // this node has not installed yet: it is still syncing itself, no
            // verdict
            if (disputeWindows.at(-1)?.reduction.length === 0)
                return RESPONDER_SYNCING;
            throw new Error(`No genesis snapshot found for fork ${forkId}`);
        }
        // a fork not held yet (a computed successor) serves its genesis
        const hasProof = stateProof.hasProof(forkId);
        const built = hasProof
            ? stateProof.getProof(forkId)
            : stateProof.getGenesisProof(latestForkGenesisSnapshot);
        if (!built) return RESPONDER_SYNCING;
        const finalState = stateProof.getFinalPoint(forkId)?.state;
        const isSuccessor =
            currentOnChainSnapshot.forkID !== latestForkGenesisSnapshot.forkID;
        const outbound =
            isSuccessor &&
            orderOutboundSnapshots(
                currentOnChainSnapshot,
                latestForkGenesisSnapshot
            );
        const outboundMessageBlocksUpToLatestGenesis = outbound
            ? stateManager.storage.outboundMessages.getMessageBlocksInRange({
                  upperBlockHash:
                      outbound.upperOutboundSnapshot
                          .latestOutboundMessageBlockHash,
                  lowerBlockHash:
                      outbound.lowerOutboundSnapshot
                          .latestOutboundMessageBlockHash
              })
            : [];
        // a proof the requester's admission refuses (its snapshot post or
        // dispute still on its way) is not served: still syncing, no verdict
        const violation = stateManager.stateProof.findAdmissionViolation(
            built.stateProof
        );
        if (violation) {
            this.logger.info(
                "generateSyncPayload - own proof above the sync admission limits: answering still syncing",
                { forkId, violation }
            );
            return RESPONDER_SYNCING;
        }
        // A pinned height is a minimum. Serve the newest proof available, but
        // refuse a target above it rather than silently returning older state.
        if (
            requestedHeight !== undefined &&
            requestedHeight > built.blockHeight
        )
            return undefined;
        const latestStateProof: StateProofStruct = built.stateProof;
        const milestoneSnapshots = built.evidence.milestoneSnapshots;
        const latestFinalizedSnapshot = built.finalizedSnapshot;
        const latestFinalizedEncodedState = hasProof
            ? finalState
            : latestComputation?.reducedForkId === forkId
              ? latestComputation.reducedEncodedStateMachineState
              : undefined;
        if (!latestFinalizedEncodedState) {
            throw new Error(
                `No encoded state found for the final point of fork ${forkId}`
            );
        }

        // the run above the chain's anchor when it is on this fork:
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
            stateProof: latestStateProof,
            milestoneSnapshots,
            latestFinalizedEncodedState,
            outboundMessageBlocksUpToLatestGenesis,
            outboundMessageBlocksOfTheLatestFork,
            // read after every chain read above, and covering logs a faster
            // node streamed into this node's storage: the payload reflects no
            // chain state past it
            chainBlock:
                await stateManager.eventSyncService.readViewBlock(channelId)
        };
        this.logger.debug(`Generated syncpayload`, syncPayload);
        return syncPayload;
    }

    /**
     * Rebuild a dispute window's reduction from local storage: its dispute
     * confirmations, the computation (undefined when the reduce data is not
     * held or the chain killed every commitment of the window it retains)
     * and the successor genesis it computes. Undefined when the window's
     * disputes are on chain but not locally readable yet, or no longer (the
     * fork was deleted at its cleanup boundary); null when the
     * chain no longer holds a window for the fork (a snapshot post cleared
     * it after the caller read it as disputed).
     */
    private async computeWindow(
        channelId: ChannelId,
        forkId: ForkId
    ): Promise<
        | {
              disputeConfirmations: DisputeWindowReduction["disputeConfirmations"];
              computation: ReductionComputation | undefined;
              genesisSnapshot: StateSnapshot | undefined;
          }
        | undefined
        | null
    > {
        const stateManager = this.p2pManager.stateManager;
        const agreementManager = stateManager.agreementManager;
        // A commitment can land on-chain before its dispute event is
        // processed locally; recover it before reading storage so a
        // still-pending event doesn't abort the sync.
        const window =
            await stateManager.eventSyncService.loadSynchronizedWindow(
                channelId,
                forkId
            );
        if (!window) return undefined;
        if (window.isCleared) return null;
        // the reduction turned final on chain during the read and its
        // cleanup deleted the window's confirmations: the caller follows the
        // final result
        if (stateManager.reductionManager.isDeletedReducedFork(forkId))
            return undefined;
        const { commitments } = window;
        const disputeConfirmations =
            agreementManager.getForkDisputeConfirmations(commitments);
        // no surviving dispute reduces the window: nothing proves its successor
        const computation =
            commitments.length === 0
                ? undefined
                : await stateManager.reductionManager.computeReduction(
                      forkId,
                      agreementManager.decodeDisputes(disputeConfirmations)
                  );
        if (!computation)
            return {
                disputeConfirmations,
                computation,
                genesisSnapshot: undefined
            };
        // Reuse the outbound-chain owner before building the proof range.
        // Background genesis installation persists this same block idempotently.
        const genesisSnapshot =
            stateManager.reductionManager.prepareReducedGenesis(
                computation,
                Number(window.killPeriodEnd)
            );
        return { disputeConfirmations, computation, genesisSnapshot };
    }
}
