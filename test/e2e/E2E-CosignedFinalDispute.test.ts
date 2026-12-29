import { Status } from "@/types";
import {
    fireWriterTimeout,
    waitPastWriterDeadline
} from "@test/fixtures/AcceptedOwnDisputeStaging";
import {
    balancesOf,
    breakMergeRule,
    byAddress,
    eachBalanceOf,
    keepsEarlyViewsOf,
    expectEachWrites,
    expectSettled,
    expectUnpublishedMemberFollows,
    holdDisputeAudits,
    holdFinalUpload,
    leaveByDispute,
    ownDisputeState,
    postOwnDispute,
    snapshotPostAfter,
    stageFinalOverUnpublishedMember,
    stagePendingJoiner,
    stageSlashMissedByFinal,
    storedDisputeProofs,
    tipHeight,
    totalWithdrawn,
    waitForFinalDispute,
    waitForSignaturesOnly,
    waitForSuccessor,
    withholdFinalUpload
} from "@test/fixtures/CosignedDisputeStaging";
import {
    readRound,
    slotOf,
    takePartInRounds
} from "@test/fixtures/DisputeRoundStaging";
import {
    commitmentOf,
    committedDisputeLogs,
    killedDisputeLogs,
    latestProofBlock,
    postSpamDispute
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { authorUntilForceJoinCountingStarted } from "@test/fixtures/ForceJoinCountingStaging";
import { assertHeldWindowOutcome } from "@test/fixtures/HeldWindowReduction";
import {
    stageHiddenPredecessor,
    stageJoinBeforeAlicesTurn
} from "@test/fixtures/HiddenPredecessorStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { recordSelfSlashOnChain } from "@test/fixtures/RetainedSlashStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { resolveTestTimeConfig } from "@test/harness/core/testTimeConfig";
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
        await waitForSignaturesOnly(h);

        await h.byzantine.submitDoubleSignBlock(cheater.index);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.have.members(
            honest.map(({ address }) => address)
        );
        expect(final.dispute.input.onChainSlashes).to.deep.equal([
            cheater.address
        ]);
        expect(final.dispute.postedAuditingData).to.equal(false);
        expect(await committedDisputeLogs(h, forkId)).to.have.length(1);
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
        const states = await Promise.all(
            h.peers.map((peer) => ownDisputeState(h, peer, forkId))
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
        expect(
            new Set(states.map(({ signedOutcome }) => signedOutcome))
        ).to.deep.equal(new Set([final.dispute.outputSnapshotDataHash]));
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
        const [first] = await committedDisputeLogs(h, forkId);
        expect(first.isFinal).to.equal(false);
        expect(first.dispute.input.disputer).to.equal(leaver.address);
        expect(final.dispute.input.selfRemovals).to.deep.equal([
            leaver.address
        ]);
        expect(final.signers).to.have.members(
            h.peers.map(({ address }) => address)
        );
        // a member whose view adds nothing signs and uploads nothing of its own
        const own = (await committedDisputeLogs(h, forkId)).filter(
            ({ isFinal }) => !isFinal
        );
        expect(own.map(({ dispute }) => dispute.input.disputer)).to.deep.equal([
            leaver.address
        ]);
        await expectSettled(h, forkId, { seated: others });
    });

    it("every member leaves at once → one final dispute removes and pays them all, and the channel closes", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 2, { isCosigned: true });
        const forkId = h.activeForkId!;
        const paid = await balancesOf(h, h.peers);
        const releases = await Promise.all(
            h.peers.map((peer) => holdFinalUpload(h, peer))
        );

        // the watchdog of each leave turns it into a dispute
        const watchdogs = await Promise.all(
            h.peers.map(({ index }) =>
                h.rpcStub.holdScheduledTasks(index, "channel leave watchdog")
            )
        );
        for (const { p2pInstance } of h.peers)
            await p2pInstance.p2pSigner.leaveChannel();
        await Promise.all(watchdogs.map((watchdog) => watchdog.release(true)));
        for (const { release } of releases) await release();

        const final = await waitForFinalDispute(h, forkId);
        expect(final.dispute.input.selfRemovals).to.deep.equal(
            byAddress(h.peers).map(({ address }) => address)
        );
        for (const { index } of h.peers)
            await h.event.waitUntilLeftChannel(index);
        expect(await totalWithdrawn(h)).to.equal(paid);
        expect((await h.channelManager.isChannelOpen(h.channelId))[0]).to.equal(
            false
        );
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
        const own = (await committedDisputeLogs(h, forkId)).filter(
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
        expect(await ownDisputeState(h, behind, forkId)).to.include({
            isFrozen: true
        });
        expect(await tipHeight(h, behind)).to.equal(2);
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
        const logs = await committedDisputeLogs(h, forkId);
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
        const logs = await committedDisputeLogs(h, forkId);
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
        const cheater = h.getPeer(1);
        // the highest address: another member is the named disputer
        const honest = byAddress(h.peers.filter((peer) => peer !== cheater));
        const contradictor = honest.at(-1)!;
        const holders = honest.slice(0, -1);
        const held = await Promise.all(
            holders.map((peer) => holdFinalUpload(h, peer))
        );
        await withholdFinalUpload(h, contradictor);
        await waitForSignaturesOnly(h);

        await h.byzantine.submitDoubleSignBlock(cheater.index);
        for (const hold of held) await hold.waitUntilHeld();
        const { dispute: control } = h.control(contradictor);
        await control.setForceExit(true).request();
        await postOwnDispute(h, contradictor, forkId);
        await control.setForceExit(false).request();
        for (const hold of held) await hold.release();

        const final = await waitForFinalDispute(h, forkId);
        const [first] = await committedDisputeLogs(h, forkId);
        expect(first.isFinal).to.equal(false);
        expect(first.dispute.input.disputer).to.equal(contradictor.address);
        expect(final.dispute.input.selfRemovals).to.deep.equal([]);
        await expectSettled(h, forkId, {
            seated: [contradictor, ...holders],
            slashed: [cheater.address]
        });
    });

    it("the frozen next writer gets no signatures before its chain point → it uploads its own dispute there, and the fork settles", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({ peerCount: 4, isCosigned: true });
        const forkId = h.activeForkId!;
        // blocks one and two are stored: peer 2 writes block three
        const [silent, cheater, writer, other] = h.peers;
        // only the writer has the reason: nobody else opens a window
        await h.dispute.suppressDisputeInitiation([silent.index, other.index]);
        const latest = (await h
            .control(writer)
            .query.getBlockByHeight(forkId, 2)
            .request())!;
        // the wait for signatures never ends: only the chain point can
        await h.rpcStub.holdScheduledTasks(
            writer.index,
            "dispute agreement wait"
        );
        const { p2pTime, agreementTime, chainFallbackTime } =
            resolveTestTimeConfig(h.options.timeConfig);
        const chainPoint = latest.timestamp + p2pTime + agreementTime;
        await h.event.waitUntilTimestamp(chainPoint - 2);

        await h.byzantine.submitDoubleSignBlock(cheater.index);
        await waitFor(
            async () => (await committedDisputeLogs(h, forkId)).length > 0,
            h.event.protocolEventTimeoutMs()
        );

        const [first] = await committedDisputeLogs(h, forkId);
        expect(first.dispute.input.disputer).to.equal(writer.address);
        const window = await h.channelManager.getDisputeWindowCreationTimestamp(
            h.channelId,
            forkId
        );
        expect(Number(window)).to.be.within(
            chainPoint,
            chainPoint + chainFallbackTime
        );
        await expectSettled(h, forkId, {
            seated: [silent, writer, other],
            slashed: [cheater.address]
        });
    });

    it("a member withholds its signature and is then slashed on chain → it is not required any more, the other signatures finalize the dispute, and a second final dispute removes it from the successor", async function () {
        const h = TestSession.getHarness();
        const { forkId, offender, cheater, others, balances } =
            await stageSlashMissedByFinal(h, 4);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.have.members(
            others.map(({ address }) => address)
        );
        expect(final.dispute.input.onChainSlashes).to.deep.equal([
            offender.address
        ]);

        const successor = await waitForSuccessor(h, others[0], forkId);
        const second = await waitForFinalDispute(h, successor);
        expect(second.dispute.input.onChainSlashes).to.deep.equal([
            cheater.address
        ]);
        expect(await committedDisputeLogs(h, successor)).to.have.length(1);
        await expectSettled(h, successor, {
            seated: others,
            slashed: [offender.address, cheater.address]
        });
        expect(await eachBalanceOf(h, others)).to.deep.equal(balances.others);
        expect(await totalWithdrawn(h)).to.equal(
            balances.offender + balances.cheater
        );
    });

    it("a member installs the successor after the others shared their views of it → it takes those views at the install, and every required member signs one final dispute of the successor", async function () {
        const h = TestSession.getHarness();
        let install:
            | Awaited<
                  ReturnType<typeof h.rpcStub.holdReductionGenesisApplication>
              >
            | undefined;
        const { forkId, offender, cheater, others } =
            await stageSlashMissedByFinal(h, 5, async ([late]) => {
                install = await h.rpcStub.holdReductionGenesisApplication(
                    late.index,
                    { outcome: "hold", at: "setState" }
                );
            });
        const [late, ...early] = others;

        const successor = await waitForSuccessor(h, early[0], forkId);
        await waitFor(
            () => keepsEarlyViewsOf(h, late, early),
            h.event.protocolEventTimeoutMs()
        );
        expect(
            await h.control(late).query.getForkId().request(),
            "premise - the successor is not installed"
        ).to.equal(forkId);
        await install!.release();

        const final = await waitForFinalDispute(h, successor);
        expect(final.signers).to.have.members(
            others.map(({ address }) => address)
        );
        expect(await committedDisputeLogs(h, successor)).to.have.length(1);
        await expectSettled(h, successor, {
            seated: others,
            slashed: [offender.address, cheater.address]
        });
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

    it("the next writer lets its turn pass while a joiner is pending → the joiner signs the dispute with the timeout, and it removes the writer and seats the joiner", async function () {
        const { h, forkId, joiner, members } = await stagePendingJoiner(
            TestSession.getHarness()
        );
        const { index } = await h.query.getNextPeerToWrite();
        const writer = h.getPeer(index);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.include(joiner.address);
        expect(final.dispute.input.timeout.participant).to.equal(
            writer.address
        );
        await expectSettled(h, forkId, {
            seated: [...members.filter((peer) => peer !== writer), joiner]
        });
    });

    it("a pending joiner signs nothing → no final dispute, and the window removes the leaver and seats the joiner", async function () {
        const { h, forkId, joiner, members } = await stagePendingJoiner(
            TestSession.getHarness()
        );
        const [leaver, ...others] = members;
        await h.dispute.silenceInDisputeRounds([joiner.index]);

        await leaveByDispute(h, leaver, forkId);

        await expectSettled(h, forkId, { seated: [...others, joiner] });
        const disputes = await committedDisputeLogs(h, forkId);
        expect(disputes.some(({ isFinal }) => isFinal)).to.equal(false);
    });

    it("a pending joiner lacks data that the audit of the views needs → it merges nothing, there is no final dispute, and the window removes the leaver and seats the joiner", async function () {
        const { h, forkId, joiner, members } = await stagePendingJoiner(
            TestSession.getHarness()
        );
        const [leaver, ...others] = members;
        await h.control(joiner).stub.stubLoseGenesisInViewAudits().request();

        await leaveByDispute(h, leaver, forkId);

        const readSlots = async () => {
            const round = await readRound(h, joiner);
            return members.map(({ address }) => slotOf(round, address));
        };
        await waitFor(
            async () => (await readSlots()).every((slot) => slot !== undefined),
            h.event.protocolEventTimeoutMs()
        );
        const round = await readRound(h, joiner);
        for (const { address } of members)
            expect(slotOf(round, address)?.isValid).to.equal(false);
        expect(round.signed).to.deep.equal([]);
        await expectSettled(h, forkId, { seated: [...others, joiner] });
        const disputes = await committedDisputeLogs(h, forkId);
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
        await waitForSignaturesOnly(h);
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
        await waitForSignaturesOnly(h);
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

    it("Alice hides her block from Bob, so Bob times out Alice and Charlie times out Bob, and all three share their views → nobody signs a merged dispute, and the window removes Alice", async function () {
        const h = TestSession.getHarness();
        const { forkId, alice, bob, charlie } = await stageHiddenPredecessor(
            h,
            { isSameTimestamp: false, isCosigned: true }
        );
        const dueAlice = await waitPastWriterDeadline(h, bob.index);
        const dueBob = await waitPastWriterDeadline(h, charlie.index);
        await takePartInRounds(h, alice);

        await fireWriterTimeout(h, bob.index, dueAlice);
        await fireWriterTimeout(h, charlie.index, dueBob);

        await waitFor(
            async () =>
                (await readRound(h, bob)).views.filter(({ isValid }) => isValid)
                    .length === 3,
            h.event.protocolEventTimeoutMs()
        );
        for (const peer of [bob, charlie]) {
            await waitForCommittedDisputeOf(h, alice.index, peer.address);
            expect((await readRound(h, peer)).signed).to.deep.equal([]);
        }
        await assertHeldWindowOutcome(h, forkId, {
            timedOut: alice.address,
            seated: [bob, charlie]
        });
        const disputes = await committedDisputeLogs(h, forkId);
        expect(disputes.some(({ isFinal }) => isFinal)).to.equal(false);
    });

    it("a snapshot of the fork reaches the chain between the signatures and the upload → the fork settles", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const [cheater, ...honest] = [1, 0, 2, 3].map((i) => h.getPeer(i));
        await waitForSignaturesOnly(h);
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

    it("the others finalize a dispute while a newcomer is seated off chain only and holds its last block → the newcomer installs the successor, stays seated and writes on it", async function () {
        const h = TestSession.getHarness();
        const staged = await stageFinalOverUnpublishedMember(h, {
            isLastBlockWithheld: false
        });
        expect(
            await tipHeight(h, staged.newcomer),
            "premise - the newcomer holds the last block"
        ).to.equal(staged.lastHeight);

        await expectUnpublishedMemberFollows(h, staged);
    });

    it("the others finalize a dispute whose last block a newcomer seated off chain only never got → the newcomer replays the dispute's proof, installs the successor, stays seated and writes on it", async function () {
        const h = TestSession.getHarness();
        const staged = await stageFinalOverUnpublishedMember(h, {
            isLastBlockWithheld: true
        });
        expect(
            await tipHeight(h, staged.newcomer),
            "premise - the newcomer lacks the last block"
        ).to.equal(staged.lastHeight - 1);

        await expectUnpublishedMemberFollows(h, staged);
    });

    it("a member opens the window with an invalid dispute → it is killed and slashed, and the others' final dispute settles the fork", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            isCosigned: true
        });
        const forkId = h.activeForkId!;
        const [spammer, ...honest] = h.peers;
        const balances = await eachBalanceOf(h, honest);

        const spam = await postSpamDispute(h, spammer.index);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.have.members(
            honest.map(({ address }) => address)
        );
        const kills = await killedDisputeLogs(h);
        expect(kills.map(({ disputer }) => disputer)).to.deep.equal([
            spammer.address
        ]);
        const [first, replacement] = await committedDisputeLogs(h, forkId);
        expect(first.commitment).to.equal(commitmentOf(spam));
        expect(replacement.isFinal).to.equal(false);
        expect(replacement.dispute.input.onChainSlashes).to.deep.equal([
            spammer.address
        ]);
        await expectSettled(h, forkId, {
            seated: honest,
            slashed: [spammer.address]
        });
        expect(await eachBalanceOf(h, honest)).to.deep.equal(balances);
    });

    it("the members leave a join out of their blocks past its bound → the joiner's dispute becomes one final dispute, which seats it with its deposit", async function () {
        const { h, forkId, joiner, members } = await stagePendingJoiner(
            TestSession.getHarness()
        );
        await waitForSignaturesOnly(h);
        const balances = await eachBalanceOf(h, members);
        const writers = members.map(({ index }) => index);
        const bounds = await authorUntilForceJoinCountingStarted(
            h,
            joiner.index,
            writers
        );
        await h.transition.advanceState({
            count:
                bounds.countingFromHeight! +
                bounds.participantCount +
                1 -
                bounds.latestBlockHeight,
            waitForPeers: [...writers, joiner.index]
        });

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.have.members(
            [...members, joiner].map(({ address }) => address)
        );
        expect(await committedDisputeLogs(h, forkId)).to.have.length(1);
        await expectSettled(h, forkId, { seated: [...members, joiner] });
        expect(await eachBalanceOf(h, members)).to.deep.equal(balances);
        expect(await balancesOf(h, [joiner])).to.equal(balances[0]);
    });

    it("the exit snapshot of a member that wrote its leave never reaches the chain → its own dispute opens the window, a final dispute ends it early, and the exit is paid once", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2, {
            isCosigned: true,
            configOverrides: { LEAVE_CHANNEL_WATCHDOG_MS: 5_000 }
        });
        const forkId = h.activeForkId!;
        const leaver = h.getPeer((await h.query.getNextPeerToWrite()).index);
        const others = h.peers.filter(({ index }) => index !== leaver.index);
        const paid = await balancesOf(h, [leaver]);
        const balances = await eachBalanceOf(h, others);
        const exitPost = await h.rpcStub.holdSnapshotPostSend(leaver.index);

        await h.transition.participantLeaveStateTransition({
            leaverIndex: leaver.index
        });

        const final = await waitForFinalDispute(h, forkId);
        const [first] = await committedDisputeLogs(h, forkId);
        expect(first.isFinal).to.equal(false);
        expect(first.dispute.input.disputer).to.equal(leaver.address);
        expect(final.signers).to.have.members(
            h.peers.map(({ address }) => address)
        );
        await expectSettled(h, forkId, { seated: others });
        await h.event.waitUntilLeftChannel(leaver.index);
        await exitPost.release();
        expect(await eachBalanceOf(h, others)).to.deep.equal(balances);
        expect(await totalWithdrawn(h)).to.equal(paid);
    });

    it("a final dispute settles a fork with no window before it → a synced spectator installs the successor, stays synced and follows its blocks", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1, { isCosigned: true });
        const members = [...h.peers];
        const forkId = h.activeForkId!;
        await waitForSignaturesOnly(h);
        const { peer } = await h.join.addSpectatorAuthoring({
            authoringPeerIndices: members.map(({ index }) => index),
            minimumBlocks: 3,
            maximumBlocks: 20
        });
        await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
        const spectator = h.getPeer(peer.index);
        const [slashed, ...others] = members;

        await recordSelfSlashOnChain(h, slashed.index);

        const final = await waitForFinalDispute(h, forkId);
        expect(final.signers).to.have.members(
            others.map(({ address }) => address)
        );
        expect(await committedDisputeLogs(h, forkId)).to.have.length(1);
        await expectSettled(h, forkId, {
            seated: others,
            slashed: [slashed.address]
        });
        expect(await waitForSuccessor(h, spectator, forkId)).to.equal(
            await h.control(others[0]).query.getForkId().request()
        );
        expect(await h.control(spectator).query.getStatus().request()).to.equal(
            Status.SYNCED
        );
        await expectEachWrites(h, others, [spectator]);
        expect(spectator.eventSpies.onAbort?.called ?? false).to.equal(false);
    });
});
