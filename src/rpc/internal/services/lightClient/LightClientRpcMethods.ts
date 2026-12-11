import type { LightClientService } from "./LightClientService";
import type {
    LocalCallOutcome,
    LocalEstimateOutcome,
    NodeId
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import type {
    PushedReply,
    ReadReply,
    EncodedLocalCall,
    EncodedQuantity
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import type {
    ContractAddress,
    SubscriptionKey
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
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
    /** Answers at once: the provider asks it of a root that is slow to answer, to tell a hung one. */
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
    public servingChanged(
        nodeId: NodeId | undefined,
        blockFloor: number | undefined
    ): void {
        this.service.servingChanged(nodeId, blockFloor);
    }
}
