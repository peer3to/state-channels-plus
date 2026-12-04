import { chooseFinalHistoryCounter } from "@/stateManager/dispute/chooseFinalHistoryCounter";
import { randomAddress } from "@test/factory";
import { expect } from "chai";

// the chain's per-transaction calldata limit (64 KiB)
const LIMIT = 65_536;
const A = randomAddress();
const B = randomAddress();
const C = randomAddress();

describe("Unit: chooseFinalHistoryCounter", function () {
    it("no counter -> undefined", function () {
        expect(chooseFinalHistoryCounter([], LIMIT)).to.equal(undefined);
    });

    it("only counters with an empty slash set -> undefined, no kill", function () {
        const chosen = chooseFinalHistoryCounter(
            [
                { name: "conflict", slashes: [], killBytes: 9_000 },
                { name: "regression", slashes: [], killBytes: 8_000 }
            ],
            LIMIT
        );

        expect(chosen).to.equal(undefined);
    });

    it("a fitting counter with an empty slash set and an oversized one that slashes -> the oversized one, too large to send", function () {
        const chosen = chooseFinalHistoryCounter(
            [
                { name: "empty", slashes: [], killBytes: 9_000 },
                { name: "oversized", slashes: [A], killBytes: LIMIT + 1 }
            ],
            LIMIT
        );

        expect(chosen?.name).to.equal("oversized");
    });

    it("two fitting counters -> the one that slashes more addresses, though it comes later", function () {
        const chosen = chooseFinalHistoryCounter(
            [
                { name: "tail", slashes: [], killBytes: 9_000 },
                { name: "hop", slashes: [A, B], killBytes: 9_500 }
            ],
            LIMIT
        );

        expect(chosen?.name).to.equal("hop");
    });

    it("two fitting counters with equal slash sets -> the earlier one", function () {
        const chosen = chooseFinalHistoryCounter(
            [
                { name: "conflict", slashes: [A], killBytes: 9_000 },
                { name: "regression", slashes: [B], killBytes: 8_000 }
            ],
            LIMIT
        );

        expect(chosen?.name).to.equal("conflict");
    });

    it("the larger slash set does not fit one transaction -> the smaller one that fits", function () {
        const chosen = chooseFinalHistoryCounter(
            [
                { name: "oversized", slashes: [A, B, C], killBytes: LIMIT + 1 },
                { name: "fits", slashes: [A], killBytes: LIMIT }
            ],
            LIMIT
        );

        expect(chosen?.name).to.equal("fits");
    });

    it("no counter fits one transaction -> the one with the largest slash set, too large to send", function () {
        const chosen = chooseFinalHistoryCounter(
            [
                { name: "small", slashes: [A], killBytes: LIMIT + 10 },
                { name: "large", slashes: [A, B], killBytes: LIMIT + 20 }
            ],
            LIMIT
        );

        expect(chosen?.name).to.equal("large");
    });
});
