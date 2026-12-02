import type { LightClientService } from "./LightClientService";
import type { LocalCallOutcome } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import type {
    PushedReply,
    ReadReply,
    RemoteLocalCall
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { AInternalRpcMethods } from "@/rpc/internal/AInternalRpcMethods";

export class LightClientRpcMethods extends AInternalRpcMethods<LightClientService> {
    public call(
        request: RemoteLocalCall,
        blockNumber?: number
    ): Promise<ReadReply<LocalCallOutcome>> {
        return this.service.call(request, blockNumber);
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
    public subscribed(key: string, contract: string, nodeId: string): void {
        this.service.subscribed(key, contract, nodeId);
    }
    public unsubscribed(key: string): void {
        this.service.unsubscribed(key);
    }
    public pushed(
        key: string,
        message: unknown,
        receivedAt: number
    ): PushedReply {
        return this.service.pushed(key, message, receivedAt);
    }
    public servingChanged(
        nodeId: string | undefined,
        blockFloor: number | undefined
    ): void {
        this.service.servingChanged(nodeId, blockFloor);
    }
}
