import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/NotLocalError";
import { sleep } from "@/utils";
import { lightClientOverHeldProofs } from "@test/fixtures/lightClient/PushedLightClientFixture";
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
const MODEXP = toBeHex(5, 20);
/** BLOBBASEFEE POP STOP. */
const READS_BLOB_BASE_FEE = "0x4a5000";
/** Reads as many slots as the word it is called with, from slot 0 on, at least one. */
const READS_SLOTS = "0x60005b805450600101600035811060025700";
/** STATICCALLs the modexp precompile with no data and drops how it went. */
const CALLS_MODEXP = "0x600060006000600060055afa5000";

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
    it("answers a call and an estimate that transfer value to an account that holds nothing in the proven state", async function () {
        const lightClient = lightClientOverAccounts({
            [SENDER]: { code: "0x", balance: 10n }
        });
        const request = { from: SENDER, to: EMPTY, data: "0x", value: 1n };

        expect((await lightClient.call(request)).value).to.deep.equal({
            kind: "return",
            data: "0x"
        });
        expect((await lightClient.estimateGas(request)).value).to.include({
            kind: "estimate"
        });
    });

    it("names modexp when a call or an estimate runs it, also in a sub-call whose failure the caller drops", async function () {
        const lightClient = lightClientOverAccounts({
            [CONTRACT]: { code: CALLS_MODEXP }
        });
        const inside = { to: CONTRACT, data: "0x" };
        const direct = { to: MODEXP, data: "0x" };

        for (const run of [
            () => lightClient.call(inside),
            () => lightClient.estimateGas(inside),
            () => lightClient.call(direct),
            () => lightClient.estimateGas(direct)
        ])
            expect(await rejectionOf(run()))
                .to.be.instanceOf(NotLocalError)
                .and.include({ reason: "modexp" });

        // the light client goes on after it
        expect(
            (await lightClient.call({ to: EMPTY, data: "0x" })).value
        ).to.deep.equal({ kind: "return", data: "0x" });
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

    it("answers a call that asks the chain for slots twice, and names all three slots when it needs a third, without asking for it", async function () {
        const twice = readSlots(2);
        expect((await twice.call).value).to.deep.equal({
            kind: "return",
            data: "0x"
        });
        const slotRequests = ({ reader }: typeof twice) =>
            reader.requestedState.flat().flatMap(({ slots }) => slots);
        expect(slotRequests(twice)).to.have.length(2);

        const third = readSlots(3);
        const failure = await rejectionOf(third.call);

        expect(failure)
            .to.be.instanceOf(NotLocalError)
            .and.include({ reason: "missingSlots" });
        expect((failure as Error).message).to.include(
            [0, 1, 2]
                .map((slot) => `${CONTRACT}:${toBeHex(slot, 32)}`)
                .join(", ")
        );
        expect(slotRequests(third)).to.have.length(2);
    });

    it("counts no slot another call's request proves: of two calls at once, the one that reads three slots answers when it asked for one of them", async function () {
        const { lightClient, reader } = lightClientOverHeldProofs([CONTRACT]);
        const read = (slots: number) =>
            lightClient.call({ to: CONTRACT, data: toBeHex(slots, 32) });

        const both = Promise.all([read(2), read(3)]);
        reader.answerAccount(
            await reader.requestFor(CONTRACT, "code"),
            READS_SLOTS
        );
        // the first two slots are asked for by the call that comes first, while the other waits for them
        for (let asked = 0, from = 0; asked < 3; asked++) {
            const request = await reader.requestFor(CONTRACT, "slot", from);
            from = reader.requests.indexOf(request) + 1;
            await sleep(0);
            reader.answerSlot(request, 0);
        }

        expect((await both).map(({ value }) => value)).to.deep.equal([
            { kind: "return", data: "0x" },
            { kind: "return", data: "0x" }
        ]);
    });
});
