import { Status } from "@/types";
import { runRemovalCheck } from "@test/fixtures/RemovalCheckStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("Unit: LeaveChannelService removal check", function () {
    it("a removal check whose chain read no RPC provider answers → fatal through the runtime's error funnel: it ends nothing", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalCheck(h, { failure: "chainRead" });
        await TestSession.settleDetached({
            expectedErrorIncludes: "stubbed signer on chain read failure"
        });
        expect(r.signerOnChainAnswers).to.deep.equal([]);
        expect(r.dropCount).to.equal(0);
        expect(r.status).to.equal(Status.PARTICIPATING);
    });

    it("a removal check whose read answers that the chain lists the signer ends nothing", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalCheck(h);
        expect(r.signerOnChainAnswers).to.deep.equal([true]);
        expect(r.dropCount).to.equal(0);
        expect(r.status).to.equal(Status.PARTICIPATING);
    });

    it("a removal check of a peer with an exit reads nothing", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalCheck(h, {
            failure: "chainRead",
            guard: "exit"
        });
        expect(r.signerOnChainAnswers).to.deep.equal([]);
    });

    it("a removal check of a peer that is no longer participating reads nothing", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalCheck(h, {
            failure: "chainRead",
            guard: "left"
        });
        expect(r.signerOnChainAnswers).to.deep.equal([]);
    });

    it("a removal check of a peer that tracks a join reads nothing", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalCheck(h, {
            failure: "chainRead",
            guard: "join"
        });
        expect(r.signerOnChainAnswers).to.deep.equal([]);
    });

    it("a removal check whose read fails with a refusal of the chain access, which is no read failure, is fatal with it through the runtime's error funnel and ends nothing", async function () {
        const h = TestSession.getHarness();
        const r = await runRemovalCheck(h, { failure: "refusal" });
        await TestSession.settleDetached({
            expectedErrorIncludes: "stubbed signer on chain refusal"
        });
        expect(r.signerOnChainAnswers).to.deep.equal([]);
        expect(r.dropCount).to.equal(0);
    });
});
