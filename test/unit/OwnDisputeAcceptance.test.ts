import { Status } from "@/types";
import { Codec, sleep, Type } from "@/utils";
import {
    acceptOwnSelfRemoval,
    advanceUntilOtherAuthor,
    auditConflictingHistory,
    countStoredProofs,
    disputeSilentWriter,
    endRoleBeforeRetry,
    fireWriterTimeout,
    isolateDisputer,
    pickLatestAuthor,
    readSlashingCalls,
    readTimeoutPair,
    waitPastWriterDeadline
} from "@test/fixtures/AcceptedOwnDisputeStaging";
import {
    type DrainedBalance,
    drainNativeBalance
} from "@test/fixtures/BotConnectionFixesStaging";
import { waitPastKillPeriod } from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    stagePrunedGenuineInbound,
    storeForgedInboundProof
} from "@test/fixtures/PrunedInboundStaging";
import {
    holdDisputeResends,
    hostBlockSpanMs,
    recordLogs
} from "@test/fixtures/RefusedSubmissionStaging";
import { recordSelfSlashOnChain } from "@test/fixtures/RetainedSlashStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

// One accepted upload per fork: what a peer finds after it never changes the
// uploaded view. A timeout stays stored; a fraud proof that still adds a
// slash goes alone. A refused upload is built again from current storage.
describe("Unit: work found around our own dispute's acceptance", function () {
    describe("a timeout selected late", function () {
        it("the writer's timeout timer fires after our dispute was accepted for another reason → the timeout is stored, nothing more is uploaded and the accepted dispute claims no timeout", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const forkId = h.activeForkId!;
            const writerIndex = (await h.query.getNextPeerToWrite()).index;
            const disputer = h.peers.find(
                ({ index }) => index !== writerIndex
            )!;
            await isolateDisputer(h, disputer.index);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                disputer.index,
                { forward: true }
            );
            // the window opens after the deadline: it does not predate the
            // timeout, so the check stores it
            const due = await waitPastWriterDeadline(h, disputer.index);
            await acceptOwnSelfRemoval(h, disputer.index);

            await fireWriterTimeout(h, disputer.index, due);
            await h.rpcStub.waitUntilDisputeMutexIdle(disputer.index);
            await TestSession.settleDetached();

            expect(
                await h.control(disputer).query.getTimeout(forkId).request()
            ).to.deep.equal({ isForced: false, participant: due.writer });
            const submissions = await uploads.submissions();
            expect(submissions).to.have.length(1);
            const { input } = Codec.decode(
                submissions[0].encodedDispute,
                Type.Dispute
            );
            expect(input.timeout.participant).to.equal(ZeroAddress);
            expect(input.selfRemoval).to.equal(true);
            expect(
                await h.channelManager.getWindowCommitments(h.channelId, forkId)
            ).to.have.length(1);
        });

        it("the writer's timeout timer fires while our upload is in flight and the chain refuses that upload → the rebuilt dispute claims the timeout and lands; nothing more is uploaded", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const forkId = h.activeForkId!;
            const writerIndex = (await h.query.getNextPeerToWrite()).index;
            const disputer = h.peers.find(
                ({ index }) => index !== writerIndex
            )!;
            await isolateDisputer(h, disputer.index);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                disputer.index,
                { hold: true, forward: true }
            );
            const due = await waitPastWriterDeadline(h, disputer.index);
            const upload = acceptOwnSelfRemoval(h, disputer.index);
            await uploads.waitUntilHeld();
            await fireWriterTimeout(h, disputer.index, due);
            // the chain's inbound head moves past the parked upload's
            await h.join.forceInboundJoinWait({
                observePeerIndices: h.peers.map(({ index }) => index)
            });

            await uploads.release();
            await upload;
            await h.rpcStub.waitUntilDisputeMutexIdle(disputer.index);
            await TestSession.settleDetached();

            const submissions = await uploads.submissions();
            expect(
                submissions.map(({ revert }) => revert?.name ?? null)
            ).to.deep.equal(["RaceConditionDisputeInboundNotLatest", null]);
            const timeouts = submissions.map(({ encodedDispute }) => {
                const { timeout } = Codec.decode(
                    encodedDispute,
                    Type.Dispute
                ).input;
                return [timeout.participant, Number(timeout.blockHeight)];
            });
            expect(timeouts).to.deep.equal([
                [ZeroAddress, 0],
                [due.writer, due.height]
            ]);
            expect(
                await h.channelManager.getWindowCommitments(h.channelId, forkId)
            ).to.have.length(1);
        });
    });

    describe("the height pair a timeout claims", function () {
        it("a top-up is pending on chain when the writer times out → our dispute names the chain's inbound head, but the timeout follows the latest block at its old inbound height, and an auditor accepts it", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const before = await readTimeoutPair(h);
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(0).address,
                observePeerIndices: h.peers.map(({ index }) => index)
            });
            const claim = await disputeSilentWriter(h);
            expect(claim.pair).to.deep.equal(before);
            expect(claim.namedInboundHeight).to.equal(before.inboundHeight + 1);
            expect(claim.audit).to.include({
                outcome: "returned",
                isValid: true
            });
        });

        it("the latest block consumed the top-up → the timeout of the next writer follows it at the new inbound height, and an auditor accepts it", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const before = await readTimeoutPair(h);
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(0).address,
                observePeerIndices: h.peers.map(({ index }) => index)
            });
            await h.transition.advanceState({
                count: 1,
                waitForFinalization: true
            });
            const claim = await disputeSilentWriter(h);
            expect(claim.pair).to.deep.equal({
                inboundHeight: before.inboundHeight + 1,
                height: before.height + 1
            });
            expect(claim.namedInboundHeight).to.equal(before.inboundHeight + 1);
            expect(claim.audit).to.include({
                outcome: "returned",
                isValid: true
            });
        });
    });

    describe("our role ends before the retry", function () {
        it("the chain refuses our upload and we hold neither participant role by the time of its retry → no second upload and no fatal error", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const forkId = h.activeForkId!;
            const disputer = h.getPeer(0);
            await isolateDisputer(h, disputer.index);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                disputer.index,
                { hold: true, forward: true }
            );
            const upload = acceptOwnSelfRemoval(h, disputer.index);
            await uploads.waitUntilHeld();
            await h.join.forceInboundJoinWait({
                observePeerIndices: h.peers.map(({ index }) => index)
            });
            await endRoleBeforeRetry(h, disputer);

            await uploads.release();
            await upload;
            await TestSession.settleDetached();

            expect(
                (await uploads.submissions()).map(({ revert }) => revert?.name)
            ).to.deep.equal(["RaceConditionDisputeInboundNotLatest"]);
            expect(
                await h.control(disputer).query.getStatus().request()
            ).to.equal(Status.SYNCED);
            expect(
                await h.control(disputer).query.didIDispute(forkId).request()
            ).to.equal(false);
            expect(
                await h.channelManager.getWindowCommitments(h.channelId, forkId)
            ).to.have.length(0);
        });
    });

    // the fork is frozen by then and runs no block: the fraud comes from the
    // audit of a dispute that holds a second block of a held block's author
    describe("fraud found after the acceptance", function () {
        it("the audit of another dispute finds a participant that signed two histories after our dispute was accepted → its fraud proof goes alone and slashes it; our dispute stays the only one", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const forkId = h.activeForkId!;
            const { offender, disputer } = await pickLatestAuthor(h);
            await isolateDisputer(h, disputer.index);
            await acceptOwnSelfRemoval(h, disputer.index);

            await auditConflictingHistory(h, disputer, offender);

            await waitFor(
                async () => (await readSlashingCalls(h)).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            await h.rpcStub.waitUntilDisputeMutexIdle(disputer.index);
            expect(await readSlashingCalls(h)).to.deep.equal([
                {
                    method: "applyFraudProofs",
                    from: disputer.address,
                    slashed: offender.address
                }
            ]);
            expect(
                await h.channelManager.getWindowCommitments(h.channelId, forkId)
            ).to.have.length(1);
        });

        // FIND-CALLDATA-1-SZ02TK: the node refuses a lone fraud proof it will not admit
        it("the lone fraud proof of a participant that signed two histories after our dispute was accepted is refused at submission, the disputer unable to pay its fee → logged, not fatal and sent again on the next block, a later send of the fork joining that resend; once the disputer can pay, the one resend slashes the offender", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { offender, disputer } = await pickLatestAuthor(h);
            await isolateDisputer(h, disputer.index);
            await acceptOwnSelfRemoval(h, disputer.index);
            const logs = await recordLogs(h, disputer, ["disputeManager"]);
            const REFUSED =
                "dispute: the node refused the transaction at submission";
            // the resend waits until the test runs it
            const tasks = await holdDisputeResends(h, disputer);
            let drained: DrainedBalance | undefined;
            try {
                drained = await drainNativeBalance(h, disputer);
                await auditConflictingHistory(h, disputer, offender);
                await waitFor(
                    async () =>
                        (await logs.count(REFUSED)) >= 1 &&
                        (await tasks.resends()) === 1,
                    h.event.protocolEventTimeoutMs()
                );
                // a later send of the fork's proofs joins the waiting resend
                const later = h.execOnHost(
                    disputer,
                    async (sm) => {
                        await sm.disputeManager.dispute(sm.forkId);
                        return true;
                    },
                    {},
                    { timeoutMs: h.event.hostExecTimeoutMs() }
                );
                // absence window: a send of its own would be refused by now
                await sleep(2 * (await hostBlockSpanMs(h, disputer)));
                expect(await logs.count(REFUSED)).to.equal(1);
                expect(await tasks.resends()).to.equal(1);
                expect(await readSlashingCalls(h)).to.deep.equal([]);
                expect(TestSession.getFirstDetachedError()).to.equal(undefined);

                await drained.refund();
                expect(await tasks.runSuppressed()).to.equal(1);
                expect(await later).to.equal(true);
                await waitFor(
                    async () => (await readSlashingCalls(h)).length > 0,
                    h.event.protocolEventTimeoutMs()
                );
                await h.rpcStub.waitUntilDisputeMutexIdle(disputer.index);
                expect(await readSlashingCalls(h)).to.deep.equal([
                    {
                        method: "applyFraudProofs",
                        from: disputer.address,
                        slashed: offender.address
                    }
                ]);
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await drained?.refund();
                await tasks.restore();
                await logs.restore();
            }
        });

        it("a participant that signed two histories is found after the kill period of the window ended → the block fraud proof still goes alone and slashes it", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const forkId = h.activeForkId!;
            const { offender, disputer } = await pickLatestAuthor(h);
            await isolateDisputer(h, disputer.index);
            await acceptOwnSelfRemoval(h, disputer.index);
            const period = await waitPastKillPeriod(h, forkId, disputer.index);
            expect(period.isExpired).to.equal(true);

            await auditConflictingHistory(h, disputer, offender);

            await waitFor(
                async () => (await readSlashingCalls(h)).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            await h.rpcStub.waitUntilDisputeMutexIdle(disputer.index);
            expect(await readSlashingCalls(h)).to.deep.equal([
                {
                    method: "applyFraudProofs",
                    from: disputer.address,
                    slashed: offender.address
                }
            ]);
        });

        it("the signer of two histories found after our accepted dispute is already slashed on chain → nothing is sent", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { offender, disputer } = await pickLatestAuthor(h);
            await isolateDisputer(h, disputer.index);
            await acceptOwnSelfRemoval(h, disputer.index);
            await recordSelfSlashOnChain(h, offender.index);
            const sent = await h.provider.getTransactionCount(disputer.address);

            await auditConflictingHistory(h, disputer, offender);

            expect(await countStoredProofs(h, disputer, offender)).to.equal(1);
            await h.rpcStub.waitUntilDisputeMutexIdle(disputer.index);
            await TestSession.settleDetached();
            expect(
                await h.provider.getTransactionCount(disputer.address)
            ).to.equal(sent);
            expect(await h.query.onChainSlashedParticipants()).to.deep.equal([
                offender.address
            ]);
        });

        it("a proof the chain no longer judges is stored next to one found after our accepted dispute → the good one goes alone and slashes its offender, the stale one's author stays unslashed", async function () {
            const h = TestSession.getHarness();
            const { prunedInbound, carrier } =
                await stagePrunedGenuineInbound();
            const disputer = h.peers.find(
                ({ address }) => address !== carrier.author
            )!;
            expect(
                await storeForgedInboundProof(
                    h,
                    disputer,
                    carrier.hash,
                    Number(prunedInbound.blockHeight)
                )
            ).to.deep.equal({ author: carrier.author, storedCount: 1 });
            // the offender's block follows the carrier
            await advanceUntilOtherAuthor(h, [
                disputer.address,
                carrier.author
            ]);
            const { offender } = await pickLatestAuthor(h);
            await isolateDisputer(h, disputer.index);
            await acceptOwnSelfRemoval(h, disputer.index);

            await auditConflictingHistory(h, disputer, offender);

            await waitFor(
                async () => (await readSlashingCalls(h)).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            await h.rpcStub.waitUntilDisputeMutexIdle(disputer.index);
            expect(await readSlashingCalls(h)).to.deep.equal([
                {
                    method: "applyFraudProofs",
                    from: disputer.address,
                    slashed: offender.address
                }
            ]);
        });
    });
});
