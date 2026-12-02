// @spec-test-coverage-ignore: harness storage assertions; executable evidence belongs to the calling test declarations
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import { ForkId, Hash } from "@/types";
import {
    DisputeFraudProofType,
    FraudProofType,
    toSolidityDisputeFraudProofType,
    toSolidityFraudProofType
} from "@/types/sol-enums";
import { DetachedPromises } from "@/utils";
import type {
    HarnessControlRpc,
    HarnessControlRpcShape
} from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import PeerTestHarness from "@test/fixtures/PeerTestHarness";

export class AssertStorageActions<
    THost extends
        P2pRuntimeHostRoot<HarnessControlRpcShape> = P2pRuntimeHostRoot<HarnessControlRpc>
> {
    constructor(private readonly harness: PeerTestHarness<THost>) {}

    /**
     * Every honest peer holds the state at `height`: at least one executed
     * the block there, every peer that executed it stored the same block with
     * its snapshot and state, and every other honest peer's audit result
     * holds that block's snapshot as a dispute's latest point with its state
     * (a dispute replay keeps nothing in block history).
     */
    async honestPeersHoldStateAt(
        height: number,
        forkId: ForkId = this.harness.activeForkId!
    ): Promise<void> {
        if (!forkId) {
            throw new Error("No active fork ID");
        }
        const honestPeers = this.harness.getHonestPeers();
        if (honestPeers.length === 0) {
            throw new Error("No honest peers available to inspect storage");
        }
        const executors: { index: number; blockHash: Hash }[] = [];
        const auditors: number[] = [];
        for (const peer of honestPeers) {
            const result = await this.harness
                .control(this.harness.getPeer(peer.index))
                .query.assertStoredBlockChain(forkId, height)
                .request();
            if (result.ok)
                executors.push({
                    index: peer.index,
                    blockHash: result.blockHash as Hash
                });
            else auditors.push(peer.index);
        }
        const reference = executors[0];
        if (!reference) {
            throw new Error(
                `No honest peer executed a block at ${forkId}:${height}`
            );
        }
        for (const { index, blockHash } of executors.slice(1)) {
            if (blockHash !== reference.blockHash) {
                throw new Error(
                    `Peer ${index} stored block ${blockHash} for ${forkId}:${height}, expected ${reference.blockHash} from peer ${reference.index}`
                );
            }
        }
        const block = await this.harness
            .control(this.harness.getPeer(reference.index))
            .query.getBlockByHeight(forkId, height)
            .request();
        for (const index of auditors) {
            const isHeld = await this.harness
                .control(this.harness.getPeer(index))
                .query.hasAuditedLatestState(block!.stateSnapshotHash as Hash)
                .request();
            if (!isHeld) {
                throw new Error(
                    `Peer ${index} neither executed ${forkId}:${height} nor holds snapshot ${block!.stateSnapshotHash} with its state in an audit result`
                );
            }
        }
    }

    honestPeersHoldStateAtWait(options: {
        height: number;
        forkId?: ForkId;
    }): Promise<void> {
        const forkId = options.forkId ?? this.harness.activeForkId;
        const timeoutMs = this.harness.event.protocolEventTimeoutMs({
            withFirstBlockGrace: true
        });
        const condition = async () => {
            try {
                await this.honestPeersHoldStateAt(options.height, forkId);
                return true;
            } catch {
                return false;
            }
        };
        return this.harness.eventCountsBarrier.waitFor(condition, {
            timeoutMs,
            timeoutMessageFn: async () => {
                let errorMsg = `The state at ${forkId}:${options.height} was not held on all honest peers within ${timeoutMs}ms`;
                try {
                    await this.honestPeersHoldStateAt(options.height, forkId);
                } catch (error) {
                    errorMsg += ` - ${error instanceof Error ? error.message : String(error)}`;
                }
                return errorMsg;
            }
        });
    }

    honestPeersObserveInboundMessageWait(options?: {
        previousLatestHash?: Hash;
        peerIndices?: number[];
        timeoutMs?: number;
    }): Promise<void> {
        const timeoutMs =
            options?.timeoutMs ??
            this.harness.event.protocolEventTimeoutMs({
                withFirstBlockGrace: true
            });
        const honestPeers = this.harness.getFilteredOrHonestPeers(
            options?.peerIndices
        );

        const condition = async () => {
            for (const peer of honestPeers) {
                const latestHash = await this.harness
                    .control(peer)
                    .query.getLatestInboundMessageHash()
                    .request();
                if (!latestHash || latestHash === options?.previousLatestHash) {
                    return false;
                }
            }
            return true;
        };

        return this.harness.eventCountsBarrier.waitFor(condition, {
            timeoutMs,
            timeoutMessage: `Honest peers did not observe inbound message within ${timeoutMs}ms`
        });
    }

    async honestPeersObserveInboundMessageDetached(options?: {
        previousLatestHash?: Hash;
        peerIndices?: number[];
        timeoutMs?: number;
    }): Promise<void> {
        const promise = this.honestPeersObserveInboundMessageWait(options);
        DetachedPromises.collect(promise);
    }

    async honestPeersStoredFraudProof(options: {
        fraudProofType?: FraudProofType;
        peerIndices?: number[];
        maliciousPeerIndex: number;
        atLeastOneHonestPeer?: boolean;
    }): Promise<void> {
        const {
            fraudProofType,
            peerIndices,
            maliciousPeerIndex,
            atLeastOneHonestPeer = true
        } = options;
        const maliciousPeer = this.harness.getPeer(maliciousPeerIndex);
        const honestPeers = this.harness.getFilteredOrHonestPeers(peerIndices);

        if (atLeastOneHonestPeer) {
            const failures: string[] = [];
            for (const honestPeer of honestPeers) {
                try {
                    await this.assertHonestPeerStoredFraudProofForMalicious({
                        honestPeerIndex: honestPeer.index,
                        maliciousPeerAddress: maliciousPeer.address,
                        maliciousPeerIndex,
                        fraudProofType
                    });
                    return;
                } catch (err) {
                    failures.push(
                        err instanceof Error ? err.message : String(err)
                    );
                }
            }
            const peerList = honestPeers.map((p) => p.index).join(", ");
            throw new Error(
                `Expected at least one honest peer among [${peerList}] to store fraud proof for malicious peer ${maliciousPeerIndex}` +
                    (fraudProofType ? ` (type ${fraudProofType})` : "") +
                    `. Per-peer: ${failures.join(" | ")}`
            );
        }

        for (const honestPeer of honestPeers) {
            await this.assertHonestPeerStoredFraudProofForMalicious({
                honestPeerIndex: honestPeer.index,
                maliciousPeerAddress: maliciousPeer.address,
                maliciousPeerIndex,
                fraudProofType
            });
        }
    }

    private async assertHonestPeerStoredFraudProofForMalicious(options: {
        honestPeerIndex: number;
        maliciousPeerAddress: string;
        maliciousPeerIndex: number;
        fraudProofType?: FraudProofType;
    }): Promise<void> {
        const {
            honestPeerIndex,
            maliciousPeerAddress,
            maliciousPeerIndex,
            fraudProofType
        } = options;
        const honestPeer = this.harness.getPeer(honestPeerIndex);
        const proofType = await this.harness
            .control(honestPeer)
            .query.getFraudProofType(maliciousPeerAddress)
            .request();
        if (proofType === null) {
            throw new Error(
                `Peer ${honestPeerIndex} has no fraud proofs for malicious peer ${maliciousPeerIndex}`
            );
        }
        if (
            fraudProofType &&
            proofType !== String(toSolidityFraudProofType(fraudProofType))
        ) {
            throw new Error(
                `Peer ${honestPeerIndex} has a fraud proof for malicious peer ${maliciousPeerIndex}, but it is of type ${proofType} instead of ${fraudProofType}`
            );
        }
    }

    async honestPeersStoredDisputeFraudProof(options: {
        disputeFraudProofType: DisputeFraudProofType;
        peerIndices?: number[];
        atLeastOneHonestPeer?: boolean;
    }): Promise<void> {
        const {
            disputeFraudProofType,
            peerIndices,
            atLeastOneHonestPeer = false
        } = options;
        const peers = this.harness.getFilteredOrHonestPeers(peerIndices);
        if (peers.length === 0) {
            throw new Error(
                peerIndices?.length
                    ? `No peers found for peerIndices ${JSON.stringify(peerIndices)}`
                    : "No honest peers in harness to check dispute fraud proof storage"
            );
        }
        const want = String(
            toSolidityDisputeFraudProofType(disputeFraudProofType)
        );

        if (atLeastOneHonestPeer) {
            const failures: string[] = [];
            for (const peer of peers) {
                const proofTypes = await this.harness
                    .control(peer)
                    .query.getDisputeFraudProofTypes()
                    .request();
                if (proofTypes.includes(want)) {
                    return;
                }
                failures.push(
                    `peer ${peer.index} stored [${proofTypes.join(", ")}]`
                );
            }
            throw new Error(
                `Expected at least one honest peer to store dispute fraud proof type ${disputeFraudProofType}. ${failures.join(" | ")}`
            );
        }

        for (const peer of peers) {
            const proofTypes = await this.harness
                .control(peer)
                .query.getDisputeFraudProofTypes()
                .request();
            if (!proofTypes.includes(want)) {
                throw new Error(
                    `Peer ${peer.index} should store dispute fraud proof type ${disputeFraudProofType}`
                );
            }
        }
    }

    honestPeersStoredDisputeFraudProofWait(options: {
        disputeFraudProofType: DisputeFraudProofType;
        peerIndices?: number[];
        atLeastOneHonestPeer?: boolean;
        timeoutMs?: number;
    }): Promise<void> {
        const { timeoutMs, disputeFraudProofType, ...rest } = options;
        const waitTimeoutMs =
            timeoutMs ??
            this.harness.event.protocolEventTimeoutMs({
                withFirstBlockGrace: true
            });
        return this.harness.eventCountsBarrier.waitFor(
            async () => {
                try {
                    await this.honestPeersStoredDisputeFraudProof({
                        disputeFraudProofType,
                        ...rest
                    });
                    return true;
                } catch {
                    return false;
                }
            },
            {
                timeoutMs: waitTimeoutMs,
                timeoutMessage: `Not all checked peers stored dispute fraud proof type ${disputeFraudProofType} within ${waitTimeoutMs}ms`,
                label: `disputeFraudProofWait:${disputeFraudProofType}`
            }
        );
    }

    async honestPeersStoredDisputeFraudProofDetached(options: {
        disputeFraudProofType: DisputeFraudProofType;
        peerIndices?: number[];
        atLeastOneHonestPeer?: boolean;
        timeoutMs?: number;
    }): Promise<void> {
        DetachedPromises.collect(
            this.honestPeersStoredDisputeFraudProofWait(options)
        );
    }

    /** Honest auditors must not accuse a peer merely because an inbound log is missing. */
    async honestPeersStoredNoDisputeFraudProofs(): Promise<void> {
        const peers = this.harness.getHonestPeers();
        if (peers.length === 0)
            throw new Error("No honest auditors to inspect");
        for (const peer of peers) {
            const types = await this.harness
                .control(peer)
                .query.getDisputeFraudProofTypes()
                .request();
            if (types.length)
                throw new Error(
                    `Peer ${peer.index} stored dispute fraud proofs: ${types.join(", ")}`
                );
        }
    }

    async storedTimeout(options: {
        timedoutParticipantIndex: number;
        peerToCheck?: number;
        forkId?: ForkId;
        isForced?: boolean;
    }): Promise<void> {
        const {
            timedoutParticipantIndex,
            peerToCheck = 0,
            forkId = this.harness.activeForkId,
            isForced = false
        } = options;

        if (!forkId) {
            throw new Error("No active fork ID");
        }

        const timeout = await this.harness
            .control(this.harness.getPeer(peerToCheck))
            .query.getTimeout(forkId)
            .request();

        if (!timeout) {
            throw new Error(`No timeout found for fork ${forkId}`);
        }

        if (isForced && !timeout.isForced) {
            throw new Error(`Expected timeout to be forced, but it was not`);
        }

        if (
            timeout.participant !==
            this.harness.peers[timedoutParticipantIndex].address
        ) {
            throw new Error(
                `Expected timeout participant to be peer ${timedoutParticipantIndex} (${this.harness.peers[timedoutParticipantIndex].address}), ` +
                    `but was ${timeout.participant}`
            );
        }
    }

    async storedDisputeConfirmations(options?: {
        peerIndices?: number[];
        disputeHashes?: Hash[];
        forkId?: ForkId;
    }): Promise<void> {
        const {
            peerIndices,
            disputeHashes = await this.harness.query.getDisputeHashes({
                peerIndices,
                disputedForkId: options?.forkId
            })
        } = options || {};

        if (!disputeHashes || disputeHashes.length === 0) {
            throw new Error(
                "No dispute hash provided and no dispute available to derive hash"
            );
        }
        const peers = this.harness.getFilteredOrHonestPeers(peerIndices);
        for (const peer of peers) {
            for (const disputeHash of disputeHashes) {
                const present = await this.harness
                    .control(peer)
                    .query.hasDisputeConfirmation(disputeHash)
                    .request();
                if (!present) {
                    const existing = await this.harness
                        .control(peer)
                        .query.getDisputeConfirmationHashes()
                        .request();
                    throw new Error(
                        `No dispute confirmation found for hash ${disputeHash} on peer ${peer.index}, existing confirmations: ${JSON.stringify(existing)}`
                    );
                }
            }
        }
    }
    async storedDisputeConfirmationsWait(options?: {
        peerIndices?: number[];
        disputeHashes?: Hash[];
        forkId?: ForkId;
        timeoutMs?: number;
    }): Promise<void> {
        const timeoutMs =
            options?.timeoutMs ??
            this.harness.event.protocolEventTimeoutMs({
                withFirstBlockGrace: true
            });
        const condition = async () => {
            try {
                await this.storedDisputeConfirmations(options);
                return true;
            } catch {
                return false;
            }
        };

        return this.harness.eventCountsBarrier.waitFor(condition, {
            timeoutMs,
            timeoutMessageFn: async () => {
                let errorMsg = `Dispute confirmations were not stored on all peers within ${timeoutMs}ms`;
                try {
                    await this.storedDisputeConfirmations(options);
                } catch (error) {
                    errorMsg += ` - ${error instanceof Error ? error.message : String(error)}`;
                }
                return errorMsg;
            }
        });
    }
}
