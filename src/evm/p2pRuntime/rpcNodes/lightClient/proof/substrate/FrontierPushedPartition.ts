import FrontierAccountProofVerifier from "./FrontierAccountProofVerifier";
import type { FrontierChainConstants } from "./FrontierChainConstants";
import FrontierEthereumHeader from "./FrontierEthereumHeader";
import { isStorageBlock } from "./FrontierProvenStateReader";
import FrontierStorageProofVerifier from "./FrontierStorageProofVerifier";
import SubstrateHeader from "./SubstrateHeader";
import SubstrateTrieProof, {
    type NodeHash,
    trieNodeHash
} from "./SubstrateTrieProof";
import type {
    AccountStateRead,
    BlockEnvironment,
    ProvenBlock
} from "../AProvenStateReader";
import APushedPartition, {
    PushedOrderError,
    type AcceptedBlock,
    type PartitionDecision,
    type PartitionView
} from "../APushedPartition";
import type { StorageSlot } from "../AStorageProofVerifier";
import StorageProofError from "../StorageProofError";
import { getBytes, hexlify } from "ethers";

/** The one block Frontier builds no Ethereum block in. */
const GENESIS_BLOCK_NUMBER = 0;

/** A key of the state trie, lowercase 0x-prefixed hex. */
type StorageKey = string;
/** What a key holds, SCALE bytes as lowercase 0x-prefixed hex, or `null` for nothing. */
type StorageValue = string | null;

/** The held state at one block. */
type HeldBlock = {
    block: ProvenBlock;
    environment: BlockEnvironment;
    view: PartitionView;
};

/** Where a partition stands: the hash and the height of a pushed block. */
type BlockPosition = { hash: string; number: number };

/** What a partition does with a pushed block, by the block it holds. */
export type PushedBlockOrder =
    /** The block is taken; a sync also starts the held state over. */
    | "accept"
    /** The block it holds again: nothing changes. */
    | "unchanged"
    /** A change to a partition that was never synced: refused. */
    | "unsynced"
    /** A block of an earlier height than the one held: refused. */
    | "earlier";

/**
 * What a partition holding the block `held` (none before a sync) does with
 * the block `pushed`, whether or not it is a sync. The one rule of
 * {@link FrontierPushedPartition}, which the benchmark's replay shares.
 */
export function pushedBlockOrder(
    held: BlockPosition | undefined,
    pushed: BlockPosition & { sync: boolean }
): PushedBlockOrder {
    if (!pushed.sync && !held) return "unsynced";
    if (!pushed.sync && held) {
        // the same block again changes nothing
        if (pushed.hash === held.hash) return "unchanged";
        // a reorg may push another block of the same height, never an earlier one
        if (pushed.number < held.number) return "earlier";
    }
    return "accept";
}

/**
 * A partition a Frontier node pushes: raw state trie keys and their values,
 * with the trie nodes that prove them under a Substrate header's state root.
 * The block values a call reads come from the Ethereum header the message
 * carries, which must hash to the Ethereum block hash the header's digest
 * names.
 */
export default class FrontierPushedPartition extends APushedPartition {
    private readonly storageVerifier = new FrontierStorageProofVerifier();
    private readonly accountVerifier: FrontierAccountProofVerifier;
    private readonly constants: FrontierChainConstants;
    /** Each held key and what it holds at the held block, as pushed and proven. */
    private values = new Map<StorageKey, StorageValue>();
    /** The trie nodes on the paths to the held keys under the held block's state root. */
    private nodes = new Map<NodeHash, string>();
    private held?: HeldBlock;

    constructor(constants: FrontierChainConstants) {
        super();
        this.constants = constants;
        this.accountVerifier = new FrontierAccountProofVerifier(
            constants.existentialDeposit
        );
    }

    get block(): ProvenBlock | undefined {
        return this.held?.block;
    }

    get view(): PartitionView | undefined {
        return this.held?.view;
    }

    get environment(): BlockEnvironment | undefined {
        return this.held?.environment;
    }

    accept(message: unknown): AcceptedBlock | undefined {
        try {
            return this.take(message);
        } catch (error) {
            // a refused message leaves nothing to build on until a sync
            this.values = new Map();
            this.nodes = new Map();
            this.held = undefined;
            throw error;
        }
    }

    /** What the proof `proofNodes` under `stateRoot` decides of `reads`. */
    private decideWith(
        stateRoot: string,
        proofNodes: SubstrateTrieProof,
        reads: AccountStateRead[]
    ): PartitionDecision {
        const decision: PartitionDecision = { decided: [], undecided: [] };
        for (const read of reads) {
            const { address } = read;
            const storage = this.decideSlots(stateRoot, proofNodes, read);
            const account = read.account
                ? this.decided(() =>
                      this.accountVerifier.provenAccount(
                          stateRoot,
                          address,
                          proofNodes
                      )
                  )
                : undefined;
            const code = read.code
                ? this.decided(() =>
                      this.accountVerifier.provenCode(
                          stateRoot,
                          address,
                          proofNodes
                      )
                  )
                : undefined;
            if (
                storage.decided.length > 0 ||
                account !== undefined ||
                code !== undefined
            )
                decision.decided.push({
                    read: {
                        address,
                        slots: storage.decided.map(({ slot }) => slot),
                        account: account !== undefined,
                        code: code !== undefined
                    },
                    proven: {
                        address,
                        storage: storage.decided.map(({ value }) => value),
                        ...(account !== undefined && { account }),
                        ...(code !== undefined && { code })
                    }
                });
            const accountMissing = read.account && account === undefined;
            const codeMissing = read.code && code === undefined;
            if (storage.undecided.length > 0 || accountMissing || codeMissing)
                decision.undecided.push({
                    address,
                    slots: storage.undecided,
                    account: accountMissing,
                    code: codeMissing
                });
        }
        return decision;
    }

    private take(message: unknown): AcceptedBlock | undefined {
        if (!isStorageBlock(message))
            throw new StorageProofError("The node pushed no storage block");
        const header = new SubstrateHeader(message.header);
        if (header.number === GENESIS_BLOCK_NUMBER)
            throw new PushedOrderError(
                "The node pushed the genesis block, which holds no Ethereum block"
            );
        const block: ProvenBlock = {
            number: header.number,
            hash: header.hash,
            ethereumBlockHash: header.ethereumBlockHash(),
            stateRoot: header.stateRoot
        };
        const order = pushedBlockOrder(this.held?.block, {
            sync: message.sync,
            hash: block.hash,
            number: block.number
        });
        if (order === "unsynced")
            throw new PushedOrderError(
                "The node pushed a change to a partition it never synced"
            );
        if (order === "unchanged") return undefined;
        if (order === "earlier")
            throw new PushedOrderError(
                `The node pushed block ${block.number} after block ${this.held?.block.number}`
            );
        const ethereumHeader = new FrontierEthereumHeader(
            getBytes(message.ethereumHeader)
        );
        ethereumHeader.assertHash(block.ethereumBlockHash);

        const values = message.sync
            ? new Map<StorageKey, StorageValue>()
            : new Map(this.values);
        for (const { key, value } of message.values)
            values.set(key.toLowerCase(), value?.toLowerCase() ?? null);
        const nodes = message.sync
            ? new Map<NodeHash, string>()
            : new Map(this.nodes);
        let newNodes = 0;
        for (const proofNode of message.proofNodes) {
            const nodeHash = trieNodeHash(getBytes(proofNode));
            if (nodes.has(nodeHash)) continue;
            nodes.set(nodeHash, proofNode);
            newNodes++;
        }

        // every held key, pushed now or earlier, must read as held under the new root
        const proof = SubstrateTrieProof.ofHashedNodes(nodes);
        const used = new Set<NodeHash>();
        for (const [key, value] of values) {
            const proven = proof.read(block.stateRoot, key, used);
            if ((proven === null ? null : hexlify(proven)) !== value)
                throw new StorageProofError(
                    `The proof of block ${block.number} decides key ${key} otherwise than the partition holds it`
                );
        }
        // what no held key uses belongs to an earlier root
        for (const nodeHash of [...nodes.keys()])
            if (!used.has(nodeHash)) nodes.delete(nodeHash);

        this.values = values;
        this.nodes = nodes;
        // one proof of the nodes left, for every read at this block
        const heldProof = SubstrateTrieProof.ofHashedNodes(nodes);
        this.held = {
            block,
            view: {
                block,
                decide: (reads) =>
                    this.decideWith(block.stateRoot, heldProof, reads)
            },
            environment: ethereumHeader.environment(this.constants)
        };
        return {
            block,
            sync: message.sync,
            values: message.values.length,
            newNodes,
            heldNodes: nodes.size,
            stages: message.stages
        };
    }

    /** The slots of the read the proof `proofNodes` decides, with their values, and the rest. */
    private decideSlots(
        stateRoot: string,
        proofNodes: SubstrateTrieProof,
        { address, slots }: AccountStateRead
    ): {
        decided: { slot: StorageSlot; value: string }[];
        undecided: StorageSlot[];
    } {
        // most reads stay inside the partition: one proof for all of them
        const all = this.decided(() =>
            this.storageVerifier.provenStorage(
                stateRoot,
                address,
                slots,
                proofNodes
            )
        );
        if (all !== undefined)
            return {
                decided: slots.map((slot, index) => ({
                    slot,
                    value: all[index]
                })),
                undecided: []
            };
        const decided: { slot: StorageSlot; value: string }[] = [];
        const undecided: StorageSlot[] = [];
        for (const slot of slots) {
            const value = this.decided(() =>
                this.storageVerifier.provenStorage(
                    stateRoot,
                    address,
                    [slot],
                    proofNodes
                )
            );
            if (value === undefined) undecided.push(slot);
            else decided.push({ slot, value: value[0] });
        }
        return { decided, undecided };
    }

    /** What `prove` proves, or undefined when the held proof does not decide it. */
    private decided<T>(prove: () => T): T | undefined {
        try {
            return prove();
        } catch (error) {
            if (error instanceof StorageProofError) return undefined;
            throw error;
        }
    }
}
