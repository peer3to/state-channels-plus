import type StateManager from "../StateManager";
import type { ChainSnapshotAndForkDispute } from "@/agreementManager/AgreementManager";
import { isRevert } from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { StateSnapshot } from "@/models";

import type { ForkId } from "@/types/types";
import { Logger } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import { tryDecodeCustomError } from "@/utils/evmErrorHandler";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { ethers } from "ethers";

/** A post request's identity: its fork and whether it posts the fork adoption only. */
type PostRequestKey = string;

/** One prepared part of a snapshot post: the fork update or the same-fork update. */
export type SnapshotUpdatePreparation = {
    canPost: boolean;
    callData: string[];
    expectedSnapshot?: StateSnapshot;
    outboundMessageBlocks: MessageBlockStruct[];
};

export default class SnapshotUpdateService {
    private readonly logger: Logger;
    // the post in flight per request key
    private readonly inFlightPosts = new Map<
        PostRequestKey,
        Promise<StateSnapshot | undefined>
    >();
    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "SnapshotUpdateService" });
    }

    /**
     * Posts the latest state snapshot of `forkId` and resolves with it once
     * the post is mined; undefined when nothing can be posted yet. A chain
     * revert rejects with its custom error; each caller reads it. The one
     * owner of the in-flight post: a request while a post with the same key
     * is in flight shares that post and starts no other.
     */
    public postStateSnapshotWait(
        forkId: ForkId,
        options?: { forkAdoptionOnly?: boolean }
    ): Promise<StateSnapshot | undefined> {
        const key: PostRequestKey = `${String(forkId)}:${options?.forkAdoptionOnly === true}`;
        const inFlight = this.inFlightPosts.get(key);
        if (inFlight) return inFlight;
        const post = this.postStateSnapshot(forkId, options).finally(() =>
            this.inFlightPosts.delete(key)
        );
        this.inFlightPosts.set(key, post);
        return post;
    }

    private async postStateSnapshot(
        forkId: ForkId,
        options?: { forkAdoptionOnly?: boolean }
    ): Promise<StateSnapshot | undefined> {
        const chain =
            await this.stateManager.agreementManager.readChainSnapshotAndOwnForkDispute();
        const forkData = await this.prepareUpdateStateSnapshotFork(chain);
        if (!forkData.canPost) return undefined;
        // in a multicall the fork update lands first: the same-fork update
        // chains onto its expected snapshot, else onto the chain's
        const sameForkData = options?.forkAdoptionOnly
            ? this.emptyPreparation(true)
            : await this.prepareUpdateSnapshotSameFork(
                  forkId,
                  forkData.expectedSnapshot ?? chain.snapshot
              );

        const callData = [...forkData.callData, ...sameForkData.callData];
        const expectedSnapshot =
            sameForkData.expectedSnapshot ?? forkData.expectedSnapshot;

        if (!sameForkData.canPost) return undefined;

        if (callData.length === 0) {
            this.logger.debug("No state snapshot updates needed");
            return undefined;
        }
        if (!expectedSnapshot) {
            throw new Error(
                "State snapshot calldata was prepared without an expected snapshot"
            );
        }

        this.logger.info(
            `Posting state snapshot on-chain for fork ${LoggerUtils.formatHash(forkId)}`,
            {
                expectedSnapshot:
                    LoggerUtils.getSnapshotMetadata(expectedSnapshot),
                forkData:
                    LoggerUtils.getSnapshotUpdatePreparationMetadata(forkData),
                sameForkData:
                    LoggerUtils.getSnapshotUpdatePreparationMetadata(
                        sameForkData
                    )
            }
        );

        // A revert rejects with its custom error; each caller reads the races
        // it expects (ReductionExecutor's fork adoption, the leave's post).
        const response =
            await this.stateManager.stateChannelManagerContract.multicall(
                callData
            );
        try {
            await response.wait();
        } catch (error) {
            throw await this.withRevertData(error, callData);
        }
        return expectedSnapshot;
    }

    /**
     * A post that passed its estimate and then reverted in its block (a
     * concurrent post landed first) has a receipt but no revert data, so
     * `tryDecodeCustomError` finds nothing. Replaying the same call at the
     * latest block returns the error with the custom error it hits now (the
     * latest reason is the one that matters); a replay that passes or
     * reverts without one leaves the error as it was.
     * A replay that fails without a revert throws: it is no chain answer.
     *
     * Not `tryHandleEvmError`: it reports a revert through handlers instead
     * of returning it, resends the transaction when its replay passes, and
     * would make this service hold every caller's refusal names. Callers
     * read the custom error from the rejection (the leave's exit post, the
     * fork adoption), so this service only puts the revert data back.
     */
    private async withRevertData(
        error: unknown,
        callData: string[]
    ): Promise<unknown> {
        if (!ethers.isError(error, "CALL_EXCEPTION") || !error.receipt)
            return error;
        try {
            await this.stateManager.stateChannelManagerContract.multicall.staticCall(
                callData
            );
        } catch (replayed) {
            if (!isRevert(replayed)) throw replayed;
            if (tryDecodeCustomError(replayed)) return replayed;
        }
        return error;
    }

    /**
     * Prepares data for updateStateSnapshotFork from `chain`: the chain's
     * snapshot and whether its own fork is disputed.
     */
    private async prepareUpdateStateSnapshotFork(
        chain: ChainSnapshotAndForkDispute
    ): Promise<SnapshotUpdatePreparation> {
        try {
            const currentOnChainSnapshot = chain.snapshot;

            this.logger.debug("prepareUpdateStateSnapshotFork - start", {
                channelId: this.stateManager.channelId,
                onChainForkId: currentOnChainSnapshot.forkID,
                onChainBlockHeight: currentOnChainSnapshot.blockHeight,
                onChainLatestOutboundMessageBlockHash:
                    currentOnChainSnapshot.snapshotData
                        .latestOutboundMessageBlockHash
            });

            let currentForkId = currentOnChainSnapshot.forkID;
            // Traverse through dispute windows until we reach a fork with no disputes
            let isDisputed = chain.isForkDisputed;

            this.logger.verbose(
                "prepareUpdateStateSnapshotFork - dispute status",
                {
                    forkId: currentForkId,
                    isDisputed
                }
            );

            if (!isDisputed) {
                this.logger.verbose(
                    "prepareUpdateStateSnapshotFork - fork not disputed; no update needed",
                    {
                        forkId: currentForkId
                    }
                );
                return this.emptyPreparation(true);
            }

            while (isDisputed) {
                this.logger.verbose(
                    "prepareUpdateStateSnapshotFork - traversing disputed fork",
                    {
                        forkId: currentForkId
                    }
                );
                const reducedForkId =
                    await this.stateManager.reductionManager.readFinalReducedForkId(
                        this.stateManager.channelId,
                        currentForkId
                    );
                if (!reducedForkId) {
                    this.logger.warn(
                        "State snapshot fork update is waiting for the final reduction",
                        { forkId: currentForkId }
                    );
                    return this.emptyPreparation(false);
                }

                this.logger.verbose(
                    "prepareUpdateStateSnapshotFork - reduced result is final; traversing",
                    {
                        fromForkId: currentForkId,
                        toForkId: reducedForkId
                    }
                );
                currentForkId = reducedForkId;
                isDisputed =
                    await this.stateManager.stateChannelManagerContract.isForkDisputed(
                        this.stateManager.channelId,
                        currentForkId
                    );

                this.logger.debug(
                    "prepareUpdateStateSnapshotFork - dispute status after traverse",
                    {
                        forkId: currentForkId,
                        isDisputed
                    }
                );
            }

            this.logger.debug(
                "prepareUpdateStateSnapshotFork - traversal complete",
                {
                    resolvedForkId: currentForkId,
                    resolvedForkIsDisputed: isDisputed
                }
            );

            // a fork the chain reduced to final that this node has not
            // installed yet: nothing is postable until it is installed
            const genesisSnapshot =
                this.stateManager.stateProof.getGenesis(currentForkId);
            if (!genesisSnapshot) {
                this.logger.warn(
                    "State snapshot fork update is waiting for the local reduction",
                    { forkId: currentForkId }
                );
                return this.emptyPreparation(false);
            }

            if (genesisSnapshot.forkID !== this.stateManager.forkId) {
                throw new Error(
                    `Fork mismatch: update will result in fork ${genesisSnapshot.forkID}, but target fork is ${this.stateManager.forkId}.`
                );
            }

            const { calldata: forkCalldata, outboundMessageBlocks } =
                this.buildForkSnapshotCalldata(
                    genesisSnapshot,
                    currentOnChainSnapshot
                );

            this.logger.debug(
                "prepareUpdateStateSnapshotFork - outbound message block range",
                {
                    forkId: currentForkId,
                    blocksCount: outboundMessageBlocks.length
                }
            );

            return {
                canPost: true,
                callData: [forkCalldata],
                expectedSnapshot: genesisSnapshot,
                outboundMessageBlocks
            };
        } catch (error) {
            this.logger.error("Error preparing update state snapshot fork", {
                error: errorMessage(error)
            });
            throw error;
        }
    }

    private buildForkSnapshotCalldata(
        reducedGenesisSnapshot: StateSnapshot,
        currentOnChainSnapshot: StateSnapshot
    ): { calldata: string; outboundMessageBlocks: MessageBlockStruct[] } {
        // reducedGenesisSnapshot is  newer than currentOnChainSnapshot,
        const outboundMessageBlocks =
            this.stateManager.storage.outboundMessages.getMessageBlocksInRange({
                lowerBlockHash:
                    currentOnChainSnapshot.latestOutboundMessageBlockHash,
                upperBlockHash:
                    reducedGenesisSnapshot.latestOutboundMessageBlockHash
            });
        const calldata =
            this.stateManager.stateChannelManagerContract.interface.encodeFunctionData(
                "updateStateSnapshotFork",
                [
                    this.stateManager.channelId,
                    reducedGenesisSnapshot.toStruct(),
                    outboundMessageBlocks
                ]
            );
        return { calldata, outboundMessageBlocks };
    }

    /**
     * Prepares data for updating the state snapshot when the fork is the
     * same. `baseSnapshot` is the snapshot that will be on chain when this
     * calldata executes.
     */
    private async prepareUpdateSnapshotSameFork(
        forkId: ForkId,
        baseSnapshot: StateSnapshot
    ): Promise<SnapshotUpdatePreparation> {
        try {
            // No open channel on chain (closed, its snapshot deleted): no
            // snapshot can land, and the local blocks may not reach the
            // fork genesis, so nothing is prepared.
            if (baseSnapshot.forkID === ethers.ZeroHash) {
                this.logger.debug(
                    "No same-fork snapshot update: the channel is not open on chain",
                    { requestedForkId: forkId }
                );
                return this.emptyPreparation(false);
            }

            if (
                this.stateManager.reductionManager.isDeletedReducedFork(forkId)
            ) {
                this.logger.info(
                    "No same-fork snapshot update: the fork was deleted at its cleanup boundary",
                    { forkId }
                );
                return this.emptyPreparation(false);
            }

            // The maintained proof of the latest final point, from the
            // fork's start. Its target is the snapshot the last milestone's
            // first block commits to; the unfinalized tail is never the
            // target. No hop above the start: no newer final point to post.
            if (!this.stateManager.stateProof.hasProof(forkId))
                throw new Error(
                    `SnapshotUpdateService - no proof for fork ${forkId}`
                );
            // a locally reduced fork whose fork snapshot has not reached
            // the chain: a same-fork update cannot land without the fork
            // update before it
            if (baseSnapshot.forkID !== forkId) {
                this.logger.debug(
                    "No same-fork snapshot update: the chain's snapshot is on another fork",
                    {
                        requestedForkId: forkId,
                        baseForkId: baseSnapshot.forkID
                    }
                );
                return this.emptyPreparation(false);
            }
            const built =
                this.stateManager.agreementManager.getFinalProof(forkId);
            if (!built) return this.emptyPreparation(true);
            const latestSnapshot = built.finalizedSnapshot;
            // no newer finalized point than the base: nothing to post
            if (
                !(await this.stateManager.stateChannelManagerContract.isSnapshotNewer(
                    latestSnapshot.toStruct(),
                    baseSnapshot.toStruct()
                ))
            ) {
                return this.emptyPreparation(true);
            }

            // No inbound pre-check: the chain refuses a snapshot that has not
            // consumed its inbound head (RaceConditionPendingInboundNotConsumed),
            // and the post rejects with that error for the caller to read.
            const outboundMessageBlocks =
                this.stateManager.storage.outboundMessages.getMessageBlocksInRange(
                    {
                        lowerBlockHash:
                            baseSnapshot.snapshotData
                                .latestOutboundMessageBlockHash,
                        upperBlockHash:
                            latestSnapshot.snapshotData
                                .latestOutboundMessageBlockHash
                    }
                );
            const sameForkCalldata =
                this.stateManager.stateChannelManagerContract.interface.encodeFunctionData(
                    "updateStateSnapshotSameFork",
                    [
                        this.stateManager.channelId,
                        built.finalProof.stateProof.milestones,
                        built.finalProof.milestoneSnapshots,
                        outboundMessageBlocks
                    ]
                );

            return {
                canPost: true,
                callData: [sameForkCalldata],
                expectedSnapshot: latestSnapshot,
                outboundMessageBlocks
            };
        } catch (error) {
            this.logger.error(
                "Error preparing update snapshot for the same fork",
                {
                    error: errorMessage(error)
                }
            );
            throw error;
        }
    }

    /** A preparation with nothing to post. */
    private emptyPreparation(canPost: boolean): SnapshotUpdatePreparation {
        return { canPost, callData: [], outboundMessageBlocks: [] };
    }
}
