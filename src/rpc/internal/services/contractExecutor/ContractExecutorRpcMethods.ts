import type {
    ContractExecutorConfiguration,
    ContractExecutorService
} from "./ContractExecutorService";
import { AInternalRpcMethods } from "@/rpc/internal/AInternalRpcMethods";

export class ContractExecutorRpcMethods extends AInternalRpcMethods<ContractExecutorService> {
    public configure(configuration: ContractExecutorConfiguration) {
        this.service.configure(configuration);
    }
    public setClockAdjustment(
        adjustmentSeconds: number,
        heldTimeInSeconds: number,
        startsSequence: boolean
    ) {
        this.service.setClockAdjustment(
            adjustmentSeconds,
            heldTimeInSeconds,
            startsSequence
        );
    }
    public deploy(encodedData: string) {
        return this.service.admit((executor) => executor.deploy(encodedData));
    }
    public executeCall(encodedData: string, contractAddress: string) {
        return this.service.admit((executor) =>
            executor.executeCall(encodedData, contractAddress)
        );
    }
    public simulateCall(encodedData: string, contractAddress: string) {
        return this.service.admit((executor) =>
            executor.simulateCall(encodedData, contractAddress)
        );
    }
}
