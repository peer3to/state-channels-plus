// @spec-test-coverage-ignore: harness helper restored to its existing readiness ordering
import { NetworkController } from "../NetworkController";
import Clock from "@/Clock";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import { ForkId } from "@/types/types";
import { Codec, SignatureUtils, Type } from "@/utils";
import { Logger, sleep } from "@/utils";
import type {
    HarnessControlRpc,
    HarnessControlRpcShape
} from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import { PeerTestHarness } from "@test/fixtures/PeerTestHarness";
import { resolveTestTimeConfig } from "@test/harness/core/testTimeConfig";
import { HarnessOptions } from "@test/harness/core/types";
import { createOpenChannelTestObject } from "@test/test_utils/testHelpers";
import { OpenChannelStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import {
    BytesLike,
    ContractTransactionResponse,
    TransactionReceipt
} from "ethers";

/**
 * Handles channel-related operations: open channel and bootstrap.
 */
export class LifecycleActions<
    THost extends
        P2pRuntimeHostRoot<HarnessControlRpcShape> = P2pRuntimeHostRoot<HarnessControlRpc>
> {
    constructor(
        protected harness: PeerTestHarness<THost>,
        protected logger: Logger
    ) {}

    /**
     * Full channel bootstrap in one call:
     * setup peers -> open channel -> optional initial transitions
     */
    async start(
        numPeers: number,
        transitionCount: number = 0,
        options?: HarnessOptions<THost> & {
            waitForFinalization?: boolean;
        }
    ): Promise<ForkId> {
        await this.harness.setup(numPeers, options);
        const forkId = await this.openChannel();

        if (transitionCount > 0) {
            throw new Error(
                "LifecycleActions.start is generic; provide explicit transitions after start() or use a concrete harness lifecycle"
            );
        }

        return forkId;
    }

    async timeoutSetup(
        peerCount: number = 3,
        transitionCount: number = 0,
        options?: {
            timeConfig?: {
                p2pTime?: number;
                agreementTime?: number;
                chainFallbackTime?: number;
                evidenceTime?: number;
            };
            configOverrides?: HarnessOptions["configOverrides"];
            stateMachineGasLimit?: number;
            rpcNodeProxiesByPeer?: HarnessOptions["rpcNodeProxiesByPeer"];
            rpcNodeProxiesWithoutLightClient?: HarnessOptions["rpcNodeProxiesWithoutLightClient"];
        }
    ) {
        const timeConfig = resolveTestTimeConfig(options?.timeConfig);
        await this.start(peerCount, transitionCount, {
            timeConfig,
            configOverrides: options?.configOverrides,
            stateMachineGasLimit: options?.stateMachineGasLimit,
            rpcNodeProxiesByPeer: options?.rpcNodeProxiesByPeer,
            rpcNodeProxiesWithoutLightClient:
                options?.rpcNodeProxiesWithoutLightClient
        });
    }

    /**
     * Open a channel with all current peers
     */
    async openChannel(): Promise<ForkId> {
        this.logger.info("Opening channel...");
        await Clock.init(this.harness.peers[0].signer.provider!);

        const openChannel = await this.buildOpenChannelStruct();
        const signatures = await this.signOpenChannelStruct(openChannel);
        return this.submitOpenChannel(openChannel, signatures);
    }

    /**
     * Open the channel with `peerIndices` as its participants. By default
     * every peer must observe the open; `observePeerIndices` narrows that to
     * the peers able to observe it now (e.g. one whose RPC node is cut).
     */
    async openChannelForParticipants(
        peerIndices: number[],
        options: { observePeerIndices?: number[] } = {}
    ): Promise<ForkId> {
        this.logger.info("Opening channel for selected participants...");
        await Clock.init(this.harness.peers[0].signer.provider!);
        const participantAddresses = peerIndices.map(
            (index) => this.harness.getPeer(index).address
        );
        const openChannel = await this.buildOpenChannelStruct({
            participantAddresses
        });
        const signatures = await this.signOpenChannelStruct(
            openChannel,
            peerIndices
        );
        return this.submitOpenChannel(
            openChannel,
            signatures,
            options.observePeerIndices
        );
    }

    /**
     * Open the channel with `peerIndices` signing terms that carry
     * `genesisStateHash`. Waits for the receipt only: no peer has to install a
     * genesis state.
     */
    async openChannelWithGenesisHashWait(
        peerIndices: number[],
        genesisStateHash: string
    ): Promise<TransactionReceipt | null> {
        await Clock.init(this.harness.peers[0].signer.provider!);
        const openChannel = await this.buildOpenChannelStruct({
            participantAddresses: peerIndices.map(
                (index) => this.harness.getPeer(index).address
            ),
            genesisStateHash
        });
        const signatures = await this.signOpenChannelStruct(
            openChannel,
            peerIndices
        );
        await this.harness.setChannelId(openChannel.channelId);
        const tx = await this.sendOpening(openChannel, signatures);
        return tx.wait();
    }

    // ************** PRIVATE HELPERS ****************

    private async buildOpenChannelStruct(
        args: {
            participantAddresses?: string[];
            genesisStateHash?: string;
        } = {}
    ): Promise<OpenChannelStruct> {
        const participantAddresses =
            args.participantAddresses ??
            this.harness.peers.map((p) => p.address);

        return createOpenChannelTestObject(
            this.harness.channelManager,
            participantAddresses,
            {
                channelId: this.harness.options.channelId,
                initialBalance: this.harness.options.initialBalance,
                genesisStateHash: args.genesisStateHash
            }
        );
    }

    private async signOpenChannelStruct(
        openChannel: OpenChannelStruct,
        signerIndices?: number[]
    ): Promise<BytesLike[]> {
        const indices =
            signerIndices ?? this.harness.peers.map((peer) => peer.index);
        const signatures = await Promise.all(
            indices.map((i: number) =>
                SignatureUtils.signOpenChannel(
                    openChannel,
                    this.harness.peers[i].signer
                ).then((s) => s.signature as BytesLike)
            )
        );
        return signatures;
    }

    /** Sends the opening as its first participant: the chain refuses a sender that is no participant. */
    private sendOpening(
        openChannel: OpenChannelStruct,
        signatures: BytesLike[]
    ): Promise<ContractTransactionResponse> {
        const opener = this.harness.peers.find(
            (peer) => peer.address === openChannel.participants[0]
        )!;
        return this.harness.channelManager.connect(opener.signer).open({
            encodedOpenChannel: Codec.encode(openChannel, Type.OpenChannel),
            signatures
        });
    }

    private async submitOpenChannel(
        openChannel: OpenChannelStruct,
        signatures: BytesLike[],
        observePeerIndices?: number[]
    ): Promise<ForkId> {
        const observers = observePeerIndices
            ? observePeerIndices.map((index) => this.harness.getPeer(index))
            : this.harness.peers;
        await this.harness.setChannelId(openChannel.channelId);
        this.logger.debug(`Channel created with ID: ${openChannel.channelId}`);

        this.logger.debug(
            "Submitting channel open transaction to blockchain..."
        );
        const tx = await this.sendOpening(openChannel, signatures);

        await Promise.all([tx.wait(), sleep(100)]);

        const eventCounts = observers.map((peer) => ({
            peerId: peer.index,
            expectedCount: 1
        }));
        await this.harness.event.waitForEventCounts(
            "onSetState",
            eventCounts,
            this.harness.event.protocolEventTimeoutMs(),
            { mode: "atLeast" }
        );

        if (this.harness.options.autoConnect) {
            const networkController = new NetworkController(
                this.harness,
                this.logger
            );
            await networkController.connectAllPeers();
            await this.harness.network.waitForP2PConnections();
        }

        const isValidForkId = (forkId: ForkId | undefined): boolean =>
            !!forkId && forkId !== "0x00" && forkId !== "0x0";

        const getPeerForkIds = () => this.harness.peerForkIds(observers);

        this.logger.debug("Waiting for fork ID to be set on all peers...");

        // Verify all peers have the same valid fork ID
        const peerForkIds = await getPeerForkIds();
        const allValidAndSame =
            peerForkIds.every(isValidForkId) &&
            peerForkIds.every((id) => id === peerForkIds[0]);

        if (!allValidAndSame) {
            throw new Error(
                `Fork IDs are not consistent across peers: ${peerForkIds.join(", ")}`
            );
        }

        // State machine is already initialized when onSetState fires
        // (setState is called before forkId is set and before onSetState is called)
        if (!this.harness.activeForkId) {
            throw new Error("Fork ID was not set after waiting for onSetState");
        }

        this.logger.info(
            `Channel opened successfully with fork ID: ${this.harness.activeForkId}`
        );
        return this.harness.activeForkId;
    }

    /**
     * Re-deliver the selected channel's ChannelOpened log to one peer through
     * its real event pipeline, staging "genesis arrives from the chain" for a
     * runtime that selected the channel after it opened.
     */
    async applyChannelOpenedEvent(peerIndex: number): Promise<boolean> {
        return await this.harness
            .control(this.harness.getPeer(peerIndex))
            .lifecycle.applyChannelOpenedEvent()
            .request();
    }
}
