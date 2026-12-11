import type { LightClientHostService } from "./LightClientHostService";
import { encodeQuantity } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import type { ProvenBlock } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import { AInternalRpcMethods } from "@/rpc/internal/AInternalRpcMethods";

export class LightClientHostRpcMethods extends AInternalRpcMethods<LightClientHostService> {
    public async requestNode(method: string, params: unknown[]) {
        return {
            result: await this.service.access.requestNode(method, params)
        };
    }
    public async watchKeys(keys: string[], block: ProvenBlock) {
        return { watched: await this.service.access.watchKeys(keys, block) };
    }
    public async repeatedKeys(keys: string[], block: ProvenBlock) {
        return { keys: await this.service.access.repeatedKeys(keys, block) };
    }
    public async chainId() {
        return {
            encodedChainId: encodeQuantity(await this.service.access.chainId())
        };
    }
}
