import { Codec, Type } from "@/utils";
import { byAddress } from "@test/fixtures/CosignedDisputeStaging";
import {
    commitOn,
    mergeOn,
    openRound,
    ownDisputeState,
    reachChainPoint,
    seeFinalOnChain,
    settleNegotiations,
    showNewerChainSnapshot,
    stageFrozenWriter,
    stageLeave,
    stageTimeoutView,
    tipHeight,
    uploadFinalOn,
    writeHiddenBlock
} from "@test/fixtures/DisputeRoundStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

describe("Unit: signing a merged dispute", function () {
    it("a member whose own reason is in it → it commits: its proof is frozen for good and the outcome is stored", async function () {
        const { h, forkId, leaver, merged } = await stageLeave();

        expect(await commitOn(h, leaver, merged)).to.equal(null);

        expect(await ownDisputeState(h, leaver, forkId)).to.deep.equal({
            isFrozen: true,
            hasSigned: true,
            isAccepted: false,
            signedOutcome: merged.outputSnapshotDataHash
        });
        await h.execOnHost(leaver, (sm) =>
            sm.disputeManager["releaseFreeze"](sm.forkId)
        );
        expect(await ownDisputeState(h, leaver, forkId)).to.include({
            isFrozen: true
        });
    });

    it("a member without a reason of its own while the fork has no window → it does not sign and its proof stays open", async function () {
        const { h, forkId, others, merged } = await stageLeave();

        const refusal = await commitOn(h, others[0], merged);

        expect(refusal?.reason).to.include("no window is open");
        expect(await ownDisputeState(h, others[0], forkId)).to.include({
            isFrozen: false,
            hasSigned: false
        });
    });

    it("a second merged dispute with the same outcome is signed, one with another outcome is not, also after a refused upload", async function () {
        const { h, forkId, leaver, views, merged } = await stageLeave();
        expect(await commitOn(h, leaver, merged)).to.equal(null);

        const otherAuthor = globalThis.structuredClone(merged);
        otherAuthor.input.disputer = byAddress(h.peers)[2].address;
        expect(await commitOn(h, leaver, otherAuthor)).to.equal(null);

        const uploads = await h.rpcStub.recordDisputeSubmissions(leaver.index, {
            failWith: {
                customError: "RaceConditionDisputeInboundNotLatest",
                at: "send"
            }
        });
        expect((await uploadFinalOn(h, leaver, merged)).isSettled).to.equal(
            false
        );
        await uploads.restore();

        for (const view of views) view.input.selfRemovals = [];
        const stay = (await mergeOn(h, leaver, views))!;
        expect(stay.outputSnapshotDataHash).to.not.equal(
            merged.outputSnapshotDataHash
        );
        expect((await commitOn(h, leaver, stay))?.reason).to.include(
            "another outcome"
        );
        expect(
            (await ownDisputeState(h, leaver, forkId)).signedOutcome
        ).to.equal(merged.outputSnapshotDataHash);
    });

    it("a merged dispute that lacks a block the member signed → not signed, and the refusal carries its newer view", async function () {
        const { h, forkId, leaver, merged } = await stageLeave(3);
        await writeHiddenBlock(h, leaver);

        const refusal = await commitOn(h, leaver, merged);

        expect(refusal).to.deep.equal({
            reason: "it lacks a block we signed",
            hasNewerView: true,
            isRetryDue: false
        });
        expect(await ownDisputeState(h, leaver, forkId)).to.include({
            isFrozen: false
        });
    });

    it("a block commits while the merged dispute is checked → not signed now, and the check is due again", async function () {
        const { h, forkId, leaver, others, merged } = await stageLeave();
        // the check's own build ends only after the next block
        await h.execOnHost(leaver, (sm) => {
            const builder = sm.disputeManager.disputeBuilder;
            const construct = builder.constructDispute.bind(builder);
            builder.constructDispute = async (...args) => {
                const built = await construct(...args);
                const { height } = sm.stateProof.getTip(args[0])!.block;
                Reflect.set(sm, "isCheckBuilt", true);
                while (sm.stateProof.getTip(args[0])!.block.height === height)
                    await new Promise((resolve) => setTimeout(resolve, 20));
                return built;
            };
        });

        const refusal = commitOn(h, leaver, merged);
        await waitFor(
            () =>
                h.execOnHost(
                    leaver,
                    (sm) => Reflect.get(sm, "isCheckBuilt") === true
                ),
            h.event.hostExecTimeoutMs()
        );
        await h.transition.peerWrite({
            peer: others[1].index,
            waitForPeers: [others[1].index, leaver.index]
        });

        expect(await refusal).to.deep.equal({
            reason: "our own view moved during the check",
            hasNewerView: false,
            isRetryDue: true
        });
        expect(await ownDisputeState(h, leaver, forkId)).to.include({
            isFrozen: false
        });
    });

    it("the member leaves the fork while the merged dispute is checked → not signed", async function () {
        const { h, forkId, leaver, merged } = await stageLeave();
        await h.execOnHost(leaver, (sm) => {
            const builder = sm.disputeManager.disputeBuilder;
            const construct = builder.constructDispute.bind(builder);
            builder.constructDispute = async (...args) => {
                const built = await construct(...args);
                sm.isActiveFork = () => false;
                return built;
            };
        });

        expect((await commitOn(h, leaver, merged))?.reason).to.include(
            "the fork was left"
        );
        expect(await ownDisputeState(h, leaver, forkId)).to.include({
            isFrozen: false,
            hasSigned: false
        });
    });

    it("a latest state the member does not hold → not signed", async function () {
        const { h, leaver, merged } = await stageLeave();
        merged.input.latestStateSnapshotHash = ethers.id("another state");

        expect((await commitOn(h, leaver, merged))?.reason).to.include(
            "latest state is not held"
        );
    });

    it("the chain holds a newer snapshot of the fork than the merged dispute → not signed", async function () {
        const { h, leaver, merged } = await stageLeave();
        await showNewerChainSnapshot(h, leaver);

        expect((await commitOn(h, leaver, merged))?.reason).to.include(
            "newer snapshot"
        );
    });

    it("a merged dispute above the chain's size cap → not signed", async function () {
        const { h, leaver, merged } = await stageLeave();
        const cap = Number(await h.channelManager.getMaxEncodedDisputeBytes());
        merged.input.timeout.participantSignatureOnPreviousBlock =
            ethers.hexlify(new Uint8Array(cap));

        expect((await commitOn(h, leaver, merged))?.reason).to.include(
            "size cap"
        );
    });

    it("a timeout whose deadline the latest block has not reached → not signed", async function () {
        const { h, leaver, others, merged } = await stageLeave();
        merged.input.timeout = {
            ...merged.input.timeout,
            participant: others[1].address,
            blockHeight: 3,
            minTimeStamp: Math.floor(Date.now() / 1000) + 3600
        };

        expect((await commitOn(h, leaver, merged))?.reason).to.include(
            "timeout is not certain"
        );
    });

    it("a late post fills the writer's slot → the merged timeout is signed, and the member's own dispute takes it as a plain one", async function () {
        const { h, forkId, receiver, writer, view } = await stageTimeoutView();
        await h.byzantine.postJunkCalldataOnChain(writer.index, {
            height: (await tipHeight(h, receiver)) + 1
        });
        const merged = (await mergeOn(h, receiver, [view.dispute]))!;

        expect(await commitOn(h, receiver, merged)).to.equal(null);

        expect(merged.input.timeout).to.include({
            participant: writer.address,
            isForced: true
        });
        expect(
            await h.control(receiver).query.getTimeout(forkId).request()
        ).to.deep.equal({ isForced: false, participant: writer.address });
    });

    it("a post of the writer in time that the view's audit did not see → not signed", async function () {
        const { h, receiver, view } = await stageTimeoutView(async (h) => {
            for (const { index } of h.peers)
                await h.rpcStub.holdContractLogs(index);
            await h.transition.postNextBlockOnlyOnChainWait({
                observerIndex: 0
            });
        });
        const merged = (await mergeOn(h, receiver, [view.dispute]))!;

        expect((await commitOn(h, receiver, merged))?.reason).to.include(
            "timeout is not certain"
        );
    });

    it("the member's own upload rebuilt the timeout as a forced one while the merged dispute is checked → signed, and the forced timeout stays", async function () {
        const { h, forkId, receiver, writer, view } = await stageTimeoutView();
        const merged = (await mergeOn(h, receiver, [view.dispute]))!;
        await h.execOnHost(
            receiver,
            (sm, args, { Codec }) => {
                const { timeout } = Codec.decode(
                    args.encodedMerged,
                    args.disputeType
                ).input;
                const builder = sm.disputeManager.disputeBuilder;
                const construct = builder.constructDispute.bind(builder);
                builder.constructDispute = async (...args) => {
                    const built = await construct(...args);
                    sm.storage.timeout.storeTimeout(sm.forkId, timeout);
                    return built;
                };
            },
            {
                encodedMerged: Codec.encode(merged, Type.Dispute),
                disputeType: Type.Dispute as const
            }
        );

        expect(await commitOn(h, receiver, merged)).to.equal(null);

        expect(
            await h.control(receiver).query.getTimeout(forkId).request()
        ).to.deep.equal({ isForced: true, participant: writer.address });
    });

    it("an inbound head that is not the chain's → not signed", async function () {
        const { h, leaver, merged } = await stageLeave();
        merged.input.latestInboundMessageBlockHash = ethers.id("another head");

        expect((await commitOn(h, leaver, merged))?.reason).to.include(
            "inbound head"
        );
    });

    it("a final dispute that lacks a required member's signature is not sent: our own dispute stays due", async function () {
        const { h, forkId, leaver, merged } = await stageLeave();
        const uploads = await h.rpcStub.recordDisputeSubmissions(leaver.index);

        const { isSettled } = await h
            .control(leaver)
            .dispute.uploadFinal(Codec.encode(merged, Type.Dispute))
            .request({ timeoutMs: h.event.hostExecTimeoutMs() });

        expect(isSettled).to.equal(false);
        expect(await uploads.submissions()).to.deep.equal([]);
        expect(await ownDisputeState(h, leaver, forkId)).to.include({
            isAccepted: false
        });
        await uploads.restore();
    });

    it("a final dispute settles the fork while the member holds a fraud proof it lacks → the proof goes out alone", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2, { isCosigned: true });
        const [peer, ...others] = h.peers;
        const forkId = h.activeForkId!;
        await h.dispute.suppressDisputeInitiation(
            others.map(({ index }) => index)
        );
        const offender = await h.byzantine.storeInvalidTransitionFraudProof(
            peer.index
        );
        await settleNegotiations(h, peer);
        const uploads = await h.rpcStub.recordDisputeSubmissions(peer.index);

        await disputeOnHost(h, peer.index, forkId);

        expect(
            (await uploads.submissions()).map(
                ({ fraudProofParticipants }) => fraudProofParticipants
            )
        ).to.deep.equal([]);
        await waitFor(
            async () =>
                (await h.query.onChainSlashedParticipants()).includes(
                    offender.address
                ),
            h.event.protocolEventTimeoutMs()
        );
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.deep.equal([]);
        await uploads.restore();
    });

    describe("the chain point of a frozen next writer", function () {
        it("that passed before the freeze → its dispute goes out without the wait for signatures", async function () {
            const { h, writer } = await stageFrozenWriter();
            // the wait for signatures never runs out on its own
            await h.rpcStub.holdScheduledTasks(
                writer.index,
                "dispute agreement wait"
            );
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                writer.index,
                { hold: true, forward: true }
            );

            const dispute = disputeOnHost(h, writer.index);

            await uploads.waitUntilHeld();
            await uploads.release();
            await dispute;
            expect(await uploads.submissions()).to.have.length(1);
            await uploads.restore();
        });

        it("that comes before the negotiation opens its round → its dispute goes out without the wait for signatures", async function () {
            const { h, writer } = await stageFrozenWriter();
            // neither the wait nor the scheduled chain point ends the negotiation
            for (const name of [
                "dispute agreement wait",
                "frozen writer's chain point"
            ])
                await h.rpcStub.holdScheduledTasks(writer.index, name);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                writer.index,
                { hold: true, forward: true }
            );
            await h.execOnHost(writer, (sm) =>
                sm.p2pManager.localRpc.disputeAgreementService.onChainPoint(
                    sm.forkId
                )
            );

            const dispute = disputeOnHost(h, writer.index);

            await uploads.waitUntilHeld();
            await uploads.release();
            await dispute;
            expect(await uploads.submissions()).to.have.length(1);
            await uploads.restore();
        });

        it("whose fork gets a window before the negotiation opens its round → its dispute goes out without the wait for signatures", async function () {
            const { h, writer } = await stageFrozenWriter();
            // neither the wait nor the scheduled chain point ends the negotiation
            for (const name of [
                "dispute agreement wait",
                "frozen writer's chain point"
            ])
                await h.rpcStub.holdScheduledTasks(writer.index, name);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                writer.index,
                { hold: true, forward: true }
            );
            await h.execOnHost(writer, (sm) =>
                sm.p2pManager.localRpc.disputeAgreementService.onWindowChanged(
                    sm.forkId,
                    false
                )
            );

            const dispute = disputeOnHost(h, writer.index);

            await uploads.waitUntilHeld();
            await uploads.release();
            await dispute;
            expect(await uploads.submissions()).to.have.length(1);
            await uploads.restore();
        });

        it("while the fork has a window → nothing is sent", async function () {
            const { h, forkId, leaver, others } = await stageLeave();
            await disputeOnHost(h, leaver.index, forkId);
            const writer = others[1];
            await waitFor(
                () =>
                    h.execOnHost(
                        writer,
                        (sm) =>
                            sm.storage.disputes.hasDispute(sm.forkId) ||
                            sm.storage.disputes.didIDispute(sm.forkId)
                    ),
                h.event.protocolEventTimeoutMs()
            );
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                writer.index
            );

            await reachChainPoint(h, writer, { isFrozen: true });

            expect(await uploads.submissions()).to.deep.equal([]);
            await uploads.restore();
        });
    });

    it("the dispute cannot be built again after a negotiation without signatures → fatal, and nothing is sent", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2, { isCosigned: true });
        const [peer, ...others] = h.peers;
        await h.dispute.suppressDisputeInitiation(
            h.peers.map(({ index }) => index)
        );
        await h.byzantine.storeInvalidTransitionFraudProof(peer.index);
        await h.dispute.restoreDisputeInitiation([peer.index]);
        await h.dispute.silenceInDisputeRounds(
            others.map(({ index }) => index)
        );
        await h.execOnHost(peer, (sm) => {
            sm.p2pManager.localRpc.disputeAgreementService.negotiate =
                async () => {
                    sm.disputeManager.disputeBuilder.constructDispute =
                        async () => {
                            throw new Error("staged rebuild failure");
                        };
                    return false;
                };
        });
        const uploads = await h.rpcStub.recordDisputeSubmissions(peer.index);

        const outcome = await disputeOnHost(h, peer.index).catch(
            (error: Error) => error.message
        );

        expect(outcome).to.include("staged rebuild failure");
        expect(await uploads.submissions()).to.deep.equal([]);
        await TestSession.settleDetached({
            expectedErrorIncludes: "staged rebuild failure"
        });
    });

    describe("uploading a complete final dispute", function () {
        it("that names another member, whose upload is on chain within two blocks → nothing is sent and the fork counts as settled", async function () {
            const { h, forkId, leaver, others, merged } = await stageLeave();
            const holder = [leaver, ...others].find(
                ({ address }) => address !== merged.input.disputer
            )!;
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                holder.index
            );
            await openRound(h, holder);

            const upload = uploadFinalOn(h, holder, merged);
            await seeFinalOnChain(h, holder);

            expect((await upload).isSettled).to.equal(true);
            expect(await uploads.submissions()).to.deep.equal([]);
            expect(await ownDisputeState(h, holder, forkId)).to.include({
                isAccepted: true
            });
            await uploads.restore();
        });

        it("while the chain holds a newer snapshot of the fork → nothing is sent and our own dispute stays due", async function () {
            const { h, forkId, leaver, others, merged } = await stageLeave();
            const disputer = [leaver, ...others].find(
                ({ address }) => address === merged.input.disputer
            )!;
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                disputer.index
            );
            await showNewerChainSnapshot(h, disputer);

            expect(
                (await uploadFinalOn(h, disputer, merged)).isSettled
            ).to.equal(false);
            expect(await uploads.submissions()).to.deep.equal([]);
            expect(await ownDisputeState(h, disputer, forkId)).to.include({
                isAccepted: false
            });
            await uploads.restore();
        });

        it("that names another member, whose upload does not come → it is sent once two blocks have passed", async function () {
            const { h, leaver, others, merged } = await stageLeave();
            const holder = [leaver, ...others].find(
                ({ address }) => address !== merged.input.disputer
            )!;
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                holder.index
            );
            await openRound(h, holder);

            const { elapsedMs, twoBlocksMs } = await uploadFinalOn(
                h,
                holder,
                merged
            );

            expect(elapsedMs).to.be.at.least(twoBlocksMs);
            const sent = await uploads.submissions();
            expect(sent).to.have.length(1);
            expect(sent[0].encodedDispute).to.equal(
                Codec.encode(merged, Type.Dispute)
            );
            await uploads.restore();
        });

        it("that the chain refuses after this member saw a final dispute on chain → the fork counts as settled", async function () {
            const { h, leaver, others, merged } = await stageLeave();
            const disputer = [leaver, ...others].find(
                ({ address }) => address === merged.input.disputer
            )!;
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                disputer.index,
                {
                    hold: true,
                    failWith: {
                        customError:
                            "RaceConditionDisputeEvidencePeriodExpired",
                        at: "send"
                    }
                }
            );
            await openRound(h, disputer);

            const upload = uploadFinalOn(h, disputer, merged);
            await uploads.waitUntilHeld();
            await seeFinalOnChain(h, disputer);
            await uploads.release();

            expect((await upload).isSettled).to.equal(true);
            await uploads.restore();
        });
    });
});
