import type { LightClientService } from "./LightClientService";
import type {
    LocalCallOutcome,
    LocalEstimateOutcome,
    NodeId,
    ServingState
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import type {
    PushedReply,
    ReadReply,
    RemoteLocalCall,
    RemoteLocalEstimate
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import type {
    ContractAddress,
    SubscriptionKey
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import type { BlockHeader } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import { AInternalRpcMethods } from "@/rpc/internal/AInternalRpcMethods";

export class LightClientRpcMethods extends AInternalRpcMethods<LightClientService> {
    public call(
        request: RemoteLocalCall,
        blockNumber?: number
    ): Promise<ReadReply<LocalCallOutcome>> {
        return this.service.call(request, blockNumber);
    }
    public estimateGas(
        request: RemoteLocalEstimate,
        blockNumber?: number
    ): Promise<ReadReply<LocalEstimateOutcome>> {
        return this.service.estimateGas(request, blockNumber);
    }
    public getStorageAt(
        address: string,
        slot: string,
        blockNumber?: number
    ): Promise<ReadReply<string>> {
        return this.service.getStorageAt(address, slot, blockNumber);
    }
    public getBalance(
        address: string,
        blockNumber?: number
    ): Promise<ReadReply<string>> {
        return this.service.getBalance(address, blockNumber);
    }
    public getTransactionCount(
        address: string,
        blockNumber?: number
    ): Promise<ReadReply<string>> {
        return this.service.getTransactionCount(address, blockNumber);
    }
    public getCode(
        address: string,
        blockNumber?: number
    ): Promise<ReadReply<string>> {
        return this.service.getCode(address, blockNumber);
    }
    public getLatestHeader(): Promise<ReadReply<BlockHeader>> {
        return this.service.getLatestHeader();
    }
    public subscribed(
        key: SubscriptionKey,
        contract: ContractAddress,
        nodeId: NodeId
    ): void {
        this.service.subscribed(key, contract, nodeId);
    }
    public unsubscribed(key: SubscriptionKey): void {
        this.service.unsubscribed(key);
    }
    public pushed(
        key: SubscriptionKey,
        message: unknown,
        receivedAt: number
    ): PushedReply {
        return this.service.pushed(key, message, receivedAt);
    }
    public servingChanged(serving: ServingState): void {
        this.service.servingChanged(serving);
    }
}
