import { NotLocalError } from "./LightClientUnavailableError";
import type {
    AccountStateRead,
    ProvenAccountState
} from "./proof/AProvenStateReader";
import {
    AccountCache,
    CacheType,
    RPCStateManager,
    StorageCache
} from "@ethereumjs/statemanager";
import { Account, equalsBytes, type Address } from "@ethereumjs/util";
import { getBytes, hexlify, keccak256 } from "ethers";

/** Keccak-256 of empty code, the code hash of an account without code. */
const EMPTY_CODE_HASH = getBytes(keccak256("0x"));

/** Entries the call's write caches hold; the base class uses the same size. */
const CALL_CACHE_SIZE = 100000;

/**
 * Stands in for the provider URL `RPCStateManager` insists on: every read
 * that would use it is overridden here.
 */
const UNUSED_PROVIDER_URL = "http://light-client.invalid";

/** A lowercase 0x-prefixed account address. */
type AccountAddress = string;
/** A 32-byte storage slot index as lowercase 0x-prefixed hex. */
type StorageSlotKey = string;

/** One account as proven so far; absent fields are not proven yet. */
type HeldAccount = {
    balance?: bigint;
    nonce?: bigint;
    code?: Uint8Array;
    /** Proven 32-byte words, zero included. */
    storage: Map<StorageSlotKey, Uint8Array>;
    /** What of it a node proved on request, rather than a pushed partition. */
    fromNode: {
        account: boolean;
        code: boolean;
        slots: Set<StorageSlotKey>;
    };
};

export type LightClientStateOptions = {
    /**
     * Whether `address` is served by the local EVM itself (a precompile):
     * its account is empty and never read from the chain.
     */
    isLocalOnly: (address: AccountAddress) => boolean;
    /**
     * Whether the application registered a precompile at `address`: the local
     * EVM runs it, and its account is the chain's like any other.
     */
    isRegistered: (address: AccountAddress) => boolean;
    /** The code the chain stores at each precompile address it serves itself. */
    precompileStub: Uint8Array;
};

/** Stores what is proven of `missing` with {@link LightClientState.fill}; rejects when it cannot be proven. */
export type ProveMissing = (missing: AccountStateRead) => Promise<void>;

/**
 * What was proven of the chain's state at one block, kept in `accounts`. The
 * inherited caches hold only what the running call itself writes; the caller
 * discards them after each call, so the proven state is never touched.
 *
 * The EVM's reads wait: one that finds state missing has {@link proveMissing}
 * fill it, and the call goes on with the proven value. The plain reads
 * ({@link readStorageOf}, {@link readCodeOf}, {@link readAccountOf}) are
 * synchronous: they answer a placeholder for missing state and record it, and
 * the caller fills it ({@link takeMisses}, {@link fill}) and reads again.
 */
export class LightClientState extends RPCStateManager {
    private readonly isLocalOnly: (address: AccountAddress) => boolean;
    private readonly isRegistered: (address: AccountAddress) => boolean;
    private readonly precompileStub: Uint8Array;
    /** The proven chain state; the inherited caches are only the call's writes. */
    private readonly accounts = new Map<AccountAddress, HeldAccount>();
    /** Whether the call credited an account that holds nothing. */
    private hasUnprovenCredit = false;
    /** What the running plain read found missing, by address. */
    private readonly misses = new Map<AccountAddress, AccountStateRead>();
    /**
     * The code the call had created at each open checkpoint, by the address
     * string the base keys it with: a revert goes back to it.
     */
    private createdCodeCheckpoints: Map<string, Uint8Array>[] = [];
    /** Whether a read since {@link takeUsedNodeProof} used state a node proved on request. */
    private hasUsedNodeProof = false;
    /** Fills what the running call finds missing; set by the caller for each call. */
    proveMissing?: ProveMissing;

    constructor(options: LightClientStateOptions) {
        super({ provider: UNUSED_PROVIDER_URL, blockTag: 0n });
        this.isLocalOnly = options.isLocalOnly;
        this.isRegistered = options.isRegistered;
        this.precompileStub = options.precompileStub;
    }

    // Overrides RPCStateManager.setBlockTag: the block moves by forgetting
    // the proven state, which the caller does; the base would clear the
    // call's caches too.
    override setBlockTag(): void {
        // nothing to do: reads are made at the block the state was proven at
    }

    // Overrides RPCStateManager.clearCaches: also forgets the proven state.
    override clearCaches(): void {
        super.clearCaches();
        this.accounts.clear();
        this.misses.clear();
    }

    // Overrides RPCStateManager.shallowCopy: a copy would read through the
    // unused provider URL.
    override shallowCopy(): never {
        throw new Error("The light client state cannot be copied");
    }

    // Overrides RPCStateManager.getContractStorage: the call's own writes,
    // then the proven state; a slot not proven yet is proven first.
    override async getContractStorage(
        address: Address,
        key: Uint8Array
    ): Promise<Uint8Array> {
        if (key.length !== 32)
            throw new Error("Storage key must be 32 bytes long");
        const written = this._storageCache.get(address, key);
        if (written !== undefined) return written;
        const accountAddress = toAccountAddress(address);
        const slot = hexlify(key);
        if (!this.accountOf(accountAddress).storage.has(slot))
            await this.prove({
                address: accountAddress,
                slots: [slot],
                account: false,
                code: false
            });
        return this.readSlot(accountAddress, key);
    }

    // Overrides RPCStateManager.getAccount: the call's own writes, then the
    // proven nonce, balance and code; the base would ask eth_getProof.
    override async getAccount(address: Address): Promise<Account | undefined> {
        const written = this._accountCache.get(address);
        if (written !== undefined)
            return written.accountRLP !== undefined
                ? Account.fromRlpSerializedAccount(written.accountRLP)
                : undefined;
        const accountAddress = toAccountAddress(address);
        if (this.isLocalOnly(accountAddress)) return undefined;
        const account = this.accountOf(accountAddress);
        const lacksAccount =
            account.balance === undefined || account.nonce === undefined;
        const lacksCode = account.code === undefined;
        if (lacksAccount || lacksCode)
            await this.prove({
                address: accountAddress,
                slots: [],
                account: lacksAccount,
                code: lacksCode
            });
        this.noteAccountRead(accountAddress, account);
        this.readCode(accountAddress);
        this.assertRunsHere(accountAddress);
        const balance = account.balance ?? 0n;
        const nonce = account.nonce ?? 0n;
        const code = account.code ?? new Uint8Array();
        if (balance === 0n && nonce === 0n && code.length === 0)
            return undefined;
        return Account.fromAccountData({
            balance,
            nonce,
            codeHash:
                code.length === 0 ? EMPTY_CODE_HASH : getBytes(keccak256(code))
        });
    }

    // Overrides RPCStateManager.putAccount: an account that holds nothing is
    // not proven to exist, and the chain keeps its existential deposit back
    // from the balance it reports for the account a transfer makes, which this
    // state does not. The write is noted, not refused: the EVM keeps an error
    // of a write as that of its frame, so the caller asks
    // {@link takeUnprovenCredit} when the run ended and leaves the call to the node.
    override async putAccount(
        address: Address,
        account?: Account
    ): Promise<void> {
        if (
            account !== undefined &&
            account.balance > 0n &&
            (await this.getAccount(address)) === undefined
        )
            this.hasUnprovenCredit = true;
        await super.putAccount(address, account);
    }

    /** Whether the call credited an account that holds nothing, since the last call; clears it. */
    takeUnprovenCredit(): boolean {
        const taken = this.hasUnprovenCredit;
        this.hasUnprovenCredit = false;
        return taken;
    }

    // Overrides RPCStateManager.accountExists: the base would ask eth_getProof.
    override async accountExists(address: Address): Promise<boolean> {
        return (await this.getAccount(address)) !== undefined;
    }

    // Overrides RPCStateManager.getContractCode: code the call created, then
    // the chain's; code not proven yet is proven first.
    override async getContractCode(address: Address): Promise<Uint8Array> {
        const created = this._contractCache.get(address.toString());
        if (created !== undefined) return created;
        const accountAddress = toAccountAddress(address);
        if (this.accountOf(accountAddress).code === undefined)
            await this.prove({
                address: accountAddress,
                slots: [],
                account: false,
                code: true
            });
        const code = this.readCode(accountAddress);
        this.assertRunsHere(accountAddress);
        return code ?? new Uint8Array();
    }

    // Overrides RPCStateManager.checkpoint: also keeps the code the call has
    // created so far, which the base's checkpoints do not cover.
    override async checkpoint(): Promise<void> {
        this.createdCodeCheckpoints.push(new Map(this._contractCache));
        await super.checkpoint();
    }

    // Overrides RPCStateManager.commit: the created code stays.
    override async commit(): Promise<void> {
        this.createdCodeCheckpoints.pop();
        await super.commit();
    }

    // Overrides RPCStateManager.revert: the base forgets all created code,
    // also what an outer frame created; this goes back to the checkpoint's.
    override async revert(): Promise<void> {
        const created = this.createdCodeCheckpoints.pop();
        await super.revert();
        this._contractCache = created ?? new Map();
    }

    // Overrides RPCStateManager.getProof: the base would ask eth_getProof.
    override async getProof(): Promise<never> {
        throw new Error("The light client state serves no Ethereum proof");
    }

    /** The 32-byte word of `slot` of `address` as proven; zero and recorded as missing if not proven yet. */
    readStorageOf(address: Address, key: Uint8Array): Uint8Array {
        if (key.length !== 32)
            throw new Error("Storage key must be 32 bytes long");
        return this.readSlot(toAccountAddress(address), key);
    }

    /** The code of `address` as proven; empty and recorded as missing if not proven yet. */
    readCodeOf(address: Address): Uint8Array {
        return this.readCode(toAccountAddress(address)) ?? new Uint8Array();
    }

    /** The nonce and balance of `address` as proven; zero and recorded as missing if not proven yet. */
    readAccountOf(address: Address): { nonce: bigint; balance: bigint } {
        const accountAddress = toAccountAddress(address);
        const account = this.accountOf(accountAddress);
        this.noteAccountRead(accountAddress, account);
        return { nonce: account.nonce ?? 0n, balance: account.balance ?? 0n };
    }

    /** What the plain reads found missing since the last take. */
    takeMisses(): AccountStateRead[] {
        const taken = [...this.misses.values()];
        this.misses.clear();
        return taken;
    }

    /**
     * Stores what was proven for `reads`: `proven[i]` answers `reads[i]`.
     * `fromNode` is whether a node proved it on request, rather than a
     * pushed partition.
     */
    fill(
        reads: AccountStateRead[],
        proven: ProvenAccountState[],
        fromNode: boolean
    ): void {
        reads.forEach((read, index) => {
            const account = this.accountOf(read.address);
            const answer = proven[index];
            read.slots.forEach((slot, slotIndex) => {
                const key = hexlify(slot);
                account.storage.set(key, getBytes(answer.storage[slotIndex]));
                if (fromNode) account.fromNode.slots.add(key);
                else account.fromNode.slots.delete(key);
            });
            if (answer.account) {
                account.nonce = answer.account.nonce;
                account.balance = answer.account.balance;
                account.fromNode.account = fromNode;
            }
            if (answer.code !== undefined) {
                account.code = getBytes(answer.code);
                account.fromNode.code = fromNode;
            }
        });
    }

    /** Notes that the call used state a node proved on request, which no account read shows. */
    markUsedNodeProof(): void {
        this.hasUsedNodeProof = true;
    }

    /** Whether a read since the last call used state a node proved on request. */
    takeUsedNodeProof(): boolean {
        const hasUsed = this.hasUsedNodeProof;
        this.hasUsedNodeProof = false;
        return hasUsed;
    }

    /** Forgets the proven state: it held at another block. */
    forgetProvenState(): void {
        this.accounts.clear();
        this.misses.clear();
    }

    /**
     * Drops what the last call wrote. The caches are replaced, not reverted:
     * a call that stopped halfway leaves checkpoints a revert would miss.
     */
    resetCallWrites(): void {
        this.hasUnprovenCredit = false;
        this._storageCache = new StorageCache({
            size: CALL_CACHE_SIZE,
            type: CacheType.ORDERED_MAP
        });
        this._accountCache = new AccountCache({
            size: CALL_CACHE_SIZE,
            type: CacheType.ORDERED_MAP
        });
        this._contractCache = new Map();
        this.createdCodeCheckpoints = [];
        this.originalStorageCache.clear();
    }

    // Has `missing` filled for the running call.
    private async prove(missing: AccountStateRead): Promise<void> {
        if (!this.proveMissing)
            throw new Error("The EVM read state outside a call");
        await this.proveMissing(missing);
    }

    // The proven word of a slot, or zero with the slot recorded as missing.
    private readSlot(address: AccountAddress, key: Uint8Array): Uint8Array {
        this.assertRunsHere(address);
        const slot = hexlify(key);
        const account = this.accountOf(address);
        const known = account.storage.get(slot);
        if (known !== undefined) {
            if (account.fromNode.slots.has(slot)) this.hasUsedNodeProof = true;
            return known;
        }
        const missingSlots = this.missing(address).slots;
        if (!missingSlots.includes(slot)) missingSlots.push(slot);
        return new Uint8Array(32);
    }

    // The proven code, or undefined with the code recorded as missing.
    private readCode(address: AccountAddress): Uint8Array | undefined {
        const account = this.accountOf(address);
        if (account.code === undefined) this.missing(address).code = true;
        else if (account.fromNode.code) this.hasUsedNodeProof = true;
        return account.code;
    }

    // Records the nonce and balance of `account` as missing, or as used.
    private noteAccountRead(
        address: AccountAddress,
        account: HeldAccount
    ): void {
        if (account.balance === undefined || account.nonce === undefined)
            this.missing(address).account = true;
        else if (account.fromNode.account) this.hasUsedNodeProof = true;
    }

    // An address whose proven code is the chain's precompile stub, and that
    // the application registered no precompile at, is not run here. Code not
    // proven yet passes: the EVM proves a contract's code before it runs it.
    private assertRunsHere(address: AccountAddress): void {
        const code = this.accounts.get(address)?.code;
        if (
            code !== undefined &&
            !this.isRegistered(address) &&
            equalsBytes(code, this.precompileStub)
        )
            throw new NotLocalError(
                "chainPrecompile",
                `${address} is a chain precompile`
            );
    }

    private accountOf(address: AccountAddress): HeldAccount {
        let account = this.accounts.get(address);
        if (!account) {
            account = {
                storage: new Map(),
                fromNode: { account: false, code: false, slots: new Set() }
            };
            this.accounts.set(address, account);
        }
        return account;
    }

    private missing(address: AccountAddress): AccountStateRead {
        let miss = this.misses.get(address);
        if (!miss) {
            miss = { address, slots: [], account: false, code: false };
            this.misses.set(address, miss);
        }
        return miss;
    }
}

function toAccountAddress(address: Address): AccountAddress {
    return address.toString().toLowerCase();
}
