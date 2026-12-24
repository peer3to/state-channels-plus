// @spec-test-coverage-ignore: test-only spectate controls exercised by mapped targeted-channel cases
import type { SpectateControlService } from "./SpectateControlService";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import { isResponderSyncingResponse } from "@/rpc/network/services/spectate/syncMessages";
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { Address, ChannelId, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { ZeroHash } from "ethers";

/**
 * Spectator-flow endpoints, executed host-side. `SyncPayload` carries model
 * instances, so it crosses the port encoded (`Type.SyncPayload`) — the harness
 * decodes/inspects it on the main thread. Helpers/accessors are on
 * {@link SpectateControlService}.
 */
export class SpectateControlRpcMethods extends ANetworkRpcMethods<SpectateControlService> {
    constructor(transport: NetworkTransport, service: SpectateControlService) {
        super(transport, service);
    }

    /** True when the spectate sync succeeded. */
    public async sync(
        peerAddress: Address,
        forkId: ForkId,
        blockHeight: number
    ): Promise<boolean> {
        const { verdict } = await this.service.spectate.requestSync(
            peerAddress,
            this.service.sm.channelId,
            forkId,
            blockHeight
        );
        return verdict === SyncVerdict.Verified;
    }

    /** Generate a sync payload, returned encoded (null if not provable, or while this responder is still syncing). */
    public async generateSyncPayload(
        channelId: ChannelId,
        forkId: ForkId,
        blockHeight: number
    ): Promise<{ encodedSyncPayload: string } | null> {
        const payload = await this.service.spectate.generateSyncPayload({
            channelId,
            forkId,
            blockHeight
        });
        // `Codec.encode` returns an ABI hex string (serializable across the port).
        return payload && !isResponderSyncingResponse(payload)
            ? {
                  encodedSyncPayload: Codec.encode(
                      payload,
                      Type.SyncPayload
                  ) as string
              }
            : null;
    }

    /**
     * Start a real local spectate sync toward `peerAddress`, targeting the
     * host peer's own channel. Fire-and-forget: returns once the request is launched — tests wait on observable
     * convergence / blacklist state, not this return.
     */
    public startSync(
        peerAddress: Address,
        forkId?: ForkId,
        blockHeight?: number,
        timeoutMs?: number
    ): boolean {
        const channelId = this.service.sm.channelId;
        if (channelId === ZeroHash) {
            throw new Error(
                "startSync - host peer has no channel; cannot start sync"
            );
        }
        // Omitted optionals cross the port as null; the service treats only
        // undefined as "not requested".
        void this.service.spectate.requestSync(
            peerAddress,
            channelId,
            forkId ?? undefined,
            blockHeight ?? undefined,
            timeoutMs ?? undefined
        );
        return true;
    }

    /**
     * Run a real sync of this peer's own channel that `responderAddress`
     * answers with `encodedSyncPayload`. True when the proof was verified and
     * applied.
     */
    public async applySyncResponse(
        responderAddress: Address,
        forkId: ForkId,
        blockHeight: number,
        encodedSyncPayload: string
    ): Promise<boolean> {
        const { verdict } = await this.service
            .spectateAnsweredWith(encodedSyncPayload)
            .requestSync(
                responderAddress,
                this.service.sm.channelId,
                forkId,
                blockHeight
            );
        return verdict === SyncVerdict.Verified;
    }

    /**
     * Run the real `simulateReduceAndFinalize` on the reduce input of one
     * window of an encoded sync payload, expecting its `reducedForkId`: its
     * result (true when the call commits the window's reduction), the
     * chain's revert otherwise (rethrown).
     */
    public async simulateSyncWindowReduction(
        encodedSyncPayload: string,
        windowIndex: number
    ): Promise<boolean> {
        const window = Codec.decode(encodedSyncPayload, Type.SyncPayload)
            .disputeWindows[windowIndex];
        if (!window) throw new Error("No dispute window at this index");
        const [reduction] = window.reduction;
        if (!reduction)
            throw new Error("The window carries no reduce input: it is final");
        const simulation = await this.service.windowLineage[
            "simulateReduceAndFinalize"
        ](
            reduction.disputeConfirmations.map((disputeConfirmation) =>
                Codec.decode(
                    disputeConfirmation.signedDispute.encodedDispute,
                    Type.Dispute
                )
            ),
            window.reducedForkId as ForkId,
            reduction
        );
        return String(simulation) === "committed";
    }
}

export default SpectateControlRpcMethods;
