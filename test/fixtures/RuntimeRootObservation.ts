// @spec-test-coverage-ignore: observations of real SDK roots for assertions after port cleanup
import HarnessControlRpc from "./customRpc/harnessControl/HarnessControlRpc";
import type { EventBus } from "@/events/EventBus";
import type { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";
import { P2pRuntimeClientRoot } from "@/rpc/internal/roots/P2pRuntimeClientRoot";
import { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import { RootCreationControl } from "@test/fixtures/runtimeRpc/RootCreationControl";

export function clientRootFor(instance: { events: EventBus }) {
    const root = [...RootCreationControl.roots].find(
        (root): root is P2pRuntimeClientRoot =>
            root instanceof P2pRuntimeClientRoot &&
            root.events === instance.events
    );
    if (!root) throw new Error("Expected the SDK client root");
    return root;
}

/** For an initialized SDK, removal from the live root set means cleanup finished. */
export function runtimeIsClosed(instance: { events: EventBus }): boolean {
    const root = [...RootCreationControl.roots].find(
        (root): root is P2pRuntimeClientRoot =>
            root instanceof P2pRuntimeClientRoot &&
            root.events === instance.events
    );
    return !root || root.p2pRuntimeHostRemoteRoot?.isClosed === true;
}

/** Keep a local endpoint observation for assertions after its port closes. */
export function inlineHostFor(instance: { events: EventBus }) {
    const client = clientRootFor(instance);
    const connection = [...client.connections.values()].find(
        (entry) => entry === client.p2pRuntimeHostRemoteRoot
    );
    const root = connection?.["localPeerRemoteRoot"]?.["owner"];
    if (!(root instanceof P2pRuntimeHostRoot))
        throw new Error("Expected the SDK-owned inline host root");
    return root;
}

/** Inspect the real local endpoint after abort has removed its RPC connection. */
export function runtimeEndpointFor(instance: { events: EventBus }) {
    const host = inlineHostFor(instance);
    const manager = host.hostRpc.requireManager();
    const rpc = manager.localRpc;
    if (!(rpc instanceof HarnessControlRpc))
        throw new Error("Expected the real harness RPC root");
    return {
        host,
        sm: manager.stateManager,
        stub: rpc.stub.createRPCMethods(manager.loopbackTransport),
        query: rpc.query.createRPCMethods(manager.loopbackTransport)
    };
}

/** Records the errors a root reports (instead of reporting them) and when; returns the restore. */
export function recordReportedErrors(root: AInternalRpcRoot) {
    const errors: unknown[] = [];
    const atMs: number[] = [];
    const reportError = root.reportError.bind(root);
    root.reportError = (error: unknown) => {
        errors.push(error);
        atMs.push(Date.now());
    };
    return {
        errors,
        atMs,
        restore: () => {
            root.reportError = reportError;
        }
    };
}

/** Records every error the client root of a runtime logs, until restored. */
export function recordClientErrorLogs(client: P2pRuntimeClientRoot) {
    const logger = client.logger.attachedLogger;
    const logged: unknown[] = [];
    const original = logger.error;
    logger.error = (message: unknown, ...meta: unknown[]) => {
        logged.push(message);
        original.call(logger, message, ...meta);
    };
    return {
        logged,
        restore: () => {
            logger.error = original;
        }
    };
}
