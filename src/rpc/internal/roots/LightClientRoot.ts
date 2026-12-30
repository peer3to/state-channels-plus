import { type RootStartContext } from "../createRoot";
import type { LightClientHostRoot } from "./LightClientHostRoot";
import {
    LightClientService,
    type LightClientInitialization
} from "../services/lightClient/LightClientService";
import { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";

/**
 * The light client of one provider: the proof checks of pushed blocks and of
 * read proofs, the proven state, and the EVM. The node sockets stay with the
 * provider, which this root reaches through its parent, a
 * {@link LightClientHostRoot}.
 */
export class LightClientRoot extends AInternalRpcRoot<LightClientHostRoot> {
    public readonly lightClient: LightClientService;

    constructor(
        private readonly initialization: LightClientInitialization,
        _local: undefined,
        context: RootStartContext
    ) {
        // Build this thread's logger, then monitor it with the same fatal delay
        // threshold as every service loop.
        super(
            (error) => {
                throw error;
            },
            // A read waits as long as the nodes take to prove it.
            null,
            context
        );
        this.lightClient = new LightClientService(
            this.router,
            this.rootLogger,
            () => {
                if (!this.parent)
                    throw new Error("Light client root has no host root");
                return this.parent;
            }
        );
    }

    // Implements root cleanup through the shared recursive disposal contract.
    public override dispose(): Promise<void> {
        return this.disposeRoot(
            () => undefined,
            // Admitted reads are abandoned before children are disposed.
            () => this.lightClient.closeAdmission()
        );
    }

    /**
     * Overrides AInternalRpcRoot.reportError to record an error caught outside any request (the platform funnel's
     * uncaught exception, unhandled rejection, or the watchdog's throw). The
     * provider ends the runtime with it.
     */
    public override reportError(error: unknown): void {
        this.lightClient.recordDetachedError(error);
        super.reportError(error);
    }

    /** Load the light client after common startup has installed its parent connection. */
    public async start(): Promise<void> {
        await this.lightClient.init(this.initialization);
    }
}
