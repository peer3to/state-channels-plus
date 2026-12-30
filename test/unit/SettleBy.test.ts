import { settleBy } from "@/utils/settleBy";
import { rejectionOf } from "@test/utils/rejectionOf";
import { expect } from "chai";

describe("settleBy", function () {
    it("says the work settled when it does before the deadline, also when the deadline has passed and the work is already done", async function () {
        expect(await settleBy(Promise.resolve(), Date.now() + 10_000)).to.equal(
            true
        );
        expect(await settleBy(Promise.resolve(), Date.now() - 1)).to.equal(
            true
        );
    });

    it("says the work did not settle when it still runs at the deadline", async function () {
        expect(
            await settleBy(new Promise(() => undefined), Date.now() + 20)
        ).to.equal(false);
    });

    it("rejects with the work's failure when it fails before the deadline", async function () {
        const failure = new Error("the work failed");

        expect(
            await rejectionOf(
                settleBy(Promise.reject(failure), Date.now() + 10_000)
            )
        ).to.equal(failure);
    });
});
