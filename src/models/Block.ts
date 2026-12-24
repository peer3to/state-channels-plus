import type StateSnapshot from "./StateSnapshot";
import { Codec, Type } from "../utils/Codec";
import {
    getFirstSignature,
    isContractAcceptedSignature,
    recoverSigner
} from "@/cache";
import {
    ForkId,
    BlockHeight,
    Timestamp,
    Address,
    ChannelId,
    Hash,
    Signature,
    Bytes
} from "@/types/types";

import { getChecksumAddress } from "@/utils/address";
import { isSubset, union } from "@/utils/set";
import { SignatureUtils } from "@/utils/SignatureUtils";
import {
    BlockStruct,
    SignedBlockStruct,
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { Signer, ethers } from "ethers";

export type BlockCoordinates = {
    forkId: ForkId;
    height: BlockHeight;
};

export default class Block {
    private _onChainTimestamp?: Timestamp;
    private readonly block: BlockStruct;
    private _encodedBlock?: Bytes;
    private _blockHash?: Hash;
    private _blockHashBytes?: Uint8Array;
    private _originalSignature: Signature;
    private _confirmationSignatures: Set<Signature>;
    private constructor(
        block: BlockStruct,
        originalSignature: Signature,
        confirmationSignatures: Set<Signature>,
        onChainTimestamp?: Timestamp,
        encodedBlock?: Bytes
    ) {
        this.block = block;
        this._onChainTimestamp = onChainTimestamp;
        this._encodedBlock = encodedBlock;
        this._originalSignature =
            SignatureUtils.normalizeSignature(originalSignature);
        this._confirmationSignatures = new Set();
        this.expandSignatures(confirmationSignatures);
    }

    /**
     * Keeping one signature per signer recovers every confirmation
     * signature: `maxConfirmations` bounds that work for a copy whose
     * supplier has an allowance, and the values beyond it are ignored. A
     * repeated author signature adds no value and does not count.
     */
    static fromBlockConfirmation(
        blockConfirmation: BlockConfirmationStruct,
        onChainTimestamp?: Timestamp,
        maxConfirmations?: number
    ): Block {
        const block = Codec.decode(
            blockConfirmation.signedBlock.encodedBlock,
            Type.Block
        );
        const originalSignature = SignatureUtils.normalizeSignature(
            blockConfirmation.signedBlock.signature as Signature
        );
        const confirmations = new Set(
            (blockConfirmation.signatures as Signature[]).map(
                SignatureUtils.normalizeSignature
            )
        );
        confirmations.delete(originalSignature);
        return new Block(
            block,
            originalSignature,
            new Set([...confirmations].slice(0, maxConfirmations)),
            onChainTimestamp,
            blockConfirmation.signedBlock.encodedBlock as Bytes
        );
    }
    static fromSignedBlock(
        signedBlock: SignedBlockStruct,
        onChainTimestamp?: Timestamp
    ): Block {
        return new Block(
            Codec.decode(signedBlock.encodedBlock, Type.Block),
            signedBlock.signature as Signature,
            new Set(),
            onChainTimestamp,
            signedBlock.encodedBlock as Bytes
        );
    }

    /**
     * The queue keeps the author-signed block apart from the confirmations it
     * merges; this copy carries only the author signature and shares the
     * decoded struct, the encoded bytes and the cached hash, so an entry costs
     * no second decode or hash. The caller must own this instance (for example
     * storage's per-call copy of its argument).
     */
    authorSignedCopy(): Block {
        const copy = new Block(
            this.block,
            this._originalSignature,
            new Set(),
            this._onChainTimestamp,
            this._encodedBlock
        );
        copy._blockHash = this._blockHash;
        copy._blockHashBytes = this._blockHashBytes;
        return copy;
    }

    /**
     * Block zero of the fork whose genesis snapshot is `genesis`: the one
     * deterministic, implicitly final block every fork starts with. It
     * commits to the genesis and carries its timestamp and inbound height;
     * it has no author, body, message blocks or previous block, and no
     * signature at all. The first produced block is block one and links to
     * it by hash. Mirrors `_getGenesisBlock` (BlockUtils.sol).
     */
    static genesis(channelId: ChannelId, genesis: StateSnapshot): Block {
        return new Block(
            {
                transaction: {
                    header: {
                        channelId,
                        participant: ethers.ZeroAddress,
                        forkId: genesis.forkID,
                        transactionCnt: 0,
                        timestamp: genesis.timestamp
                    },
                    body: { data: "0x" }
                },
                stateSnapshotHash: genesis.hash,
                previousBlockHash: ethers.ZeroHash,
                inboundHeight: genesis.latestInboundMessageBlockHeight,
                messageBlocks: []
            },
            "0x" as Signature,
            new Set()
        );
    }

    static tryFromBlockConfirmation(
        blockConfirmation: BlockConfirmationStruct,
        onChainTimestamp?: Timestamp,
        maxConfirmations?: number
    ): Block | null {
        try {
            return Block.fromBlockConfirmation(
                blockConfirmation,
                onChainTimestamp,
                maxConfirmations
            );
        } catch {
            return null;
        }
    }

    static tryFromSignedBlock(
        signedBlock: SignedBlockStruct,
        onChainTimestamp?: Timestamp
    ): Block | null {
        try {
            return Block.fromSignedBlock(signedBlock, onChainTimestamp);
        } catch {
            return null;
        }
    }

    static async fromBlockStruct(
        blockStruct: BlockStruct,
        signer: Signer,
        onChainTimestamp?: Timestamp
    ): Promise<Block> {
        const encodedBlock = Codec.encode(blockStruct, Type.Block);
        const signature = await SignatureUtils.signMsg(encodedBlock, signer);

        return new Block(
            blockStruct,
            signature as Signature,
            new Set(),
            onChainTimestamp,
            encodedBlock
        );
    }

    get blockStruct(): BlockStruct {
        return this.block;
    }
    get signedBlock(): SignedBlockStruct {
        return {
            encodedBlock: this.encode(),
            signature: this._originalSignature as Bytes
        };
    }

    get blockConfirmationStruct(): BlockConfirmationStruct {
        return {
            signedBlock: this.signedBlock,
            signatures: Array.from(this.confirmationSignatures) as Bytes[]
        };
    }

    encode(): Bytes {
        this._encodedBlock ??= Codec.encode(this.block, Type.Block);
        return this._encodedBlock;
    }

    get coordinates(): { forkId: ForkId; height: BlockHeight } {
        return {
            forkId: this.block.transaction.header.forkId as ForkId,
            height: Number(this.block.transaction.header.transactionCnt)
        };
    }

    get hash(): Hash {
        this._blockHash ??= ethers.keccak256(this.encode()) as Hash;
        return this._blockHash;
    }

    get height(): BlockHeight {
        return Number(this.block.transaction.header.transactionCnt);
    }

    /** Block zero: a fork's first block, derived from its genesis and signed by no one. */
    get isGenesis(): boolean {
        return this.height === 0;
    }

    /** The inbound message height of the snapshot the block commits to; block progress orders by (inboundHeight, height). */
    get inboundHeight(): number {
        return Number(this.block.inboundHeight);
    }

    get forkId(): ForkId {
        return this.block.transaction.header.forkId as ForkId;
    }

    get timestamp(): Timestamp {
        return Number(this.block.transaction.header.timestamp);
    }

    get onChainTimestamp(): Timestamp | undefined {
        return this._onChainTimestamp;
    }
    get currentTimestamp(): Timestamp {
        return this._onChainTimestamp ?? this.timestamp;
    }

    set onChainTimestamp(onChainTimestamp: Timestamp | undefined) {
        this._onChainTimestamp = onChainTimestamp;
    }
    get author() {
        return getChecksumAddress(
            this.block.transaction.header.participant
        ) as Address;
    }

    get channelId() {
        return this.block.transaction.header.channelId as ChannelId;
    }

    get previousBlockHash() {
        return this.block.previousBlockHash as Hash;
    }

    get stateSnapshotHash() {
        return this.block.stateSnapshotHash as Hash;
    }

    get tx() {
        return this.block.transaction;
    }

    get messageBlocks(): MessageBlockStruct[] {
        return this.block.messageBlocks;
    }

    get originalSignature(): Signature {
        return this._originalSignature;
    }

    get confirmationSignatures(): Set<Signature> {
        return this._confirmationSignatures;
    }

    get allSignatures(): Set<Signature> {
        return union(
            this._confirmationSignatures,
            new Set([this._originalSignature])
        );
    }

    get signerAddress(): Address {
        return this.signatureToAddress(this._originalSignature);
    }

    /**
     * Author authenticity: the original signature recovers to the header's
     * declared participant under the contracts' acceptance rule (same EIP-191
     * scheme over keccak256(encodedBlock) as `retrieveSignerAddress`, and only
     * encodings OpenZeppelin ECDSA accepts; see recoverSigner), evaluated
     * through the per-thread signer recovery cache instead of an EVM call. A
     * rejected signature is inauthentic, never an exception.
     */
    get isAuthentic(): boolean {
        try {
            return this.signerAddress === this.author;
        } catch {
            return false;
        }
    }
    get confirmationSignerAddresses(): Set<Address> {
        const addresses = new Set<Address>();
        for (const sig of this._confirmationSignatures) {
            addresses.add(this.signatureToAddress(sig));
        }
        return addresses;
    }

    get allSignerAddresses(): Set<Address> {
        return this.deriveAllSignerAddresses();
    }

    /**
     * The signers (author and confirmations) whose signatures the contracts
     * accept; a rejected signature is peer data that names no signer.
     */
    get acceptedSignerAddresses(): Set<Address> {
        const addresses = new Set<Address>();
        for (const signature of [
            this._originalSignature,
            ...this._confirmationSignatures
        ]) {
            // a rejected or unrecoverable signature counts as no signer, as on chain
            const signer = this.tryGetSigner(signature);
            if (signer) addresses.add(signer);
        }
        return addresses;
    }

    async signAsAuthor(signer: Signer): Promise<Block> {
        this._originalSignature = SignatureUtils.normalizeSignature(
            await this.sign(signer)
        );
        return this;
    }
    /**
     * Adds confirmation signatures, one per signer: a signature whose signer
     * already signed the block (as its author or a confirmation) is skipped,
     * and a double signature is kept as its signer's first (see
     * getFirstSignature). A signature that names no signer is kept as is.
     */
    expandSignatures(newSignatures: Signature[] | Set<Signature>): Block {
        const signers = this.acceptedSignerAddresses;
        for (const signature of newSignatures) {
            const kept = getFirstSignature(
                this.getHashBytes(),
                SignatureUtils.normalizeSignature(signature)
            );
            if (this._confirmationSignatures.has(kept)) continue;
            const signer = this.tryGetSigner(kept);
            if (signer && signers.has(signer)) continue;
            this._confirmationSignatures.add(kept);
            if (signer) signers.add(signer);
        }
        return this;
    }

    /** Merge another copy after the caller has established the same block identity. */
    mergeFrom(incoming: Block): void {
        this.expandSignatures(incoming.confirmationSignatures);
        const timestamp = incoming.onChainTimestamp;
        if (timestamp !== undefined && timestamp !== this._onChainTimestamp)
            this.onChainTimestamp = timestamp;
    }

    /** Drop confirmation signatures (the author's original signature is kept). */
    removeConfirmationSignatures(signatures: Set<Signature>): Block {
        for (const signature of signatures) {
            this._confirmationSignatures.delete(
                SignatureUtils.normalizeSignature(signature)
            );
        }
        return this;
    }

    getRelevantTimestamp(nextBlockAuthor: Address): Timestamp {
        const signature = this.findSignature(nextBlockAuthor);

        if (signature) {
            // If nextBlockAuthor has signed, return block timestamp
            return this.timestamp;
        }
        // If nextBlockAuthor has NOT signed, return onChainTimestamp (or fallback)
        return this._onChainTimestamp
            ? Math.max(Number(this._onChainTimestamp), Number(this.timestamp))
            : Number(this.timestamp);
    }

    equals(other: Block): boolean {
        return this.encode() === other.encode();
    }

    signatureToAddress(signature: Signature): Address {
        // Recovery is memoized per-thread by (blockHash, signature) in the
        // global cache, so no per-instance cache is needed.
        return recoverSigner(this.getHashBytes(), signature);
    }

    findSignature(participant: Address): Signature | undefined {
        const expected = getChecksumAddress(participant) as Address;
        // a signature that recovers no key (block zero's empty one too)
        // names no signer
        if (this.tryGetSigner(this._originalSignature) === expected) {
            return this._originalSignature;
        }
        for (const sig of this._confirmationSignatures) {
            if (this.tryGetSigner(sig) === expected) return sig;
        }
        return undefined;
    }

    didEveryoneSign(participants: Address[] | Set<Address>): boolean {
        const rawSet =
            participants instanceof Set ? participants : new Set(participants);
        const participantsSet = new Set<Address>();
        for (const participant of rawSet) {
            participantsSet.add(getChecksumAddress(participant) as Address);
        }
        if (participantsSet.size === 0) return false;
        return isSubset(participantsSet, this.deriveAllSignerAddresses());
    }

    /** Whether `participant` holds a signature on the block, as its author (block zero has none) or a confirmation. */
    didSign(participant: Address): boolean {
        return this.acceptedSignerAddresses.has(
            getChecksumAddress(participant) as Address
        );
    }

    /**
     * The signer of `signature` over the block; undefined for a signature
     * the contracts reject or one that recovers no key.
     */
    tryGetSigner(signature: Signature): Address | undefined {
        if (!isContractAcceptedSignature(signature)) return undefined;
        try {
            return this.signatureToAddress(signature);
        } catch {
            return undefined;
        }
    }

    sign(signer: Signer): Promise<Signature> {
        return signer.signMessage(ethers.getBytes(this.hash));
    }

    async signBlock(signer: Signer): Promise<SignedBlockStruct> {
        return {
            encodedBlock: this.encode(),
            signature: (await this.sign(signer)) as Bytes
        };
    }

    private getHashBytes(): Uint8Array {
        this._blockHashBytes ??= ethers.getBytes(this.hash);
        return this._blockHashBytes;
    }

    // Derived on demand — each signatureToAddress hits the global recovery cache.
    private deriveAllSignerAddresses(): Set<Address> {
        // block zero has no author signature
        const addresses = new Set<Address>(
            this.isGenesis ? [] : [this.signerAddress]
        );
        for (const sig of this._confirmationSignatures) {
            addresses.add(this.signatureToAddress(sig));
        }
        return addresses;
    }
}
