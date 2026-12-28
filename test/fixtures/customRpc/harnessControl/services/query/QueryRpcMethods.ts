// @spec-test-coverage-ignore: test-harness query support exercised by owning mapped test declarations

import type { QueryService } from "./QueryService";
import Clock from "@/Clock";
import StateSnapshot from "@/models/StateSnapshot";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import type NetworkTransport from "@/transport/NetworkTransport";
import { Status } from "@/types/flags";
import type { Address, ForkId, Hash, BlockHeight } from "@/types/types";
import { Codec, Type, hash } from "@/utils";
import { getChecksumAddress } from "@/utils/address";
import { config } from "@/utils/config";
import { ethers } from "ethers";

/** Serializable inputs needed to assemble a block on top of a fork's head. */
export interface BlockBuildingContext {
    nextBlockHeight: BlockHeight;
    previousBlockHash: string;
    stateSnapshotHash: string;
    latestBlockTimestamp: number | null;
    latestInboundMessageBlockHash: string;
    latestInboundMessageBlockHeight: string;
    currentTimestamp: number;
}

/** Full serializable projection of a stored `Block` (white-box reads). */
export interface BlockBundle {
    hash: string;
    author: string;
    height: number;
    stateSnapshotHash: string;
    encodedSignedBlock: string;
    encodedBlockConfirmation: string;
    timestamp: number;
    onChainTimestamp: number | null;
    confirmationSignatures: string[];
    confirmationSignerAddresses: string[];
}

/**
 * Projection of this peer's own state proof (AgreementManager.buildStateProof)
 * plus the chain's verdicts on it (verifyMilestones from the chain's anchor,
 * isMilestoneFinal).
 */
export interface StateProofVerification {
    /** The block height the proof reaches (a cut of the kept unfinalized tail below the tip). */
    blockHeight: number;
    milestoneCount: number;
    /** Height of the proof's latest block, or null for an empty proof. */
    latestProofHeight: number | null;
    /** Per milestone: the block height each of its confirmations covers. */
    milestoneConfirmationHeights: number[][];
    /** The walk evidence's snapshot per milestone, as the builder supplies it. */
    milestoneSnapshotHashes: string[];
    /** The chain's walk from its anchor accepts the proof. */
    verified: boolean;
    /** The chain walk's tail start in the last milestone (its length: no tail). */
    chainReplayBlockIndex: number;
    /** On-chain isMilestoneFinal for the first milestone from the construction anchor; null when no milestone. */
    isFinal: boolean | null;
    /** Snapshot hash isMilestoneFinal finalized; null when no milestone. */
    onChainFinalizedSnapshotHash: string | null;
    /** TS extractor: getLatestSnapshotFromStateProof. */
    latestSnapshotHash: string;
    /** The builder's final point: the anchor or the last threshold-proven snapshot. */
    finalizedSnapshotHash: string;
    /** The chain walk's start: the same-fork anchor, else the genesis. */
    startSnapshotHash: string;
    startHeight: number;
    genesisSnapshotHash: string;
}

/**
 * Read-only peer-state queries for the test harness. Every method returns a
 * serializable projection (status, hash, height, address) — never a live
 * `Block`/transport/profile instance, which cannot cross the runtime port.
 */
export class QueryRpcMethods extends ANetworkRpcMethods<QueryService> {
    constructor(transport: NetworkTransport, service: QueryService) {
        super(transport, service);
    }

    // ===== Identity / status =====

    /** The SDK's announced channel status: a staged sync's status only once it commits. */
    public async getStatus(): Promise<Status> {
        return this.p2pManager.p2pSigner.getChannelStatus();
    }

    public getLeaveChannelState() {
        return this.service.sm.leaveChannelService.state;
    }

    public getLeaveChannelWatchdogMs(): number {
        return config.LEAVE_CHANNEL_WATCHDOG_MS;
    }

    public getForceExit(): boolean {
        return this.service.storage.forceExit.getForceExit();
    }

    public getChannelId(): string {
        return this.service.sm.channelId as string;
    }

    public getStateChannelManagerAddress(): string {
        return String(this.service.sm.stateChannelManagerContract.target);
    }

    public getSignerAddress(): string {
        return this.service.sm.signerAddress as string;
    }

    /** Aggregated gas of the real-chain transactions this peer sent. */
    public getGasUsageTable() {
        return this.service.settledGasUsage();
    }

    public getLobbyAvailability() {
        return this.p2pManager.localRpc.lobbyMatchingService.getAvailability();
    }

    /** Ordinary lobby joins on `topic` that a leave has marked. */
    public getLeftLobbyJoinCount(topic: string): number {
        const normalizedTopic =
            this.p2pManager.localRpc.lobbyMatchingService.validateTopic(topic);
        return [...this.p2pManager.p2pSigner.lobbyJoins].filter(
            (join) => join.topic === normalizedTopic && join.left
        ).length;
    }

    public getJoinedHolepunchTopics(): string[] {
        return this.p2pManager.holepunch.topics.map(
            (topic) => `0x${topic.toString("hex")}`
        );
    }

    public getNegotiationAttempt(): {
        peerAddress: string;
        channelId: string;
        attemptNonce: string;
        selectorChallenge: string;
        advertiserChallenge: string;
        localOpeningSignatureIssued: boolean;
    } | null {
        const attempt =
            this.p2pManager.localRpc.openChannelNegotiationService.state
                .attempt;
        if (!attempt) return null;
        return {
            peerAddress: String(attempt.peerAddress),
            channelId: attempt.channelId,
            attemptNonce: attempt.attemptNonce,
            selectorChallenge: attempt.selectorChallenge,
            advertiserChallenge: attempt.advertiserChallenge,
            localOpeningSignatureIssued: attempt.localOpeningSignatureIssued
        };
    }

    public async isChannelOpen(channelId: string): Promise<boolean> {
        const [isOpen] =
            await this.service.sm.stateChannelManagerContract.isChannelOpen(
                channelId
            );
        return isOpen;
    }

    public async getOpenChannelIds(): Promise<string[]> {
        const count =
            await this.service.sm.stateChannelManagerContract.getOpenChannelCount();
        return (
            await this.service.sm.stateChannelManagerContract.getOpenChannelIds(
                0,
                count
            )
        ).map(String);
    }

    /** The open channels `participant` takes part in, on a chain other tests may use too. */
    public async getOpenChannelIdsOf(participant: string): Promise<string[]> {
        const contract = this.service.sm.stateChannelManagerContract;
        const channelIds = await this.getOpenChannelIds();
        const isTheirs = await Promise.all(
            channelIds.map(async (channelId) =>
                (await contract.getParticipants(channelId)).includes(
                    participant
                )
            )
        );
        return channelIds.filter((_, index) => isTheirs[index]);
    }

    public getForkId(): string {
        return this.service.sm.forkId as string;
    }

    public async getParticipants(): Promise<string[]> {
        return (
            await this.service.sm.diamondStateMachine.getParticipants()
        ).map((a) => String(a));
    }

    public async getOnChainParticipantUnion(): Promise<string[]> {
        return (
            await this.service.sm.membershipService.getOnChainParticipantUnion()
        ).map(String);
    }

    /** Pending inbound message blocks the next authored block would consume. */
    public getPendingInboundMessageBlockCount(forkId: ForkId): number {
        const sm = this.service.sm;
        const previous =
            sm.snapshotAssemblyService.getPreviousStateSnapshotOrThrow({
                forkId,
                height: sm.stateProof.getNextBlockHeight(forkId)
            });
        return sm.blockProductionService["getPendingInboundMessageBlocks"](
            previous
        ).length;
    }

    public async getOnChainThresholdSet(): Promise<string[]> {
        return (
            await this.service.sm.membershipService.getOnChainThresholdSet()
        ).map(String);
    }

    /** Participants slashed on-chain for this channel. */
    public async getOnChainSlashedParticipants(): Promise<string[]> {
        const sm = this.service.sm;
        return await sm.stateChannelManagerContract.getOnChainSlashedParticipants(
            sm.channelId
        );
    }

    public async getNextToWrite(): Promise<string> {
        return String(
            await this.service.sm.diamondStateMachine.getNextToWrite()
        );
    }

    /**
     * The fork's latest height and the next writer after it, read while no
     * block is applied: the live state machine runs ahead of the stored
     * height during a block's execution.
     */
    public getSettledNextWriter(
        forkId: ForkId
    ): Promise<{ height: BlockHeight | null; next: string }> {
        return this.service.sm.withMutex(async () => ({
            height: this.getLatestBlockHeight(forkId),
            next: await this.getNextToWrite()
        }));
    }

    /** Hash of the state the local state machine holds right now. */
    public async getLiveStateMachineStateHash(): Promise<Hash> {
        return hash(
            await this.service.sm.diamondStateMachine.getState()
        ) as Hash;
    }

    /** Whether the local state machine names this peer as the next writer. */
    public async isMyTurn(): Promise<boolean> {
        const sm = this.service.sm;
        return (
            (await sm.diamondStateMachine.getNextToWrite()) === sm.signerAddress
        );
    }

    // ===== Block / snapshot storage (projections only) =====

    public getLatestBlockHash(forkId: ForkId): Hash | null {
        return this.service.sm.stateProof.getTip(forkId)?.block.hash ?? null;
    }

    public getLatestBlockHeight(forkId: ForkId): BlockHeight | null {
        return this.service.sm.stateProof.getTip(forkId)?.block.height ?? null;
    }

    public getNextBlockHeight(forkId: ForkId): BlockHeight {
        return this.service.sm.stateProof.getNextBlockHeight(forkId);
    }

    /** Latest block's confirmation for `forkId`, encoded (`Type.BlockConfirmation`), or null. */
    public async getLatestBlockConfirmation(
        forkId: ForkId
    ): Promise<{ encodedBlockConfirmation: string } | null> {
        const struct =
            this.service.sm.stateProof.getTip(forkId)?.block
                .blockConfirmationStruct;
        return struct
            ? {
                  encodedBlockConfirmation: Codec.encode(
                      struct,
                      Type.BlockConfirmation
                  ) as string
              }
            : null;
    }

    /**
     * Latest-block sync state for `forkId`: tip hash/height, whether every
     * participant signed it, and signature/union counts (for sync diagnostics).
     */
    public getSyncTip(forkId: ForkId): {
        hash: string;
        height: number;
        finalized: boolean;
        signatures: number;
        union: number;
        stateHash: string;
    } | null {
        const stateProof = this.service.sm.stateProof;
        const tip = stateProof.getTip(forkId);
        if (!tip) return null;
        const { block, snapshot } = tip;
        return {
            hash: String(block.hash),
            height: Number(block.height),
            // block zero is implicitly final and signed by no one
            finalized: block.isGenesis || this.service.didEveryoneSign(block),
            signatures: block.allSignatures.size,
            union: stateProof.getParticipantsUnion(
                block.coordinates,
                block.stateSnapshotHash
            ).length,
            stateHash: String(snapshot.stateMachineStateHash)
        };
    }

    /** Hash of the block at `forkId:height`, or null if not stored. */
    public async getBlockHashAt(
        forkId: ForkId,
        height: BlockHeight
    ): Promise<string | null> {
        const block = this.service.sm.stateProof.getBlock(forkId, height);
        return block ? String(block.hash) : null;
    }

    public async getLatestBlockInfo(forkId: ForkId): Promise<{
        encodedBlock: string;
        hash: string;
        author: string;
        stateSnapshotHash: string;
    } | null> {
        const block = this.service.sm.stateProof.getTip(forkId)?.block;
        if (!block) return null;
        return {
            encodedBlock: Codec.encode(block.blockStruct, Type.Block) as string,
            hash: String(block.hash),
            author: String(block.author),
            stateSnapshotHash: String(block.stateSnapshotHash)
        };
    }

    /** Full serializable projection of the block at `forkId:height`, or null. */
    public async getBlockByHeight(
        forkId: ForkId,
        height: BlockHeight
    ): Promise<BlockBundle | null> {
        const block = this.service.sm.stateProof.getBlock(forkId, height);
        return block ? this.service.toBlockBundle(block) : null;
    }

    /** Full serializable projection of the block with `blockHash`, or null. */
    public async getBlockByHash(blockHash: Hash): Promise<BlockBundle | null> {
        const block = this.service.sm.stateProof.getBlock(blockHash);
        return block ? this.service.toBlockBundle(block) : null;
    }

    /** Latest block of `forkId` as a full serializable projection, or null. */
    public async getLatestBlockBundle(
        forkId: ForkId
    ): Promise<BlockBundle | null> {
        const block = this.service.sm.stateProof.getTip(forkId)?.block;
        return block ? this.service.toBlockBundle(block) : null;
    }

    // ===== AgreementManager queries =====

    public async getStateProofVerification(
        forkId: ForkId,
        blockHeight?: BlockHeight
    ): Promise<StateProofVerification | null> {
        return this.service.buildStateProofVerification(forkId, blockHeight);
    }

    public async getLatestSignedBlockByParticipant(
        forkId: ForkId,
        participant: Address
    ): Promise<{
        height: number;
        signatureRecoversToParticipant: boolean;
    } | null> {
        const result = this.service.findLatestSignedBlock(forkId, participant);
        if (!result) return null;
        return {
            height: Number(result.block.height),
            signatureRecoversToParticipant:
                result.block.signatureToAddress(result.signature) ===
                getChecksumAddress(participant)
        };
    }
    public didEveryoneSignBlockAt(
        forkId: ForkId,
        height: BlockHeight
    ): boolean | null {
        const block = this.service.sm.stateProof.getBlock(forkId, height);
        return block ? this.service.didEveryoneSign(block) : null;
    }
    public getParticipantChangeHeights(forkId: ForkId): BlockHeight[] {
        return this.service.getParticipantChangeHeights(forkId);
    }

    /** Whether this peer has blacklisted `evmAddress`. */
    public isBlacklisted(evmAddress: Address): boolean {
        return this.p2pManager.isBlacklisted(evmAddress);
    }

    /** Retry-tier strikes this peer recorded against `key` in this session. */
    public getStrikes(key: string): number {
        return this.p2pManager.profileManager.getStrikes(key);
    }

    /** Whether this peer has suspended `evmAddress` for this session. */
    public isSuspended(evmAddress: Address): boolean {
        return this.p2pManager.isSuspended(evmAddress);
    }

    /** Whether the block confirmation queue holds an entry for `blockHash`. */
    public isBlockQueued(blockHash: Hash): boolean {
        return (
            this.service.storage.queues.getQueuedEntry(blockHash) !== undefined
        );
    }

    public getSourceEligibility(source: Address) {
        return this.service.sm.membershipService.getCachedSourceEligibility(
            source
        );
    }

    /** Plain projection of the queued entry's source contributions. */
    public getQueuedRetention(blockHash: Hash) {
        const queues = this.service.storage.queues;
        const entry = queues.getQueuedEntry(blockHash);
        if (!entry) return null;
        return {
            firstSeenAt: entry.firstSeenAt,
            onChainTimestamp: entry.block.onChainTimestamp ?? null,
            confirmationSignatures: entry.block.confirmationSignatures.size,
            retainedSignatures: new Set(
                [...entry.sourcesToSignatures.values()].flatMap((values) => [
                    ...values
                ])
            ).size,
            sourceCount: entry.sourcesToSignatures.size,
            perSource: [...entry.sourcesToSignatures].map(
                ([source, values]) => ({ source, count: values.size })
            ),
            maxChannelParticipants: queues.maxChannelParticipants
        };
    }

    /**
     * Decode the top block of a dispute state proof: whether it has a block and
     * that block's height (`transactionCnt`).
     */
    public async getStateProofTopBlockHeight(
        encodedStateProof: string
    ): Promise<{ hasBlock: boolean; height: number | null }> {
        const block =
            this.service.sm.agreementManager.getLatestBlockFromStateProof(
                Codec.decode(encodedStateProof, Type.StateProof)
            );
        return {
            hasBlock: block !== undefined,
            height: block !== undefined ? Number(block.height) : null
        };
    }

    /** On-chain dispute commitment hashes in `forkId`'s dispute window. */
    public async getDisputeWindowCommitments(
        forkId: ForkId
    ): Promise<string[]> {
        const windows =
            await this.service.sm.stateChannelManagerContract.getDisputeWindows(
                this.service.sm.channelId,
                [forkId]
            );
        const window = windows[0];
        if (!window) return [];
        return window.evidence.disputeCommitments.map(String);
    }

    /** Encoded (`Type.StateSnapshot`) snapshot with `snapshotHash`, or null. */
    public async getStateSnapshotStructByHash(
        snapshotHash: Hash
    ): Promise<{ encodedSnapshot: string } | null> {
        const struct = this.service.sm.stateProof
            .getSnapshot(snapshotHash)
            ?.toStruct();
        return struct
            ? {
                  encodedSnapshot: Codec.encode(
                      struct,
                      Type.StateSnapshot
                  ) as string
              }
            : null;
    }

    /** Encoded (`Type.MessageBlock`) inbound message block, or null. */
    public getInboundMessageBlock(
        messageBlockHash: Hash
    ): { encodedMessageBlock: string } | null {
        const block =
            this.service.storage.inboundMessages.getMessageBlock(
                messageBlockHash
            );
        return block
            ? {
                  encodedMessageBlock: Codec.encode(
                      block,
                      Type.MessageBlock
                  ) as string
              }
            : null;
    }

    /** Encoded (`Type.MessageBlock`) outbound message block, or null. */
    public getOutboundMessageBlock(
        messageBlockHash: Hash
    ): { encodedMessageBlock: string } | null {
        const block =
            this.service.storage.outboundMessages.getMessageBlock(
                messageBlockHash
            );
        return block
            ? {
                  encodedMessageBlock: Codec.encode(
                      block,
                      Type.MessageBlock
                  ) as string
              }
            : null;
    }

    /** Outbound message head (hash + height), or null before any block. */
    public getOutboundHead(): { hash: Hash; height: number } | null {
        return this.service.messageHead(this.service.storage.outboundMessages);
    }

    /** Encoded (`Type.MessageBlock`) outbound message blocks in range. */
    public getOutboundMessageBlocksInRange(options: {
        upperBlockHash: string;
        lowerBlockHash: string;
    }): { encodedMessageBlocks: string[] } {
        return {
            encodedMessageBlocks: this.service.storage.outboundMessages
                .getMessageBlocksInRange(options)
                .map((b) => Codec.encode(b, Type.MessageBlock) as string)
        };
    }

    /** Encoded (`Type.StateSnapshot`) snapshot at `forkId:height`, or null. */
    public async getStateSnapshotStructAt(
        forkId: ForkId,
        height: BlockHeight
    ): Promise<{ encodedSnapshot: string } | null> {
        const struct = this.service.snapshotAt(forkId, height)?.toStruct();
        return struct
            ? {
                  encodedSnapshot: Codec.encode(
                      struct,
                      Type.StateSnapshot
                  ) as string
              }
            : null;
    }

    /** Encoded state-machine state for `stateHash`, or null. */
    public getStateMachineState(stateHash: Hash): string | null {
        return (
            (this.service.sm.stateProof.getFullState(stateHash) as
                | string
                | undefined) ?? null
        );
    }

    public getInboundLatestHeight(): number | null {
        return (
            this.service.messageHead(this.service.storage.inboundMessages)
                ?.height ?? null
        );
    }

    /** Number of distinct state snapshots stored. */
    public getSnapshotCount(): number {
        // Reads the store's private index (no public count accessor).
        return this.service.storage.stateSnapshots["snapshotsByHash"].size;
    }

    /**
     * All host-side inputs a (Byzantine) block builder needs: head height, head
     * hash, head snapshot hash, head timestamp, pending inbound coordinates, and
     * the host clock. Lets the harness assemble arbitrary blocks client-side and
     * only round-trip to the host for signing/broadcast.
     */
    public getBlockBuildingContext(forkId: ForkId): BlockBuildingContext {
        const stateProof = this.service.sm.stateProof;
        const nextBlockHeight = stateProof.getNextBlockHeight(forkId);
        const latestBlock = stateProof.getTip(forkId)?.block;
        const previousSnapshot = stateProof.getPrevious({
            forkId,
            height: nextBlockHeight
        }).snapshot;
        return {
            nextBlockHeight,
            previousBlockHash: String(
                this.service.previousBlockHash(forkId, nextBlockHeight)
            ),
            stateSnapshotHash: String(this.service.stateSnapshotHash(forkId)),
            latestBlockTimestamp: latestBlock
                ? Number(latestBlock.timestamp)
                : null,
            latestInboundMessageBlockHash: String(
                previousSnapshot?.latestInboundMessageBlockHash ??
                    ethers.ZeroHash
            ),
            latestInboundMessageBlockHeight: String(
                previousSnapshot?.latestInboundMessageBlockHeight ?? 0n
            ),
            currentTimestamp: Clock.getTimeInSeconds()
        };
    }

    /** On-chain timestamp of the stored calldata for a block, or null. */
    public getBlockCalldataTimestamp(
        forkId: ForkId,
        height: BlockHeight,
        blockAuthor: Address
    ): number | null {
        return (
            this.service.storage.blockCalldata.getBlockCalldata(
                forkId,
                height,
                blockAuthor
            )?.onChainTimestamp ?? null
        );
    }

    /** The peer's protocol clock in seconds (chain-adjusted, not wall clock). */
    public getClockTimeInSeconds(): number {
        return Clock.getTimeInSeconds();
    }

    /** The state snapshot the peer reads from the chain through its own provider, encoded (`Type.StateSnapshot`). */
    public async getChainStateSnapshotStruct(): Promise<{
        encodedSnapshot: string;
    }> {
        const snapshot =
            await this.service.sm.stateChannelManagerContract.getStateSnapshot(
                this.service.sm.channelId
            );
        return {
            encodedSnapshot: Codec.encode(
                StateSnapshot.from(snapshot).toStruct(),
                Type.StateSnapshot
            ) as string
        };
    }

    public getGenesisSnapshotHash(forkId: ForkId): Hash | null {
        return this.service.sm.stateProof.getGenesis(forkId)?.hash ?? null;
    }

    public getGenesisSnapshotTimestamp(forkId: ForkId): number | null {
        return this.service.sm.stateProof.getGenesis(forkId)?.timestamp ?? null;
    }

    /** Height of the head `forkId`'s dispute window reduces to; null when the window is not readable locally. */
    public async getReducedHeadHeight(forkId: ForkId): Promise<number | null> {
        return (await this.service.reduceWindow(forkId))?.reducedHeight ?? null;
    }

    /**
     * `AgreementManager.getReduceData` over `forkId`'s reduced window: the
     * applied inbound run's length (null for no reduce data) or the throw.
     */
    public async probeReduceData(forkId: ForkId) {
        const window = await this.service.reduceWindow(forkId);
        if (!window)
            throw new Error("expected a locally readable dispute window");
        let threw = "";
        let blockCount: number | null = null;
        try {
            const sm = this.service.sm;
            const reduceData = await sm.agreementManager.getReduceData(
                forkId,
                window.reducedOutput
            );
            blockCount = reduceData
                ? reduceData.inboundMessageBlocks.length
                : null;
        } catch (e) {
            threw = e instanceof Error ? e.message : String(e);
        }
        return {
            threw,
            blockCount,
            disputeCount: window.disputes.length,
            reducedHeight: window.reducedHeight
        };
    }

    /** The fork this peer's reduction of `forkId` installed, or null when it has not completed one. */
    public getCompletedReductionForkId(forkId: ForkId): Promise<ForkId | null> {
        return this.service.getCompletedReductionForkId(forkId);
    }

    /**
     * Hash of the head block of `forkId` (block zero at the fork genesis), or
     * of the retained block below `height` when provided.
     */
    public getPreviousBlockHash(forkId: ForkId, height?: BlockHeight): Hash {
        return this.service.previousBlockHash(forkId, height);
    }

    /**
     * State-snapshot hash to build the next block on top of: the head block's
     * snapshot hash, else the fork's genesis snapshot hash.
     */
    public getStateSnapshotHash(forkId: ForkId): Hash {
        return this.service.stateSnapshotHash(forkId);
    }

    /**
     * Hash of the latest state-machine state held for `forkId`, or null for a
     * fork not held.
     */
    public getLatestStateMachineStateHash(forkId: ForkId): Hash | null {
        return this.service.latestStateMachineStateHash(forkId);
    }

    // ===== Network queries =====

    public getOpenConnectionCount(): number {
        return this.p2pManager.openConnections.length;
    }

    /** EVM addresses of the peers this peer currently has open connections to. */
    public getConnectedPeerAddresses(): string[] {
        const addresses: string[] = [];
        for (const transport of this.p2pManager.openConnections) {
            const profile =
                this.p2pManager.profileManager.getProfileByTransport(transport);
            if (profile?.evmAddress) addresses.push(String(profile.evmAddress));
        }
        return addresses;
    }

    public getPreferredTransportType(evmAddress: Address): number | null {
        return (
            this.p2pManager.profileManager.getTransportByEvmAddress(evmAddress)
                ?.transportType ?? null
        );
    }

    public isConnectedTo(evmAddress: Address): boolean {
        const target = String(evmAddress).toLowerCase();
        return this.getConnectedPeerAddresses().some(
            (a) => a.toLowerCase() === target
        );
    }

    // ===== Storage assertion reads (test harness) =====

    /** Solidity proof-type (as string) of the latest fraud proof stored against a peer. */
    public getFraudProofType(participantAddress: Address): string | null {
        const fp = this.service.storage.fraudProofs
            .getFraudProofsForParticipant(String(participantAddress))
            .at(-1);
        return fp ? String(fp.proofType) : null;
    }

    /** Solidity proof-types (as strings) of all stored dispute fraud proofs. */
    public getDisputeFraudProofTypes(): string[] {
        return this.service.storage.disputeFraudProofs
            .getDisputeFraudProofs()
            .map((p) => String(p.proofType));
    }

    /** Proof type and accused disputer of every stored dispute fraud proof. */
    public getDisputeFraudProofAccusations(): {
        proofType: string;
        participant: string;
    }[] {
        return this.service.storage.disputeFraudProofs
            .getDisputeFraudProofs()
            .map((p) => ({
                proofType: String(p.proofType),
                // a dispute fraud proof slashes its disputer alone
                participant: String((p.slashes as Address[])[0])
            }));
    }

    public getTimeout(
        forkId: ForkId
    ): { isForced: boolean; participant: string } | null {
        const t = this.service.storage.timeout.getTimeout(forkId);
        return t
            ? { isForced: t.isForced, participant: String(t.participant) }
            : null;
    }

    /** The stored dispute for `disputeHash`, encoded, or null. */
    public getDispute(disputeHash: Hash): { encodedDispute: string } | null {
        const dispute = this.service.storage.disputes.getDispute(disputeHash);
        return dispute
            ? { encodedDispute: Codec.encode(dispute, Type.Dispute) as string }
            : null;
    }

    public didIDispute(forkId: ForkId): boolean {
        return this.service.storage.disputes.didIDispute(forkId);
    }

    public hasDisputeConfirmation(disputeHash: Hash): boolean {
        return !!this.service.storage.disputes.getDisputeConfirmation(
            disputeHash
        );
    }

    public getDisputeConfirmationHashes(): string[] {
        // Reads the storage's private map (no public hash-listing accessor).
        const disputes = this.service.storage.disputes as unknown as {
            disputes: Map<string, unknown>;
        };
        return Array.from(disputes.disputes.keys());
    }

    public getLatestInboundMessageHash(): string | null {
        const head = this.service.messageHead(
            this.service.storage.inboundMessages
        );
        return head && String(head.hash);
    }

    /**
     * Verify the full stored block→snapshot→state→message-block chain at
     * `forkId:height` exists; returns the block hash or a reason it is missing.
     */
    public assertStoredBlockChain(
        forkId: ForkId,
        height: BlockHeight
    ): { ok: true; blockHash: string } | { ok: false; reason: string } {
        const storage = this.service.storage;
        const proof = this.service.sm.stateProof;
        const block = proof.getBlock(forkId, height);
        if (!block) {
            return { ok: false, reason: `no persisted block` };
        }
        const snapshot = proof.getSnapshot(block.stateSnapshotHash);
        if (!snapshot) {
            return {
                ok: false,
                reason: `missing state snapshot ${block.stateSnapshotHash}`
            };
        }
        if (!proof.getFullState(snapshot.stateMachineStateHash)) {
            return {
                ok: false,
                reason: `missing state machine state ${snapshot.stateMachineStateHash}`
            };
        }
        for (const messageBlock of block.messageBlocks) {
            const messageBlockHash = hash(
                Codec.encode(messageBlock, Type.MessageBlock)
            ) as Hash;
            if (!storage.inboundMessages.getMessageBlock(messageBlockHash)) {
                return {
                    ok: false,
                    reason: `missing inbound message block ${messageBlockHash}`
                };
            }
        }
        if (
            snapshot.latestInboundMessageBlockHash !== ethers.ZeroHash &&
            !storage.inboundMessages.getMessageBlock(
                snapshot.latestInboundMessageBlockHash
            )
        ) {
            return {
                ok: false,
                reason: `missing inbound message block ${snapshot.latestInboundMessageBlockHash}`
            };
        }
        if (
            snapshot.latestOutboundMessageBlockHash !== ethers.ZeroHash &&
            !storage.outboundMessages.getMessageBlock(
                snapshot.latestOutboundMessageBlockHash
            )
        ) {
            return {
                ok: false,
                reason: `missing outbound message block ${snapshot.latestOutboundMessageBlockHash}`
            };
        }
        return { ok: true, blockHash: String(block.hash) };
    }

    /**
     * True if there is no live transport toward `otherAddress`, or it is closed.
     * Replaces harness-side `transport.isClosed` checks.
     */
    public isTransportClosed(otherAddress: Address): boolean {
        const transport =
            this.p2pManager.profileManager.getTransportByEvmAddress(
                otherAddress
            );
        return !transport || transport.isClosed;
    }
}

export default QueryRpcMethods;
