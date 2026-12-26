import AContractExecutor, {
    type ContractExecutionResult
} from "./AContractExecutor";
import Clock from "@/Clock";
import type { RemoteRoot } from "@/rpc/internal/RemoteRoot";
import type { ContractExecutorRoot } from "@/rpc/internal/roots/ContractExecutorRoot";
import type { Address, Bytes } from "@/types/types";
import { ethers } from "ethers";
export default class RpcContractExecutor extends AContractExecutor {
    constructor(
        private readonly contractExecutorRemoteRoot: RemoteRoot<ContractExecutorRoot>
    ) {
        super();
    }
    async deploy(data: Bytes): Promise<ContractExecutionResult> {
        return this.contractExecutorRemoteRoot.rpc.executor
            .deploy(ethers.hexlify(data))
            .request({ timeoutMs: null });
    }

    async executeCall(
        data: Bytes,
        contractAddress: Address
    ): Promise<ContractExecutionResult> {
        return this.contractExecutorRemoteRoot.rpc.executor
            .executeCall(ethers.hexlify(data), contractAddress.toString())
            .request({ timeoutMs: null });
    }

    async simulateCall(
        data: Bytes,
        contractAddress: Address
    ): Promise<ContractExecutionResult> {
        return this.contractExecutorRemoteRoot.rpc.executor
            .simulateCall(ethers.hexlify(data), contractAddress.toString())
            .request({ timeoutMs: null });
    }

    /**
     * Sends the host Clock's adjustment to the executor now and each time it
     * changes, for an executor with no Clock of its own, until it closes.
     */
    followClock(): void {
        const root = this.contractExecutorRemoteRoot;
        const stopFollowing = Clock.followAdjustment((adjustmentSeconds) =>
            root.rpc.executor.setClockAdjustment(adjustmentSeconds).send()
        );
        root.onClosed(stopFollowing);
    }

    // Overrides AContractExecutor.dispose to await the owned remote root.
    override dispose(): Promise<void> {
        return this.contractExecutorRemoteRoot.dispose();
    }
}
