import { waitPastWriterDeadline } from "@test/fixtures/AcceptedOwnDisputeStaging";
import {
    balancesOf,
    breakMergeRule,
    byAddress,
    disputeLogs,
    expectSettled,
    frozenAt,
    hasSigned,
    holdDisputeAudits,
    holdFinalUpload,
    leaveByDispute,
    postOwnDispute,
    signedOutcomeOf,
    signNothing,
    snapshotPostAfter,
    stagePendingJoiner,
    storedDisputeProofs,
    totalWithdrawn,
    waitForFinalDispute,
    withholdFinalUpload
} from "@test/fixtures/CosignedDisputeStaging";
import { tipHeight } from "@test/fixtures/DisputeRoundStaging";
import { latestProofBlock } from "@test/fixtures/DisputeWindowWorkflowStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { stageJoinBeforeAlicesTurn } from "@test/fixtures/HiddenPredecessorStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { recordSelfSlashOnChain } from "@test/fixtures/RetainedSlashStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

describe("E2E: co-signed final dispute", function () {
    it("a double-signer is slashed in the transaction of the final dispute the other members signed → no window runs, the fork settles without it", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const [cheater, ...honest] = [1, 0, 2, 3].map((i) => h.getPeer(i));

        await h.byzantine.submitDoubleSignBlock(cheater.index);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.have.members(
            honest.map(({ address }) => address)
        );
        expect(final.dispute.input.onChainSlashes).to.deep.equal([
            cheater.address
        ]);
        expect(final.dispute.postedAuditingData).to.equal(false);
        expect(await disputeLogs(h, forkId)).to.have.length(1);
        const slashes = await h.channelManager.queryFilter(
            h.channelManager.filters.ChainSlashed(h.channelId)
        );
        expect(
            slashes.map(({ transactionHash }) => transactionHash)
        ).to.deep.equal([final.transactionHash]);
        await expectSettled(h, forkId, {
            seated: honest,
            slashed: [cheater.address]
        });
    });

    it("the next writer lets its turn pass and stays online → every member signs its timeout and one final dispute removes it", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.timeoutSetup(3, 2, { isCosigned: true });
        const forkId = h.activeForkId!;
        const writer = h.getPeer(2);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.have.members(
            h.peers.map(({ address }) => address)
        );
        expect(final.dispute.input.timeout.participant).to.equal(
            writer.address
        );
        await expectSettled(h, forkId, {
            seated: [h.getPeer(0), h.getPeer(1)]
        });
    });

    it("the writer signs its own timeout and then posts a late block while the final dispute is in flight → the chain still takes that final dispute, and it removes the writer", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.timeoutSetup(3, 2, { isCosigned: true });
        const forkId = h.activeForkId!;
        const writer = h.getPeer(2);
        const holds = await Promise.all(
            h.peers.map((peer) => holdFinalUpload(h, peer))
        );
        for (const hold of holds) await hold.waitUntilHeld();
        const outcomes = await Promise.all(
            h.peers.map((peer) => signedOutcomeOf(h, peer, forkId))
        );

        await h.byzantine.postJunkCalldataOnChain(writer.index, {
            height: (await tipHeight(h, writer)) + 1
        });
        for (const hold of holds) await hold.release();

        const final = await waitForFinalDispute(h, forkId);
        expect(final.dispute.input.timeout.participant).to.equal(
            writer.address
        );
        expect(final.dispute.input.timeout.isForced).to.equal(true);
        expect(final.signers).to.have.members(
            h.peers.map(({ address }) => address)
        );
        expect(new Set(outcomes)).to.deep.equal(
            new Set([final.dispute.outputSnapshotDataHash])
        );
        await expectSettled(h, forkId, {
            seated: [h.getPeer(0), h.getPeer(1)]
        });
    });

    it("a leave is the only reason → the leaver uploads first, then the members sign a final dispute that ends the window early", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 3, { isCosigned: true });
        const forkId = h.activeForkId!;
        const [leaver, ...others] = h.peers;

        await leaveByDispute(h, leaver, forkId);

        const final = await waitForFinalDispute(h, forkId);
        const [first] = await disputeLogs(h, forkId);
        expect(first.isFinal).to.equal(false);
        expect(first.dispute.input.disputer).to.equal(leaver.address);
        expect(final.dispute.input.selfRemovals).to.deep.equal([
            leaver.address
        ]);
        expect(final.signers).to.have.members(
            h.peers.map(({ address }) => address)
        );
        await expectSettled(h, forkId, { seated: others });
    });

    it("two members leave at once → each uploads its own leave into the open window, and one final dispute removes both and pays them", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 4, { isCosigned: true });
        const forkId = h.activeForkId!;
        const [first, second, ...others] = h.peers;
        const paid = await balancesOf(h, [first, second]);
        const releases = await Promise.all(
            [first, second].map((peer) => holdFinalUpload(h, peer))
        );

        await Promise.all(
            [first, second].map((peer) => leaveByDispute(h, peer, forkId))
        );
        for (const { release } of releases) await release();

        const final = await waitForFinalDispute(h, forkId);
        expect(final.dispute.input.selfRemovals).to.deep.equal(
            byAddress([first, second]).map(({ address }) => address)
        );
        const own = (await disputeLogs(h, forkId)).filter(
            ({ isFinal }) => !isFinal
        );
        expect(
            own.map(({ dispute }) => dispute.input.disputer)
        ).to.include.members([first.address, second.address]);
        await expectSettled(h, forkId, { seated: others });
        expect(await totalWithdrawn(h)).to.equal(paid);
    });

    it("one member is frozen a block behind the others → all sign the merged view at the newer block and its own proof stays at the older one", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        // blocks one and two are stored: peer 2 writes block three
        const [behind, cheater, author, witness] = h.peers;
        const restoreIntake = await h.rpcStub.dropNetworkConfirmations(
            behind.index
        );
        await h.transition.peerWrite({
            peer: author.index,
            waitForPeers: [author.index, witness.index]
        });
        // it froze at block two before the reason came
        await h.execOnHost(
            behind,
            (sm, args) => {
                sm.storage.disputes.storeDisputedFork(args.forkId, true);
            },
            { forkId }
        );
        await restoreIntake();
        const holds = await Promise.all(
            [behind, author, witness].map((peer) => holdFinalUpload(h, peer))
        );
        await h.byzantine.submitDoubleSignBlock(cheater.index);
        for (const hold of holds) await hold.waitUntilHeld();
        expect(await frozenAt(h, behind, forkId)).to.deep.equal({
            isFrozen: true,
            height: 2
        });
        for (const hold of holds) await hold.release();

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.have.members(
            [behind, author, witness].map(({ address }) => address)
        );
        expect(latestProofBlock(final.dispute).height).to.equal(3);
        await expectSettled(h, forkId, {
            seated: [behind, author, witness],
            slashed: [cheater.address]
        });
    });

    it("a member is silent during the negotiation → no final dispute, and the window gives the same outcome", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const [silent, cheater, ...others] = h.peers;
        await h.dispute.suppressDisputeInitiation([silent.index]);

        await h.byzantine.submitDoubleSignBlock(cheater.index);

        await expectSettled(h, forkId, {
            seated: [silent, ...others],
            slashed: [cheater.address]
        });
        const logs = await disputeLogs(h, forkId);
        expect(logs.map(({ isFinal }) => isFinal)).to.not.include(true);
    });

    it("one member breaks the merge rule → no final dispute, and the window gives the same outcome", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const [breaker, cheater, ...others] = h.peers;
        await breakMergeRule(h, breaker);

        await h.byzantine.submitDoubleSignBlock(cheater.index);

        await expectSettled(h, forkId, {
            seated: [breaker, ...others],
            slashed: [cheater.address]
        });
        const logs = await disputeLogs(h, forkId);
        expect(logs).to.not.have.length(0);
        expect(logs.map(({ isFinal }) => isFinal)).to.not.include(true);
    });

    it("the named disputer leaves in a view that also has a slash and withholds the final dispute → another member uploads it, and the fork settles", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const cheater = h.getPeer(1);
        const [leaver, ...others] = byAddress(
            h.peers.filter(({ index }) => index !== cheater.index)
        );
        await withholdFinalUpload(h, leaver);
        await h.control(leaver).dispute.setForceExit(true).request();

        await h.byzantine.submitDoubleSignBlock(cheater.index);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.dispute.input.disputer).to.equal(leaver.address);
        expect(final.dispute.input.selfRemovals).to.deep.equal([
            leaver.address
        ]);
        const transaction =
            await h.channelManager.runner!.provider!.getTransaction(
                final.transactionHash
            );
        expect(others.map(({ address }) => address)).to.include(
            transaction!.from
        );
        await expectSettled(h, forkId, {
            seated: others,
            slashed: [cheater.address]
        });
    });

    it("a member signs the final dispute and then uploads a contradicting ordinary one → a holder uploads the final dispute into the window and it settles the fork", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const [contradictor, cheater, ...holders] = h.peers;
        const held = await Promise.all(
            holders.map((peer) => holdFinalUpload(h, peer))
        );
        await withholdFinalUpload(h, contradictor);

        await h.byzantine.submitDoubleSignBlock(cheater.index);
        for (const hold of held) await hold.waitUntilHeld();
        const { dispute: control } = h.control(contradictor);
        await control.setForceExit(true).request();
        await postOwnDispute(h, contradictor, forkId);
        await control.setForceExit(false).request();
        for (const hold of held) await hold.release();

        const final = await waitForFinalDispute(h, forkId);
        const [first] = await disputeLogs(h, forkId);
        expect(first.isFinal).to.equal(false);
        expect(first.dispute.input.disputer).to.equal(contradictor.address);
        expect(final.dispute.input.selfRemovals).to.deep.equal([]);
        await expectSettled(h, forkId, {
            seated: [contradictor, ...holders],
            slashed: [cheater.address]
        });
    });

    it("the frozen next writer gets no signatures before its chain point → it uploads its own dispute there, before its deadline, and the fork settles", async function () {
        const h = TestSession.getHarness();
        const timeConfig = {
            p2pTime: 2,
            agreementTime: 14,
            chainFallbackTime: 6,
            evidenceTime: 8
        };
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            timeConfig,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        // blocks one and two are stored: peer 2 writes block three
        const [silent, cheater, writer, other] = h.peers;
        // only the writer has the reason: nobody else opens a window
        await h.dispute.suppressDisputeInitiation([silent.index, other.index]);
        const latest = (await h
            .control(writer)
            .query.getBlockByHeight(forkId, 2)
            .request())!;
        // the ordinary wait for signatures would end after the deadline
        await h.event.waitUntilTimestamp(latest.timestamp + 10);

        await h.byzantine.submitDoubleSignBlock(cheater.index);
        await waitFor(
            async () => (await disputeLogs(h, forkId)).length > 0,
            h.event.protocolEventTimeoutMs()
        );

        const [first] = await disputeLogs(h, forkId);
        expect(first.dispute.input.disputer).to.equal(writer.address);
        const chainPoint =
            latest.timestamp + timeConfig.p2pTime + timeConfig.agreementTime;
        const { creationTimestamp } = await h.execOnHost(
            writer,
            async (sm, args) => ({
                creationTimestamp: Number(
                    await sm.stateChannelManagerContract.getDisputeWindowCreationTimestamp(
                        sm.channelId,
                        args.forkId
                    )
                )
            }),
            { forkId }
        );
        expect(creationTimestamp).to.be.within(
            chainPoint,
            chainPoint + timeConfig.chainFallbackTime
        );
        await expectSettled(h, forkId, {
            seated: [silent, writer, other],
            slashed: [cheater.address]
        });
    });

    it("a member withholds its signature and is then slashed on chain → it is not required any more, and the other signatures finalize the dispute", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true,
            // the slash and the final dispute still fit the window
            timeConfig: { evidenceTime: 20 }
        });
        const forkId = h.activeForkId!;
        const [leaver, cheater, ...others] = h.peers;
        await signNothing(h, cheater);

        await leaveByDispute(h, leaver, forkId);
        await waitFor(
            async () =>
                (
                    await Promise.all(
                        others.map((peer) => hasSigned(h, peer, forkId))
                    )
                ).every(Boolean),
            h.event.protocolEventTimeoutMs()
        );
        expect(
            (await disputeLogs(h, forkId)).some(({ isFinal }) => isFinal)
        ).to.equal(false);
        await recordSelfSlashOnChain(h, cheater.index);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.have.members(
            [leaver, ...others].map(({ address }) => address)
        );
        expect(final.dispute.input.selfRemovals).to.deep.equal([
            leaver.address
        ]);
        expect(
            await h
                .control(others[0])
                .query.getOnChainSlashedParticipants()
                .request()
        ).to.deep.equal([cheater.address]);
    });

    it("a pending joiner audits the views and signs → the final dispute removes the leaver and seats the joiner", async function () {
        const { h, forkId, joiner, members } = await stagePendingJoiner(
            TestSession.getHarness()
        );
        const [leaver, ...others] = members;

        await leaveByDispute(h, leaver, forkId);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.include(joiner.address);
        await expectSettled(h, forkId, { seated: [...others, joiner] });
    });

    it("a pending joiner signs nothing → no final dispute, and the window removes the leaver and seats the joiner", async function () {
        const { h, forkId, joiner, members } = await stagePendingJoiner(
            TestSession.getHarness()
        );
        const [leaver, ...others] = members;
        await h.dispute.silenceInDisputeRounds([joiner.index]);

        await leaveByDispute(h, leaver, forkId);

        await expectSettled(h, forkId, { seated: [...others, joiner] });
        const disputes = await disputeLogs(h, forkId);
        expect(disputes.some(({ isFinal }) => isFinal)).to.equal(false);
    });

    it("the final dispute has the bytes of an ordinary dispute already in the window → it still settles the fork and the snapshot is posted", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const cheater = h.getPeer(1);
        const honest = byAddress(
            h.peers.filter(({ index }) => index !== cheater.index)
        );
        const holds = await Promise.all(
            honest.map((peer) => holdFinalUpload(h, peer))
        );
        await h.byzantine.submitDoubleSignBlock(cheater.index);
        for (const hold of holds) await hold.waitUntilHeld();

        // the base author sends its own dispute, untampered
        const { commitment } = await postOwnDispute(h, honest[0], forkId);
        for (const hold of holds) await hold.release();

        const final = await waitForFinalDispute(h, forkId);
        expect(final.commitment, "premise - the same bytes").to.equal(
            commitment
        );
        await expectSettled(h, forkId, {
            seated: honest,
            slashed: [cheater.address]
        });
    });

    it("the final dispute settles the fork while an ordinary dispute with a timeout is audited → no fraud proof is kept, nobody is killed or slashed", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const silent = await h.query.getNextPeerToWrite();
        const others = byAddress(
            h.peers.filter(({ index }) => index !== silent.index)
        );
        const [author, ...auditors] = others;
        const holds = await Promise.all(
            h.peers.map((peer) => holdFinalUpload(h, peer))
        );
        for (const hold of holds) await hold.waitUntilHeld();
        const audits = await Promise.all(
            auditors.map((peer) => holdDisputeAudits(h, peer))
        );
        const { dispute } = await postOwnDispute(h, author, forkId);
        expect(dispute.input.timeout.participant).to.equal(silent.address);
        for (const audit of audits) await audit.waitUntilHeld();

        for (const hold of holds) await hold.release();
        await waitForFinalDispute(h, forkId);
        await expectSettled(h, forkId, { seated: others });
        for (const audit of audits) await audit.release();

        for (const [i, peer] of auditors.entries()) {
            expect(await audits[i].verdict(), "premise").to.equal(false);
            expect(await storedDisputeProofs(h, peer)).to.equal(0);
        }
        expect(
            await h
                .control(author)
                .query.getOnChainSlashedParticipants()
                .request()
        ).to.deep.equal([]);
    });

    it("the first participant of the new fork posts no snapshot → another one posts it two blocks later", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const [first, cheater, ...others] = h.peers;
        await h.execOnHost(first, (sm) => {
            sm.reductionManager.adoptActiveFork = () => undefined;
            return true;
        });

        await h.byzantine.submitDoubleSignBlock(cheater.index);

        const final = await waitForFinalDispute(h, forkId);
        await expectSettled(h, forkId, {
            seated: [first, ...others],
            slashed: [cheater.address]
        });
        const [firstParticipant] = await h
            .control(first)
            .query.getParticipants()
            .request();
        expect(firstParticipant).to.equal(first.address);
        const { poster, blocksAfter } = await snapshotPostAfter(
            h,
            h.activeForkId!,
            final.transactionHash
        );
        expect(others.map(({ address }) => address)).to.include(poster);
        expect(blocksAfter).to.be.at.least(2);
    });

    it("the participants hide a block from a pending joiner → its own dispute names its join and no timeout, and it is not slashed", async function () {
        const h = TestSession.getHarness();
        const { forkId, alice, bob, charlie, known } =
            await stageJoinBeforeAlicesTurn(h, [0, 1]);
        await h.rpcStub.dropNetworkConfirmations(charlie.index);
        await h.transition.peerWrite({
            peer: alice.index,
            waitForPeers: [alice.index, bob.index]
        });
        const due = await waitPastWriterDeadline(h, charlie.index);
        expect(due).to.deep.equal({
            writer: alice.address,
            height: known.height + 1
        });

        // it holds the timeout of the writer whose block was hidden
        await h
            .control(charlie)
            .dispute.plantFreshTimeout(forkId, alice.address)
            .request();
        const audits = await Promise.all(
            [alice, bob].map((peer) => holdDisputeAudits(h, peer))
        );
        for (const audit of audits) await audit.release();
        await disputeOnHost(h, charlie.index);

        const { input } = await waitForCommittedDisputeOf(
            h,
            bob.index,
            charlie.address
        );
        const { latestInboundMessageBlockHash } =
            await h.channelManager.getChannelBalance(h.channelId);
        expect(input.forkId).to.equal(forkId);
        expect(input.latestInboundMessageBlockHash).to.equal(
            latestInboundMessageBlockHash
        );
        expect(input.timeout.participant).to.equal(ZeroAddress);
        for (const audit of audits) {
            expect(await audit.verdict()).to.equal(true);
        }
        expect(
            await h.control(bob).query.getOnChainSlashedParticipants().request()
        ).to.deep.equal([]);
    });

    it("a snapshot of the fork reaches the chain between the signatures and the upload → the fork settles", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const [cheater, ...honest] = [1, 0, 2, 3].map((i) => h.getPeer(i));
        const holds = await Promise.all(
            honest.map((peer) => holdFinalUpload(h, peer))
        );
        await h.byzantine.submitDoubleSignBlock(cheater.index);
        for (const hold of holds) await hold.waitUntilHeld();

        await h.transition.postSnapshotWait({
            peerIndex: honest[0].index
        });
        for (const hold of holds) await hold.release();

        await waitForFinalDispute(h, forkId);
        await expectSettled(h, forkId, {
            seated: honest,
            slashed: [cheater.address]
        });
    });
});
