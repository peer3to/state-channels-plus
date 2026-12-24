// @spec-test-coverage-ignore: real pre-deployment runtime fixture
import {
    prepareRuntimeSetup,
    startRuntimeTransportModesFixture,
    stopRuntimeTransportModesFixture
} from "./RuntimeTransportModesFixture";

import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import type { RuntimeConnection } from "@/rpc/internal/AInternalRpcRoot";
import { P2pRuntimeClientRoot } from "@/rpc/internal/roots/P2pRuntimeClientRoot";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import type { HostRootManifest } from "@/rpc/internal/roots/resolveHostRootManifest";
import { sleep } from "@/utils";
import { setupObservedP2pRuntime as setupP2pRuntime } from "@test/fixtures/node/ObservedP2pSetup";
import { RpcNodeProxy } from "@test/fixtures/node/RpcNodeProxy";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/** Long enough for a chain read that must not be sent to have been sent. */
const ABSENCE_WINDOW_MS = 1_000;
/** What a contract read asks a node for: the call, or the proofs the light client answers it with. */
const CONTRACT_READ_METHODS = [
    "eth_call",
    "state_getReadProof",
    LIGHT_CLIENT_METHODS.watch
];

export async function checkPreDeploymentRequest<
    THost extends P2pRuntimeHostRoot = P2pRuntimeHostRoot
>(
    request: (connection: RuntimeConnection<THost>) => Promise<unknown>,
    succeeds = false,
    hostRootManifest?: HostRootManifest<THost>
): Promise<void> {
    await startRuntimeTransportModesFixture();
    const setup = await prepareRuntimeSetup({
        runSdkInThread: false,
        vmDedicatedThread: false
    });
    let connection: RuntimeConnection<THost>;
    let checked = false;
    try {
        const instance = await setupP2pRuntime(
            setup.scm,
            setup.deployedStateMachine,
            async (signer) => {
                if (!checked) {
                    checked = true;
                    let result: unknown;
                    let failure: unknown;
                    try {
                        result = await request(connection);
                    } catch (error) {
                        failure = error;
                    }
                    if (succeeds) {
                        expect(failure).to.equal(undefined);
                        expect(result).to.equal(await signer.getAddress());
                    } else {
                        expect(failure).to.be.instanceOf(Error);
                        expect((failure as Error).message).to.equal(
                            "Runtime is not ready"
                        );
                    }
                }
                return setup.deployStateMachine(signer);
            },
            { ...setup.setupOptions, hostRootManifest },
            {
                onRuntimeRoot: (root) => {
                    if (root instanceof P2pRuntimeClientRoot) {
                        connection = [...root.connections.values()][0]
                            .rpc as RuntimeConnection<THost>;
                    }
                }
            }
        );
        await instance.dispose();
        expect(checked).to.equal(true);
    } finally {
        stopRuntimeTransportModesFixture();
    }
}

/**
 * Starts a runtime in a worker, whose thread has no clock yet, behind a proxy
 * that keeps the replies to the block reads the clock measures the block time
 * with. Until they are released the runtime must read no contract and ask no
 * node for its light client endpoints, which is what starts the light client
 * root: the clock comes first so that the first root does not start on the
 * one-second default.
 */
export async function assertClockMeasuredBeforeFirstChainRead(): Promise<void> {
    await startRuntimeTransportModesFixture();
    try {
        const setup = await prepareRuntimeSetup({
            runSdkInThread: true,
            vmDedicatedThread: false
        });
        const proxy = await RpcNodeProxy.start(
            String(setup.setupOptions.config?.PROVIDER_URL)
        );
        try {
            const blockReads = proxy.holdReplies("eth_getBlockByNumber");
            const starting = setupP2pRuntime(
                setup.scm,
                setup.deployedStateMachine,
                setup.deployStateMachine,
                {
                    ...setup.setupOptions,
                    config: {
                        ...setup.setupOptions.config,
                        PROVIDER_URL: proxy.url
                    }
                }
            );
            await waitFor(() => blockReads.heldReplies() > 0);
            await sleep(ABSENCE_WINDOW_MS);
            const early = proxy.forwardedMethods.filter((method) =>
                [...CONTRACT_READ_METHODS, "rpc_methods"].includes(method)
            );
            blockReads.release();
            const instance = await starting;
            await instance.dispose();

            expect(early).to.deep.equal([]);
            expect(
                proxy.forwardedMethods.filter((method) =>
                    CONTRACT_READ_METHODS.includes(method)
                )
            ).to.not.be.empty;
            expect(proxy.forwardedCount("rpc_methods")).to.be.greaterThan(0);
        } finally {
            await proxy.close();
        }
    } finally {
        stopRuntimeTransportModesFixture();
    }
}
