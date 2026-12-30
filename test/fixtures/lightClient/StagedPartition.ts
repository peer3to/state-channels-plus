// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type {
    BlockEnvironment,
    ProvenBlock
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import APushedPartition, {
    type AcceptedBlock,
    type PartitionView
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/APushedPartition";

/** A message that pushes a block the test makes up, with no key of its state. */
export class StagedBlock {
    constructor(
        readonly block: ProvenBlock,
        readonly environment: BlockEnvironment
    ) {}
}

/**
 * A partition that takes the blocks a test stages, whose proofs it takes for
 * verified and which hold no key: the reader proves everything read there.
 * Every other message goes to `recorded`, the chain's own partition.
 */
export class StagedPartition extends APushedPartition {
    private staged?: StagedBlock;
    private stagedView?: PartitionView;

    constructor(private readonly recorded: APushedPartition) {
        super();
    }

    get block(): ProvenBlock | undefined {
        return this.staged?.block ?? this.recorded.block;
    }

    get view(): PartitionView | undefined {
        return this.stagedView ?? this.recorded.view;
    }

    get environment(): BlockEnvironment | undefined {
        return this.staged?.environment ?? this.recorded.environment;
    }

    accept(message: unknown): AcceptedBlock | undefined {
        if (!(message instanceof StagedBlock))
            return this.recorded.accept(message);
        const { block } = message;
        this.staged = message;
        this.stagedView = {
            block,
            decide: (reads) => ({ decided: [], undecided: reads })
        };
        return {
            block,
            sync: true,
            values: 0,
            newNodes: 0,
            heldNodes: 0,
            stages: { executedAt: null, builtAt: 0, sentAt: 0 }
        };
    }
}
