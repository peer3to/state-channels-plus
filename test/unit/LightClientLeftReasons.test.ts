import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import {
    lightClientOverAccounts,
    RecordedAccountsReader
} from "@test/fixtures/lightClient/RecordedAccountsReader";
import { rejectionOf } from "@test/utils/rejectionOf";
import { expect } from "chai";
import { toBeHex } from "ethers";

const CONTRACT = `0x${"c0de".repeat(10)}`;
const SENDER = `0x${"5e0d".repeat(10)}`;
/** An account the chain holds nothing of. */
const EMPTY = `0x${"e0".repeat(20)}`;
/** BLOBBASEFEE POP STOP. */
const READS_BLOB_BASE_FEE = "0x4a5000";
/** Reads as many slots as the word it is called with, from slot 0 on, at least one. */
const READS_SLOTS = "0x60005b805450600101600035811060025700";
/** The most proofs of missing state one call waits for. */
const MAX_STATE_PROOFS = 256;

/** A call that reads `slots` slots, each proven by the chain on its own, and what the chain was asked. */
function readSlots(slots: number) {
    const accounts = { [CONTRACT]: { code: READS_SLOTS } };
    const reader = new RecordedAccountsReader(accounts);
    const call = lightClientOverAccounts(accounts, [], reader).call({
        to: CONTRACT,
        data: toBeHex(slots, 32)
    });
    return { call, reader };
}

describe("LightClient reasons to leave a call to the node", function () {
    it("names the credit when a call transfers value to an account that holds nothing in the proven state", async function () {
        const lightClient = lightClientOverAccounts({
            [SENDER]: { code: "0x", balance: 10n }
        });

        const failure = await rejectionOf(
            lightClient.call({ from: SENDER, to: EMPTY, data: "0x", value: 1n })
        );

        expect(failure)
            .to.be.instanceOf(NotLocalError)
            .and.include({ reason: "unprovenCredit" });
    });

    it("names the blob base fee when a call reads it", async function () {
        const lightClient = lightClientOverAccounts({
            [CONTRACT]: { code: READS_BLOB_BASE_FEE }
        });

        const failure = await rejectionOf(
            lightClient.call({ to: CONTRACT, data: "0x" })
        );

        expect(failure)
            .to.be.instanceOf(NotLocalError)
            .and.include({ reason: "blobBaseFee" });
    });

    it("answers a call that waits for as many proofs as one call may, and names the proofs when it needs one more, without asking for it", async function () {
        const oneSlot = readSlots(1);
        await oneSlot.call;
        // what the call asks for besides the slots: its accounts and code
        const others = oneSlot.reader.requestedState.length - 1;

        const most = readSlots(MAX_STATE_PROOFS - others);
        expect((await most.call).value).to.deep.equal({
            kind: "return",
            data: "0x"
        });
        expect(most.reader.requestedState).to.have.length(MAX_STATE_PROOFS);

        const oneMore = readSlots(MAX_STATE_PROOFS - others + 1);
        expect(await rejectionOf(oneMore.call))
            .to.be.instanceOf(NotLocalError)
            .and.include({ reason: "tooManyStateProofs" });
        expect(oneMore.reader.requestedState).to.have.length(MAX_STATE_PROOFS);
    });
});
