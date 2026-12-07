import {
    chainRunOfCode,
    estimateOfCode,
    estimateOfPrecompile,
    GAS_CONTRACT,
    GAS_SENDER,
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

    it("prices a new storage slot at 12,252, with the cold slot's 2,100 on top, counts the proof size and the storage growth of a new slot once for the slot however often it is written, and counts the proof size of a transaction, its recipient and a slot written", async function () {
        // PUSH1 3 + PUSH1 3 + SSTORE (12,252 + 2,100 cold) = 14,358
        const slot = await chainRunOfCode("0x600160005500");

        expect(slot.execution, "new slot execution").to.equal(
            Number(BASE) + 14_358
        );
        expect(slot.gas, "new slot gas").to.equal(35_358);
        // the transaction 199; the recipient: an account 108, its emptiness
        // 93, the code 76 + 6 bytes, the value transfer 108 = 391; the slot
        // 116 and its write 32
        expect(slot.proofSize, "new slot proof size").to.equal(199 + 391 + 148);
        expect(slot.storageGrowth, "new slot growth").to.equal(116);

        // two writes to slot 0: the second is a dirty write at 100
        const twice = await chainRunOfCode("0x60016000556002600055" + "00");

        // 6 + 14,352 + 6 + 100 = 14,464
        expect(twice.execution, "slot written twice execution").to.equal(
            Number(BASE) + 14_464
        );
        // the transaction 199 + the recipient 108 + 93 + (76 + 11 bytes of code) + 108 + the slot 116 + 32
        expect(twice.proofSize, "slot written twice proof size").to.equal(
            199 + 396 + 148
        );
        expect(twice.storageGrowth, "slot written twice growth").to.equal(116);
    });

    it("counts no storage growth for a write of zero to a slot that holds nothing, and the proof size of a slot read with no growth", async function () {
        // PUSH1 3 + PUSH1 3 + SSTORE of zero over zero: cold 2,100 + 100 warm no-op
        const zeroWrite = await chainRunOfCode("0x600060005500");

        expect(zeroWrite.storageGrowth, "zero write growth").to.equal(0);
        expect(zeroWrite.execution, "zero write execution").to.equal(
            Number(BASE) + 2_206
        );

        // PUSH1 3 + SLOAD cold 2,100
        const read = await chainRunOfCode("0x60005400");

        expect(read.execution, "slot read execution").to.equal(
            Number(BASE) + 2_103
        );
        // 199 + (108 + 93 + 76 + 4 + 108) + 116
        expect(read.proofSize, "slot read proof size").to.equal(
            199 + 389 + 116
        );
        expect(read.storageGrowth, "slot read growth").to.equal(0);
    });

    it("adds 900 and 3 per word of the input to a CALL, a CALLCODE, a DELEGATECALL and a STATICCALL, and counts the account read of the value transfer of the first two", async function () {
        const call = await chainRunOfCode(callTo("f1", true));

        // 6 PUSH 18 + GAS 2 + CALL (2,600 cold + 6 memory) + 900 + 3 x 2 words
        expect(call.execution, "CALL execution").to.equal(Number(BASE) + 3_532);
        expect(call.gas, "CALL gas").to.equal(24_532);
        // 199 + (108 + 93 + 76 + 15 + 108) + the callee (76 + 93) + the transfer 108
        expect(call.proofSize, "CALL proof size").to.equal(
            199 + 400 + 169 + 108
        );

        const callCode = await chainRunOfCode(callTo("f2", true));

        expect(callCode.execution, "CALLCODE execution").to.equal(
            Number(BASE) + 3_532
        );
        expect(callCode.gas, "CALLCODE gas").to.equal(24_532);
        expect(callCode.proofSize, "CALLCODE proof size").to.equal(
            199 + 400 + 169 + 108
        );

        const delegateCall = await chainRunOfCode(callTo("f4", false));

        // 5 PUSH 15 + GAS 2 + DELEGATECALL (2,600 + 6) + 900 + 3 x 2
        expect(delegateCall.execution, "DELEGATECALL execution").to.equal(
            Number(BASE) + 3_529
        );
        expect(delegateCall.gas, "DELEGATECALL gas").to.equal(24_529);
        // 199 + (108 + 93 + 76 + 13 + 108) + (76 + 93)
        expect(delegateCall.proofSize, "DELEGATECALL proof size").to.equal(
            199 + 398 + 169
        );

        const staticCall = await chainRunOfCode(callTo("fa", false));

        expect(staticCall.execution, "STATICCALL execution").to.equal(
            Number(BASE) + 3_529
        );
        expect(staticCall.gas, "STATICCALL gas").to.equal(24_529);
        expect(staticCall.proofSize, "STATICCALL proof size").to.equal(
            199 + 398 + 169
        );
    });

    it("adds 2,600 to a cold EXTCODESIZE, EXTCODEHASH and EXTCODECOPY, and nothing to an EXTCODESIZE of an account the transaction already read, counting its code once", async function () {
        // PUSH1 3 + EXTCODESIZE (2,600 cold + 2,600)
        const size = await chainRunOfCode("0x60bb3b00");

        expect(size.execution, "EXTCODESIZE execution").to.equal(
            Number(BASE) + 5_203
        );
        expect(size.gas, "EXTCODESIZE gas").to.equal(26_203);

        const hash = await chainRunOfCode("0x60bb3f00");

        expect(hash.execution, "EXTCODEHASH execution").to.equal(
            Number(BASE) + 5_203
        );

        // 4 PUSH 12 + EXTCODECOPY (2,600 cold, no words + 2,600)
        const copy = await chainRunOfCode("0x60006000600060bb3c00");

        expect(copy.execution, "EXTCODECOPY execution").to.equal(
            Number(BASE) + 5_212
        );

        // EXTCODESIZE 0xbb, POP, EXTCODESIZE 0xbb: 3 + 5,200 + 2 + 3 + 100
        const warm = await chainRunOfCode("0x60bb3b5060bb3b00");

        expect(warm.execution, "warm EXTCODESIZE execution").to.equal(
            Number(BASE) + 5_308
        );
        // 199 + (108 + 93 + 76 + 8 + 108) + the code of 0xbb, 76 bytes of metadata and none of code
        expect(warm.proofSize, "warm EXTCODESIZE proof size").to.equal(
            199 + 393 + 76
        );
    });

    it("adds 60 and 12 per word of the input to SHA3, rounds the words up, and adds 60 to SHA3 of no input", async function () {
        // 2 PUSH 6 + SHA3 (30 + 6 x 2 words + 6 memory) + 60 + 12 x 2
        const sha3 = await chainRunOfCode("0x604060002000");

        expect(sha3.execution, "SHA3 execution").to.equal(Number(BASE) + 138);
        expect(sha3.gas, "SHA3 gas").to.equal(21_138);

        // 33 bytes are 2 words: 2 PUSH 6 + SHA3 (30 + 6 x 2 + 6 memory) + 60 + 12 x 2
        const rounded = await chainRunOfCode("0x602160002000");

        expect(rounded.execution, "SHA3 of 33 bytes execution").to.equal(
            Number(BASE) + 138
        );

        // 2 PUSH 6 + SHA3 30 + 60
        const empty = await chainRunOfCode("0x600060002000");

        expect(empty.execution, "SHA3 of no input execution").to.equal(
            Number(BASE) + 96
        );
    });

    it("adds 12 per word of the init code to CREATE2, and counts a write and two account reads for it and for CREATE", async function () {
        // 4 PUSH 12 + CREATE2 (32,000 + 2 x 2 init code + 6 x 2 hashed + 6 memory) + 12 x 2
        const create2 = await chainRunOfCode("0x6000604060006000f500");

        expect(create2.execution, "CREATE2 execution").to.equal(
            Number(BASE) + 32_058
        );
        expect(create2.gas, "CREATE2 gas").to.equal(53_058);
        // 199 + (108 + 93 + 76 + 10 + 108) + the write 32 + two accounts 216
        expect(create2.proofSize, "CREATE2 proof size").to.equal(
            199 + 395 + 248
        );

        // 3 PUSH 9 + CREATE 32,000
        const create = await chainRunOfCode("0x600060006000f000");

        expect(create.execution, "CREATE execution").to.equal(
            Number(BASE) + 32_009
        );
        // 199 + (108 + 93 + 76 + 8 + 108) + 248
        expect(create.proofSize, "CREATE proof size").to.equal(199 + 393 + 248);
    });

    it("counts the account read of a BALANCE and the emptiness check of a SELFDESTRUCT", async function () {
        // PUSH1 3 + BALANCE cold 2,600
        const balance = await chainRunOfCode("0x60bb3100");

        expect(balance.execution, "BALANCE execution").to.equal(
            Number(BASE) + 2_603
        );
        // 199 + (108 + 93 + 76 + 4 + 108) + 108
        expect(balance.proofSize, "BALANCE proof size").to.equal(
            199 + 389 + 108
        );

        // PUSH1 3 + SELFDESTRUCT (5,000 + 2,600 cold beneficiary)
        const selfDestruct = await chainRunOfCode("0x60bbff");

        expect(selfDestruct.execution, "SELFDESTRUCT execution").to.equal(
            Number(BASE) + 7_603
        );
        // 199 + (108 + 93 + 76 + 3 + 108) + 93
        expect(selfDestruct.proofSize, "SELFDESTRUCT proof size").to.equal(
            199 + 388 + 93
        );
    });
});

describe("LightClient gas estimate at the chain's precompile prices", function () {
    // Ethereum's precompiles at the multiple of their price the chain charges
    // (PRECOMPILE_PRICE: 1, 2, 1, 1, 2, 26, 5, 11, 12, 2 for addresses 0 to 9),
    // with Prague's prices (EIP-2565 modexp, EIP-1108 bn128), summed with the
    // calldata's intrinsic gas; the gas used the gas test node recorded for
    // the same transactions, in chainGasAnswers.ts, agrees.

    it("charges the multiple of Ethereum's price the chain charges for each of the precompiles 1 to 9, and says the chain's price is higher only for modexp", async function () {
        // 128 zero bytes of calldata: 21,000 + 128 x 4, and 3,000 x 2
        const ecrecover = await estimateOfPrecompile(
            1,
            "0x" + "00".repeat(128)
        );

        expect(ecrecover.gas, "ecrecover").to.equal(21_512 + 6_000);

        // 60 + 12 x 0 words, x 1
        const sha256 = await estimateOfPrecompile(2);

        expect(sha256.gas, "sha256").to.equal(21_060);

        // 600 + 120 x 0 words, x 1
        const ripemd160 = await estimateOfPrecompile(3);

        expect(ripemd160.gas, "ripemd160").to.equal(21_600);

        // 15 + 3 x 0 words, x 2
        const identity = await estimateOfPrecompile(4);

        expect(identity.gas, "identity").to.equal(21_030);

        // lengths 1, 1, 1, then the bytes 2, 3, 5: 93 zero and 6 non-zero
        // bytes of calldata, 21,000 + 93 x 4 + 6 x 16; 200 x 26
        const modexp = await estimateOfPrecompile(
            5,
            concat([toBeHex(1, 32), toBeHex(1, 32), toBeHex(1, 32), "0x020305"])
        );

        expect(modexp.gas, "modexp: 26 times the 200 of Prague").to.equal(
            21_468 + 5_200
        );
        expect(modexp.hasPriceGap, "modexp price gap").to.equal(true);

        const bn128Add = await estimateOfPrecompile(6);

        expect(bn128Add.gas, "bn128 addition: 5 times 150").to.equal(
            21_000 + 750
        );
        expect(bn128Add.hasPriceGap, "bn128 addition price gap").to.equal(
            false
        );

        // 96 zero bytes of calldata: 21,000 + 96 x 4, and 6,000 x 11
        const bn128Mul = await estimateOfPrecompile(7, "0x" + "00".repeat(96));

        expect(bn128Mul.gas, "bn128 multiplication: 11 times 6,000").to.equal(
            21_384 + 66_000
        );

        const bn128Pairing = await estimateOfPrecompile(8);

        expect(
            bn128Pairing.gas,
            "bn128 pairing of no pair: 12 times 45,000"
        ).to.equal(21_000 + 540_000);

        // 100,000 rounds (0x000186a0), 208 zero bytes and a zero final flag
        // byte: 213 bytes of calldata, 3 non-zero: 21,000 + 210 x 4 + 3 x 16;
        // 100,000 x 2
        const blake2f = await estimateOfPrecompile(
            9,
            concat(["0x000186a0", "0x" + "00".repeat(208), "0x00"])
        );

        expect(blake2f.gas, "blake2f: twice 1 per round").to.equal(
            21_888 + 200_000
        );
    });
});

describe("LightClient gas estimate's transaction terms", function () {
    it("charges the EIP-7623 floor for a call with much calldata where it is above the gas used, and the gas used where it is above the floor", async function () {
        // 61 zero and 20,007 non-zero bytes: 21,000 + 10 x (61 + 4 x 20,007)
        const floorData = "0x" + "00".repeat(61) + "ff".repeat(20_007);

        const aboveFloor = await estimateOfCode(RETURNS_42, {
            data: floorData
        });

        if (aboveFloor.kind !== "estimate")
            throw new Error("Expected an estimate");
        expect(aboveFloor.floor, "floor above the gas used: floor").to.equal(
            821_890
        );
        expect(aboveFloor.gas, "floor above the gas used: gas").to.equal(
            821_890
        );
        expect(
            aboveFloor.chain?.gas,
            "floor above the gas used: chain gas"
        ).to.equal(821_890);

        // 100 non-zero bytes: the floor is 21,000 + 10 x 400 = 25,000; the
        // intrinsic gas 21,000 + 100 x 16 = 22,600, and a new slot 22,106
        // at Ethereum's prices, 14,358 at the chain's
        const data = "0x" + "ff".repeat(100);

        const belowGasUsed = await estimateOfCode("0x600160005500", { data });

        if (belowGasUsed.kind !== "estimate")
            throw new Error("Expected an estimate");
        expect(belowGasUsed.floor, "gas used above the floor: floor").to.equal(
            25_000
        );
        expect(belowGasUsed.gas, "gas used above the floor: gas").to.equal(
            22_600 + 22_106
        );
        expect(
            belowGasUsed.chain?.execution,
            "gas used above the floor: chain execution"
        ).to.equal(22_600 + 14_358);
    });

    it("charges 2,400 for each address of the access list and 1,900 for each of its keys, and counts the proof size of the access list and of 32 bytes for each fee field the request names", async function () {
        const accessList = [
            {
                address: `0x${"ab".repeat(20)}`,
                storageKeys: [toBeHex(1, 32), toBeHex(2, 32)]
            }
        ];

        const listed = await estimateOfCode(RETURNS_42, { accessList });

        if (listed.kind !== "estimate") throw new Error("Expected an estimate");
        // 21,000 + 2,400 + 2 x 1,900
        expect(listed.intrinsic, "access list intrinsic").to.equal(27_200);
        expect(listed.gas, "access list gas").to.equal(27_200 + 18);
        // the proof size of the access list: 20 + 1 + 2 x 32 = 85
        expect(listed.chain?.proofSize, "access list proof size").to.equal(
            RETURNS_42_PROOF + 85
        );

        const priced = await estimateOfCode(RETURNS_42, {
            fees: {
                gasPrice: true,
                maxFeePerGas: true,
                maxPriorityFeePerGas: true
            }
        });

        if (priced.kind !== "estimate") throw new Error("Expected an estimate");
        expect(priced.chain?.proofSize, "fee fields proof size").to.equal(
            RETURNS_42_PROOF + 3 * 32
        );
    });

    it("charges the proof size's gas, 14 a byte, of a contract with 24,000 bytes of code where that is above the gas used, and 32 bytes more for a call that names a gas price", async function () {
        // 199 + (108 + 93 + 76 + 24,000 + 108) = 24,584 bytes x
        // floor(75,000,000 / (5 x 1,024 x 1,024)) = 14
        const chain = await chainRunOfCode("0x" + "00".repeat(24_000));

        expect(chain.proofSize, "proof size").to.equal(24_584);
        expect(chain.execution, "execution").to.equal(21_000);
        expect(chain.gas, "gas").to.equal(24_584 * 14);

        // the same contract: the gas used the gas test node recorded is 344,624 = 24,616 x 14
        const priced = await chainRunOfCode("0x" + "00".repeat(24_000), {
            fees: {
                gasPrice: true,
                maxFeePerGas: false,
                maxPriorityFeePerGas: false
            }
        });

        expect(priced.gas, "gas with a gas price").to.equal(344_624);
    });
});

describe("LightClient gas estimate's outcomes the endpoint answers", function () {
    it("says the sender's balance is short when the value is one more than it holds or the chain holds nothing of the sender, and simulates a transfer of the whole balance", async function () {
        const oneMore = await simulatedEstimate(
            { value: 6n },
            {
                [GAS_CONTRACT]: { code: RETURNS_42 },
                [GAS_SENDER]: { code: "0x", balance: 5n }
            }
        );

        expect(oneMore.kind, "value one more than the balance").to.equal(
            "balanceShort"
        );

        const whole = await simulatedEstimate(
            { value: 5n },
            {
                [GAS_CONTRACT]: { code: RETURNS_42 },
                [GAS_SENDER]: { code: "0x", balance: 5n }
            }
        );

        expect(whole.kind, "value the whole balance").to.equal("estimate");

        const nothing = await estimateOfCode(RETURNS_42, { value: 1n });

        expect(nothing.kind, "sender the chain holds nothing of").to.equal(
            "balanceShort"
        );
    });
});
