import { createRoot, type RootStartContext } from "../createRoot";
import type { RemoteRoot } from "../RemoteRoot";
import { LightClientRoot } from "./LightClientRoot";
import type { LightClientInitialization } from "../services/lightClient/LightClientService";
import { LightClientHostService } from "../services/lightClientHost/LightClientHostService";
import type { LightClientNodeAccess } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";

/** What a provider hands its host root; it never leaves the provider's thread. */
export type LightClientHostLocal = {
    access: LightClientNodeAccess;
    /** Called once with the light client root this host root created as its child. */
    lightClientStarted(lightClient: RemoteRoot<LightClientRoot>): void;
};

/**
 * What the provider tells its host root to start the light client root with.
 * It crosses by structured clone.
 */
export type LightClientHostArguments = {
    lightClient: LightClientInitialization;
};

/**
 * The parent of one provider's {@link LightClientRoot}, in the provider's own
 * thread. A root can call only its parent's services, so what the light client
 * asks of the provider's nodes is answered here.
 */
export class LightClientHostRoot extends AInternalRpcRoot {
    public readonly host: LightClientHostService;
    private readonly provider: LightClientHostLocal;

    constructor(
        private readonly initialization: LightClientHostArguments,
        local: LightClientHostLocal | undefined,
        context: RootStartContext
    ) {
        if (!local)
            throw new Error(
                "Light client host root requires its provider's node access"
            );
        super(
            (error) => {
                throw error;
            },
            // A request waits as long as the nodes take to answer.
            null,
            context
        );
        this.provider = local;
        this.host = new LightClientHostService(this.router, local.access);
    }

    // Implements root cleanup through the shared recursive disposal contract.
    public override dispose(): Promise<void> {
        return this.disposeRoot(() => undefined);
    }

    /** Create the light client root as this root's child, and hand it to the provider. */
    public async start(): Promise<void> {
        const lightClient = await createRoot(LightClientRoot, {
            parent: this,
            mode: "inline",
            logger: this.rootLogger.child({ component: LightClientRoot.name }),
            args: this.initialization.lightClient
        });
        this.provider.lightClientStarted(lightClient);
    }
}
