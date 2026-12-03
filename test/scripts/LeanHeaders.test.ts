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

    it("builds a header once for the same text, however many peers read it", function () {
        const headers = new LeanHeaders();
        const text = JSON.stringify(header(7));
        const first = headers.get(text);
        expect(headers.get(text)).to.deep.equal(first);
        expect(headers.get(text)).to.deep.equal(first);
        expect(headers.builds).to.equal(1);
    });

    it("builds again for a header of the same number that differs", function () {
        const headers = new LeanHeaders();
        const first = headers.get(JSON.stringify(header(7, 1)));
        const second = headers.get(JSON.stringify(header(7, 2)));
        expect(second.number).to.equal(7);
        expect(second.hash).to.not.equal(first.hash);
        expect(headers.builds).to.equal(2);
    });

    it("refuses a malformed header of a number already read, every time", function () {
        const headers = new LeanHeaders();
        headers.get(JSON.stringify(header(7)));
        const noFrontierLog = JSON.stringify({
            ...header(7),
            digest: { logs: ["0x0661757261"] }
        });
        expect(() => headers.get(noFrontierLog)).to.throw(/Frontier log/);
        expect(() => headers.get(noFrontierLog)).to.throw(/Frontier log/);
        expect(headers.builds).to.equal(3);
    });

    it("refuses a header whose number is no hex u32", function () {
        const bad = JSON.stringify({ ...header(7), number: "0x100000000" });
        expect(() => new LeanHeaders().get(bad)).to.throw(/no hex u32/);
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
