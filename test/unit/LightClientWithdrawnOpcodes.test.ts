import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import { callAnswer } from "@/evm/p2pRuntime/rpcNodes/lightClient/LocalReadParser";
import { estimateOfCode } from "@test/fixtures/lightClient/ChainGasEstimates";
import { lightClientOverAccounts } from "@test/fixtures/lightClient/RecordedAccountsReader";
import { expect } from "chai";

const CONTRACT = `0x${"c0de".repeat(10)}`;
/** AUTH (0xf6) with its three arguments, all zero, then STOP. */
const RUNS_AUTH = `0x${"6000".repeat(3)}f600`;
/** AUTHCALL (0xf7) with its seven arguments, all zero, then STOP. */
const RUNS_AUTHCALL = `0x${"6000".repeat(7)}f700`;

describe("LightClient opcodes of the withdrawn EIP-3074", function () {
    it("runs AUTH and AUTHCALL in a call as invalid opcodes, as the chain does, and leaves the call to the node", async function () {
        const auth = lightClientOverAccounts({
            [CONTRACT]: { code: RUNS_AUTH }
        });
        const authcall = lightClientOverAccounts({
            [CONTRACT]: { code: RUNS_AUTHCALL }
        });

        const authRun = await auth.call({ to: CONTRACT, data: "0x" });
        const authcallRun = await authcall.call({ to: CONTRACT, data: "0x" });

        expect(authRun.value, "AUTH").to.deep.equal({
            kind: "failure",
            message: "invalid opcode",
            opcode: 0xf6
        });
        expect(authcallRun.value, "AUTHCALL").to.deep.equal({
            kind: "failure",
            message: "invalid opcode",
            opcode: 0xf7
        });
        expect(() => callAnswer(authRun.value), "AUTH answer").to.throw(
            NotLocalError
        );
        expect(() => callAnswer(authcallRun.value), "AUTHCALL answer").to.throw(
            NotLocalError
        );
    });

    it("runs AUTH and AUTHCALL in a gas estimate at the chain's prices as invalid opcodes", async function () {
        const auth = await estimateOfCode(RUNS_AUTH);
        const authcall = await estimateOfCode(RUNS_AUTHCALL);

        expect(auth, "AUTH").to.deep.equal({
            kind: "failure",
            message: "invalid opcode"
        });
        expect(authcall, "AUTHCALL").to.deep.equal({
            kind: "failure",
            message: "invalid opcode"
        });
    });
});
