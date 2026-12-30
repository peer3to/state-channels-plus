/** A key of the chain's state trie, lowercase 0x-prefixed. */
type StorageKey = string;
/** A block's number on the chain. */
type BlockNumber = number;

/**
 * How many blocks back a key's first read is remembered: a read of it after that is a first read again.
 * The value was chosen, not measured or derived.
 */
const FIRST_READ_WINDOW_BLOCKS = 64;

/**
 * The keys read once, with the block of the read, for the last
 * {@link FIRST_READ_WINDOW_BLOCKS} blocks: a key is read again only when asked
 * for at a later block, so keys new at every block never are.
 */
export class FirstReadMemory {
    private readonly firstReads = new Map<StorageKey, BlockNumber>();

    /**
     * The keys of `keys` first read at an earlier block within the window. The
     * others are remembered as first reads at `block`.
     */
    repeated(keys: string[], block: BlockNumber): string[] {
        for (const [key, read] of this.firstReads)
            if (read <= block - FIRST_READ_WINDOW_BLOCKS)
                this.firstReads.delete(key);
        return keys.filter((key) => {
            const lowercase = key.toLowerCase();
            const read = this.firstReads.get(lowercase);
            if (read === undefined) {
                this.firstReads.set(lowercase, block);
                return false;
            }
            return read < block;
        });
    }

    /** Drops the first read of `key`, which is taken elsewhere from now on. */
    forget(key: string): void {
        this.firstReads.delete(key.toLowerCase());
    }

    clear(): void {
        this.firstReads.clear();
    }
}
