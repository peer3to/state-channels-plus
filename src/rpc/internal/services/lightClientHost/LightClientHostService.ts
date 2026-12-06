import { LightClientHostRpcMethods } from "./LightClientHostRpcMethods";
import type { LightClientNodeAccess } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { AInternalRpcService } from "@/rpc/internal/AInternalRpcService";
import type { InternalRpcRouter } from "@/rpc/router/InternalRpcRouter";
import type InternalTransport from "@/transport/InternalTransport";

/**
 * What the light client root asks of the provider's nodes. It runs in the
 * provider's thread and reaches the provider through `access`.
 */
export class LightClientHostService extends AInternalRpcService<LightClientHostRpcMethods> {
    constructor(
        router: InternalRpcRouter,
        public readonly access: LightClientNodeAccess
    ) {
        super(router);
    }

    public createRPCMethods(sender: InternalTransport) {
        return new LightClientHostRpcMethods(this, sender);
    }
}
