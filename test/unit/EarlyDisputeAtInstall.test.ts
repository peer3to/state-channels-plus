import {
    assertInstallKillsEarlyDispute,
    disputeKillers,
    hasFirstCommittedDispute,
    recordAuditedDisputers,
    redeliverForkDisputes,
    stageEarlyDisputeBeforeInstall,
    stageEarlyDisputeDeliveryForgotten,
    waitUntilKillHandled
} from "@test/fixtures/EarlyDisputeAtInstallStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// Installing a fork audits the disputes the chain already holds for it,
// with no further dispute event: an event handled while the node was on
// the previous fork is no audit.
describe("Unit: disputes already on chain at fork install", function () {
    it("a node that installs a reduced fork whose invalid dispute landed while it was on the previous fork audits it at install and kills it inside the kill period", async function () {
        await assertInstallKillsEarlyDispute(
            TestSession.getHarness(),
            "reduction"
        );
    });

    it("a node that installs the successor of a threshold-final dispute whose invalid dispute landed while it was on the previous fork audits it at install and kills it inside the kill period", async function () {
        await assertInstallKillsEarlyDispute(
            TestSession.getHarness(),
            "thresholdFinal"
        );
    });

    it("a node whose sync verified a successor before its invalid dispute landed, and merges it after → the install by that sync audits the dispute and kills it inside the kill period", async function () {
        await assertInstallKillsEarlyDispute(TestSession.getHarness(), "sync");
    });

    it("competing completions of the install — the replayed reduced-result event and the held reduction timer — install once, audit the dispute once and send one kill", async function () {
        const h = TestSession.getHarness();
        const { successor, alice, bob, installOnBob } =
            await stageEarlyDisputeBeforeInstall(h, "reduction");
        // premise - Bob's reduction timer of the old fork is held
        expect(
            await h
                .control(bob)
                .stub.getHeldScheduledTaskCount("reduction-")
                .request()
        ).to.be.greaterThan(0);
        const audits = await recordAuditedDisputers(h, bob);
        try {
            await installOnBob({ runHeldTimers: true });
            await waitUntilKillHandled(h, successor, alice.address, bob);
            expect(
                (await audits.disputers()).filter(
                    (disputer) => disputer === alice.address
                )
            ).to.deep.equal([alice.address]);
        } finally {
            await audits.restore();
        }
        expect(await disputeKillers(h, successor, alice.address)).to.deep.equal(
            [bob.address]
        );
        expect(await h.control(bob).query.getForkId().request()).to.equal(
            successor
        );
    });

    it("the early dispute's delivery record was already dropped when the node installs the fork → the install still audits it and kills it once, and leaves a valid dispute of that window alone", async function () {
        const h = TestSession.getHarness();
        const { successor, alice, bob, carol, installOnBob } =
            await stageEarlyDisputeDeliveryForgotten(h);
        const audits = await recordAuditedDisputers(h, bob);
        await installOnBob();
        await waitUntilKillHandled(h, successor, alice.address, bob);

        expect(await audits.disputers()).to.include.members([
            alice.address,
            carol.address
        ]);
        expect(await disputeKillers(h, successor, alice.address)).to.deep.equal(
            [bob.address]
        );
        expect(await disputeKillers(h, successor, carol.address)).to.deep.equal(
            []
        );
    });

    it("the early dispute was stored by a window recovery, not audited, before the node installs the fork → the install audits it and kills it; a repeated recovery and delivery send no second kill", async function () {
        const h = TestSession.getHarness();
        const { successor, alice, bob, installOnBob } =
            await stageEarlyDisputeBeforeInstall(h, "reduction");
        const audits = await recordAuditedDisputers(h, bob);
        expect(
            await h
                .control(bob)
                .dispute.recoverCommittedDisputes(successor)
                .request()
        ).to.equal(1);
        expect(await hasFirstCommittedDispute(h, bob, successor)).to.equal(
            true
        );
        expect(await audits.disputers()).to.deep.equal([]);

        await installOnBob();
        await waitUntilKillHandled(h, successor, alice.address, bob);
        expect(await disputeKillers(h, successor, alice.address)).to.deep.equal(
            [bob.address]
        );

        await h.rpcStub.waitUntilDisputeMutexIdle(bob.index);
        const sent = await h.provider.getTransactionCount(bob.address);
        await h
            .control(bob)
            .dispute.recoverCommittedDisputes(successor)
            .request();
        await redeliverForkDisputes(h, bob, successor);
        expect(
            await h.provider.getTransactionCount(bob.address),
            "the repeated delivery sends nothing"
        ).to.equal(sent);
        expect(await disputeKillers(h, successor, alice.address)).to.deep.equal(
            [bob.address]
        );
    });
});
