// @spec-test-coverage-ignore: authenticated raw-RPC controls exercised by mapped lobby E2E declarations

import type {
    ByzantineService,
    LobbyRawMethod,
    NegotiationRawMethod,
    RawRequestOutcome
} from "./ByzantineService";
import { onDoubleSignature } from "@/cache";
import Clock from "@/Clock";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import type RpcHandler from "@/rpc/network/RpcHandler";
import type Rpc from "@/rpc/Rpc";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { Bytes, ForkId, Hash, BlockHeight } from "@/types/types";
import { Codec, Type, hash } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import { SignatureUtils } from "@/utils/SignatureUtils";
import type {
    BlockStruct,
    SignedBlockStruct,
    TransactionStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ethers } from "ethers";

/**
 * Byzantine block-submission faults, executed host-side. Only public endpoints
 * live here (every method is routable by name at runtime); shared accessors and
 * helpers are on {@link ByzantineService}.
 */
export class ByzantineRpcMethods extends ANetworkRpcMethods<ByzantineService> {
    constructor(transport: NetworkTransport, service: ByzantineService) {
        super(transport, service);
    }

    /**
     * Sign a harness-assembled block with this peer's signer and broadcast it as
     * a block confirmation. Block assembly (incl. app-specific calldata) stays
     * client-side; only signing/broadcast needs the host.
     */
    public async signAndBroadcastBlock(
        encodedBlock: string
    ): Promise<{ hash: string; height: number }> {
        const block = await Block.fromBlockStruct(
            Codec.decode(encodedBlock, Type.Block),
            this.service.sm.signer
        );
        this.p2pManager.remoteRpc.stateTransitionService
            .onBlockConfirmation(block.blockConfirmationStruct)
            .broadcast();
        return { hash: String(block.hash), height: Number(block.height) };
    }

    /**
     * Start disposing this peer's P2PManager without awaiting it, recover each
     * signature over the encoded message through the SDK's signer recovery in
     * the same synchronous step, read the blacklist, then finish disposal.
     * `managerReports` counts the double signatures this manager's own
     * listener heard, `otherListenerReports` those a listener registered next
     * to it heard: disposal removes the manager's listener alone.
     */
    public async recoverDuringDisposal(
        encodedMessage: string,
        signatures: string[]
    ) {
        const p2pManager = this.p2pManager;
        const handleReport = p2pManager["onDoubleSignature"].bind(p2pManager);
        let managerReports = 0;
        p2pManager["onDoubleSignature"] = (report) => {
            managerReports += 1;
            handleReport(report);
        };
        let otherListenerReports = 0;
        const unsubscribe = onDoubleSignature(() => {
            otherListenerReports += 1;
        });
        const disposal = p2pManager.dispose();
        const recovered = signatures.map((signature) =>
            String(SignatureUtils.getSignerAddress(encodedMessage, signature))
        );
        unsubscribe();
        const blacklisted = recovered.map((address) =>
            p2pManager.isBlacklisted(address)
        );
        await disposal;
        return {
            recovered,
            blacklisted,
            managerReports,
            otherListenerReports
        };
    }

    /**
     * Send a harness-crafted block confirmation as-is over the real
     * state-transition RPC. The receiver runs the actual src path, including
     * its transport-level side effects (disconnect/blacklist on rejection).
     */
    public async sendBlockConfirmation(
        encodedBlockConfirmation: string,
        targetEvmAddress: string
    ): Promise<boolean> {
        this.p2pManager.remoteRpc.stateTransitionService
            .onBlockConfirmation(
                Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
            )
            .sendOne(targetEvmAddress);
        return true;
    }

    /**
     * {@link sendBlockConfirmation} as a request (with a request id); settles
     * with the receiver's response: `ok`, or the error it returned (a guard
     * rejection, or the request timeout when no response came).
     */
    public async requestBlockConfirmation(
        encodedBlockConfirmation: string,
        targetEvmAddress: string
    ): Promise<{ ok: boolean; error?: string }> {
        const handler =
            this.p2pManager.remoteRpc.stateTransitionService.onBlockConfirmation(
                Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
            ) as unknown as RpcHandler;
        try {
            await handler.request(targetEvmAddress);
            return { ok: true };
        } catch (error) {
            return { ok: false, error: errorMessage(error) };
        }
    }

    /**
     * Apply a transaction against the live state machine and return the
     * resulting state-snapshot hash, for building a block whose body is invalid
     * but whose declared snapshot hash is a real (valid) state.
     */
    public async applyTransactionStateHash(
        encodedTransaction: string
    ): Promise<{ success: boolean; stateSnapshotHash: string }> {
        const stateMachine = this.service.sm.diamondStateMachine;
        const { success } = await stateMachine.stateTransition(
            Codec.decode(encodedTransaction, Type.Transaction)
        );
        return {
            success,
            stateSnapshotHash: String(hash(await stateMachine.getState()))
        };
    }

    /**
     * The snapshot hash of a next block on `forkId` at `timestamp` that
     * leaves the state as it is and consumes no inbound message.
     */
    public unchangedStateSnapshotHash(forkId: ForkId, timestamp: number): Hash {
        const sm = this.service.sm;
        const height = sm.stateProof.getNextBlockHeight(forkId);
        const previous =
            sm.snapshotAssemblyService.getPreviousStateSnapshotOrThrow({
                forkId,
                height
            });
        return StateSnapshot.from({
            ...previous.toStruct(),
            blockHeight: height,
            timestamp
        }).hash;
    }

    /**
     * Re-sign this peer's latest authored block on `forkId` after changing only
     * its timestamp, then broadcast the resulting conflict.
     */
    public async submitDoubleSignBlock(options?: { forkId?: ForkId }): Promise<{
        conflictingBlockHash: Hash;
        conflictingBlockHeight: BlockHeight;
        originalBlockHash: Hash;
        originalBlockHeight: BlockHeight;
    }> {
        const forkId = (options?.forkId ?? this.service.sm.forkId) as ForkId;
        const originalBlock = this.service.findLatestAuthoredBlock(forkId);
        if (!originalBlock) {
            throw new Error(
                `No block authored by ${this.service.sm.signerAddress} found for fork ${forkId}`
            );
        }

        const conflictingBlockStruct: BlockStruct = {
            ...originalBlock.blockStruct,
            transaction: {
                ...originalBlock.blockStruct.transaction,
                header: {
                    ...originalBlock.blockStruct.transaction.header,
                    timestamp:
                        BigInt(
                            originalBlock.blockStruct.transaction.header
                                .timestamp
                        ) + 1n
                }
            }
        };

        const conflictingBlock = await Block.fromBlockStruct(
            conflictingBlockStruct,
            this.service.sm.signer
        );

        this.p2pManager.remoteRpc.stateTransitionService
            .onBlockConfirmation(conflictingBlock.blockConfirmationStruct)
            .broadcast();

        return {
            conflictingBlockHash: conflictingBlock.hash,
            conflictingBlockHeight: conflictingBlock.height,
            originalBlockHash: originalBlock.hash,
            originalBlockHeight: originalBlock.height
        };
    }

    /**
     * Post calldata on-chain with a deliberately invalid signature (the block
     * hash is double-hashed before signing). `authentic` signs the real hash
     * instead, so the junk transaction reaches state-transition validation.
     * `previousBlockHash` overrides the link to the head.
     */
    public async postJunkCalldataOnChain(options: {
        height: BlockHeight;
        forkId?: ForkId;
        encodedData?: Bytes;
        authentic?: boolean;
        previousBlockHash?: Hash;
    }): Promise<{ encodedBlock: string; encodedSignedBlock: string }> {
        const forkId = (options.forkId ?? this.service.sm.forkId) as ForkId;
        const height = options.height;

        const previousBlockHash =
            options.previousBlockHash ?? this.service.previousBlockHash(forkId);
        const stateSnapshotHash = this.service.stateSnapshotHash(forkId);
        const encodedData: Bytes =
            options.encodedData ??
            (ethers.hexlify(ethers.randomBytes(64)) as Bytes);

        const transaction: TransactionStruct = {
            header: {
                channelId: this.service.sm.channelId,
                participant: this.service.sm.signerAddress,
                forkId,
                transactionCnt: BigInt(height),
                timestamp: BigInt(Clock.getTimeInSeconds())
            },
            body: { data: encodedData }
        };

        const blockStruct: BlockStruct = {
            transaction,
            stateSnapshotHash,
            previousBlockHash,
            inboundHeight: this.service.inboundHeight(forkId),
            messageBlocks: []
        };

        const encodedBlock = Codec.encode(blockStruct, Type.Block);
        const blockHash = hash(encodedBlock);
        const signedHash = options.authentic ? blockHash : hash(blockHash);
        const signature = await this.service.sm.signer.signMessage(
            ethers.getBytes(signedHash)
        );

        const signedBlock: SignedBlockStruct = {
            encodedBlock,
            signature
        };

        const maxTimestamp = Clock.getTimeInSeconds() + 1000;
        const tx =
            await this.service.sm.stateChannelManagerContract.postBlockCalldata(
                signedBlock,
                maxTimestamp
            );
        await tx.wait();

        return {
            encodedBlock: encodedBlock as string,
            encodedSignedBlock: Codec.encode(
                signedBlock,
                Type.SignedBlock
            ) as string
        };
    }

    public sendRawLobbyRpc(
        targetEvmAddress: string,
        method: LobbyRawMethod,
        params: Rpc["params"]
    ): boolean {
        return this.service.sendRawRpc(
            targetEvmAddress,
            "lobbyMatchingService",
            method,
            params
        );
    }

    public requestRawRpc(
        targetEvmAddress: string,
        service: string,
        method: string,
        params: Rpc["params"]
    ): Promise<RawRequestOutcome> {
        return this.service.requestRawRpc(
            targetEvmAddress,
            service,
            method,
            params
        );
    }

    public sendRawNegotiationRpc(
        targetEvmAddress: string,
        method: NegotiationRawMethod,
        params: Rpc["params"]
    ): boolean {
        return this.service.sendRawRpc(
            targetEvmAddress,
            "openChannelNegotiationService",
            method,
            params
        );
    }
}

export default ByzantineRpcMethods;
