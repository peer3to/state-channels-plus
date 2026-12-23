import { Codec, Type } from "@/utils";
import {
    fireWriterTimeout,
    waitPastWriterDeadline
} from "@test/fixtures/AcceptedOwnDisputeStaging";
import {
    committedDisputeLogs,
    postedAuditingDataOf
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { assertHeldWindowOutcome } from "@test/fixtures/HeldWindowReduction";
import {
    assertEarlierTimeoutWins,
    latestBlockOf,
    stageHiddenPredecessor
} from "@test/fixtures/HiddenPredecessorStaging";
import { stageLatePostDuringTimeoutUploads } from "@test/fixtures/LatePostStaging";
import { stageOldBranchTimeout } from "@test/fixtures/OldBranchTimeoutStaging";
import { stageSharedFinalTimeout } from "@test/fixtures/SharedFinalTimeoutStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

// Alice sends her block, which seats the joiner Charlie, to Charlie only. Bob
// is not to blame for the block he never got: his earlier timeout of Alice
// wins over Charlie's later timeout of Bob, or Alice posts her block and Bob
// gets the full response time from the post.
describe("E2E: timeout of a hidden predecessor", function () {
    it("Charlie's timeout of Bob lands before Bob's timeout of Alice → the reduction takes Bob's: Alice is removed, Bob and Charlie stay, nobody is slashed", async function () {
        await assertEarlierTimeoutWins(TestSession.getHarness(), {
            first: "charlie",
            isSameTimestamp: false
        });
    });

    it("Bob's timeout of Alice lands before Charlie's timeout of Bob → the reduction takes Bob's: Alice is removed, Bob and Charlie stay, nobody is slashed", async function () {
        await assertEarlierTimeoutWins(TestSession.getHarness(), {
            first: "bob",
            isSameTimestamp: false
        });
    });

    it("the hidden block has the timestamp of its predecessor and Charlie's timeout of Bob lands first → Bob's timeout of Alice still wins", async function () {
        await assertEarlierTimeoutWins(TestSession.getHarness(), {
            first: "charlie",
            isSameTimestamp: true
        });
    });

    it("the hidden block has the timestamp of its predecessor and Bob's timeout of Alice lands first → Bob's timeout of Alice still wins", async function () {
        await assertEarlierTimeoutWins(TestSession.getHarness(), {
            first: "bob",
            isSameTimestamp: true
        });
    });

    it("Alice posts the hidden block before her deadline → Bob learns it from the chain, his response time counts from the post, and his next block is accepted with no dispute", async function () {
        const h = TestSession.getHarness();
        const {
            forkId,
            alice,
            bob,
            charlie,
            hidden,
            encodedHiddenBlock,
            restoreBobIntake
        } = await stageHiddenPredecessor(h, { isSameTimestamp: false });
        const { p2pTime } = await h.execOnHost(bob, (sm) => sm.timeConfig);
        // past the response time the block's own timestamp would give Bob
        await h.event.waitUntilTimestamp(hidden.timestamp + p2pTime + 1);

        await restoreBobIntake();
        const { onChainTimestamp } =
            await h.transition.postBlockCalldataOnChainWait(
                alice,
                encodedHiddenBlock
            );
        await waitFor(
            async () =>
                (await h
                    .control(bob)
                    .query.getNextBlockHeight(forkId)
                    .request()) ===
                hidden.height + 1,
            h.event.protocolEventTimeoutMs()
        );
        await h.transition.peerWrite({
            peer: bob.index,
            waitForPeers: [bob.index, charlie.index]
        });

        const { block: move } = await latestBlockOf(h, charlie, forkId);
        expect(move.author).to.equal(bob.address);
        expect(move.height).to.equal(hidden.height + 1);
        expect(move.timestamp).to.be.greaterThan(hidden.timestamp + p2pTime);
        expect(move.timestamp).to.be.at.most(onChainTimestamp + p2pTime);
        expect(await h.query.killPeriod(forkId)).to.include({
            windowExists: false
        });
    });

    it("Alice posts the hidden block after her deadline → Bob rejects the block unsigned and forces her timeout at once: the reduction removes her, Bob and Charlie stay, nobody is slashed", async function () {
        const h = TestSession.getHarness();
        const {
            forkId,
            alice,
            bob,
            charlie,
            hidden,
            encodedHiddenBlock,
            restoreBobIntake
        } = await stageHiddenPredecessor(h, { isSameTimestamp: false });
        await waitPastWriterDeadline(h, bob.index);
        // Bob's own timer already fired while it was held off: the late post
        // alone triggers his timeout
        await h.control(bob).stub.restoreSuppressTimeoutCheck().request();
        await restoreBobIntake();
        await h.transition.postBlockCalldataOnChainWait(
            alice,
            encodedHiddenBlock
        );
        const { input } = await waitForCommittedDisputeOf(
            h,
            alice.index,
            bob.address
        );
        expect(input.timeout.participant).to.equal(alice.address);
        expect(input.timeout.isForced).to.equal(true);
        expect(Number(input.timeout.blockHeight)).to.equal(hidden.height);
        expect(
            await h.control(bob).query.getNextBlockHeight(forkId).request(),
            "Bob did not accept the late block"
        ).to.equal(hidden.height);
        await assertHeldWindowOutcome(h, forkId, {
            timedOut: alice.address,
            seated: [bob, charlie]
        });
    });

    it("Alice posts her block after her deadline while the plain timeout uploads of Bob and Charlie are in flight → the chain refuses both, both reject the block and upload forced ones: the reduction removes her, Bob and Charlie stay, nobody is slashed", async function () {
        const h = TestSession.getHarness();
        const { forkId, alice, others, uploads } =
            await stageLatePostDuringTimeoutUploads(h);
        for (const upload of uploads) await upload.release();
        for (const [i, peer] of others.entries()) {
            const { input } = await waitForCommittedDisputeOf(
                h,
                peer.index,
                peer.address
            );
            expect(input.timeout.participant).to.equal(alice.address);
            expect(input.timeout.isForced).to.equal(true);
            const [refused] = await uploads[i].submissions();
            const { timeout } = Codec.decode(
                refused.encodedDispute,
                Type.Dispute
            ).input;
            expect(timeout.participant).to.equal(alice.address);
            expect(timeout.isForced, "the refused upload was plain").to.equal(
                false
            );
        }
        await assertHeldWindowOutcome(h, forkId, {
            timedOut: alice.address,
            seated: others
        });
    });

    it("Alice posts the hidden block after her deadline and after Bob's plain timeout landed → Charlie's audit still accepts Bob's dispute: the reduction removes her, Bob and Charlie stay, nobody is slashed", async function () {
        const h = TestSession.getHarness();
        const {
            forkId,
            alice,
            bob,
            charlie,
            encodedHiddenBlock,
            restoreBobIntake
        } = await stageHiddenPredecessor(h, { isSameTimestamp: false });
        await fireWriterTimeout(
            h,
            bob.index,
            await waitPastWriterDeadline(h, bob.index)
        );
        const dispute = await waitForCommittedDisputeOf(
            h,
            charlie.index,
            bob.address
        );
        expect(dispute.input.timeout.participant).to.equal(alice.address);
        expect(dispute.input.timeout.isForced).to.equal(false);
        await restoreBobIntake();
        h.event.resetEventSpies();
        await h.transition.postBlockCalldataOnChainWait(
            alice,
            encodedHiddenBlock
        );
        await h.event.waitUntilEventOccurs("onBlockCalldataPosted", undefined, [
            bob.index,
            charlie.index
        ]);

        // an auditor that reaches the dispute only now
        const reads = await h.chainReads.observe(
            charlie.index,
            "validateTimeoutCalldataPostedProof"
        );
        const audit = await h.dispute.auditDispute(
            charlie.index,
            dispute,
            await postedAuditingDataOf(h, dispute)
        );
        const { chain } = await reads.observation();
        await reads.restore();
        expect(
            chain.answers,
            "the late post is no answer to the timeout"
        ).to.deep.equal([false]);
        expect(audit).to.include({ outcome: "returned", isValid: true });
        await assertHeldWindowOutcome(h, forkId, {
            timedOut: alice.address,
            seated: [bob, charlie]
        });
        expect(
            (await committedDisputeLogs(h)).filter(
                ({ disputer }) => disputer === bob.address
            ),
            "the late post makes no second dispute of Bob"
        ).to.have.length(1);
    });

    it("old branch: Alice's side block consumes the JOIN at a height Bob finalized and pruned, and Charlie times Bob out right after it → the reduction continues Bob's final history without Charlie's timeout: Alice, Bob and Charlie stay, and nobody is killed or slashed", async function () {
        const h = TestSession.getHarness();
        const { forkId, alice, bob, charlie, bobFinalHeight } =
            await stageOldBranchTimeout(h);
        const reduction = await assertHeldWindowOutcome(h, forkId, {
            seated: [alice, bob, charlie]
        });
        // Charlie's view and Bob's own, which outranks it
        expect(reduction.disputers).to.have.members([
            charlie.address,
            bob.address
        ]);
        expect(reduction.latestBlockHeight).to.equal(bobFinalHeight);
    });

    it("both histories share the final block: Alice signs one block for Bob, who writes the next, and another for Charlie, who times Bob out → the timeout is selected, but the audit proves Alice's two signatures: she is slashed, Bob and Charlie stay", async function () {
        const h = TestSession.getHarness();
        const { forkId, alice, bob, charlie, bobHeight } =
            await stageSharedFinalTimeout(h);
        const reduction = await assertHeldWindowOutcome(h, forkId, {
            timedOut: bob.address,
            slashed: [alice.address],
            seated: [bob, charlie]
        });
        expect(reduction.latestBlockHeight).to.equal(bobHeight);
        expect(reduction.disputers).to.have.members([
            charlie.address,
            bob.address
        ]);
    });
});
