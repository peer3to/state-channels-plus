// @spec-test-coverage-ignore: transition fixture support exercised by owning mapped tests
import type { TransitionService } from "./TransitionService";
import { StateSnapshot } from "@/models";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import type { IngestBlockConfirmationOptions } from "@/stateManager/ingest/BlockQueueManager";
import SnapshotUpdateService from "@/stateManager/snapshotUpdate/SnapshotUpdateService";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { Status } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, convertEthersValue, Type } from "@/utils";
import { tryDecodeCustomError } from "@/utils/evmErrorHandler";
import { HARNESS_POST_SUPPRESSED } from "@test/fixtures/customRpc/harnessControl/services/stub/StubRpcMethods";
import type { StateSnapshotStruct } from "@typechain-types/contracts/V1/types/DataTypes";

/**
 * Serializable projection of `prepareUpdateSnapshotSameFork`. Snapshots carry
 * bigints, so they cross the port `Codec.encode`d as `Type.StateSnapshot`.
 */
export interface SameForkSnapshotUpdate {
    canPost: boolean;
    callData: string[];
    encodedExpectedSnapshot?: string;
    encodedMilestoneSnapshots: string[];
}

/**
 * State-transition operations executed host-side. Only public endpoints live
 * here; accessors are on {@link TransitionService}. Snapshot structs carry
 * bigints, so they cross the port as `Codec.encode(_, Type.StateSnapshot)`.
 */
export class TransitionRpcMethods extends ANetworkRpcMethods<TransitionService> {
    constructor(transport: NetworkTransport, service: TransitionService) {
        super(transport, service);
    }

    /**
     * Post a fresh state snapshot for `forkId` and wait until it is mined;
     * returns the encoded snapshot, or null when nothing was posted. A post
     * another peer's post beat to the same point returns the chain's
     * snapshot; a post the chain refuses for unconsumed inbound messages
     * posts nothing. Any other revert rejects.
     */
    public async postStateSnapshot(
        forkId: ForkId
    ): Promise<{ encodedSnapshot: string } | null> {
        const sm = this.service.sm;
        const service = sm.snapshotUpdateService;
        if (Reflect.get(service, HARNESS_POST_SUPPRESSED)) return null;
        let snapshot: StateSnapshot | undefined;
        try {
            // the class method: a stub of the runtime's posts
            // (failStateSnapshotPost) does not catch the harness's own post
            snapshot =
                await SnapshotUpdateService.prototype.postStateSnapshotWait.call(
                    service,
                    forkId
                );
        } catch (error) {
            const name = tryDecodeCustomError(error)?.name;
            if (name === "RaceConditionPendingInboundNotConsumed") return null;
            if (name !== "RaceConditionBlockHeightTooOld") throw error;
            snapshot = StateSnapshot.from(
                await sm.stateChannelManagerContract.getStateSnapshot(
                    sm.channelId
                )
            );
        }
        return snapshot
            ? {
                  encodedSnapshot: Codec.encode(
                      snapshot.toStruct(),
                      Type.StateSnapshot
                  ) as string
              }
            : null;
    }

    /** Same-fork snapshot-update data (calldata + encoded snapshots). */
    public async prepareUpdateSnapshotSameFork(
        forkId: ForkId
    ): Promise<SameForkSnapshotUpdate> {
        const sm = this.service.sm;
        const data = await sm.snapshotUpdateService[
            "prepareUpdateSnapshotSameFork"
        ](forkId, await sm.agreementManager.readChainSnapshot());
        // the calldata posts exactly these milestone snapshots
        const milestoneSnapshots = data.callData.flatMap<StateSnapshotStruct>(
            (callData) =>
                convertEthersValue(
                    sm.stateChannelManagerContract.interface.decodeFunctionData(
                        "updateStateSnapshotSameFork",
                        callData
                    )[2]
                )
        );
        return {
            canPost: data.canPost,
            callData: data.callData,
            encodedExpectedSnapshot: data.expectedSnapshot
                ? (Codec.encode(
                      data.expectedSnapshot.toStruct(),
                      Type.StateSnapshot
                  ) as string)
                : undefined,
            encodedMilestoneSnapshots: milestoneSnapshots.map(
                (snapshot) =>
                    Codec.encode(snapshot, Type.StateSnapshot) as string
            )
        };
    }

    public async ingestBlockConfirmation(
        encodedBlockConfirmation: string,
        options: IngestBlockConfirmationOptions
    ): Promise<boolean> {
        const queue = this.service.sm.blockQueueManager;
        return await this.service.stub.controlIngestContext.run(true, () =>
            queue.ingestBlockConfirmation(
                Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation),
                options
            )
        );
    }

    /**
     * Run `StateApplicationService.installLatestState` on this peer's
     * latest final point of `forkId` and its state, optionally shifting the
     * snapshot timestamp, and return the recomputed status. Only the fork
     * genesis takes a shifted timestamp: a shifted later point matches no
     * block.
     */
    public async applyFinalPointAgain(
        forkId: ForkId,
        options: { timestampOverride?: number; timestampOffsetSeconds?: number }
    ): Promise<Status> {
        const sm = this.service.sm;
        await sm.withMutex(
            async () => {
                const final = sm.stateProof.getFinalPoint(forkId);
                if (!final)
                    throw new Error(
                        `applyFinalPointAgain: fork ${forkId} is not held`
                    );
                const timestamp =
                    options.timestampOverride ??
                    Number(final.snapshot.timestamp) +
                        (options.timestampOffsetSeconds ?? 0);
                const point = StateSnapshot.from({
                    ...final.snapshot.toStruct(),
                    timestamp
                });
                if (
                    !final.snapshot.isGenesis &&
                    point.hash !== final.snapshot.hash
                )
                    throw new Error(
                        "applyFinalPointAgain: a shifted timestamp is applied only at the fork genesis"
                    );
                const isInstalled =
                    await sm.stateApplicationService.installLatestState(
                        final.snapshot.isGenesis
                            ? { genesis: point, finalState: final.state }
                            : {
                                  genesis: sm.stateProof.getGenesis(forkId)!,
                                  finalState: final.state,
                                  synced: { point, block: final.block }
                              }
                    );
                if (!isInstalled)
                    throw new Error(
                        `applyFinalPointAgain: the final point of fork ${forkId} is not installable`
                    );
            },
            { taskName: "applyFinalPointAgain" }
        );
        return sm.status;
    }
}

export default TransitionRpcMethods;
