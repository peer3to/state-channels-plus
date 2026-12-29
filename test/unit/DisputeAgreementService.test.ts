import Clock from "@/Clock";
import { Codec, hash, sleep, Type } from "@/utils";
import { config } from "@/utils/config";
import { fraudProof } from "@test/factory";
import { waitPastWriterDeadline } from "@test/fixtures/AcceptedOwnDisputeStaging";
import {
    byAddress,
    holdDisputeAudits,
    postOwnDispute,
    stageUnpublishedMember,
    stagePendingJoiner
} from "@test/fixtures/CosignedDisputeStaging";
import {
    completeRound,
    countMemberReads,
    dropViewBeforeJoin,
    hideMember,
    loseGenesisInViewAudits,
    deliverView,
    earlyViews,
    encodeView,
    keepToAnswers,
    keptProofs,
    keptViewLeaves,
    negotiateOn,
    reachChainPoint,
    readRound,
    recordDisputeRequests,
    seeFinalOnChain,
    roundFork,
    sendStoredKill,
    sendWrongSignature,
    signatureCounts,
    signedLeavers,
    signForOthers,
    slotOf,
    requiredMembers,
    showJoin,
    takePartInRounds,
    sendViewDuringJoin,
    stageHeldSuccessor,
    stageLoneSignature,
    stageNewerView,
    stageRound,
    stageSignedRound,
    stageSlashView,
    stageTimeoutView,
    tipHeight,
    viewOf,
    waitForSigned,
    waitUntilChainReachesNow,
    waitUntilViewCounts,
    waitUntilCounterStored,
    waitUntilNotRequired,
    writeHiddenBlock
} from "@test/fixtures/DisputeRoundStaging";
import {
    addFreshSpectator,
    joinAsPendingParticipant
} from "@test/fixtures/OlderDisputeStaging";
import { postSnapshotFrom } from "@test/fixtures/ProofOwnerStaging";
import { recordSelfSlashOnChain } from "@test/fixtures/RetainedSlashStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { resolveTestTimeConfig } from "@test/harness/core/testTimeConfig";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { type BytesLike, ethers } from "ethers";

/** The slot of a sender whose only view was dropped before its audit: it uses up one message. */
function droppedView({ address }: { address: string }) {
    return { author: address, sent: 1, isValid: false };
}

describe("Unit: DisputeAgreementService", function () {
    describe("a view", function () {
        it("of another member passes the audit → it is kept, and the receiver answers with its own view without freezing its proof", async function () {
            const { h, receiver, sender, view } = await stageRound();

            await deliverView(h, receiver, sender.address, encodeView(view));

            const round = await readRound(h, receiver);
            expect(slotOf(round, sender.address)).to.include({
                sent: 1,
                isValid: true
            });
            expect(slotOf(round, receiver.address)).to.include({ sent: 1 });
            expect(
                await h.execOnHost(receiver, (sm) =>
                    sm.storage.disputes.didIDispute(sm.forkId)
                )
            ).to.equal(false);
        });

        it("from a sender that is no required member → ignored", async function () {
            const { h, receiver, view } = await stageRound();
            const outsider = ethers.Wallet.createRandom().address;
            view.dispute.input.disputer = outsider;

            await deliverView(h, receiver, outsider, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([]);
        });

        it("that names another author than its sender → dropped", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.input.disputer = h.getPeer(2).address;

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([
                droppedView(sender)
            ]);
        });

        it("that lists the leave of a member other than its author → dropped", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.input.selfRemovals = [h.getPeer(2).address];

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([
                droppedView(sender)
            ]);
        });

        it("with other auditing data than its hash commits to → dropped", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.input.disputeAuditingDataHash =
                ethers.id("other data");

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([
                droppedView(sender)
            ]);
        });

        it("above the size limit of a sync answer → dropped", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.fraudProofs = [
                fraudProof({
                    slashes: [],
                    encodedProof: ethers.hexlify(
                        new Uint8Array(config.MAX_SYNC_ANSWER_BYTES)
                    )
                })
            ];

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([
                droppedView(sender)
            ]);
        });

        it("whose dispute is of another fork than the message names → dropped", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.input.forkId = ethers.id("another fork");

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([
                droppedView(sender)
            ]);
        });

        it("of a fork the receiver has not installed yet → kept without a slot in the current round, and judged once that fork is installed", async function () {
            const { h, receiver, sender, view, successorId, install } =
                await stageHeldSuccessor();

            await deliverView(
                h,
                receiver,
                sender.address,
                encodeView(view),
                successorId
            );
            expect(await roundFork(h, receiver)).to.not.equal(successorId);
            await install.release();

            await waitFor(
                async () =>
                    (await roundFork(h, receiver)) === successorId &&
                    slotOf(await readRound(h, receiver), sender.address)
                        ?.isValid === true,
                h.event.protocolEventTimeoutMs()
            );
            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ sent: 1 });
        });

        it("of a fork the receiver has not installed yet, from an outsider, above the size limit or older than another one of its sender → not kept", async function () {
            const { h, receiver, sender, view, successorId, install } =
                await stageHeldSuccessor();
            const encodedView = encodeView(view);
            const deliver = (from: string, encoded: BytesLike) =>
                deliverView(h, receiver, from, encoded, successorId);

            await deliver(ethers.Wallet.createRandom().address, encodedView);
            await deliver(
                sender.address,
                ethers.hexlify(new Uint8Array(config.MAX_SYNC_ANSWER_BYTES + 1))
            );
            expect(await earlyViews(h, receiver)).to.deep.equal([]);

            await deliver(sender.address, "0x01");
            await deliver(sender.address, encodedView);
            expect(await earlyViews(h, receiver)).to.deep.equal([
                { sender: sender.address, encodedView }
            ]);
            await install.release();
        });

        it("from many senders that are no required members while no round runs → no round opens, and the chain's members are not read", async function () {
            const { h, receiver, view } = await stageRound();

            const reads = await countMemberReads(h, receiver, encodeView(view));

            expect(reads).to.equal(0);
            expect(await roundFork(h, receiver)).to.equal(undefined);
        });

        it("from many senders that are no required members of a running round → none is kept, and the chain's members are not read again", async function () {
            const { h, receiver, sender, view } = await stageRound();
            await deliverView(h, receiver, sender.address, encodeView(view));
            const before = await readRound(h, receiver);

            const reads = await countMemberReads(h, receiver, encodeView(view));

            expect(reads).to.equal(0);
            expect((await readRound(h, receiver)).views).to.deep.equal(
                before.views
            );
        });

        it("of a fork the receiver left → ignored: it takes no slot in the round of the active fork", async function () {
            const {
                h,
                receiver,
                sender,
                view,
                oldView,
                leftForkId,
                successorId,
                install
            } = await stageHeldSuccessor();
            await install.release();
            await waitFor(
                async () =>
                    (await h.execOnHost(receiver, (sm) => sm.forkId)) ===
                    successorId,
                h.event.protocolEventTimeoutMs()
            );
            await deliverView(
                h,
                receiver,
                sender.address,
                encodeView(view),
                successorId
            );

            await deliverView(
                h,
                receiver,
                sender.address,
                encodeView(oldView),
                leftForkId
            );

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ sent: 1, isValid: true });
        });

        it("with an output its state proof does not give → judged invalid without a penalty and without a counter-proof", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.outputSnapshotDataHash = ethers.id("another output");

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isValid: false });
            expect(
                await h
                    .control(receiver)
                    .query.isBlacklisted(sender.address)
                    .request()
            ).to.equal(false);
            expect(
                await h.execOnHost(
                    receiver,
                    (sm) =>
                        sm.storage.disputeFraudProofs.getDisputeFraudProofs()
                            .length
                )
            ).to.equal(0);
        });

        it("that lists a slash with no fraud proof for it → judged invalid", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.input.onChainSlashes = [h.getPeer(2).address];

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isValid: false });
        });

        it("whose invalid fraud proof names the receiver itself → judged invalid, and the receiver keeps no proof that would slash it", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.input.onChainSlashes = [receiver.address];
            view.fraudProofs = [fraudProof({ slashes: [receiver.address] })];

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isValid: false });
            expect(await keptProofs(h, receiver, receiver.address)).to.equal(0);
        });

        it("whose fraud proof names only a member slashed before → the unjudged proof is not kept", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(4, 2, { isCosigned: true });
            const [receiver, sender, slashed, silent] = h.peers;
            await h.dispute.suppressDisputeInitiation([0, 1, 2, 3]);
            await h.control(receiver).stub.restoreDisputeInitiation().request();
            await h.dispute.silenceInDisputeRounds([
                sender.index,
                slashed.index,
                silent.index
            ]);
            await recordSelfSlashOnChain(h, slashed.index);
            const view = await viewOf(h, sender);
            view.dispute.input.onChainSlashes = [slashed.address];
            view.fraudProofs = [fraudProof({ slashes: [slashed.address] })];

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(await keptProofs(h, receiver, slashed.address)).to.equal(0);
        });

        it("with a timeout before the writer's deadline while the fork has no window → judged invalid", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { isCosigned: true });
            const [receiver, sender, writer] = h.peers;
            await h.dispute.silenceInDisputeRounds([
                sender.index,
                writer.index
            ]);
            await h
                .control(sender)
                .dispute.plantFreshTimeout(h.activeForkId!, writer.address)
                .request();
            const view = await viewOf(h, sender);
            expect(view.dispute.input.timeout.participant).to.equal(
                writer.address
            );

            await deliverView(h, receiver, sender.address, encodeView(view));

            // the deadline comes from the evidence, not from what the view claims
            view.dispute.input.timeout.minTimeStamp = 0;
            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                (await readRound(h, receiver)).views.find(
                    ({ author }) => author === sender.address
                )
            ).to.include({ sent: 2, isValid: false });
        });

        it("with a timeout before the writer's deadline, uploaded with the same bytes after it → the receiver kept no counter-proof, accepts the dispute, and nobody is slashed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { isCosigned: true });
            const [receiver, sender, writer] = h.peers;
            for (const { index } of h.peers)
                await h.rpcStub.suppressTimeoutCheck(index);
            await h.dispute.silenceInDisputeRounds([
                sender.index,
                writer.index
            ]);
            await h.dispute.suppressDisputeInitiation([writer.index]);
            await h
                .control(sender)
                .dispute.plantFreshTimeout(h.activeForkId!, writer.address)
                .request();
            const view = await viewOf(h, sender);
            await deliverView(h, receiver, sender.address, encodeView(view));
            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isValid: false });
            await waitPastWriterDeadline(h, sender.index);
            await waitUntilChainReachesNow(h);
            const audits = await holdDisputeAudits(h, receiver);

            const { dispute } = await postOwnDispute(
                h,
                sender,
                h.activeForkId!
            );
            expect(
                Codec.encode(dispute, Type.Dispute),
                "premise - the same bytes"
            ).to.equal(Codec.encode(view.dispute, Type.Dispute));
            await audits.release();

            expect(await audits.verdict()).to.equal(true);
            expect(
                await h
                    .control(receiver)
                    .query.getOnChainSlashedParticipants()
                    .request()
            ).to.deep.equal([]);
        });

        it("with a timeout before the writer's deadline → the same view counts at the audit after the deadline", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { isCosigned: true });
            const [receiver, sender, writer] = h.peers;
            for (const { index } of h.peers)
                await h.rpcStub.suppressTimeoutCheck(index);
            await h.dispute.silenceInDisputeRounds([
                sender.index,
                writer.index
            ]);
            await h
                .control(sender)
                .dispute.plantFreshTimeout(h.activeForkId!, writer.address)
                .request();
            const view = await viewOf(h, sender);
            const repeated = await h.rpcStub.holdScheduledTasks(
                receiver.index,
                "dispute view audit"
            );
            await deliverView(h, receiver, sender.address, encodeView(view));
            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ sent: 1, isValid: false });
            await waitPastWriterDeadline(h, sender.index);
            await waitUntilChainReachesNow(h);

            expect(await repeated.heldCount()).to.equal(1);
            await repeated.release(true);

            await waitUntilViewCounts(h, receiver, sender.address);
        });

        it("that names a join the receiver's chain read does not show yet → the same view counts once the read shows it", async function () {
            const { h, members } = await stagePendingJoiner(
                TestSession.getHarness()
            );
            const [receiver, sender] = members;
            for (const { index } of h.peers)
                await h.rpcStub.suppressTimeoutCheck(index);
            await h.dispute.silenceInDisputeRounds(
                h.peers
                    .filter((peer) => peer !== receiver)
                    .map(({ index }) => index)
            );
            const view = await viewOf(h, sender);
            expect(
                view.dispute.input.latestInboundMessageBlockHash,
                "premise - the view names the join"
            ).to.equal(
                (await h.channelManager.getChannelBalance(h.channelId))
                    .latestInboundMessageBlockHash
            );
            const reads = await h.chainReads.observe(
                receiver.index,
                "isDisputeInboundHashValid"
            );
            await h.chainReads.serveChainReadsBefore(
                receiver.index,
                "isDisputeInboundHashValid",
                "InboundMessagesProcessed"
            );
            const repeated = await h.rpcStub.holdScheduledTasks(
                receiver.index,
                "dispute view audit"
            );
            await deliverView(h, receiver, sender.address, encodeView(view));
            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ sent: 1, isValid: false });

            await reads.restore();
            expect(await repeated.heldCount()).to.equal(1);
            await repeated.release(true);

            await waitUntilViewCounts(h, receiver, sender.address);
        });

        it("with a timeout while the chain holds a post of the writer that the receiver cannot read → judged invalid without a counter-proof", async function () {
            const { h, receiver, sender, view } = await stageTimeoutView(
                async (h, receiver) => {
                    for (const { index } of h.peers)
                        await h.rpcStub.holdContractLogs(index);
                    await h.rpcStub.hideChainLogs(receiver.index);
                    await h.transition.postNextBlockOnlyOnChainWait({
                        observerIndex: receiver.index
                    });
                }
            );

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                (await readRound(h, receiver)).views.find(
                    ({ author }) => author === sender.address
                )
            ).to.include({ isValid: false });
            expect(
                await h.execOnHost(
                    receiver,
                    (sm) =>
                        sm.storage.disputeFraudProofs.getDisputeFraudProofs()
                            .length
                )
            ).to.equal(0);
        });

        it("after two dropped ones of its sender → ignored", async function () {
            const { h, receiver, sender, view } = await stageRound();
            for (const channel of ["one", "two"])
                await deliverView(
                    h,
                    receiver,
                    sender.address,
                    encodeView({
                        ...view,
                        dispute: {
                            ...view.dispute,
                            input: {
                                ...view.dispute.input,
                                channelId: ethers.id(channel)
                            }
                        }
                    })
                );

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([
                { ...droppedView(sender), sent: 2 }
            ]);
        });

        it("whose answer the receiver cannot build → a fatal failure of the receiver, and the view still counts", async function () {
            const { h, receiver, sender, view } = await stageRound();
            await h.execOnHost(receiver, (sm) => {
                sm.disputeManager.disputeBuilder.constructDispute =
                    async () => {
                        throw new Error("staged build failure");
                    };
            });

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isValid: true });
            await TestSession.settleDetached({
                expectedErrorIncludes: "staged build failure"
            });
        });

        it("beyond the second of one member → ignored", async function () {
            const { h, receiver, sender, view } = await stageRound();
            for (const [i, amount] of ["a", "b", "c"].entries()) {
                view.dispute.outputSnapshotDataHash = ethers.id(amount);
                await deliverView(
                    h,
                    receiver,
                    sender.address,
                    encodeView(view)
                );
                expect(
                    slotOf(await readRound(h, receiver), sender.address)!.sent
                ).to.equal(Math.min(i + 1, 2));
            }
        });

        it("of another channel → dropped", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.input.channelId = ethers.id("another channel");

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([
                droppedView(sender)
            ]);
        });

        it("with a block above the size limit of a block → dropped", async function () {
            const { h, receiver, sender, view } = await stageRound();
            const maxBlockBytes = await h.execOnHost(
                receiver,
                (sm) => sm.stateProof["incoming"]["limits"].maxBlockBytes
            );
            view.dispute.input.stateProof.milestones
                .at(-1)!
                .blockConfirmations.at(-1)!.signedBlock.encodedBlock =
                ethers.hexlify(new Uint8Array(maxBlockBytes + 1));

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([
                droppedView(sender)
            ]);
        });

        it("whose auditing data does not hold the state it claims → it does not count, and there is no penalty", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.auditingData.latestStateSnapshot.snapshotData.stateMachineStateHash =
                ethers.id("another state");
            view.dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(view.auditingData, Type.DisputeAuditingData)
            );

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isValid: false });
            expect(
                await h
                    .control(receiver)
                    .query.isBlacklisted(sender.address)
                    .request()
            ).to.equal(false);
        });

        it("that proves a newer block than the receiver holds → the block enters the receiver's open proof", async function () {
            const { h, receiver, sender, view } = await stageNewerView();
            const before = await tipHeight(h, receiver);

            await deliverView(h, receiver, sender.address, encodeView(view));

            await waitFor(
                async () => (await tipHeight(h, receiver)) === before + 1,
                h.event.hostExecTimeoutMs()
            );
        });

        it("that proves a newer block than a frozen receiver holds → valid, and the frozen proof stays as it is", async function () {
            const { h, receiver, sender, view } = await stageNewerView();
            const before = await tipHeight(h, receiver);
            await h.execOnHost(receiver, (sm) => {
                sm.storage.disputes.storeDisputedFork(sm.forkId, true);
            });

            await deliverView(h, receiver, sender.address, encodeView(view));
            await TestSession.settleDetached();

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isValid: true });
            expect(await tipHeight(h, receiver)).to.equal(before);
        });

        it("with the fraud proof of a slash the receiver does not know → valid, and the receiver keeps the proof", async function () {
            const { h, receiver, cheater, sender, view, restoreIntake } =
                await stageSlashView();
            expect(view.fraudProofs).to.have.length(1);

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isValid: true });
            const kept = await h.execOnHost(receiver, async (sm) => ({
                slashes:
                    (await sm.disputeManager.disputeBuilder.constructDispute(
                        sm.forkId
                    ))!.dispute.input.onChainSlashes.map(String)
            }));
            expect(kept.slashes).to.deep.equal([cheater.address]);
            await restoreIntake();
        });

        it("whose first fraud proof names a member it does not list → the proof of the listed slash is judged, and the view is valid", async function () {
            const { h, receiver, sender, departed, view, restoreIntake } =
                await stageSlashView();
            view.fraudProofs = [
                fraudProof({ slashes: [departed.address] }),
                ...view.fraudProofs
            ];

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isValid: true });
            expect(await keptProofs(h, receiver, departed.address)).to.equal(0);
            await restoreIntake();
        });
    });

    describe("a signature", function () {
        it("that does not recover to its sender over the merged dispute → counts for nothing: no final dispute", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { isCosigned: true });
            const [receiver, ...others] = h.peers;
            await h.dispute.silenceInDisputeRounds(
                others.map(({ index }) => index)
            );
            await h.control(receiver).dispute.setForceExit(true).request();
            for (const peer of others)
                await deliverView(
                    h,
                    receiver,
                    peer.address,
                    encodeView(await viewOf(h, peer))
                );
            await waitForSigned(h, receiver);
            const { signed } = await readRound(h, receiver);
            const forged = await receiver.signer.signMessage(
                ethers.getBytes(hash(signed[0]))
            );

            for (const peer of others)
                await h.execOnHost(
                    receiver,
                    (sm, args) =>
                        sm.p2pManager.localRpc.disputeAgreementService.takeSignature(
                            args.sender,
                            sm.forkId,
                            {
                                disputeHash: args.disputeHash,
                                signature: args.forged
                            }
                        ),
                    { sender: peer.address, disputeHash: signed[0], forged }
                );

            // the signatures were judged
            await waitFor(
                async () => !(await readRound(h, receiver)).isAdvancing,
                h.event.hostExecTimeoutMs()
            );
            expect((await readRound(h, receiver)).hasFinal).to.equal(false);
        });

        it("beyond the second of one member → ignored, a valid one too: no final dispute", async function () {
            const { h, receiver, sender, other } = await stageSignedRound();
            await sendWrongSignature(h, receiver, sender, "first");
            await sendWrongSignature(h, receiver, sender, "second");

            await signForOthers(h, receiver, 0);

            await waitFor(
                async () => !(await readRound(h, receiver)).isAdvancing,
                h.event.hostExecTimeoutMs()
            );
            expect(await signatureCounts(h, receiver)).to.include({
                [sender.address]: 2,
                [other.address]: 1
            });
            expect((await readRound(h, receiver)).hasFinal).to.equal(false);
        });

        it("after one of its member that matches no merged dispute → it counts: the final dispute is complete", async function () {
            const { h, receiver, sender } = await stageSignedRound();
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                receiver.index
            );
            await sendWrongSignature(h, receiver, sender, "first");

            await signForOthers(h, receiver, 0);

            await waitFor(
                async () => (await readRound(h, receiver)).hasFinal,
                h.event.hostExecTimeoutMs()
            );
            await uploads.restore();
        });

        it("before the receiver shared its view → ignored: no round opens", async function () {
            const { h, receiver, sender } = await stageRound();

            const hasRound = await h.execOnHost(
                receiver,
                async (sm, args) => {
                    const agreement =
                        sm.p2pManager.localRpc.disputeAgreementService;
                    await agreement.takeSignature(args.sender, sm.forkId, {
                        disputeHash: args.disputeHash,
                        signature: args.disputeHash
                    });
                    return agreement["round"] !== undefined;
                },
                { sender: sender.address, disputeHash: hash("0x01") }
            );

            expect(hasRound).to.equal(false);
        });
    });

    describe("a round", function () {
        it("whose merged dispute lacks a block the member signed → the member shares its newer view and signs the dispute with that block", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { isCosigned: true });
            const [first, second, receiver] = h.peers;
            await h.dispute.silenceInDisputeRounds([first.index, second.index]);
            await h.control(receiver).dispute.setForceExit(true).request();
            // a dispute of its own would share the newer view too
            await h.execOnHost(receiver, (sm) => {
                sm.disputeManager["attempt"] = async () => undefined;
            });
            const views = [await viewOf(h, first), await viewOf(h, second)];

            await deliverView(h, receiver, first.address, encodeView(views[0]));
            await writeHiddenBlock(h, receiver);
            await deliverView(
                h,
                receiver,
                second.address,
                encodeView(views[1])
            );

            await waitForSigned(h, receiver);
            expect(
                slotOf(await readRound(h, receiver), receiver.address)
            ).to.include({ sent: 2 });
        });

        it("in which a member is slashed on chain after it sent its view → the merged dispute is built without that view", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(4, 2, { isCosigned: true });
            const [receiver, cheater, ...others] = h.peers;
            await h.dispute.suppressDisputeInitiation(
                [cheater, ...others].map(({ index }) => index)
            );
            await keepToAnswers(h, receiver);
            await h.control(receiver).dispute.setForceExit(true).request();
            await h.control(cheater).dispute.setForceExit(true).request();
            const views = await Promise.all(
                others.map((peer) => viewOf(h, peer))
            );
            await deliverView(
                h,
                receiver,
                cheater.address,
                encodeView(await viewOf(h, cheater))
            );

            await recordSelfSlashOnChain(h, cheater.index);
            await waitUntilNotRequired(h, receiver, cheater);
            for (const [i, peer] of others.entries())
                await deliverView(
                    h,
                    receiver,
                    peer.address,
                    encodeView(views[i])
                );

            await waitForSigned(h, receiver);
            expect(await signedLeavers(h, receiver)).to.deep.equal([
                [receiver.address]
            ]);
        });

        it("with a listed slash while a dispute of the window is still audited → the member merges only after that audit", async function () {
            const { h, receiver, sender, departed, view, restoreIntake } =
                await stageSlashView();
            await keepToAnswers(h, receiver);
            const audit = await holdDisputeAudits(h, receiver);
            await postOwnDispute(h, departed, h.activeForkId!);
            await audit.waitUntilHeld();
            const departedView = await viewOf(h, departed);
            await deliverView(h, receiver, sender.address, encodeView(view));
            await deliverView(
                h,
                receiver,
                departed.address,
                encodeView(departedView)
            );
            await waitFor(
                async () => !(await readRound(h, receiver)).isAdvancing,
                h.event.hostExecTimeoutMs()
            );
            const { views, signed } = await readRound(h, receiver);
            expect(
                views.filter(({ isValid }) => isValid),
                "every required member's view is valid"
            ).to.have.length(3);
            expect(signed).to.deep.equal([]);

            await audit.release();

            await waitForSigned(h, receiver);
            await restoreIntake();
        });

        it("with a listed slash while an invalid dispute of a member slashed before stands in the window → the member merges once that dispute is killed, before its own audit ended", async function () {
            const { h, receiver, sender, departed, view, restoreIntake } =
                await stageSlashView();
            await keepToAnswers(h, receiver);
            const audit = await holdDisputeAudits(h, receiver);
            for (const { index } of h.peers)
                await h.rpcStub.suppressDisputeKill(index);
            await h.tamper.postTamperedDispute(departed.index, (dispute) => {
                dispute.outputSnapshotDataHash = ethers.id("another output");
            });
            await audit.waitUntilHeld();
            await waitUntilCounterStored(h, sender, departed.address);
            await recordSelfSlashOnChain(h, departed.index);
            await waitUntilNotRequired(h, receiver, departed);
            await deliverView(h, receiver, sender.address, encodeView(view));
            await waitFor(
                async () => !(await readRound(h, receiver)).isAdvancing,
                h.event.hostExecTimeoutMs()
            );
            expect((await readRound(h, receiver)).signed).to.deep.equal([]);

            await sendStoredKill(h, sender, departed.address);

            await waitForSigned(h, receiver);
            await audit.release();
            await restoreIntake();
        });

        it("in which one member's only view is dropped → nothing is merged until its replacement counts, then the member signs", async function () {
            const { h, receiver, sender, view } = await stageRound();
            const silent = h.getPeer(2);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                receiver.index
            );
            await h.control(receiver).dispute.setForceExit(true).request();
            await deliverView(h, receiver, sender.address, encodeView(view));
            const dropped = await viewOf(h, silent);
            dropped.dispute.input.channelId = ethers.id("another channel");

            await deliverView(h, receiver, silent.address, encodeView(dropped));
            await waitFor(
                async () => !(await readRound(h, receiver)).isAdvancing,
                h.event.protocolEventTimeoutMs()
            );
            const round = await readRound(h, receiver);
            expect(slotOf(round, silent.address)).to.deep.equal(
                droppedView(silent)
            );
            expect(round.signed).to.deep.equal([]);

            await deliverView(
                h,
                receiver,
                silent.address,
                encodeView(await viewOf(h, silent))
            );

            await waitForSigned(h, receiver);
            await uploads.restore();
        });

        it("whose complete final dispute the chain refuses → our own dispute is due, and another merge of the same outcome completes and is sent", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { isCosigned: true });
            const [disputer, receiver, other] = byAddress(h.peers);
            for (const { index } of h.peers)
                await h.rpcStub.suppressTimeoutCheck(index);
            const nextWriter = () =>
                h.control(receiver).query.getNextToWrite().request();
            if ((await nextWriter()) === disputer.address)
                await h.transition.advanceState({ count: 1 });
            const older = await viewOf(h, disputer);
            // the disputer never signs the newer block: its older view stays valid
            await h.rpcStub.dropNetworkConfirmations(disputer.index);
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [receiver.index, other.index],
                waitForFinalization: false
            });
            await h.dispute.silenceInDisputeRounds([
                disputer.index,
                other.index
            ]);
            await keepToAnswers(h, receiver);
            await h.control(receiver).dispute.setForceExit(true).request();
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                receiver.index,
                {
                    failWith: {
                        customError:
                            "RaceConditionDisputeEvidencePeriodExpired",
                        at: "send",
                        times: 1
                    }
                }
            );
            // only the refusal makes our own dispute due
            await h.rpcStub.holdScheduledTasks(
                receiver.index,
                "dispute agreement fallback"
            );
            const requests = await recordDisputeRequests(h, receiver);
            // a view a block behind: the next address is the base
            const refused = await completeRound(h, receiver, [
                older,
                await viewOf(h, other)
            ]);
            await waitFor(
                async () => (await readRound(h, receiver)).refused === 1,
                h.event.protocolEventTimeoutMs()
            );
            expect(await requests()).to.equal(1);

            // its replacement proves the newer block: the lowest address is the base
            const newer = await viewOf(h, other);
            newer.dispute.input.disputer = disputer.address;
            await deliverView(h, receiver, disputer.address, encodeView(newer));
            await waitForSigned(h, receiver, 2);
            const second = await signForOthers(h, receiver, 1);

            await waitFor(
                async () => (await uploads.submissions()).length === 2,
                h.event.protocolEventTimeoutMs()
            );
            const sent = (await uploads.submissions()).map(
                ({ encodedDispute }) => encodedDispute
            );
            expect(sent).to.deep.equal([refused, second]);
            const [first, last] = sent.map((encoded) =>
                Codec.decode(encoded, Type.Dispute)
            );
            expect(last.input.disputer).to.not.equal(first.input.disputer);
            expect(last.outputSnapshotDataHash).to.equal(
                first.outputSnapshotDataHash
            );
            await uploads.restore();
        });

        it("in which the member only signed the timeout of another view and no final dispute comes → its own dispute goes out without another wait", async function () {
            const { h, receiver, sender, writer, view } =
                await stageTimeoutView();
            await h.dispute.silenceInDisputeRounds([
                sender.index,
                writer.index
            ]);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                receiver.index
            );
            const fallback = await h.rpcStub.holdScheduledTasks(
                receiver.index,
                "dispute agreement fallback"
            );
            await deliverView(h, receiver, sender.address, encodeView(view));
            await deliverView(
                h,
                receiver,
                writer.address,
                encodeView(await viewOf(h, writer))
            );
            await waitForSigned(h, receiver);
            // another wait for signatures would never end
            await h.rpcStub.holdScheduledTasks(
                receiver.index,
                "dispute agreement wait"
            );

            await fallback.release(true);

            await waitFor(
                async () => (await uploads.submissions()).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            await uploads.restore();
        });

        it("in which the member only signed and no final dispute comes → its own dispute goes out once, agreementTime after its signature", async function () {
            const { h, receiver, uploads, fallback } =
                await stageLoneSignature();

            await waitFor(
                async () => (await fallback.heldCount()) === 1,
                h.event.hostExecTimeoutMs()
            );
            expect(await uploads.submissions()).to.deep.equal([]);
            await fallback.release(true);

            await waitFor(
                async () => (await uploads.submissions()).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            await h.rpcStub.waitUntilDisputeMutexIdle(receiver.index);
            expect(await uploads.submissions()).to.have.length(1);
            await uploads.restore();
        });

        it("in which the member only signed and a final dispute is on chain by then → it uploads nothing", async function () {
            const { h, receiver, uploads, fallback } =
                await stageLoneSignature();
            await seeFinalOnChain(h, receiver);

            await fallback.release(true);

            await h.rpcStub.waitUntilDisputeMutexIdle(receiver.index);
            expect(await uploads.submissions()).to.deep.equal([]);
            await uploads.restore();
        });

        it("complete with a final dispute that names another member when the member's chain point comes → it uploads that dispute without the wait of two blocks", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { isCosigned: true });
            const [disputer, member, other] = byAddress(h.peers);
            await h.dispute.silenceInDisputeRounds([
                disputer.index,
                other.index
            ]);
            await h.control(member).dispute.setForceExit(true).request();
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                member.index
            );
            const encodedFinal = await completeRound(h, member);
            const completedAtMs = Date.now();
            expect(await uploads.submissions()).to.deep.equal([]);

            await reachChainPoint(h, member, { isFrozen: true });

            await waitFor(
                async () => (await uploads.submissions()).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(Date.now() - completedAtMs).to.be.lessThan(
                Clock.getBlockSpanMs(2)
            );
            expect(
                (await uploads.submissions()).map(
                    ({ encodedDispute }) => encodedDispute
                )
            ).to.deep.equal([encodedFinal]);
            await uploads.restore();
        });

        it("that the member answered and in which its view then gains a reason → its negotiation shares the new view", async function () {
            const { h, receiver, sender, view } = await stageRound();
            await deliverView(h, receiver, sender.address, encodeView(view));
            await h.control(receiver).dispute.setForceExit(true).request();

            await negotiateOn(h, receiver, { waitMs: 100, isForkLeft: false });

            expect(
                slotOf(await readRound(h, receiver), receiver.address)
            ).to.include({ sent: 2 });
        });

        it("answered long before the member has a reason → its own negotiation still waits the whole time", async function () {
            const { h, receiver, sender, view } = await stageRound();
            await deliverView(h, receiver, sender.address, encodeView(view));
            const waitMs = 500;
            await sleep(2 * waitMs);

            const { isSettled, elapsedMs } = await negotiateOn(h, receiver, {
                waitMs,
                isForkLeft: false
            });

            expect(isSettled).to.equal(false);
            expect(elapsedMs).to.be.at.least(waitMs - 5);
        });

        it("that is running when a join reaches the chain → the joiner gets the member's view, and its own view counts", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { isCosigned: true });
            const joiner = h.getPeer(
                await addFreshSpectator(h, { authoringPeerIndices: [0, 1, 2] })
            );
            const [receiver, sender, silent] = h.peers;
            await h.dispute.silenceInDisputeRounds([
                sender.index,
                silent.index
            ]);
            await deliverView(
                h,
                receiver,
                sender.address,
                encodeView(await viewOf(h, sender))
            );
            for (const { index } of h.peers) {
                await h.byzantine.stubPendingInboundInclusion(index);
                // the joiner shares nothing unasked
                await h.rpcStub.suppressTimeoutCheck(index);
            }

            await joinAsPendingParticipant(h, joiner.index, [0, 1, 2]);

            await waitFor(
                async () =>
                    slotOf(await readRound(h, joiner), receiver.address) !==
                    undefined,
                h.event.protocolEventTimeoutMs()
            );
            await waitFor(
                async () =>
                    slotOf(await readRound(h, receiver), joiner.address)
                        ?.isValid === true,
                h.event.protocolEventTimeoutMs()
            );
        });

        it("not started, whose joiner sent its view before our node saw its join → the joiner answers our first view with its own again", async function () {
            const { h, receiver, sender, view } = await stageRound();
            const joiner = h.getPeer(2);
            await dropViewBeforeJoin(h, receiver, joiner, sender.address);

            await showJoin(h, receiver);
            await deliverView(h, receiver, sender.address, encodeView(view));

            await waitFor(
                async () =>
                    slotOf(await readRound(h, receiver), joiner.address)
                        ?.isValid === true,
                h.event.protocolEventTimeoutMs()
            );
        });

        it("not started, whose joiner joins while the members are read for its view → the view counts", async function () {
            const { h, receiver } = await stageRound();
            const joiner = h.getPeer(2);

            await sendViewDuringJoin(
                h,
                receiver,
                joiner.address,
                encodeView(await viewOf(h, joiner))
            );

            expect(
                slotOf(await readRound(h, receiver), joiner.address)
            ).to.include({ isValid: true });
        });

        it("that is running, whose joiner sent its view before our node saw its join → the join event sends our view, and the joiner answers with its own again", async function () {
            const { h, receiver, sender, view } = await stageRound();
            const joiner = h.getPeer(2);
            await dropViewBeforeJoin(h, receiver, joiner, sender.address);
            await deliverView(h, receiver, sender.address, encodeView(view));
            expect(
                slotOf(await readRound(h, receiver), joiner.address)
            ).to.equal(undefined);

            await showJoin(h, receiver);

            await waitFor(
                async () =>
                    slotOf(await readRound(h, receiver), joiner.address)
                        ?.isValid === true,
                h.event.protocolEventTimeoutMs()
            );
        });

        it("with views our node lacks data to audit → we merge and sign nothing until the data comes, then the views count and we sign", async function () {
            const { h, receiver, sender, view } = await stageRound();
            const silent = h.getPeer(2);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                receiver.index
            );
            await h.control(receiver).dispute.setForceExit(true).request();
            const restore = await loseGenesisInViewAudits(h, receiver);
            const audits = await h.rpcStub.holdScheduledTasks(
                receiver.index,
                "dispute view audit"
            );
            await deliverView(h, receiver, sender.address, encodeView(view));
            await deliverView(
                h,
                receiver,
                silent.address,
                encodeView(await viewOf(h, silent))
            );
            const round = await readRound(h, receiver);
            for (const { address } of [sender, silent])
                expect(slotOf(round, address)).to.include({ isValid: false });
            expect(round.signed).to.deep.equal([]);

            await restore();
            await audits.release(true);

            await waitForSigned(h, receiver);
            // the views of before the data, no newer ones
            const judged = await readRound(h, receiver);
            for (const { address } of [sender, silent])
                expect(slotOf(judged, address)).to.include({
                    isValid: true,
                    sent: 1
                });
            await uploads.restore();
        });

        it("with a view our node lacks data to audit → the audits stop after agreementTime", async function () {
            const { h, receiver, sender, view } = await stageRound();
            const { agreementTime } = resolveTestTimeConfig(
                h.options.timeConfig
            );
            await loseGenesisInViewAudits(h, receiver);
            await deliverView(h, receiver, sender.address, encodeView(view));
            await sleep((agreementTime + 1) * 1000);

            const audits = await h.rpcStub.holdScheduledTasks(
                receiver.index,
                "dispute view audit"
            );
            await sleep(2000);

            expect(await audits.heldCount()).to.equal(0);
        });

        it("with a view our node lacks data to audit, replaced by a newer one of its sender → the newer view counts, also after the old one is due again", async function () {
            const { h, receiver, sender, view } = await stageRound();
            const restore = await loseGenesisInViewAudits(h, receiver);
            const audits = await h.rpcStub.holdScheduledTasks(
                receiver.index,
                "dispute view audit"
            );
            await deliverView(h, receiver, sender.address, encodeView(view));
            await restore();
            await h.control(sender).dispute.setForceExit(true).request();
            await deliverView(
                h,
                receiver,
                sender.address,
                encodeView(await viewOf(h, sender))
            );

            await audits.release(true);

            expect(
                await keptViewLeaves(h, receiver, sender.address)
            ).to.deep.equal([sender.address]);
        });

        it("that starts before our node saw a join the chain already lists → the joiner gets our view with the join event, and its answer counts", async function () {
            const { h, receiver, sender, view } = await stageRound();
            const joiner = h.getPeer(2);
            await takePartInRounds(h, joiner);
            const showMember = await hideMember(h, receiver, joiner.address);
            await deliverView(h, receiver, sender.address, encodeView(view));
            expect(
                slotOf(await readRound(h, receiver), joiner.address)
            ).to.equal(undefined);

            // our node would drop the joiner's answer now, so it sends nothing yet
            await sleep(2000);
            expect(
                slotOf(await readRound(h, joiner), receiver.address)
            ).to.equal(undefined);

            await showMember();

            await waitFor(
                async () =>
                    slotOf(await readRound(h, receiver), joiner.address)
                        ?.isValid === true,
                h.event.protocolEventTimeoutMs()
            );
        });

        it("that is running when a snapshot first lists a member seated off chain → that member gets the member's view, and its own view counts", async function () {
            const h = TestSession.getHarness();
            const { members, newcomer, releasePublication } =
                await stageUnpublishedMember(h, 3);
            const [receiver, sender, silent] = members;
            for (const { index } of h.peers)
                await h.rpcStub.suppressTimeoutCheck(index);
            await h.dispute.silenceInDisputeRounds([
                sender.index,
                silent.index
            ]);
            await deliverView(
                h,
                receiver,
                sender.address,
                encodeView(await viewOf(h, sender))
            );
            expect(await requiredMembers(h, receiver)).to.not.include(
                newcomer.address
            );

            await releasePublication();
            // any participant can post the snapshot that lists the newcomer
            expect(await postSnapshotFrom(h, silent.index)).to.equal("posted");

            await waitFor(
                async () =>
                    slotOf(await readRound(h, newcomer), receiver.address) !==
                    undefined,
                h.event.protocolEventTimeoutMs()
            );
            await waitFor(
                async () =>
                    slotOf(await readRound(h, receiver), newcomer.address)
                        ?.isValid === true,
                h.event.protocolEventTimeoutMs()
            );
        });

        it("of a fork this member left → sharing a view of it sends nothing and leaves the active fork's round as it is", async function () {
            const {
                h,
                receiver,
                sender,
                view,
                leftForkId,
                successorId,
                install
            } = await stageHeldSuccessor();
            await install.release();
            await waitFor(
                async () =>
                    (await h.execOnHost(receiver, (sm) => sm.forkId)) ===
                    successorId,
                h.event.protocolEventTimeoutMs()
            );
            await deliverView(
                h,
                receiver,
                sender.address,
                encodeView(view),
                successorId
            );

            const slots = async () => {
                const round = await readRound(h, receiver);
                return [receiver, sender].map(({ address }) =>
                    slotOf(round, address)
                );
            };
            const before = await slots();
            const isSettled = await h.execOnHost(
                receiver,
                async (sm, args) => {
                    const agreement =
                        sm.p2pManager.localRpc.disputeAgreementService;
                    const ours =
                        (await sm.disputeManager.disputeBuilder.constructDispute(
                            sm.forkId
                        ))!;
                    await agreement.share(args.leftForkId, ours, true);
                    return agreement.negotiate(args.leftForkId, ours);
                },
                { leftForkId }
            );

            expect(isSettled).to.equal(true);
            expect(await roundFork(h, receiver)).to.equal(successorId);
            expect(await slots()).to.deep.equal(before);
        });

        it("of a fork the member leaves settled while it waits → the wait ends and the fork counts as settled", async function () {
            const { h, receiver } = await stageRound();

            const { isSettled, elapsedMs } = await negotiateOn(h, receiver, {
                waitMs: 30_000,
                isForkLeft: true
            });

            expect(isSettled).to.equal(true);
            expect(elapsedMs).to.be.lessThan(30_000);
        });
    });
});
