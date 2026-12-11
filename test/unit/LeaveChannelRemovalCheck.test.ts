import { runRemovalChecks } from "@test/fixtures/RemovalRecheckStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("Unit: LeaveChannelService removal check", function () {
    it("a removal check whose chain reads keep getting no answer arms a recheck each time with the delay doubling from 1 s up to four block times", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalChecks(h, {
            failedReads: [0, 1, 2, 3, 4],
            failures: 5
        });
        expect(r.armed.map((recheck) => recheck.delayMs)).to.deep.equal(
            [1000, 2000, 4000, 8000, 8000].map((delayMs) =>
                Math.min(delayMs, r.recheckMaxDelayMs)
            )
        );
        expect(r.error).to.equal(undefined);
    });

    it("a removal check whose read got no answer for a newer snapshot cancels the recheck armed for the older one and leaves a single recheck armed", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalChecks(h, {
            failedReads: [0, 0],
            failures: 2
        });
        expect(r.armed).to.have.length(2);
        expect(r.cancelled).to.equal(1);
        expect(r.isRecheckArmed).to.equal(true);
    });

    it("a removal check whose read answers that the chain lists the signer arms no recheck", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalChecks(h, { failedReads: [0], failures: 0 });
        expect(r.armed).to.deep.equal([]);
        expect(r.isRecheckArmed).to.equal(false);
    });

    it("a removal check of a peer with an exit reads nothing and arms no recheck", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalChecks(h, {
            failedReads: [0],
            failures: 1,
            guard: "exit"
        });
        expect(r.armed).to.deep.equal([]);
        expect(r.isRecheckArmed).to.equal(false);
    });

    it("a removal check of a peer that is no longer participating reads nothing and arms no recheck", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalChecks(h, {
            failedReads: [0],
            failures: 1,
            guard: "left"
        });
        expect(r.armed).to.deep.equal([]);
        expect(r.isRecheckArmed).to.equal(false);
    });

    it("a removal check of a peer that tracks a join reads nothing and arms no recheck", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalChecks(h, {
            failedReads: [0],
            failures: 1,
            guard: "join"
        });
        expect(r.armed).to.deep.equal([]);
        expect(r.isRecheckArmed).to.equal(false);
    });

    it("a removal check whose read fails with a refusal of the chain access, which is no read failure, rejects with it and arms no recheck", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalChecks(h, {
            failedReads: [0],
            failures: 1,
            isOtherError: true
        });
        expect(r.error).to.contain("stubbed signer on chain refusal");
        expect(r.armed).to.deep.equal([]);
        expect(r.isRecheckArmed).to.equal(false);
    });
});
