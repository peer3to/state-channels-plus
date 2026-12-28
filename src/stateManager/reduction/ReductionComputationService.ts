import type StateManager from "../StateManager";
import type { ReduceData } from "@/types";
import type { Bytes, ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import type {
    MessageBlockStruct,
    SnapshotDataStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ethers } from "ethers";

export type ReductionComputation = {
    reduceData: ReduceData;
    reducedSnapshotData: SnapshotDataStruct;
    reducedEncodedStateMachineState: Bytes;
    reducedOutboundMessageBlock?: MessageBlockStruct;
    reducedForkId: ForkId;
};

export default class ReductionComputationService {
    constructor(private readonly stateManager: StateManager) {}

    public async compute(
        forkId: ForkId,
        disputes: DisputeStruct[]
    ): Promise<ReductionComputation | undefined> {
        const reducedOutput =
            await this.stateManager.stateChannelManagerContract.reduce.staticCall(
                disputes
            );
        // a dispute this node did not audit, as a final one, can be the head
        const { agreementManager, stateProof, disputeValidationService } =
            this.stateManager;
        const latestSnapshotHash = reducedOutput.latestBlock
            .stateSnapshotHash as Hash;
        const head = disputes.find(
            ({ input }) =>
                agreementManager.getLatestBlockFromStateProof(input.stateProof)
                    ?.stateSnapshotHash === latestSnapshotHash
        );
        if (head && !stateProof.getReductionState(forkId, latestSnapshotHash))
            await disputeValidationService.replayMissingLatestState(head);
        return this.computeFromOutput(forkId, reducedOutput);
    }

    public buildReduceAndFinalizeCalldata(
        disputes: DisputeStruct[],
        latestStateSnapshot: ReduceData["latestStateSnapshot"],
        encodedStateMachineState: ReduceData["encodedStateMachineState"],
        inboundMessageBlocks: ReduceData["inboundMessageBlocks"],
        reducedForkId: ForkId
    ): string {
        return this.stateManager.stateChannelManagerContract.interface.encodeFunctionData(
            "reduceAndFinalize",
            [
                disputes,
                latestStateSnapshot,
                encodedStateMachineState,
                inboundMessageBlocks,
                reducedForkId
            ]
        );
    }

    private async computeFromOutput(
        forkId: ForkId,
        reducedOutput: ReduceData["reducedOutput"]
    ): Promise<ReductionComputation | undefined> {
        const reduceData =
            await this.stateManager.agreementManager.getReduceData(
                forkId,
                reducedOutput
            );
        // this node cannot back the chain's reduced head: its state or inbound run is not held
        if (!reduceData) return undefined;
        const [
            reducedSnapshotData,
            reducedEncodedStateMachineState,
            reducedOutboundMessageBlock
        ] =
            await this.stateManager.diamondStateMachine.localDisputeExecutor.reduceOutputToSnapshotData.staticCall(
                forkId,
                reducedOutput,
                reduceData.latestStateSnapshot,
                reduceData.encodedStateMachineState,
                reduceData.inboundMessageBlocks
            );
        const reducedForkId = ethers.keccak256(
            Codec.encode(reducedSnapshotData, Type.SnapshotData)
        );

        return {
            reduceData,
            reducedSnapshotData,
            reducedEncodedStateMachineState,
            reducedOutboundMessageBlock:
                reducedOutboundMessageBlock || undefined,
            reducedForkId
        };
    }
}
