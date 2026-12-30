import { createRoot, type RootStartContext } from "../createRoot";
import { RootHungError, type RemoteRoot } from "../RemoteRoot";
import { LightClientRoot } from "./LightClientRoot";
import type { LightClientInitialization } from "../services/lightClient/LightClientService";
import { LightClientHostService } from "../services/lightClientHost/LightClientHostService";
import Clock from "@/Clock";
import type { LightClientNodeAccess } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";
import { settleBy } from "@/utils/settleBy";
import workerUrl from "@platform/lightClientRootUrl";

/** What a provider hands its host root; it never leaves the provider's thread. */
export type LightClientHostLocal = {
    access: LightClientNodeAccess;
    /** How long, in ms, the light client root may take to answer a ping now before it is hung. */
    answerMaxMs(): number;
    /** Called once with the light client root this host root created as its child. */
    lightClientStarted(lightClient: RemoteRoot<LightClientRoot>): void;
    /**
     * The light client root reported an error: its worker died or hung, its
     * connection closed, or an error in it that nothing handled.
     */
    lightClientFailed(error: Error): void;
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
        // an error of the root, a worker's death included, is the provider's to handle
        lightClient.onError((error) => this.provider.lightClientFailed(error));
        this.provider.lightClientStarted(lightClient);
        // a root in this thread cannot hang alone
        if (placement === "worker") void this.pingUntilClosed(lightClient);
    }

    /**
     * Pings `lightClient` once a block time until it closes, its disposal
     * included, whatever it works on. One that does not answer a ping in its
     * bound is hung, and is failed with a `RootHungError`.
     */
    private async pingUntilClosed(
        lightClient: RemoteRoot<LightClientRoot>
    ): Promise<void> {
        const closed = new Promise<void>(
            (resolve) => void lightClient.onClosed(resolve)
        );
        while (!lightClient.isClosed) {
            const answerMaxMs = this.provider.answerMaxMs();
            // a closed root rejects the ping
            const answer = lightClient.rpc.lightClient
                .ping()
                .request()
                .catch(() => undefined);
            const isAnswered =
                (await settleBy(answer, Date.now() + answerMaxMs)) ||
                // this thread may have stalled: an answer that waits is read before the next timer runs
                (await settleBy(answer, Date.now()));
            if (!isAnswered) {
                this.rootLogger.error(
                    "Light client root did not answer a ping",
                    { answerMaxMs }
                );
                lightClient.fail(
                    new RootHungError(
                        "The light client root did not answer a ping"
                    )
                );
                // closed, it is no child any more: its worker is let go of here
                await lightClient.dispose();
                return;
            }
            await settleBy(closed, Date.now() + Clock.getBlockSpanMs(1));
        }
    }
}
