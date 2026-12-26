import type { FrontierChainConstants } from "./FrontierChainConstants";
import ScaleReader from "./ScaleReader";
import type { BlockEnvironment } from "../AProvenStateReader";
import StorageProofError from "../StorageProofError";
import { encodeRlp, hexlify, keccak256, toBeArray, toQuantity } from "ethers";

const HASH_LENGTH = 32;
const ADDRESS_LENGTH = 20;
const BLOOM_LENGTH = 256;
const U256_LENGTH = 32;
const U64_LENGTH = 8;
const NONCE_LENGTH = 8;

/**
 * The header of the Ethereum block a Frontier runtime built, read from the
 * start of pallet-ethereum's `CurrentBlock` entry. The entry's transactions
 * follow the header and are not read.
 */
export default class FrontierEthereumHeader {
    readonly beneficiary: string;
    readonly difficulty: bigint;
    readonly number: bigint;
    readonly gasLimit: bigint;
    /** Milliseconds: the runtime's own clock, which the block's Ethereum view rounds down to seconds. */
    readonly timestampMs: bigint;
    readonly mixHash: string;
    private readonly parentHash: string;
    private readonly stateRoot: string;
    private readonly receiptsRoot: string;
    private readonly gasUsed: bigint;
    private readonly extraData: string;
    private readonly nonce: string;
    /** Keccak-256 of the RLP-encoded header: the Ethereum block hash. */
    readonly hash: string;

    /** `encodedBlock` is the SCALE-encoded `CurrentBlock` entry. */
    constructor(encodedBlock: Uint8Array) {
        const reader = new ScaleReader(encodedBlock, "An Ethereum block");
        const parentHash = reader.take(HASH_LENGTH);
        const ommersHash = reader.take(HASH_LENGTH);
        const beneficiary = reader.take(ADDRESS_LENGTH);
        const stateRoot = reader.take(HASH_LENGTH);
        const transactionsRoot = reader.take(HASH_LENGTH);
        const receiptsRoot = reader.take(HASH_LENGTH);
        const logsBloom = reader.take(BLOOM_LENGTH);
        this.difficulty = reader.readUnsigned(U256_LENGTH);
        this.number = reader.readUnsigned(U256_LENGTH);
        this.gasLimit = reader.readUnsigned(U256_LENGTH);
        this.gasUsed = reader.readUnsigned(U256_LENGTH);
        this.timestampMs = reader.readUnsigned(U64_LENGTH);
        const extraData = reader.take(reader.readCompactLength());
        const mixHash = reader.take(HASH_LENGTH);
        const nonce = reader.take(NONCE_LENGTH);
        this.beneficiary = hexlify(beneficiary);
        this.mixHash = hexlify(mixHash);
        this.parentHash = hexlify(parentHash);
        this.stateRoot = hexlify(stateRoot);
        this.receiptsRoot = hexlify(receiptsRoot);
        this.extraData = hexlify(extraData);
        this.nonce = hexlify(nonce);
        this.hash = keccak256(
            encodeRlp([
                parentHash,
                ommersHash,
                beneficiary,
                stateRoot,
                transactionsRoot,
                receiptsRoot,
                logsBloom,
                // an integer as RLP holds it: big-endian without leading
                // zeros, empty for zero
                toBeArray(this.difficulty),
                toBeArray(this.number),
                toBeArray(this.gasLimit),
                toBeArray(this.gasUsed),
                toBeArray(this.timestampMs),
                extraData,
                mixHash,
                nonce
            ])
        );
    }

    /** The block values a call reads; the base fee is the runtime's, which no header holds. */
    environment({
        baseFeePerGas,
        shownBaseFeePerGas
    }: FrontierChainConstants): BlockEnvironment {
        // a contract and a node's answer give the runtime's clock in whole seconds
        const timestamp = this.timestampMs / 1000n;
        return {
            header: {
                hash: this.hash,
                parentHash: this.parentHash,
                number: toQuantity(this.number),
                timestamp: toQuantity(timestamp),
                nonce: this.nonce,
                difficulty: toQuantity(this.difficulty),
                gasLimit: toQuantity(this.gasLimit),
                gasUsed: toQuantity(this.gasUsed),
                miner: this.beneficiary,
                extraData: this.extraData,
                stateRoot: this.stateRoot,
                receiptsRoot: this.receiptsRoot,
                baseFeePerGas: toQuantity(shownBaseFeePerGas)
            },
            number: this.number,
            timestamp,
            coinbase: this.beneficiary,
            gasLimit: this.gasLimit,
            difficulty: this.difficulty,
            prevRandao: this.mixHash,
            baseFeePerGas
        };
    }

    /** Throws {@link StorageProofError} unless this is the header of the block `ethereumBlockHash` names. */
    assertHash(ethereumBlockHash: string): void {
        if (this.hash !== ethereumBlockHash.toLowerCase())
            throw new StorageProofError(
                `The proven Ethereum block is ${this.hash}, not the header's block ${ethereumBlockHash}`
            );
    }
}
