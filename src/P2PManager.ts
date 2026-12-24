import type {
    CustomRpcConstructor,
    CustomRpcContext
} from "./rpc/network/registry";
import RemoteRpcProxy, {
    RemoteRpcProxyType
} from "./rpc/network/RemoteRpcProxy";
import { Address, PeerKey } from "./types/types";
import { runCleanup, runCleanupSync } from "./utils/runCleanup";
import { DoubleSignatureReport, onDoubleSignature } from "@/cache";
import { DisconnectPolicy, DisconnectTier } from "@/DisconnectPolicy";
import P2pSigner from "@/evm/signer/LocalP2pSigner";
import Holepunch from "@/Holepunch";
import type PeerProfile from "@/PeerProfile";
import ProfileManager from "@/ProfileManager";
import MainRpcService from "@/rpc/network/MainRpcService";
import InitialSync from "@/rpc/network/services/spectate/InitialSync";
import { NetworkRpcRouter } from "@/rpc/router/NetworkRpcRouter";
import type StateManager from "@/stateManager";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import type { BlacklistReason } from "@/storage/BlacklistStorage";
import {
    NetworkTransport,
    LoopbackTransport,
    TransportType,
    type OpenConnection
} from "@/transport";
import { isNetworkTransport } from "@/transport/NetworkTransport";
import { Status } from "@/types";
import {
    DebugProxy,
    DetachedPromises,
    getChecksumAddress,
    LocalDiscoveryServer
} from "@/utils";
import type { Logger } from "@/utils";
import { addressesEqual } from "@/utils/address";
import { requireBytes32 } from "@/utils/bytes32";
import { config, isNodeRuntime } from "@/utils/config";
import { errorMessage } from "@/utils/errorMessage";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { Buffer } from "buffer";
import { ethers } from "ethers";

class P2PManager<TCustomRpc extends MainRpcService = MainRpcService> {
    public readonly rpcRouter: NetworkRpcRouter<this>;
    stateManager: StateManager<TCustomRpc>;
    logger: Logger;
    p2pSigner: P2pSigner<TCustomRpc>;
    profileManager: ProfileManager;
    localRpc: TCustomRpc;
    remoteRpc: RemoteRpcProxyType<TCustomRpc>;
    /** In-process transport used for "send to self" (no-target) delivery. */
    loopbackTransport: LoopbackTransport;
    // TODO - route WebRTCSetupService and LocalDiscoveryServer scans through ProfileManager
    openConnections: NetworkTransport[] = [];
    holepunch: Holepunch;
    self = config.DEBUG_P2P_MANAGER ? DebugProxy.createProxy(this) : this;
    preferredTransport: TransportType = TransportType.HOLEPUNCH;

    private disposalPromise?: Promise<void>;
    // Removes this manager's double-signature handler from the thread-wide
    // signer recovery cache on dispose.
    private readonly unsubscribeDoubleSignature: () => void;
    private readonly initialSync: InitialSync;

    /**
     * `signer` must be deterministic (RFC 6979, as ethers wallets are): one
     * message always yields one signature. A signer that picks a random
     * nonce (for example a KMS signer) produces a second, different signature
     * when it re-signs, and peers blacklist it as a double signer.
     */
    constructor(
        stateManager: StateManager<TCustomRpc>,
        signer: ethers.Signer,
        localContext: CustomRpcContext,
        customRpc?: CustomRpcConstructor<TCustomRpc, any>,
        customRpcOptions?: any
    ) {
        this.stateManager = stateManager;
        this.profileManager = new ProfileManager(
            stateManager.storage.blacklist
        );
        this.logger = stateManager.logger.child({ component: "P2PManager" });
        this.rpcRouter = new NetworkRpcRouter(this.self);
        if (config.DEBUG_LOCAL_TRANSPORT) {
            LocalDiscoveryServer.setLogger(this.logger);
        }
        this.p2pSigner = new P2pSigner(
            signer,
            stateManager.signerAddress,
            this.self
        );

        if (customRpc) {
            this.localRpc = new customRpc(
                this.self,
                customRpcOptions,
                localContext
            ) as TCustomRpc;
        } else {
            if (customRpcOptions !== undefined) {
                throw new Error(
                    "customRpcOptions requires customRpc to be configured"
                );
            }
            this.localRpc = new MainRpcService(this.self) as TCustomRpc;
        }
        this.remoteRpc = RemoteRpcProxy.createProxy(
            this.localRpc
        ) as unknown as RemoteRpcProxyType<TCustomRpc>;
        this.loopbackTransport = new LoopbackTransport(this.self.rpcRouter);
        this.holepunch = new Holepunch(this.self);

        this.initialSync = new InitialSync(this.self);
        this.stateManager.events.on(
            "p2pEventHooks",
            "handshakeCompleted",
            (peerAddress) =>
                DetachedPromises.collect(this.onHandshakeCompleted(peerAddress))
        );
        this.unsubscribeDoubleSignature = onDoubleSignature((report) =>
            this.onDoubleSignature(report)
        );
        return this.self;
    }

    // Cuts the network: every transport closes in this call, and only the
    // discovery teardown runs after it.
    public dispose(): Promise<void> {
        if (this.disposalPromise) return this.disposalPromise;
        // isDisposed holds while the first step closes the transports
        this.disposalPromise = Promise.resolve();
        return (this.disposalPromise = runCleanup(
            () =>
                runCleanupSync(
                    () => this.unsubscribeDoubleSignature(),
                    () => this.profileManager.dispose()
                ),
            () => this.holepunch.dispose()
        ));
    }

    public get isDisposed(): boolean {
        return this.disposalPromise !== undefined;
    }

    /** Promotes the committed lobby profile into the normal connection set. */
    public promoteLobbyConnections(
        transports: Iterable<NetworkTransport>,
        peerAddress: Address
    ): void {
        let promoted = false;
        for (const transport of transports) {
            if (transport.isClosed) continue;
            this.addConnection(transport);
            promoted = true;
        }
        if (promoted) {
            this.stateManager.p2pEventHooks.onConnection?.(peerAddress, false);
        }
    }

    public async joinDiscoveryKey(discoveryKey: string): Promise<void> {
        requireBytes32(discoveryKey, "Discovery key must be exactly 32 bytes");
        const normalizedKey = ethers.hexlify(discoveryKey);
        // this node observed the channel open: its initial sync starts, a
        // handshake during the join included
        const initialSync =
            this.stateManager.status === Status.OPENED
                ? this.initialSync.start()
                : undefined;
        // TODO: Give Holepunch and LocalDiscoveryServer the same lifecycle API
        // and inject the selected backend so P2PManager does not know which
        // discovery implementation it is using.
        const join = (async () => {
            if (config.DEBUG_LOCAL_TRANSPORT) {
                if (isNodeRuntime() || config.LOCAL_DISCOVERY_REGISTRY_URL) {
                    await LocalDiscoveryServer.tryStart();
                    await LocalDiscoveryServer.connectToPeers(
                        this.self,
                        normalizedKey,
                        this.stateManager.signerAddress.toString()
                    );
                }
            } else {
                const topic = Buffer.from(normalizedKey.slice(2), "hex");
                await this.holepunch.join(topic);
            }
        })();

        await join;
        if (!initialSync) return;
        // chain genesis can move the status during the discovery join
        if (this.stateManager.status === Status.OPENED) {
            for (const { peerAddress, isClosed } of [...this.openConnections]) {
                if (peerAddress && !isClosed)
                    DetachedPromises.collect(
                        this.onHandshakeCompleted(peerAddress)
                    );
            }
        }
        await initialSync;
    }

    public async leaveDiscoveryKey(discoveryKey: string): Promise<void> {
        requireBytes32(discoveryKey, "Discovery key must be exactly 32 bytes");
        const normalizedKey = ethers.hexlify(discoveryKey);
        if (config.DEBUG_LOCAL_TRANSPORT) {
            await LocalDiscoveryServer.leave(normalizedKey, this.self);
            return;
        }
        const topic = Buffer.from(normalizedKey.slice(2), "hex");
        await this.holepunch.leave(topic);
    }

    public addConnection(transport: NetworkTransport) {
        // Do not revive a transport that closed while handshake work was pending.
        if (transport.isClosed) return;
        if (!this.openConnections.includes(transport)) {
            this.openConnections.push(transport);
            this.notifyConnectionsChanged();
        }
    }

    /**
     * The single owner of every disconnect. The policy is a required argument
     * so no close inherits another caller's decision: `ALLOW` closes only,
     * `allowRetry(n)` closes until the peer's session bound is reached,
     * `SUSPEND` bars the peer for this session, and `BLACKLIST` also records
     * the verdict. A transport closes that one pipe; an address closes every
     * live transport of that identity and still records a strike or a verdict
     * when none is live. `verifiedPeerAddress` is the EVM identity a transport
     * already proved but has not registered yet (the handshake acknowledgement
     * is still outstanding); a suspension that lands on such a transport bars
     * that identity together with the transport's own key.
     */
    public disconnectConnection(
        peer: NetworkTransport | Address,
        policy: DisconnectPolicy,
        reason?: BlacklistReason,
        verifiedPeerAddress?: Address
    ) {
        // Transports may come from another module graph, so the structural
        // check decides, not `instanceof`.
        const isTransport = isNetworkTransport(peer);
        const profile = isTransport
            ? this.profileManager.getProfileForFault(peer)
            : this.profileManager.getProfileByEvmAddress(peer);
        const appliedTier = this.resolveDisconnectTier(peer, profile, policy);
        const isPunitive =
            appliedTier === DisconnectTier.BLACKLIST ||
            appliedTier === DisconnectTier.SUSPEND;
        // A plain close takes only the pipe it was asked about.
        if (isTransport && !isPunitive) {
            this.closeConnection(peer);
            return;
        }
        if (isPunitive) {
            const isBlacklist = appliedTier === DisconnectTier.BLACKLIST;
            this.logger.warn(
                isBlacklist
                    ? "Disconnecting and blacklisting peer"
                    : "Disconnecting and suspending peer",
                isTransport
                    ? LoggerUtils.getTransportMetadata(peer)
                    : { peerAddress: peer, reason }
            );
            // A proven peer is excluded by identity. For an unproven transport
            // only a profile attached to it is marked; with no profile nothing
            // is recorded, and the close below is the only effect.
            const target = isTransport ? peer.peerAddress || peer : peer;
            if (isBlacklist) this.profileManager.blacklistPeer(target, reason);
            else this.profileManager.suspendPeer(target);
            if (!isBlacklist && verifiedPeerAddress) {
                this.profileManager.suspendPeer(verifiedPeerAddress);
            }
        }
        // A punitive close, or a close by address, takes every live transport
        // of the identity with it.
        const transports = new Set<NetworkTransport>(
            profile?.getLiveTransports() ?? []
        );
        if (isTransport) transports.add(peer);
        for (const transport of transports) this.closeConnection(transport);
    }

    public disconnectAndBlacklistPeerByEvmAddress(
        evmAddress: Address,
        reason?: BlacklistReason
    ) {
        this.disconnectConnection(
            evmAddress,
            DisconnectPolicy.BLACKLIST,
            reason
        );
    }

    public disconnectAndBlacklistPeers(
        peers: Iterable<Address>,
        reason?: BlacklistReason
    ) {
        for (const peer of peers) {
            this.disconnectAndBlacklistPeerByEvmAddress(peer, reason);
        }
    }

    public isBlacklisted(evmAddress: Address): boolean {
        return this.profileManager.isBlacklisted(evmAddress);
    }

    public isSuspended(key: PeerKey): boolean {
        return this.profileManager.isSuspended(key);
    }

    public disconnectAll() {
        for (const transport of this.openConnections) {
            this.disconnectConnection(transport, DisconnectPolicy.ALLOW);
        }
    }

    /**
     * Returns a snapshot of currently connected peer identities (EVM addresses).
     */
    public getConnectedPeers(): Set<Address> {
        return new Set<Address>(
            this.getOpenConnections().map(({ peerAddress }) => peerAddress)
        );
    }

    /**
     * Returns a snapshot of the active connections with their transport
     * types. A transport's peer address is resolved from the transport first,
     * then from its registered profile; an unidentified transport is left out.
     */
    public getOpenConnections(): OpenConnection[] {
        const connections: OpenConnection[] = [];
        for (const transport of this.openConnections) {
            const fromTransport = transport.peerAddress;
            const peerAddress = fromTransport
                ? // Boundary: transport.peerAddress can originate outside ethers.
                  getChecksumAddress(fromTransport)
                : this.profileManager
                      .getProfileByTransport(transport)
                      ?.getEvmAddress()
                      ?.toString();
            if (peerAddress)
                connections.push({
                    peerAddress,
                    transportType: transport.transportType
                });
        }
        return connections;
    }

    private async onHandshakeCompleted(peerAddress: Address): Promise<void> {
        const stateManager = this.stateManager;
        const transport =
            this.profileManager.getTransportByEvmAddress(peerAddress);
        if (!transport || transport.isClosed) return;

        const status = stateManager.status;
        const isChannelOpened = status === Status.OPENED;
        if (this.localRpc.lobbyMatchingService.rendezvousTopic) {
            // Lobby transports stay outside the ordinary connection set until
            // matching commits one peer. The lobby service owns their complete
            // lifecycle and promotes only the selected profile.
            const profile =
                this.profileManager.getProfileByEvmAddress(peerAddress);
            for (const lobbyTransport of profile?.getLiveTransports() ?? [
                transport
            ]) {
                if (
                    this.localRpc.lobbyMatchingService.isHandedOffTransport(
                        lobbyTransport
                    )
                ) {
                    continue;
                }
                this.localRpc.lobbyMatchingService.onAuthenticatedTransport(
                    lobbyTransport
                );
            }
            return;
        }

        this.addConnection(transport);

        if (isChannelOpened) {
            await this.initialSync.onPeerConnected(peerAddress);
            // a transport that closed during the ask reports no connection
            if (transport.isClosed) return;
        }

        stateManager.p2pEventHooks.onConnection?.(peerAddress, isChannelOpened);
    }

    /**
     * Blacklists the signer of a detected double signature. The signer is the
     * offender, never the peer that relayed it; this node never blacklists
     * itself. Only signers the membership cache currently knows as eligible
     * are blacklisted, so throwaway keys cannot grow the blacklist. Runs
     * inside signer recovery, so it never throws.
     */
    private onDoubleSignature(report: DoubleSignatureReport): void {
        try {
            if (
                addressesEqual(report.signer, this.stateManager.signerAddress)
            ) {
                this.logger.error(
                    "Double signature under this node's own key; the signer is non-deterministic or the key is used elsewhere",
                    LoggerUtils.getDoubleSignatureMetadata(report, true)
                );
                return;
            }
            const eligibility =
                this.stateManager.membershipService.getCachedSourceEligibility(
                    report.signer
                );
            if (eligibility !== SourceEligibility.ELIGIBLE) {
                this.logger.debug(
                    "Double signature by a non-eligible signer; ignoring",
                    {
                        ...LoggerUtils.getDoubleSignatureMetadata(report),
                        eligibility: SourceEligibility[eligibility]
                    }
                );
                return;
            }
            this.logger.warn(
                "Double signature detected; blacklisting the signer",
                LoggerUtils.getDoubleSignatureMetadata(report, true)
            );
            this.disconnectAndBlacklistPeerByEvmAddress(
                report.signer,
                "double signature"
            );
        } catch (error) {
            this.logger.error("Failed to handle a double signature", {
                ...LoggerUtils.getDoubleSignatureMetadata(report),
                error: errorMessage(error)
            });
        }
    }

    private notifyConnectionsChanged(): void {
        this.stateManager.p2pEventHooks.onConnectionsChanged?.(
            this.getOpenConnections()
        );
    }

    /**
     * Collapses the bounded tier onto a constant one. Each `ALLOW_RETRY` close
     * counts against the peer's single session counter, keyed by its EVM
     * address once proven and by its Hyperswarm key before; the close that
     * reaches the bound is applied as `SUSPEND`, every earlier one as
     * `ALLOW`. A transport with no key at all stays `ALLOW`, and so does a
     * transport this node already closed: that close stated its own policy,
     * and the request it rejected on the way out is not a second event.
     */
    private resolveDisconnectTier(
        peer: NetworkTransport | Address,
        profile: PeerProfile | undefined,
        policy: DisconnectPolicy
    ): DisconnectTier {
        if (policy.tier !== DisconnectTier.ALLOW_RETRY) return policy.tier;
        if (isNetworkTransport(peer) && peer.isClosed) {
            return DisconnectTier.ALLOW;
        }
        const key = profile
            ? this.profileManager.profileKey(profile)
            : isNetworkTransport(peer)
              ? undefined
              : peer;
        if (!key) return DisconnectTier.ALLOW;
        const boundReached = this.profileManager.countRetryDisconnect(
            key,
            policy.maxRetries
        );
        return boundReached ? DisconnectTier.SUSPEND : DisconnectTier.ALLOW;
    }

    /** The close itself, shared by every policy. Never punitive. */
    private closeConnection(transport: NetworkTransport) {
        const profile = this.profileManager.getProfileByTransport(transport);

        // A reply matches its request by peer address, so a request pending on
        // this transport stays pending on another live transport of the same
        // peer (the replacement after a transport upgrade). Only a peer with no
        // other live transport rejects it.
        const peerProfile =
            profile ??
            (transport.peerAddress
                ? this.profileManager.getProfileByEvmAddress(
                      transport.peerAddress as Address
                  )
                : undefined);
        const replacement = peerProfile
            ?.getLiveTransports()
            .find((live) => live !== transport);
        if (replacement)
            this.rpcRouter.movePendingRpcRequests(transport, replacement);
        else
            this.rpcRouter.rejectPendingRpcRequestsForTransport(
                transport,
                new Error("Peer disconnected before RPC response arrived")
            );

        const wasOpen = this.openConnections.includes(transport);
        this.openConnections = this.openConnections.filter(
            (t) => t !== transport
        );
        if (wasOpen) this.notifyConnectionsChanged();
        this.profileManager.releaseHolepunchBanOnWebRtcClose(transport);

        try {
            if (profile) {
                this.profileManager.removeTransport(transport);
            } else {
                transport.close();
            }
        } catch {
            // ignore
        }
    }
}

export default P2PManager;
