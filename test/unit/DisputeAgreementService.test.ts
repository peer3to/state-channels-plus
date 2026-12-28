import Clock from "@/Clock";
import { Codec, hash, sleep, Type } from "@/utils";
import { config } from "@/utils/config";
import { fraudProof } from "@test/factory";
import {
    byAddress,
    holdDisputeAudits,
    postOwnDispute
} from "@test/fixtures/CosignedDisputeStaging";
import {
    completeRound,
    deliverView,
    encodeView,
    keepToAnswers,
    keptProofs,
    negotiateOn,
    reachChainPoint,
    readRound,
    recordDisputeRequests,
    seeFinalOnChain,
    sendStoredKill,
    signedLeavers,
    signForOthers,
    slotOf,
    stageLoneSignature,
    stageNewerView,
    stageRound,
    stageSlashView,
    stageTimeoutView,
    tipHeight,
    viewOf,
    waitForSigned,
    waitUntilCounterStored,
    waitUntilNotRequired,
    writeHiddenBlock
} from "@test/fixtures/DisputeRoundStaging";
import { recordSelfSlashOnChain } from "@test/fixtures/RetainedSlashStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/** The slot of a sender whose only view was dropped before its audit: it counts, and the merge does not wait for it. */
function droppedView({ address }: { address: string }) {
    return { author: address, sent: 1, isJudged: true, isValid: false };
}

describe("Unit: DisputeAgreementService", function () {
    describe("a view", function () {
        it("of another member passes the audit → it is kept, and the receiver answers with its own view without freezing its proof", async function () {
            const { h, receiver, sender, view } = await stageRound();

            await deliverView(h, receiver, sender.address, encodeView(view));

            const round = await readRound(h, receiver);
            expect(slotOf(round, sender.address)).to.include({
                sent: 1,
                isJudged: true,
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

        it("of a fork that is not the active one → dropped", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.input.forkId = ethers.id("another fork");

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect((await readRound(h, receiver)).views).to.deep.equal([
                droppedView(sender)
            ]);
        });

        it("with an output its state proof does not give → judged invalid without a penalty and without a counter-proof", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.outputSnapshotDataHash = ethers.id("another output");

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isJudged: true, isValid: false });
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
            ).to.include({ isJudged: true, isValid: false });
        });

        it("whose invalid fraud proof names the receiver itself → judged invalid, and the receiver keeps no proof that would slash it", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.dispute.input.onChainSlashes = [receiver.address];
            view.fraudProofs = [fraudProof({ slashes: [receiver.address] })];

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isJudged: true, isValid: false });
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

            expect(
                (await readRound(h, receiver)).views.find(
                    ({ author }) => author === sender.address
                )
            ).to.include({ isJudged: true, isValid: false });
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
            ).to.include({ isJudged: true, isValid: false });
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
            ).to.include({ isJudged: true, isValid: true });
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

        it("whose auditing data does not hold the state it claims → judged invalid without a penalty", async function () {
            const { h, receiver, sender, view } = await stageRound();
            view.auditingData.latestStateSnapshot.snapshotData.stateMachineStateHash =
                ethers.id("another state");
            view.dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(view.auditingData, Type.DisputeAuditingData)
            );

            await deliverView(h, receiver, sender.address, encodeView(view));

            expect(
                slotOf(await readRound(h, receiver), sender.address)
            ).to.include({ isJudged: true, isValid: false });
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

        it("in which one member's only view is dropped → the others' views are merged without it, and the member signs", async function () {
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

            await waitForSigned(h, receiver);
            expect(
                slotOf(await readRound(h, receiver), silent.address)
            ).to.deep.equal(droppedView(silent));
            await uploads.restore();
        });

        it("whose complete final dispute the chain refuses → our own dispute is due, and another merge of the same outcome completes and is sent", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { isCosigned: true });
            const [disputer, receiver, other] = byAddress(h.peers);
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
            const requests = await recordDisputeRequests(h, receiver);
            const refused = await completeRound(h, receiver);
            await waitFor(
                async () => !(await readRound(h, receiver)).hasFinal,
                h.event.protocolEventTimeoutMs()
            );
            expect(await requests()).to.equal(1);

            // the first disputer's view counts no more: the next address is the base
            const invalid = await viewOf(h, disputer);
            invalid.dispute.outputSnapshotDataHash = ethers.id("another");
            await deliverView(
                h,
                receiver,
                disputer.address,
                encodeView(invalid)
            );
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
            const { agreementTime } = await h.execOnHost(
                receiver,
                (sm) => sm.timeConfig
            );
            const releasedAtMs = Date.now();

            await fallback.release(true);

            await waitFor(
                async () => (await uploads.submissions()).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            expect(Date.now() - releasedAtMs).to.be.lessThan(
                agreementTime * 1000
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
