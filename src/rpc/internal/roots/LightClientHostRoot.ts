import { createRoot, type RootStartContext } from "../createRoot";
import { RootHungError, type RemoteRoot } from "../RemoteRoot";
import { LightClientRoot } from "./LightClientRoot";
import type { LightClientInitialization } from "../services/lightClient/LightClientService";
import { LightClientHostService } from "../services/lightClientHost/LightClientHostService";
import { endHungRoot } from "@/evm/p2pRuntime/rpcNodes/lightClient/endHungRoot";
import type { LightClientNodeAccess } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";
import workerUrl from "@platform/lightClientRootUrl";

/** What a provider hands its host root; it never leaves the provider's thread. */
export type LightClientHostLocal = {
    access: LightClientNodeAccess;
    /** The chain's block time, which bounds how long the light client root may take to answer its disposal. */
    blockTimeMs(): number;
    /** Called once with the light client root this host root created as its child. */
    lightClientStarted(lightClient: RemoteRoot<LightClientRoot>): void;
    /**
     * The light client root reported an error, with the root and the error.
     * Whether it can no longer serve (its worker died or its connection
     * closed) is the root's `isClosed`, not an argument.
     */
    lightClientFailed(
        lightClient: RemoteRoot<LightClientRoot>,
        error: Error
    ): void;
};

/**
 * What the provider tells its host root to start the light client root with.
 * It crosses by structured clone.
 */
export type LightClientHostArguments = {
    /** The thread the light client root runs in: this one, or a worker of its own. */
    placement: "inline" | "worker";
    /** How long the light client root may take to start before it is hung. */
    startMaxMs: number;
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
        const {
            placement,
            startMaxMs,
            lightClient: args
        } = this.initialization;
        const starting = createRoot(LightClientRoot, {
            workerUrl,
            parent: this,
            mode: placement,
            // a worker builds the logger of its own thread
            logger:
                placement === "worker"
                    ? undefined
                    : this.rootLogger.child({
                          component: LightClientRoot.name
                      }),
            args
        });
        const startBound = setTimeout(() => {
            this.rootLogger.error(
                "Light client root did not start in its bound; it was ended",
                { startMaxMs }
            );
            // the light client root is the only child, and its start rejects with this
            for (const child of this.children)
                child.fail(
                    new RootHungError(
                        "The light client root did not start in its bound"
                    )
                );
        }, startMaxMs);
        let lightClient: RemoteRoot<LightClientRoot>;
        try {
            lightClient = await starting;
        } finally {
            clearTimeout(startBound);
        }
        // a hung root cannot answer its disposal, which would wait for it without a bound
        lightClient.onDisposalRequested(
            (request) =>
                void endHungRoot(lightClient, request, {
                    blockTimeMs: () => this.provider.blockTimeMs(),
                    logger: this.rootLogger
                })
        );
        // an error of the root, a worker's death included, is the provider's to handle
        lightClient.onError((error) =>
            this.provider.lightClientFailed(lightClient, error)
        );
        this.provider.lightClientStarted(lightClient);
    }
}
