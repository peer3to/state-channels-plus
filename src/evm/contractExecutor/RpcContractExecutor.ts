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
     * Sends the host Clock's adjustment and held time to the executor now and
     * each time the adjustment changes, for an executor with no Clock of its
     * own, until the executor closes.
     */
    followClock(): void {
        const root = this.contractExecutorRemoteRoot;
        root.onClosed(
            Clock.followAdjustment((...clock) =>
                root.rpc.executor.setClockAdjustment(...clock).send()
            )
        );
    }

    // Overrides AContractExecutor.dispose to await the owned remote root.
    override dispose(): Promise<void> {
        return this.contractExecutorRemoteRoot.dispose();
    }
}
