// @spec-test-coverage-ignore: test-only spectate controls exercised by mapped targeted-channel cases
import SpectateControlRpcMethods from "./SpectateControlRpcMethods";
import type { HarnessControlRpcShape } from "../../HarnessControlRpc";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import type SpectateService from "@/rpc/network/services/spectate/SpectateService";
import type { SpectateResponse } from "@/rpc/network/services/spectate/syncMessages";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { SyncPayload } from "@/types/spectate";
import { Codec, Type } from "@/utils";

/**
 * Spectator-flow operations for white-box tests, executed host-side. The live
 * `spectateService` and storage are behind the runtime port; this exposes the
 * pieces tests drive directly (generate/persist sync payload, just-persist a
 * block). Accessors/state live here, not on the routable RpcMethods class.
 *
 * Typing `p2pManager` as `P2PManager<HarnessControlRpcShape>` gives fully-typed
 * access to `localRpc` (the SDK's own services included) with no casts.
 */
export class SpectateControlService extends ANetworkRpcService<
    SpectateControlRpcMethods,
    P2PManager<HarnessControlRpcShape>
> {
    constructor(p2pManager: P2PManager<HarnessControlRpcShape>) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "HarnessSpectateService"
            })
        );
    }

    get sm() {
        return this.p2pManager.stateManager;
    }

    /** Decode an encoded sync payload host-side (for `execOnHost` bodies). */
    decodeSyncPayload(encoded: string): SyncPayload {
        return Codec.decode(encoded, Type.SyncPayload);
    }

    /** The SDK's live spectate service on this peer's local RPC. */
    get spectate() {
        return this.p2pManager.localRpc.spectateService;
    }

    /**
     * The live spectate service with one difference: every sync request it
     * sends is answered with `encodedSyncPayload`. A view over the live
     * service, so its other syncs keep asking their peers.
     */
    spectateAnsweredWith(encodedSyncPayload: string): SpectateService {
        const response: SpectateResponse = { encodedSyncPayload };
        return Object.create(this.spectate, {
            remoteRpc: {
                value: {
                    spectateService: {
                        onSpectateRequest: () => ({
                            request: async () => response
                        })
                    }
                }
            }
        }) as SpectateService;
    }

    /** The verifier's walk over a payload's dispute windows. */
    get windowLineage() {
        return this.spectate["verifier"]["windowLineage"];
    }

    public createRPCMethods(
        transport: NetworkTransport
    ): SpectateControlRpcMethods {
        return new SpectateControlRpcMethods(transport, this);
    }
}

export default SpectateControlService;
