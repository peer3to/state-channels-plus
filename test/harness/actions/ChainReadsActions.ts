// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import type {
    HarnessControlRpc,
    HarnessControlRpcShape
} from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import type {
    ChainReadsEvent,
    ObservableRead,
    ChainReadFault,
    ChainReadObservation
} from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import type { PeerTestHarness } from "@test/fixtures/PeerTestHarness";

/**
 * Observation and faults of the chain reads the validators make (see
 * `ChainReadsService`). Observation is record-only; every read still reaches the
 * real contract.
 */
export class ChainReadsActions<
    THost extends
        P2pRuntimeHostRoot<HarnessControlRpcShape> = P2pRuntimeHostRoot<HarnessControlRpc>
> {
    constructor(private harness: PeerTestHarness<THost>) {}

    private chainReads(peerIndex: number) {
        return this.harness.control(this.harness.getPeer(peerIndex)).chainReads;
    }

    /** Count and record the peer's local and chain `read` calls. */
    async observe(
        peerIndex: number,
        read: ObservableRead
    ): Promise<{
        observation: () => Promise<ChainReadObservation>;
        restore: () => Promise<void>;
    }> {
        const chainReads = () => this.chainReads(peerIndex);
        await chainReads().observeRead(read).request();
        return {
            observation: async () =>
                await chainReads().getReadObservation(read).request(),
            restore: async () => {
                await chainReads().restoreRead(read).request();
            }
        };
    }

    /**
     * The next chain `read` fails (observed reads only); `skipReads` chain
     * reads pass first.
     */
    async failNextChainRead(
        peerIndex: number,
        read: ObservableRead,
        fault: ChainReadFault,
        skipReads = 0
    ): Promise<void> {
        await this.chainReads(peerIndex)
            .failNextChainRead(read, fault, skipReads)
            .request();
    }

    /** The peer's next head request fails once (the pushed head is hidden meanwhile). */
    async failNextHeadRead(peerIndex: number): Promise<void> {
        await this.chainReads(peerIndex).failNextHeadRead().request();
    }

    /** Whether the peer's head read failure from `failNextHeadRead` is still to fail a read. */
    async isHeadReadFailurePending(peerIndex: number): Promise<boolean> {
        return await this.chainReads(peerIndex)
            .isHeadReadFailurePending()
            .request();
    }

    /**
     * Serve the peer's chain `read` calls from the chain state one block
     * before the channel's latest `event` log. Returns that block.
     */
    async serveChainReadsBefore(
        peerIndex: number,
        read: ObservableRead,
        event: ChainReadsEvent
    ): Promise<number> {
        return await this.chainReads(peerIndex)
            .serveChainReadsBefore(read, event)
            .request();
    }
}
