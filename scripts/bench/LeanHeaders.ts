import SubstrateHeader from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/SubstrateHeader";
import type { SubstrateHeaderJson } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";

/** The header's JSON text, exactly as a push carries it. */
type HeaderJson = string;

/**
 * The headers a lean capacity peer's worker has read: a push's block number
 * and hash, kept by the exact header text so the peers of one worker that
 * follow the same block hash it once. A header that differs in any byte, also
 * for the same number, is read again, and one that is malformed throws each
 * time, as it would uncached.
 */
export default class LeanHeaders {
    /** Headers kept: the last few blocks, since peers take a block's push close together. */
    static readonly CAPACITY = 8;
    private readonly read = new Map<
        HeaderJson,
        { number: number; hash: string }
    >();
    /** Headers built and hashed so far, cache hits excluded. */
    builds = 0;

    /**
     * The number and hash of the header in `headerJson`, built as a
     * receive-only peer reads it: refused when it is malformed or when its
     * digest holds no Ethereum block hash.
     */
    get(headerJson: HeaderJson): { number: number; hash: string } {
        const known = this.read.get(headerJson);
        if (known) return known;
        this.builds++;
        const header = new SubstrateHeader(
            JSON.parse(headerJson) as SubstrateHeaderJson
        );
        header.ethereumBlockHash();
        const read = { number: header.number, hash: header.hash };
        this.read.set(headerJson, read);
        if (this.read.size > LeanHeaders.CAPACITY)
            this.read.delete(this.read.keys().next().value!);
        return read;
    }
}
