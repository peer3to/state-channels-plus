// @spec-test-coverage-ignore: typed Math Byzantine harness actions exercised by mapped dispute and fraud-proof declarations
import { ForkId, Bytes, Hash } from "@/types/types";
import type { Logger } from "@/utils";
import { Codec, hash, Type } from "@/utils";
import type MathPeerTestHarness from "@test/fixtures/MathPeerTestHarness";
import { ByzantineActions } from "@test/harness/actions/ByzantineActions";
import type {
    ForgedSnapshotBuild,
    ForgeSubmitterSnapshotMutate
} from "@test/harness/actions/DisputeTamperingActions";
import type { TestPeer } from "@test/harness/core/types";
import type { MathStateMachine } from "@typechain-types";
import {
    BlockStruct,
    TransactionStruct,
    MessageBlockStruct,
    MessageStruct,
    BalanceStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ethers, ZeroHash } from "ethers";

/** Serializable result of a relocated, host-signed Byzantine block submission. */
export type SubmittedBlock = { hash: string; height: number };

export class MathByzantineActions extends ByzantineActions {
    protected override harness!: MathPeerTestHarness;

    constructor(harness: MathPeerTestHarness, logger: Logger) {
        super(harness, logger);
    }

    private encodeMathAdd(peer: TestPeer, value: number = 1): Bytes {
        return (
            peer.contractInstance as MathStateMachine
        ).interface.encodeFunctionData("add", [value]) as Bytes;
    }

    /** Sign + broadcast a harness-assembled block on the peer's host. */
    private submit(
        peer: ReturnType<MathPeerTestHarness["getPeer"]>,
        blockStruct: BlockStruct
    ): Promise<SubmittedBlock> {
        return this.harness
            .control(peer)
            .byzantine.signAndBroadcastBlock(
                Codec.encode(blockStruct, Type.Block) as string
            )
            .request();
    }

    async submitInvalidStateTransitionBlock(
        peerIndex: number,
        options?: {
            forkId?: ForkId;
            transactionData?: Bytes;
            wrongStateSnapshotHash?: Hash;
        }
    ): Promise<SubmittedBlock> {
        const peer = this.harness.getPeer(peerIndex);
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: peerIndex
        });
        const forkId = options?.forkId || this.harness.activeForkId!;

        const ctx = await this.harness
            .control(peer)
            .query.getBlockBuildingContext(forkId)
            .request();

        const transactionData =
            options?.transactionData ?? this.encodeMathAdd(peer);

        // height 0 has no predecessor timestamp
        const timestamp =
            ctx.latestBlockTimestamp !== null
                ? BigInt(
                      Math.max(ctx.currentTimestamp, ctx.latestBlockTimestamp)
                  )
                : BigInt(ctx.currentTimestamp);

        const transaction: TransactionStruct = {
            header: {
                channelId: this.harness.channelId!,
                participant: peer.address,
                forkId,
                transactionCnt: BigInt(ctx.nextBlockHeight),
                timestamp
            },
            body: { data: transactionData }
        };

        const blockStruct: BlockStruct = {
            transaction,
            stateSnapshotHash:
                options?.wrongStateSnapshotHash || (ZeroHash as Hash),
            previousBlockHash: ctx.previousBlockHash,
            inboundHeight: BigInt(ctx.latestInboundMessageBlockHeight),
            messageBlocks: []
        };

        const result = await this.submit(peer, blockStruct);
        this.logger.info(
            `Invalid state transition block broadcasted by peer ${peerIndex} (height=${result.height})`
        );
        return result;
    }

    /**
     * The peer's next block calls a view and commits the snapshot of the
     * unchanged state: only the missing state change makes it invalid.
     */
    async submitUnchangedStateBlock(
        peerIndex: number
    ): Promise<SubmittedBlock> {
        const peer = this.harness.getPeer(peerIndex);
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: peerIndex
        });
        const forkId = this.harness.activeForkId!;
        const ctx = await this.harness
            .control(peer)
            .query.getBlockBuildingContext(forkId)
            .request();
        const timestamp = Math.max(
            ctx.currentTimestamp,
            ctx.latestBlockTimestamp ?? 0
        );
        const stateSnapshotHash = await this.harness
            .control(peer)
            .byzantine.unchangedStateSnapshotHash(forkId, timestamp)
            .request();
        return this.submit(peer, {
            transaction: {
                header: {
                    channelId: this.harness.channelId!,
                    participant: peer.address,
                    forkId,
                    transactionCnt: BigInt(ctx.nextBlockHeight),
                    timestamp: BigInt(timestamp)
                },
                body: {
                    data: (
                        peer.contractInstance as MathStateMachine
                    ).interface.encodeFunctionData("getSum")
                }
            },
            stateSnapshotHash,
            previousBlockHash: ctx.previousBlockHash,
            inboundHeight: BigInt(ctx.latestInboundMessageBlockHeight),
            messageBlocks: []
        });
    }

    async submitForgedInboundMessageBlock(
        peerIndex: number,
        options?: {
            forkId?: ForkId;
        }
    ): Promise<SubmittedBlock> {
        const peer = this.harness.getPeer(peerIndex);
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: peerIndex
        });
        const forkId = options?.forkId || this.harness.activeForkId!;

        const ctx = await this.harness
            .control(peer)
            .query.getBlockBuildingContext(forkId)
            .request();

        const latestInboundHeight = BigInt(ctx.latestInboundMessageBlockHeight);
        const forgedInboundHeight = latestInboundHeight + 1n;

        const forgedMessage: MessageStruct = {
            messageType: ethers.hexlify(ethers.randomBytes(32)) as Bytes,
            participant: peer.address,
            balance: { amount: 1n, data: "0x" },
            data: ethers.hexlify(ethers.randomBytes(32)) as Bytes
        };

        const totalBalance: BalanceStruct = {
            amount: forgedMessage.balance.amount,
            data: "0x"
        };

        const forgedMessageBlock: MessageBlockStruct = {
            previousBlockHash:
                ctx.latestInboundMessageBlockHash || (ZeroHash as Hash),
            blockHeight: forgedInboundHeight,
            messages: [forgedMessage],
            totalBalance,
            timestamp: BigInt(ctx.currentTimestamp)
        };

        const transactionData = this.encodeMathAdd(peer);
        const blockTimestampBase =
            ctx.latestBlockTimestamp !== null
                ? Math.max(ctx.currentTimestamp, ctx.latestBlockTimestamp)
                : ctx.currentTimestamp;

        const transaction: TransactionStruct = {
            header: {
                channelId: this.harness.channelId!,
                participant: peer.address,
                forkId,
                transactionCnt: BigInt(ctx.nextBlockHeight),
                timestamp: BigInt(blockTimestampBase)
            },
            body: { data: transactionData }
        };

        const blockStruct: BlockStruct = {
            transaction,
            stateSnapshotHash: ctx.stateSnapshotHash,
            previousBlockHash: ctx.previousBlockHash,
            inboundHeight: forgedMessageBlock.blockHeight,
            messageBlocks: [forgedMessageBlock]
        };

        const result = await this.submit(peer, blockStruct);
        this.logger.info(
            `Peer ${peerIndex} broadcasting forged inbound message block at height ${result.height}`,
            { forkId }
        );
        return result;
    }

    async invalidTransitionFromNext(): Promise<void> {
        const forkId = this.harness.activeForkId;
        if (!forkId) {
            throw new Error("No active fork ID - channel must be opened first");
        }

        const maliciousPeer = await this.harness.query.getNextPeerToWrite();
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: maliciousPeer.index
        });
        await this.submitInvalidStateTransitionBlock(maliciousPeer.index, {
            forkId
        });
    }

    async forgedInboundMessageFromNext(): Promise<void> {
        const forkId = this.harness.activeForkId;
        if (!forkId) {
            throw new Error("No active fork ID - channel must be opened first");
        }

        const maliciousPeer = await this.harness.query.getNextPeerToWrite();
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: maliciousPeer.index
        });
        await this.submitForgedInboundMessageBlock(maliciousPeer.index, {
            forkId
        });
    }

    async submitInvalidTransactionDataBlock(
        peerIndex: number,
        options?: {
            forkId?: ForkId;
        }
    ): Promise<SubmittedBlock> {
        const peer = this.harness.getPeer(peerIndex);
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: peerIndex
        });
        const forkId = options?.forkId || this.harness.activeForkId!;

        const ctx = await this.harness
            .control(peer)
            .query.getBlockBuildingContext(forkId)
            .request();
        if (ctx.latestBlockTimestamp === null) {
            throw new Error(`No block found for fork ${forkId}`);
        }

        const malformedData = "0x1234567890abcdef";
        const transaction: TransactionStruct = {
            header: {
                channelId: this.harness.channelId!,
                participant: peer.address,
                forkId,
                transactionCnt: BigInt(ctx.nextBlockHeight),
                timestamp: BigInt(
                    Math.max(ctx.currentTimestamp, ctx.latestBlockTimestamp)
                )
            },
            body: {
                data: malformedData as Bytes
            }
        };

        // Declared snapshot hash is a real (valid) state computed host-side, but
        // the block body carries malformed calldata.
        const validEncodedData = this.encodeMathAdd(peer);
        const { success, stateSnapshotHash } = await this.harness
            .control(peer)
            .byzantine.applyTransactionStateHash(
                Codec.encode(
                    {
                        ...transaction,
                        body: {
                            data: validEncodedData
                        }
                    },
                    Type.Transaction
                ) as string
            )
            .request();
        if (!success) {
            throw new Error("Failed to compute valid state for fraud block");
        }

        const blockStruct: BlockStruct = {
            transaction,
            stateSnapshotHash,
            previousBlockHash: ctx.previousBlockHash,
            inboundHeight: BigInt(ctx.latestInboundMessageBlockHeight),
            messageBlocks: []
        };

        const result = await this.submit(peer, blockStruct);
        this.logger.info(
            `Peer ${peerIndex} creating invalid transaction data block: height=${result.height}`
        );
        return result;
    }

    async submitBrokenInboundChainBlock(
        peerIndex: number,
        options?: {
            forkId?: ForkId;
        }
    ): Promise<SubmittedBlock> {
        const peer = this.harness.getPeer(peerIndex);
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: peerIndex
        });
        const forkId = options?.forkId || this.harness.activeForkId!;

        const ctx = await this.harness
            .control(peer)
            .query.getBlockBuildingContext(forkId)
            .request();
        if (ctx.latestBlockTimestamp === null) {
            throw new Error(`No block found for fork ${forkId}`);
        }

        const transactionData = this.encodeMathAdd(peer);
        const transaction: TransactionStruct = {
            header: {
                channelId: this.harness.channelId!,
                participant: peer.address,
                forkId,
                transactionCnt: BigInt(ctx.nextBlockHeight),
                timestamp: BigInt(
                    Math.max(ctx.currentTimestamp, ctx.latestBlockTimestamp)
                )
            },
            body: { data: transactionData }
        };

        const brokenMessageBlock: MessageBlockStruct = {
            previousBlockHash: ethers.keccak256(
                ethers.toUtf8Bytes("fake_hash")
            ),
            blockHeight: ctx.nextBlockHeight,
            messages: [],
            totalBalance: { amount: 0n, data: "0x" } as BalanceStruct,
            timestamp: BigInt(ctx.currentTimestamp)
        };

        const blockStruct: BlockStruct = {
            transaction,
            stateSnapshotHash: ethers.ZeroHash as Hash,
            previousBlockHash: ctx.previousBlockHash,
            inboundHeight: brokenMessageBlock.blockHeight,
            messageBlocks: [brokenMessageBlock]
        };

        const result = await this.submit(peer, blockStruct);
        this.logger.info(
            `Peer ${peerIndex} creating broken inbound chain block: height=${result.height}`
        );
        return result;
    }

    async submitWrongGenesisBlock(
        peerIndex: number,
        options?: {
            forkId?: ForkId;
        }
    ): Promise<SubmittedBlock> {
        const peer = this.harness.getPeer(peerIndex);
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: peerIndex
        });
        const forkId = options?.forkId || this.harness.activeForkId!;

        const ctx = await this.harness
            .control(peer)
            .query.getBlockBuildingContext(forkId)
            .request();

        const wrongPreviousBlockHash = hash(
            ethers.toUtf8Bytes("wrong_genesis_hash")
        ) as Hash;
        const transactionData = this.encodeMathAdd(peer);

        const transaction: TransactionStruct = {
            header: {
                channelId: this.harness.channelId!,
                participant: peer.address,
                forkId,
                // block one: WrongGenesis judges the first produced block
                transactionCnt: 1n,
                timestamp: BigInt(ctx.currentTimestamp)
            },
            body: { data: transactionData }
        };

        const blockStruct: BlockStruct = {
            transaction,
            stateSnapshotHash: ZeroHash as Hash,
            previousBlockHash: wrongPreviousBlockHash,
            inboundHeight: BigInt(ctx.latestInboundMessageBlockHeight),
            messageBlocks: []
        };

        const result = await this.submit(peer, blockStruct);
        this.logger.info(
            `Peer ${peerIndex} broadcasting wrong genesis block: height=${result.height}`,
            { forkId }
        );
        return result;
    }

    async submitUnexpectedNextLeaderBlock(
        peerIndex: number,
        options?: {
            forkId?: ForkId;
        }
    ): Promise<SubmittedBlock> {
        const peer = this.harness.getPeer(peerIndex);
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: peerIndex
        });
        const forkId = options?.forkId || this.harness.activeForkId!;

        const ctx = await this.harness
            .control(peer)
            .query.getBlockBuildingContext(forkId)
            .request();
        if (ctx.latestBlockTimestamp === null) {
            throw new Error(`No block found for fork ${forkId}`);
        }

        const transactionData = this.encodeMathAdd(peer);
        const transaction: TransactionStruct = {
            header: {
                channelId: this.harness.channelId!,
                participant: peer.address,
                forkId,
                transactionCnt: BigInt(ctx.nextBlockHeight),
                timestamp: BigInt(
                    Math.max(ctx.currentTimestamp, ctx.latestBlockTimestamp)
                )
            },
            body: { data: transactionData }
        };

        const blockStruct: BlockStruct = {
            transaction,
            stateSnapshotHash: ZeroHash as Hash,
            previousBlockHash: ctx.previousBlockHash,
            inboundHeight: BigInt(ctx.latestInboundMessageBlockHeight),
            messageBlocks: []
        };

        const result = await this.submit(peer, blockStruct);
        this.logger.info(
            `Peer ${peerIndex} submitting unexpected-next-leader block: height=${result.height}`,
            { forkId }
        );
        return result;
    }

    async submitInvalidTimestampBlock(
        peerIndex: number,
        options?: {
            forkId?: ForkId;
        }
    ): Promise<SubmittedBlock> {
        const peer = this.harness.getPeer(peerIndex);
        this.harness.contextApi.markMaliciousPeer({
            maliciousPeerIndex: peerIndex
        });
        const forkId = options?.forkId || this.harness.activeForkId!;

        const ctx = await this.harness
            .control(peer)
            .query.getBlockBuildingContext(forkId)
            .request();
        if (ctx.latestBlockTimestamp === null) {
            throw new Error(`No block found for fork ${forkId}`);
        }

        const transactionData = this.encodeMathAdd(peer);
        const invalidTimestamp = BigInt(ctx.latestBlockTimestamp) - 1000n;

        const transaction: TransactionStruct = {
            header: {
                channelId: this.harness.channelId!,
                participant: peer.address,
                forkId,
                transactionCnt: BigInt(ctx.nextBlockHeight),
                timestamp: invalidTimestamp
            },
            body: { data: transactionData }
        };

        const blockStruct: BlockStruct = {
            transaction,
            stateSnapshotHash: ethers.ZeroHash as Hash,
            previousBlockHash: ctx.previousBlockHash,
            inboundHeight: BigInt(ctx.latestInboundMessageBlockHeight),
            messageBlocks: []
        };

        const result = await this.submit(peer, blockStruct);
        this.logger.info(
            `Peer ${peerIndex} creating invalid timestamp block: height=${result.height}, timestamp=${invalidTimestamp}`
        );
        return result;
    }

    /** Posts the forged snapshot signed by every peer; returns what it posted. */
    async postFraudulentSnapshot(options: {
        mutate: ForgeSubmitterSnapshotMutate;
        poster?: number;
    }): Promise<ForgedSnapshotBuild> {
        const poster = options.poster ?? 0;

        const forgedSnapshot = await this.harness.tamper.buildForgedSnapshot(
            poster,
            options.mutate
        );
        await this.postForgedSnapshot(forgedSnapshot, poster);
        return forgedSnapshot;
    }

    /** Posts a snapshot `tamper.buildForgedSnapshot` built. */
    async postForgedSnapshot(
        forgedSnapshot: ForgedSnapshotBuild,
        poster: number
    ): Promise<void> {
        // buildForgedSnapshot signs the forged block with every harness peer.
        // They are colluding signers, so host errors from those peers are
        // expected Byzantine errors rather than failures of the honest path.
        for (const peer of this.harness.peers) {
            this.harness.contextApi.markMaliciousPeer({
                maliciousPeerIndex: peer.index
            });
        }

        const outboundBlocks: MessageBlockStruct[] = forgedSnapshot.mutated
            .outboundMessageBlock
            ? [forgedSnapshot.mutated.outboundMessageBlock]
            : [];

        const submitter = this.harness.getPeer(poster);
        const channelManager =
            submitter.p2pInstance.stateChannelManagerContract;
        const callData = channelManager.interface.encodeFunctionData(
            "updateStateSnapshotSameFork",
            [
                this.harness.channelId,
                [
                    {
                        blockConfirmations: [
                            forgedSnapshot.forgedBlock.blockConfirmationStruct
                        ]
                    }
                ],
                [forgedSnapshot.forgedSnapshot.toStruct()],
                outboundBlocks
            ]
        );
        const tx = await channelManager.multicall([callData]);
        await tx.wait();
    }
}
