import {
    CURRENT_ETHEREUM_BLOCK_KEY,
    ETHEREUM_BLOCK_HASH_PREFIX,
    ethereumBlockHashKey
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys";
import {
    twox128,
    xxhash64
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/xxhash64";
import { expect } from "chai";
import { concat, hexlify } from "ethers";

describe("Frontier block hash key", function () {
    it("hashes with XXH64 as its reference does", function () {
        expect(xxhash64(new Uint8Array(), 0n)).to.equal(0xef46db3751d8e999n);
        expect(xxhash64(new TextEncoder().encode("a"), 0n)).to.equal(
            0xd24ec4f1a98c6e5bn
        );
    });

    it("builds the storage prefixes of pallet-ethereum as the chain does", function () {
        // the constants were read off a gas test node's metadata keys
        expect(
            hexlify(concat([twox128("Ethereum"), twox128("CurrentBlock")]))
        ).to.equal(CURRENT_ETHEREUM_BLOCK_KEY);
        expect(
            hexlify(concat([twox128("Ethereum"), twox128("BlockHash")]))
        ).to.equal(ETHEREUM_BLOCK_HASH_PREFIX);
    });

    it("keys the hash of block 3 as a gas test node held it", function () {
        // `state_getStorage` of this key answered block 3's Ethereum hash on the node
        expect(ethereumBlockHashKey(3)).to.equal(
            "0x2013754dd003840aea66b349f8241e25a44704b568d21667356a5a050c118746ab7ca4713f811f1f0300000000000000000000000000000000000000000000000000000000000000"
        );
    });
});
