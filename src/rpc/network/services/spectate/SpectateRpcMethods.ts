import type SpectateService from "./SpectateService";
import {
    isResponderSyncingResponse,
    RESPONDER_SYNCING,
    type SpectateResponse,
    type SyncRequest
} from "./syncMessages";
import { DisconnectPolicy } from "@/DisconnectPolicy";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import { NetworkTransport } from "@/transport";
import { Status } from "@/types";
import { Codec, Type } from "@/utils";

class SpectateServiceRpcMethods extends ANetworkRpcMethods<SpectateService> {
    constructor(transport: NetworkTransport, service: SpectateService) {
        super(transport, service);
    }

    /**
     * Request/response: prove the latest possible snapshot for the requested
     * channel and return it encoded to the spectator's `.request(...)`. p2p sync
     * is mutual-cooperation: a request must be answerable with a valid proof. A
     * missing peer address, or a target we can't prove (a bad or above-latest
     * height), disconnects and blacklists the requester and throws, so its
     * `.request(...)` rejects and it takes a counted close of us. A responder
     * whose own initial sync has not finished (OPENED) answers
     * `isResponderSyncing` at once: it has no state to prove yet, and the
     * requester syncs from another peer. So does a responder whose held
     * signatures do not prove its proof. A target our own lagging state can't
     * prove yet fails the request with no verdict on the requester. A request
     * pinned to a fork other than the derived latest one is answered with the
     * latest view: the requester judges the fork mismatch.
     */
    public async onSpectateRequest(
        syncRequest: SyncRequest
    ): Promise<SpectateResponse> {
        const senderTransport = this.senderTransport;
        const peerAddress = senderTransport.peerAddress;
        if (!peerAddress) {
            // HandshakeCompletedGuard should guarantee peerAddress is present.
            // If it's not, treat as malicious/broken peer.
            this.service.p2pManager.disconnectConnection(
                senderTransport,
                DisconnectPolicy.BLACKLIST,
                "spectate request without peer address"
            );
            throw new Error("onSpectateRequest - missing peer address");
        }
        if (this.service.p2pManager.stateManager.status === Status.OPENED) {
            this.service.logger.debug(
                "onSpectateRequest - own initial sync not finished"
            );
            return RESPONDER_SYNCING;
        }
        // Generate payload to prove the latest possible snapshot
        // (but don't send it on-chain - send it to the spectator)
        const syncPayload = await this.service.generateSyncPayload(syncRequest);
        if (isResponderSyncingResponse(syncPayload)) return syncPayload;

        if (!syncPayload) {
            // Couldn't prove the requested target: the requester failed to
            // cooperate (spammed an invalid/unprovable request) - cut it.
            this.service.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
                peerAddress
            );
            throw new Error("onSpectateRequest - no sync payload to prove");
        }

        this.service.logger.debug(`onSpectateRequest - done`);
        return {
            encodedSyncPayload: Codec.encode(syncPayload, Type.SyncPayload)
        };
    }
}

export default SpectateServiceRpcMethods;
