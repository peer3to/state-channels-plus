import {
    chainRunOfCode,
    estimateOfCode,
    estimateOfPrecompile,
    GAS_CONTRACT,
    GAS_SENDER,
    precompileAddress,
    simulatedEstimate
} from "@test/fixtures/lightClient/ChainGasEstimates";
import { expect } from "chai";
import { concat, toBeHex } from "ethers";

/** Returns the word 0x2a: 18 gas of execution. */
const RETURNS_42 = "0x602a60005260206000f3";
/** The base cost of a transaction. */
const BASE = 21_000n;
/** A call to the contract with no calldata and a 10-byte contract: its proof size without anything the code reads, see the cases below. */
const RETURNS_42_PROOF = 594;

/**
 * A call-family opcode with 64 bytes of input to the empty address 0xaa: out
 * length, out offset, in length 0x40, in offset, the value when there is one,
 * the address, GAS, the opcode and STOP.
 */
function callTo(opcode: string, withValue: boolean): string {
    return `0x6000600060406000${withValue ? "6000" : ""}60aa5a${opcode}00`;
}

describe("LightClient gas estimate at the chain's opcode prices", function () {
    // The chain's prices are those of ChainGasPricing for peer3. The cases pin
    // the gas of hand-written code, summed from Ethereum's prices (EIP-2929,
    // EIP-3860, the yellow paper) and the chain's surcharge; the gas used the
    // gas test node recorded for the same code, in chainGasAnswers.ts, agrees
    // for the transactions that have a probe there. Execution is the run's
    // gas with the intrinsic gas of 21,000 added, no calldata.

    it("prices a new storage slot at 12,252, with the cold slot's 2,100 on top", async function () {
        // PUSH1 3 + PUSH1 3 + SSTORE (12,252 + 2,100 cold) = 14,358
        const chain = await chainRunOfCode("0x600160005500");

        expect(chain.execution).to.equal(Number(BASE) + 14_358);
        expect(chain.gas).to.equal(35_358);
    });

    it("counts the proof size and the storage growth of a new slot once for the slot, however often it is written", async function () {
        // two writes to slot 0: the second is a dirty write at 100
        const chain = await chainRunOfCode("0x60016000556002600055" + "00");

        // 6 + 14,352 + 6 + 100 = 14,464
        expect(chain.execution).to.equal(Number(BASE) + 14_464);
        // the transaction 199 + the recipient 108 + 93 + (76 + 11 bytes of code) + 108 + the slot 116 + 32
        expect(chain.proofSize).to.equal(199 + 396 + 148);
        expect(chain.storageGrowth).to.equal(116);
    });

    it("counts the proof size of a transaction, its recipient and a slot written, and the storage a new slot grows", async function () {
        const chain = await chainRunOfCode("0x600160005500");

        // the transaction 199; the recipient: an account 108, its emptiness
        // 93, the code 76 + 6 bytes, the value transfer 108 = 391; the slot
        // 116 and its write 32
        expect(chain.proofSize).to.equal(199 + 391 + 148);
        expect(chain.storageGrowth).to.equal(116);
    });

    it("counts no storage growth for a write of zero to a slot that holds nothing", async function () {
        // PUSH1 3 + PUSH1 3 + SSTORE of zero over zero: cold 2,100 + 100 warm no-op
        const chain = await chainRunOfCode("0x600060005500");

        expect(chain.storageGrowth).to.equal(0);
        expect(chain.execution).to.equal(Number(BASE) + 2_206);
    });

    it("counts the proof size of a slot read, and no growth", async function () {
        // PUSH1 3 + SLOAD cold 2,100
        const chain = await chainRunOfCode("0x60005400");

        expect(chain.execution).to.equal(Number(BASE) + 2_103);
        // 199 + (108 + 93 + 76 + 4 + 108) + 116
        expect(chain.proofSize).to.equal(199 + 389 + 116);
        expect(chain.storageGrowth).to.equal(0);
    });

    it("adds 900 and 3 per word of the input to a CALL, and counts the account read of its value transfer", async function () {
        const chain = await chainRunOfCode(callTo("f1", true));

        // 6 PUSH 18 + GAS 2 + CALL (2,600 cold + 6 memory) + 900 + 3 x 2 words
        expect(chain.execution).to.equal(Number(BASE) + 3_532);
        expect(chain.gas).to.equal(24_532);
        // 199 + (108 + 93 + 76 + 15 + 108) + the callee (76 + 93) + the transfer 108
        expect(chain.proofSize).to.equal(199 + 400 + 169 + 108);
    });

    it("adds 900 and 3 per word of the input to a CALLCODE, and counts the account read of its value transfer", async function () {
        const chain = await chainRunOfCode(callTo("f2", true));

        expect(chain.execution).to.equal(Number(BASE) + 3_532);
        expect(chain.gas).to.equal(24_532);
        expect(chain.proofSize).to.equal(199 + 400 + 169 + 108);
    });

    it("adds 900 and 3 per word of the input to a DELEGATECALL, which transfers no value", async function () {
        const chain = await chainRunOfCode(callTo("f4", false));

        // 5 PUSH 15 + GAS 2 + DELEGATECALL (2,600 + 6) + 900 + 3 x 2
        expect(chain.execution).to.equal(Number(BASE) + 3_529);
        expect(chain.gas).to.equal(24_529);
        // 199 + (108 + 93 + 76 + 13 + 108) + (76 + 93)
        expect(chain.proofSize).to.equal(199 + 398 + 169);
    });

    it("adds 900 and 3 per word of the input to a STATICCALL, which transfers no value", async function () {
        const chain = await chainRunOfCode(callTo("fa", false));

        expect(chain.execution).to.equal(Number(BASE) + 3_529);
        expect(chain.gas).to.equal(24_529);
        expect(chain.proofSize).to.equal(199 + 398 + 169);
    });

    it("adds 2,600 to a cold EXTCODESIZE", async function () {
        // PUSH1 3 + EXTCODESIZE (2,600 cold + 2,600)
        const chain = await chainRunOfCode("0x60bb3b00");

        expect(chain.execution).to.equal(Number(BASE) + 5_203);
        expect(chain.gas).to.equal(26_203);
    });

    it("adds 2,600 to a cold EXTCODEHASH", async function () {
        const chain = await chainRunOfCode("0x60bb3f00");

        expect(chain.execution).to.equal(Number(BASE) + 5_203);
    });

    it("adds 2,600 to a cold EXTCODECOPY", async function () {
        // 4 PUSH 12 + EXTCODECOPY (2,600 cold, no words + 2,600)
        const chain = await chainRunOfCode("0x60006000600060bb3c00");

        expect(chain.execution).to.equal(Number(BASE) + 5_212);
    });

    it("adds nothing to an EXTCODESIZE of an account the transaction already read, and counts its code once", async function () {
        // EXTCODESIZE 0xbb, POP, EXTCODESIZE 0xbb: 3 + 5,200 + 2 + 3 + 100
        const chain = await chainRunOfCode("0x60bb3b5060bb3b00");

        expect(chain.execution).to.equal(Number(BASE) + 5_308);
        // 199 + (108 + 93 + 76 + 8 + 108) + the code of 0xbb, 76 bytes of metadata and none of code
        expect(chain.proofSize).to.equal(199 + 393 + 76);
    });

    it("adds 60 and 12 per word of the input to SHA3", async function () {
        // 2 PUSH 6 + SHA3 (30 + 6 x 2 words + 6 memory) + 60 + 12 x 2
        const chain = await chainRunOfCode("0x604060002000");

        expect(chain.execution).to.equal(Number(BASE) + 138);
        expect(chain.gas).to.equal(21_138);
    });

    it("adds 60 to SHA3 of no input", async function () {
        // 2 PUSH 6 + SHA3 30 + 60
        const chain = await chainRunOfCode("0x600060002000");

        expect(chain.execution).to.equal(Number(BASE) + 96);
    });

    it("adds 12 per word of the init code to CREATE2, and counts a write and two account reads", async function () {
        // 4 PUSH 12 + CREATE2 (32,000 + 2 x 2 init code + 6 x 2 hashed + 6 memory) + 12 x 2
        const chain = await chainRunOfCode("0x6000604060006000f500");

        expect(chain.execution).to.equal(Number(BASE) + 32_058);
        expect(chain.gas).to.equal(53_058);
        // 199 + (108 + 93 + 76 + 10 + 108) + the write 32 + two accounts 216
        expect(chain.proofSize).to.equal(199 + 395 + 248);
    });

    it("counts a write and two account reads for CREATE", async function () {
        // 3 PUSH 9 + CREATE 32,000
        const chain = await chainRunOfCode("0x600060006000f000");

        expect(chain.execution).to.equal(Number(BASE) + 32_009);
        // 199 + (108 + 93 + 76 + 8 + 108) + 248
        expect(chain.proofSize).to.equal(199 + 393 + 248);
    });

    it("counts the account read of a BALANCE", async function () {
        // PUSH1 3 + BALANCE cold 2,600
        const chain = await chainRunOfCode("0x60bb3100");

        expect(chain.execution).to.equal(Number(BASE) + 2_603);
        // 199 + (108 + 93 + 76 + 4 + 108) + 108
        expect(chain.proofSize).to.equal(199 + 389 + 108);
    });

    it("counts the emptiness check of a SELFDESTRUCT", async function () {
        // PUSH1 3 + SELFDESTRUCT (5,000 + 2,600 cold beneficiary)
        const chain = await chainRunOfCode("0x60bbff");

        expect(chain.execution).to.equal(Number(BASE) + 7_603);
        // 199 + (108 + 93 + 76 + 3 + 108) + 93
        expect(chain.proofSize).to.equal(199 + 388 + 93);
    });
});

describe("LightClient gas estimate at the chain's precompile prices", function () {
    // Ethereum's precompiles at the multiple of their price the chain charges
    // (PRECOMPILE_PRICE: 1, 2, 1, 1, 2, 26, 5, 11, 12, 2 for addresses 0 to 9),
    // with Prague's prices (EIP-2565 modexp, EIP-1108 bn128), summed with the
    // calldata's intrinsic gas; the gas used the gas test node recorded for
    // the same transactions, in chainGasAnswers.ts, agrees.

    it("charges twice Ethereum's 3,000 for ecrecover", async function () {
        // 128 zero bytes of calldata: 21,000 + 128 x 4, and 3,000 x 2
        const chain = await estimateOfPrecompile(1, "0x" + "00".repeat(128));

        expect(chain.gas).to.equal(21_512 + 6_000);
    });

    it("charges Ethereum's price for sha256", async function () {
        // 60 + 12 x 0 words, x 1
        const chain = await estimateOfPrecompile(2);

        expect(chain.gas).to.equal(21_060);
    });

    it("charges Ethereum's price for ripemd160", async function () {
        // 600 + 120 x 0 words, x 1
        const chain = await estimateOfPrecompile(3);

        expect(chain.gas).to.equal(21_600);
    });

    it("charges twice Ethereum's price for identity", async function () {
        // 15 + 3 x 0 words, x 2
        const chain = await estimateOfPrecompile(4);

        expect(chain.gas).to.equal(21_030);
    });

    it("charges 5 times Ethereum's 150 for bn128 addition, and sees no price gap", async function () {
        const chain = await estimateOfPrecompile(6);

        expect(chain.gas).to.equal(21_000 + 750);
        expect(chain.hasPriceGap).to.equal(false);
    });

    it("charges 11 times Ethereum's 6,000 for bn128 multiplication", async function () {
        // 96 zero bytes of calldata: 21,000 + 96 x 4, and 6,000 x 11
        const chain = await estimateOfPrecompile(7, "0x" + "00".repeat(96));

        expect(chain.gas).to.equal(21_384 + 66_000);
    });

    it("charges 12 times Ethereum's 45,000 for a bn128 pairing of no pair", async function () {
        const chain = await estimateOfPrecompile(8);

        expect(chain.gas).to.equal(21_000 + 540_000);
    });

    it("charges twice Ethereum's 1 per round for blake2f", async function () {
        // 100,000 rounds (0x000186a0), 208 zero bytes and a zero final flag
        // byte: 213 bytes of calldata, 3 non-zero: 21,000 + 210 x 4 + 3 x 16;
        // 100,000 x 2
        const chain = await estimateOfPrecompile(
            9,
            concat(["0x000186a0", "0x" + "00".repeat(208), "0x00"])
        );

        expect(chain.gas).to.equal(21_888 + 200_000);
    });

    it("charges 26 times the 200 that Prague's modexp costs at least, and says the chain's price is higher", async function () {
        // lengths 1, 1, 1, then the bytes 2, 3, 5: 93 zero and 6 non-zero
        // bytes of calldata, 21,000 + 93 x 4 + 6 x 16; 200 x 26
        const chain = await estimateOfPrecompile(
            5,
            concat([toBeHex(1, 32), toBeHex(1, 32), toBeHex(1, 32), "0x020305"])
        );

        expect(chain.gas).to.equal(21_468 + 5_200);
        expect(chain.hasPriceGap).to.equal(true);
    });
});

describe("LightClient gas estimate's transaction terms", function () {
    it("charges the EIP-7623 floor for a call with much calldata, where it is above the gas used", async function () {
        // 61 zero and 20,007 non-zero bytes: 21,000 + 10 x (61 + 4 x 20,007)
        const data = "0x" + "00".repeat(61) + "ff".repeat(20_007);

        const value = await estimateOfCode(RETURNS_42, { data });

        if (value.kind !== "estimate") throw new Error("Expected an estimate");
        expect(value.floor).to.equal(821_890);
        expect(value.gas).to.equal(821_890);
        expect(value.chain?.gas).to.equal(821_890);
    });

    it("charges the gas used where it is above the EIP-7623 floor", async function () {
        // 100 non-zero bytes: the floor is 21,000 + 10 x 400 = 25,000; the
        // intrinsic gas 21,000 + 100 x 16 = 22,600, and a new slot 22,106
        // at Ethereum's prices, 14,358 at the chain's
        const data = "0x" + "ff".repeat(100);

        const value = await estimateOfCode("0x600160005500", { data });

        if (value.kind !== "estimate") throw new Error("Expected an estimate");
        expect(value.floor).to.equal(25_000);
        expect(value.gas).to.equal(22_600 + 22_106);
        expect(value.chain?.execution).to.equal(22_600 + 14_358);
    });

    it("charges 2,400 for each address of the access list and 1,900 for each of its keys", async function () {
        const accessList = [
            {
                address: `0x${"ab".repeat(20)}`,
                storageKeys: [toBeHex(1, 32), toBeHex(2, 32)]
            }
        ];

        const value = await estimateOfCode(RETURNS_42, { accessList });

        if (value.kind !== "estimate") throw new Error("Expected an estimate");
        // 21,000 + 2,400 + 2 x 1,900
        expect(value.intrinsic).to.equal(27_200);
        expect(value.gas).to.equal(27_200 + 18);
        // the proof size of the access list: 20 + 1 + 2 x 32 = 85
        expect(value.chain?.proofSize).to.equal(RETURNS_42_PROOF + 85);
    });

    it("adds 32 bytes of proof size for each fee field the request names", async function () {
        const value = await estimateOfCode(RETURNS_42, {
            fees: {
                gasPrice: true,
                maxFeePerGas: true,
                maxPriorityFeePerGas: true
            }
        });

        if (value.kind !== "estimate") throw new Error("Expected an estimate");
        expect(value.chain?.proofSize).to.equal(RETURNS_42_PROOF + 3 * 32);
    });

    it("charges the proof size's gas, 14 a byte, of a contract with 24,000 bytes of code, where that is above the gas used", async function () {
        // 199 + (108 + 93 + 76 + 24,000 + 108) = 24,584 bytes x
        // floor(75,000,000 / (5 x 1,024 x 1,024)) = 14
        const chain = await chainRunOfCode("0x" + "00".repeat(24_000));

        expect(chain.proofSize).to.equal(24_584);
        expect(chain.execution).to.equal(21_000);
        expect(chain.gas).to.equal(24_584 * 14);
    });

    it("charges, for a call that names a gas price, the 32 bytes more as the gas test node recorded for its transaction", async function () {
        // the same contract: the gas used the gas test node recorded is 344,624 = 24,616 x 14
        const chain = await chainRunOfCode("0x" + "00".repeat(24_000), {
            fees: {
                gasPrice: true,
                maxFeePerGas: false,
                maxPriorityFeePerGas: false
            }
        });

        expect(chain.gas).to.equal(344_624);
    });
});

describe("LightClient gas estimate's outcomes the endpoint answers", function () {
    it("says the sender's balance is short when the value is one more than it holds", async function () {
        const value = await simulatedEstimate(
            { value: 6n },
            {
                [GAS_CONTRACT]: { code: RETURNS_42 },
                [GAS_SENDER]: { code: "0x", balance: 5n }
            }
        );

        expect(value.kind).to.equal("balanceShort");
    });

    it("simulates a transfer of the whole balance of the sender", async function () {
        const value = await simulatedEstimate(
            { value: 5n },
            {
                [GAS_CONTRACT]: { code: RETURNS_42 },
                [GAS_SENDER]: { code: "0x", balance: 5n }
            }
        );

        expect(value.kind).to.equal("estimate");
    });

    it("says the sender's balance is short for a sender the chain holds nothing of", async function () {
        const value = await estimateOfCode(RETURNS_42, { value: 1n });

        expect(value.kind).to.equal("balanceShort");
    });

    it("says an estimate to modexp is priced below the chain's and gives the gas short of the chain's", async function () {
        const value = await simulatedEstimate(
            {
                to: precompileAddress(5),
                data: concat([
                    toBeHex(1, 32),
                    toBeHex(1, 32),
                    toBeHex(1, 32),
                    "0x020305"
                ])
            },
            {}
        );

        if (value.kind !== "estimate") throw new Error("Expected an estimate");
        expect(value.chain?.hasPriceGap).to.equal(true);
        expect(value.chain?.gas).to.equal(26_668);
    });
});
