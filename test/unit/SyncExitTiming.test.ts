import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status } from "@/types";
import {
    syncAcrossChannelClose,
    syncAcrossExitPayment,
    syncHeldBeforeMergeAcrossChannelClose,
    syncUnbalancedState,
    syncUnbalancedStateBelowAnchor
} from "@test/fixtures/SyncExitTimingStaging";
import { expect } from "chai";

describe("Unit: sync exit timing", function () {
    it("an exit paid before verification aborts spectator sync before the balance read", async function () {
        expect(
            await syncAcrossExitPayment("beforeSync", {
                servesLeaveBlock: false
            })
        ).to.deep.equal({
            isAccepted: false,
            readBalance: false,
            rejections: [],
            blacklisted: false,
            aborted: true
        });
    });
    it("an exit paid between the anchor and balance reads must not punish the responder", async function () {
        expect(
            await syncAcrossExitPayment("duringBalanceRead", {
                servesLeaveBlock: false
            })
        ).to.deep.equal({
            isAccepted: false,
            readBalance: true,
            rejections: [],
            blacklisted: false,
            aborted: true
        });
    });
    it("an exit paid before verification, the proof covering the new anchor → accepted from there", async function () {
        expect(
            await syncAcrossExitPayment("beforeSync", {
                servesLeaveBlock: true
            })
        ).to.deep.equal({
            isAccepted: true,
            readBalance: true,
            rejections: [],
            blacklisted: false,
            aborted: false
        });
    });
    it("an exit paid between the anchor and balance reads, the proof covering the new anchor → accepted from there", async function () {
        expect(
            await syncAcrossExitPayment("duringBalanceRead", {
                servesLeaveBlock: true
            })
        ).to.deep.equal({
            isAccepted: true,
            readBalance: true,
            rejections: [],
            blacklisted: false,
            aborted: false
        });
    });
    it("an exit paid before verification by a block that also takes in a deposit, the proof covering the new anchor → accepted from there", async function () {
        expect(
            await syncAcrossExitPayment("beforeSync", {
                servesLeaveBlock: true,
                consumesDeposit: true
            })
        ).to.deep.equal({
            isAccepted: true,
            readBalance: true,
            rejections: [],
            blacklisted: false,
            aborted: false
        });
    });
    it("an exit paid before verification, the proof final above the new anchor → accepted from below the anchor", async function () {
        expect(
            await syncAcrossExitPayment("beforeSync", {
                servesLeaveBlock: true,
                servesFinalBlockAbove: true
            })
        ).to.deep.equal({
            isAccepted: true,
            readBalance: true,
            rejections: [],
            blacklisted: false,
            aborted: false
        });
    });
    it("a second exit paid during the balance read at the anchor of a replay from below it → no verdict: not accepted, no abort, the responder not blacklisted", async function () {
        expect(
            await syncAcrossExitPayment("duringBalanceRead", {
                servesLeaveBlock: true,
                paysNextExit: true
            })
        ).to.deep.equal({
            isAccepted: false,
            readBalance: true,
            rejections: [],
            blacklisted: false,
            aborted: false
        });
    });
    it("the channel closed before verification → the spectator aborts, the responder neither rejected nor blacklisted", async function () {
        expect(await syncAcrossChannelClose("beforeSync")).to.deep.equal({
            isAccepted: false,
            readBalance: false,
            rejections: [],
            blacklisted: false,
            aborted: true
        });
    });
    it("the channel closes during the balance read → the spectator aborts, the responder neither rejected nor blacklisted", async function () {
        expect(await syncAcrossChannelClose("duringBalanceRead")).to.deep.equal(
            {
                isAccepted: false,
                readBalance: true,
                rejections: [],
                blacklisted: false,
                aborted: true
            }
        );
    });
    it("the channel closes after a synced spectator's proof at its own tip passed every check and before its merge → nothing is merged, no verdict on the responder; the spectator ends with the closed channel, not aborted", async function () {
        const { forkId, ...outcome } =
            await syncHeldBeforeMergeAcrossChannelClose();
        expect(outcome).to.deep.equal({
            result: { verdict: SyncVerdict.Abstained, provenForkId: forkId },
            mergeSteps: [SyncVerdict.Abstained],
            isProofUnchanged: true,
            rejections: [],
            blacklisted: false,
            aborted: false,
            status: Status.NOT_OPENED
        });
    });
    it("a state above the deposits, the anchor unmoved → rejected, the responder blacklisted", async function () {
        expect(await syncUnbalancedState("never")).to.deep.equal({
            isAccepted: false,
            readBalance: true,
            rejections: ["balance invariant failed"],
            blacklisted: true,
            aborted: true
        });
    });
    it("a state above the deposits, the anchor moved during the balance read to a block the proof covers → rejected, the responder blacklisted", async function () {
        expect(await syncUnbalancedState("duringBalanceRead")).to.deep.equal({
            isAccepted: false,
            readBalance: true,
            rejections: ["balance invariant failed"],
            blacklisted: true,
            aborted: true
        });
    });
    it("a state above the deposits served below the anchor → the balance is judged at the anchor: rejected, the responder blacklisted", async function () {
        expect(await syncUnbalancedStateBelowAnchor()).to.deep.equal({
            isAccepted: false,
            readBalance: true,
            rejections: ["balance invariant failed"],
            blacklisted: true,
            aborted: true
        });
    });
});
