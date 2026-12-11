import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import {
    accountProbeCode,
    answeringPrecompile,
    lightClientOverAccounts,
    staticCallerCode
} from "@test/fixtures/lightClient/RecordedAccountsReader";
import { expect } from "chai";
import { keccak256, toBeHex, zeroPadValue } from "ethers";

/** What the chain stores at each precompile address it serves itself. */
const STUB = "0x60006000fd";
const STUB_ADDRESS = "0x0000000000000000000000000000000000000102";
/** Where the application registers its precompile, which the chain holds the stub at. */
const REGISTERED = "0x0000000000000000000000000000000000000101";
const CHAIN_PRECOMPILE_LIST_ADDRESS =
    "0x0000000000000000000000000000000000000800";
const EMPTY_ADDRESS = "0x0000000000000000000000000000000000000103";
const CALLER = `0x${"c0de".repeat(10)}`;
const ANSWER = toBeHex(0xabcd, 32);
/** Returns the word 0x2a. */
const RETURNS_42 = "0x602a60005260206000f3";

describe("LightClient precompiles of the application and of the chain", function () {
    it("leaves to the node a call to an address that is no registered precompile and holds the chain's stub, and the whole call when a contract in it reaches such an address", async function () {
        const direct = lightClientOverAccounts({
            [STUB_ADDRESS]: { code: STUB }
        });

        const directFailure = await direct
            .call({ to: STUB_ADDRESS, data: "0x" })
            .then(
                () => undefined,
                (error: unknown) => error
            );

        expect(directFailure, "call to the address")
            .to.be.instanceOf(NotLocalError)
            .and.include({ reason: "chainPrecompile" });

        const viaContract = lightClientOverAccounts({
            [STUB_ADDRESS]: { code: STUB },
            [CALLER]: { code: staticCallerCode(STUB_ADDRESS) }
        });

        const failure = await viaContract.call({ to: CALLER, data: "0x" }).then(
            () => undefined,
            (error: unknown) => error
        );

        expect(failure, "call through a contract")
            .to.be.instanceOf(NotLocalError)
            .and.include({ reason: "chainPrecompile" });
    });

    it("runs a registered precompile at an address that holds the chain's stub, also when a contract in the call reaches it", async function () {
        const direct = lightClientOverAccounts(
            { [REGISTERED]: { code: STUB } },
            [answeringPrecompile(REGISTERED, ANSWER)]
        );

        const directAnswer = await direct.call({ to: REGISTERED, data: "0x" });

        expect(directAnswer.value, "call to the address").to.deep.equal({
            kind: "return",
            data: ANSWER
        });

        const viaContract = lightClientOverAccounts(
            {
                [REGISTERED]: { code: STUB },
                [CALLER]: { code: staticCallerCode(REGISTERED) }
            },
            [answeringPrecompile(REGISTERED, ANSWER)]
        );

        const answer = await viaContract.call({ to: CALLER, data: "0x" });

        expect(answer.value, "call through a contract").to.deep.equal({
            kind: "return",
            data: ANSWER
        });
    });

    it("answers the size, balance and code hash of a registered precompile's address as the chain holds them", async function () {
        const lightClient = lightClientOverAccounts(
            {
                [REGISTERED]: { code: STUB, balance: 7n },
                [CALLER]: { code: accountProbeCode(REGISTERED) }
            },
            [answeringPrecompile(REGISTERED, ANSWER)]
        );

        const answer = await lightClient.call({ to: CALLER, data: "0x" });

        expect(answer.value).to.deep.equal({
            kind: "return",
            data:
                "0x" +
                [
                    toBeHex(5, 32),
                    toBeHex(7, 32),
                    zeroPadValue(keccak256(STUB), 32)
                ]
                    .map((word) => word.slice(2))
                    .join("")
        });
    });

    it("runs the code of an address as an account when it is not the stub, also at the address the chain once served, and treats an empty address that is no registered precompile as a normal account", async function () {
        const served = lightClientOverAccounts({
            [CHAIN_PRECOMPILE_LIST_ADDRESS]: { code: RETURNS_42 }
        });

        const answer = await served.call({
            to: CHAIN_PRECOMPILE_LIST_ADDRESS,
            data: "0x"
        });

        expect(answer.value, "address the chain once served").to.deep.equal({
            kind: "return",
            data: toBeHex(0x2a, 32)
        });

        const empty = lightClientOverAccounts({});

        const emptyAnswer = await empty.call({
            to: EMPTY_ADDRESS,
            data: "0x"
        });

        expect(emptyAnswer.value, "empty address").to.deep.equal({
            kind: "return",
            data: "0x"
        });
    });
});
