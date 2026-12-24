import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import { lightClientOverAccounts } from "@test/fixtures/lightClient/RecordedAccountsReader";
import { rejectionOf } from "@test/utils/rejectionOf";
import { expect } from "chai";

const CONTRACT = `0x${"c0de".repeat(10)}`;
const SENDER = `0x${"5e0d".repeat(10)}`;
/** An account the chain holds nothing of. */
const EMPTY = `0x${"e0".repeat(20)}`;
/** BLOBBASEFEE POP STOP. */
const READS_BLOB_BASE_FEE = "0x4a5000";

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
});
