import type { LightClientService } from "./LightClientService";
import type {
    LocalCallOutcome,
    LocalEstimateOutcome,
    NodeId,
    PushedResult,
    ServingState
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import type {
    ReadReply,
    EncodedLocalCall,
    EncodedQuantity
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import type { SubscriptionKey } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import type { BlockHeader } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import { AInternalRpcMethods } from "@/rpc/internal/AInternalRpcMethods";

export class LightClientRpcMethods extends AInternalRpcMethods<LightClientService> {
    public call(
        encodedRequest: EncodedLocalCall,
        blockNumber?: number
    ): Promise<ReadReply<LocalCallOutcome>> {
        return this.service.call(encodedRequest, blockNumber);
    }
    public estimateGas(
        encodedRequest: EncodedLocalCall,
        blockNumber?: number
    ): Promise<ReadReply<LocalEstimateOutcome>> {
        return this.service.estimateGas(encodedRequest, blockNumber);
    }
    /** Answers at once: the host root asks it over and over, to tell a hung root. */
    public ping(): true {
        return true;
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
    ): Promise<ReadReply<{ encodedBalance: EncodedQuantity }>> {
        return this.service.getBalance(address, blockNumber);
    }
    public getTransactionCount(
        address: string,
        blockNumber?: number
    ): Promise<ReadReply<{ encodedNonce: EncodedQuantity }>> {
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
    public subscribed(key: SubscriptionKey, nodeId: NodeId): void {
        this.service.subscribed(key, nodeId);
    }
    public unsubscribed(key: SubscriptionKey): void {
        this.service.unsubscribed(key);
    }
    public pushed(
        key: SubscriptionKey,
        message: unknown,
        receivedAt: number
    ): PushedResult {
        return this.service.pushed(key, message, receivedAt);
    }
    public servingChanged(serving: ServingState): void {
        this.service.servingChanged(serving);
    }
}
