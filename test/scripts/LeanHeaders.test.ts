// @spec-test-coverage-ignore: capacity benchmark tooling; not protocol behavior, no specification or implementation IDs apply
import LeanHeaders from "../../scripts/bench/LeanHeaders";
import type { SubstrateHeaderJson } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import SubstrateHeader from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/SubstrateHeader";
import { expect } from "chai";
import { toBeHex, zeroPadValue } from "ethers";

/** A header whose Frontier log holds an Ethereum block hash; `seed` tells headers apart. */
function header(number: number, seed = 1): SubstrateHeaderJson {
    return {
        parentHash: zeroPadValue(toBeHex(seed), 32),
        number: toBeHex(number),
        stateRoot: zeroPadValue("0x02", 32),
        extrinsicsRoot: zeroPadValue("0x03", 32),
        digest: {
            logs: [
                "0x0661757261",
                "0x0466726f6e8403" + zeroPadValue(toBeHex(seed), 32).slice(2)
            ]
        }
    };
}

describe("LeanHeaders", function () {
    it("gives the number and hash a SubstrateHeader gives", function () {
        const json = header(7);
        const read = new LeanHeaders().get(JSON.stringify(json));
        const built = new SubstrateHeader(json);
        expect(read).to.deep.equal({ number: 7, hash: built.hash });
    });

    it("builds a header once for the same text, however many peers read it, and again for a header of the same number that differs", function () {
        const same = new LeanHeaders();
        const text = JSON.stringify(header(7));
        const first = same.get(text);
        expect(same.get(text), "second read of the same text").to.deep.equal(
            first
        );
        expect(same.get(text), "third read of the same text").to.deep.equal(
            first
        );
        expect(same.builds, "builds for the same text").to.equal(1);

        const differing = new LeanHeaders();
        const one = differing.get(JSON.stringify(header(7, 1)));
        const two = differing.get(JSON.stringify(header(7, 2)));
        expect(two.number, "number of the differing header").to.equal(7);
        expect(two.hash, "hash of the differing header").to.not.equal(one.hash);
        expect(differing.builds, "builds for the differing header").to.equal(2);
    });

    it("refuses a malformed header of a number already read, every time, and a header whose number is no hex u32", function () {
        const headers = new LeanHeaders();
        headers.get(JSON.stringify(header(7)));
        const noFrontierLog = JSON.stringify({
            ...header(7),
            digest: { logs: ["0x0661757261"] }
        });
        expect(
            () => headers.get(noFrontierLog),
            "first read of the malformed header"
        ).to.throw(/Frontier log/);
        expect(
            () => headers.get(noFrontierLog),
            "second read of the malformed header"
        ).to.throw(/Frontier log/);
        expect(headers.builds, "builds of the malformed header").to.equal(3);

        const bad = JSON.stringify({ ...header(7), number: "0x100000000" });
        expect(
            () => new LeanHeaders().get(bad),
            "number that is no hex u32"
        ).to.throw(/no hex u32/);
    });

    it("keeps the last few headers and builds an older one again", function () {
        const headers = new LeanHeaders();
        for (let number = 1; number <= LeanHeaders.CAPACITY; number++)
            headers.get(JSON.stringify(header(number)));
        headers.get(JSON.stringify(header(2)));
        expect(headers.builds).to.equal(LeanHeaders.CAPACITY);
        headers.get(JSON.stringify(header(LeanHeaders.CAPACITY + 1)));
        headers.get(JSON.stringify(header(1)));
        expect(headers.builds).to.equal(LeanHeaders.CAPACITY + 2);
        headers.get(JSON.stringify(header(LeanHeaders.CAPACITY + 1)));
        expect(headers.builds).to.equal(LeanHeaders.CAPACITY + 2);
    });
});
