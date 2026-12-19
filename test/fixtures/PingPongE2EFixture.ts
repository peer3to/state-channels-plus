// @spec-test-coverage-ignore: shared setup for direct custom-RPC E2E cases

import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import type { RemoteRpcProxyType } from "@/rpc/network/RemoteRpcProxy";
import type { RpcRateProfile } from "@/rpc/router/RpcRateLimiter";
import type { PingPongRpc } from "@test/fixtures/customRpc/PingPongRpcManifest";
import { PeerTestHarness } from "@test/fixtures/PeerTestHarness";
import { DEFAULT_MATH_HARNESS_DEPLOYMENT } from "@test/harness/core/defaultMathHarnessDeployment";
import type { TestPeer } from "@test/harness/core/types";
import { MathStateMachine } from "@typechain-types";
import path from "node:path";

export class PingPongE2EFixture {
    public readonly harness = new PeerTestHarness<
        P2pRuntimeHostRoot<PingPongRpc>,
        MathStateMachine
    >({
        deployment: DEFAULT_MATH_HARNESS_DEPLOYMENT
    });

    public customRpcManifest() {
        return {
            module: path.resolve(__dirname, "customRpc/PingPongRpcManifest.ts")
        };
    }

    public timeConfig() {
        return {
            agreementTime: 10,
            p2pTime: 2,
            chainFallbackTime: 2,
            evidenceTime: 2
        };
    }

    public async setup(
        peerCount: number,
        rateProfile?: RpcRateProfile
    ): Promise<void> {
        await this.harness.setup(peerCount, {
            autoConnect: false,
            customRpcManifest: {
                ...this.customRpcManifest(),
                options: { rateProfile }
            },
            timeConfig: this.timeConfig()
        });
        await this.harness.lifecycle.openChannel();
        await this.harness.network.connectPeers(
            this.harness.peers.map((peer) => peer.index)
        );
        await this.harness.network.waitForP2PConnections();
    }

    public async cleanup(): Promise<void> {
        await this.harness.cleanup();
    }

    public control(
        peer: TestPeer<P2pRuntimeHostRoot<PingPongRpc>, MathStateMachine>
    ): RemoteRpcProxyType<PingPongRpc> {
        return peer.p2pInstance.hostRpc;
    }
}
