import { Status } from "@/types";
import {
    commitmentOf,
    committedDisputeLogs
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    resolveFinalDisputeOnHonest,
    stageFinalDisputeOverTailTheSlashedPeerLacks
} from "@test/fixtures/SlashedPeerFinalTailStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

describe("E2E: final dispute resolution", function () {
    it("threshold-final dispute installs its exact output and can post the next snapshot", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            timeConfig: { evidenceTime: 3 }
        });

        const staged = await h.dispute.submitFinalDispute({
            maliciousPeerIndex: 1
        });
        await h.dispute.resolveFinalDispute(staged);

        const honestPeerIndices = h.getActiveHonestPeers().map((p) => p.index);
        await h.assert.dispute.reductionCompletedWait({
            sourceForkId: staged.forkId,
            reducedForkId: staged.finalResolution.forkId,
            peerIndices: honestPeerIndices
        });

        const targetPeer = h.getPeer(honestPeerIndices[0]);
        // the late event is replayed at the final dispute's own log
        const finalLog = (await committedDisputeLogs(h)).find(
            (log) => log.commitment === commitmentOf(staged.dispute)
        )!;
        const validationCalls = await h.execOnHost(
            targetPeer,
            async (sm, args) => {
                const validation = sm.disputeValidationService;
                const original = validation.audit;
                let calls = 0;
                validation.audit = async () => {
                    calls += 1;
                    throw new Error(
                        "Late non-final dispute unexpectedly entered validation"
                    );
                };
                try {
                    await sm.eventHandler.onDisputeCommitted(
                        args.channelId,
                        args.disputeConfirmation,
                        args.disputeCreationTimestamp,
                        false,
                        args.windowCreationTimestamp,
                        args.coordinate,
                        args.disputeAuditingData
                    );
                    return calls;
                } finally {
                    validation.audit = original;
                }
            },
            {
                channelId: h.channelId,
                disputeConfirmation: staged.disputeConfirmation,
                disputeCreationTimestamp:
                    staged.finalResolution.genesisTimestamp,
                windowCreationTimestamp:
                    staged.finalResolution.genesisTimestamp,
                coordinate: {
                    blockNumber: finalLog.blockNumber,
                    logIndex: finalLog.logIndex
                },
                disputeAuditingData: undefined
            }
        );
        expect(validationCalls).to.equal(0);

        await h.assert.sync.onlyHonestPeersInSync();
        // the post below proves this tip: it must be final in every view
        await h.transition.fromHonestPeersOnly((contract) => contract.add(1), {
            waitForFinalization: true
        });
        const expectedSnapshot = await h.transition.postSnapshot({
            peerIndex: honestPeerIndices[0],
            forkId: String(staged.finalResolution.forkId)
        });
        expect(expectedSnapshot).to.not.equal(undefined);
        await h.assert.snapshot.localSnapshotsChangedWait({
            expectedSnapshot
        });
    });

    it("direct final-dispute reduction re-homes a pending leave onto the reduced fork and settles it once", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            // Keep the leave watchdog out of the way: the leave must settle
            // through its exit turn on the reduced fork, not a fallback dispute.
            timeConfig: { evidenceTime: 3 }
        });
        const maliciousPeerIndex = 1;
        const leaver = h.getPeer(2);
        let exitPromise: Promise<unknown> | undefined;
        leaver.p2pInstance.events.on("p2pEventHooks", "onLeaveTurn", () => {
            exitPromise = leaver.p2pInstance.p2pContractInstance.leaveChannel();
        });
        leaver.p2pInstance.leaveChannel();

        const staged = await h.dispute.submitFinalDispute({
            maliciousPeerIndex
        });
        // The leaver can be the reduced fork's first writer: it exits and
        // disposes as soon as it installs that fork, so the resolution reads
        // only the peers that stay; the leaver is checked through its events.
        const honest = h.getActiveHonestPeers().map((peer) => peer.index);
        const remaining = honest.filter((index) => index !== leaver.index);
        await h.dispute.resolveFinalDispute(staged, {
            departingPeerIndices: [leaver.index]
        });

        // Author only once every remaining peer installed the reduced fork
        // and the mesh is back in sync; on a loaded farm the reconnect after
        // reduction takes longer than the first write's sync wait.
        await h.assert.dispute.reductionCompletedWait({
            sourceForkId: staged.forkId,
            reducedForkId: staged.finalResolution.forkId,
            peerIndices: remaining
        });
        // The leaver may take its exit turn the moment the reduced fork is
        // installed, so the sync check covers the peers that keep authoring.
        await h.assert.sync.peersInSyncWait({ peerIndices: remaining });

        // The direct reduction path's follow-up moves the pending leave onto
        // the reduced fork; the leaver then takes its exit turn there. Other
        // honest peers author until that turn comes around.
        await waitFor(
            async () => {
                if (exitPromise !== undefined) return true;
                // The next writer is a function of the state at one
                // coordinate, so every honest host at the same height of the
                // reduced fork names the same writer. Right after the direct
                // reduction the remaining hosts can sit at different heights
                // for a moment (one has applied the leaver's exit block, one
                // has not), and a block written on a lagging
                // host's word collides with the exit block. Write only once
                // the hosts hold the same height and name a non-leaver; two
                // writers at one height is a bug, not a race.
                const reducedForkId = staged.finalResolution.forkId;
                const views = await Promise.all(
                    remaining.map((index) =>
                        h
                            .control(h.getPeer(index))
                            .query.getSettledNextWriter(reducedForkId)
                            .request()
                    )
                );
                const settled = views.every(
                    (view) => view.height === views[0].height
                );
                if (!settled) return exitPromise !== undefined;
                const writers = new Set(views.map((view) => view.next));
                if (writers.size !== 1) {
                    throw new Error(
                        `Honest hosts at height ${String(views[0].height)} of fork ${reducedForkId} name different next writers: ${[...writers].join(", ")}`
                    );
                }
                const next = h.peers.find(
                    (peer) => peer.address === views[0].next
                );
                if (!next || next.index === leaver.index) {
                    return exitPromise !== undefined;
                }
                await h.transition.peerWrite({
                    peer: next.index,
                    waitForPeers: remaining
                });
                return exitPromise !== undefined;
            },
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
        );
        await exitPromise;
        // The exit block is authored: the leaver never writes again and its
        // outer runtime disposes once the leave settles, so harness queries
        // must stop routing through it now.
        h.contextApi.markAfkPeer({ afkPeerIndex: leaver.index });

        // The leave settles only after the exit snapshot lands on-chain; the
        // remaining honest peers keep the writer slot alive meanwhile.
        await h.transition.keepAuthoringUntil({
            until: () => leaver.eventSpies.onLeftChannel?.called === true,
            waitForPeers: remaining,
            excludePeerIndices: [leaver.index],
            maximumBlocks: 20
        });
        await h.event.waitUntilLeftChannel(leaver.index);

        expect(
            (await h.channelManager.getParticipants(h.channelId)).includes(
                leaver.address
            )
        ).to.equal(false);
        // the settled leave can end the authoring before every peer holds
        // its last block
        await h.assert.sync.peersInSyncWait({ peerIndices: remaining });
        await h.transition.advanceState({
            count: 1,
            waitForPeers: remaining,
            waitForFinalization: true
        });
    });

    it("threshold-final dispute makes a queued reduction timeout a no-op", async function () {
        const h = TestSession.getHarness();
        const targetPeerIndex = 0;
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            // Keep the ordinary dispute active while the threshold-final
            // payload is assembled under parallel-run load.
            timeConfig: { evidenceTime: 15 }
        });
        const targetPeer = h.getPeer(targetPeerIndex);
        await h.control(targetPeer).stub.stubHoldReductionTasks().request();

        try {
            const forkId = await h.dispute.openOrdinaryDisputeWindow({
                maliciousPeerIndex: 1,
                excludedPeerIndex: 3
            });
            const staged = await h.dispute.submitFinalDisputeFromStoredEvidence(
                {
                    forkId,
                    finalAuthorPeerIndex: 3
                }
            );
            await h.dispute.resolveFinalDispute(staged, {
                expectedDisputesCommittedPerPeer: 2
            });
            expect(
                await h
                    .control(targetPeer)
                    .stub.getHeldReductionTaskCount()
                    .request()
            ).to.be.greaterThan(0);
            expect(
                h.event.getEventCallCount(targetPeerIndex, "onSetState")
            ).to.equal(1);

            await h
                .control(targetPeer)
                .stub.restoreReductionTasks(true)
                .request();
            await h.event.waitWhileEventCountsStayAtMost(
                "onSetState",
                [targetPeerIndex],
                { durationMs: 2000, maxCount: 1 }
            );
            expect((await h.peerForkIds([targetPeer]))[0]).to.equal(
                staged.finalResolution.forkId
            );
        } finally {
            await h
                .control(targetPeer)
                .stub.restoreReductionTasks(false)
                .request()
                .catch(() => {});
        }
    });

    it("duplicate completion is idempotent", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            timeConfig: { evidenceTime: 3 }
        });
        const targetPeer = h.getPeer(0);
        // the fork's final cleanup releases the outcome: its event is held
        await h
            .control(targetPeer)
            .stub.stubHoldReducedCommitEvents()
            .request();
        const staged = await h.dispute.submitFinalDispute({
            maliciousPeerIndex: 1
        });
        await h.dispute.resolveFinalDispute(staged);

        expect(
            await h
                .control(targetPeer)
                .dispute.awaitReduction(staged.forkId)
                .request()
        ).to.equal(staged.finalResolution.forkId);

        expect((await h.peerForkIds([targetPeer]))[0]).to.equal(
            staged.finalResolution.forkId
        );
    });

    it("missed final-dispute delivery recovers the exact final output during reduction", async function () {
        const h = TestSession.getHarness();
        const targetPeerIndex = 2;
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            // The test posts an ordinary dispute and then assembles a second,
            // threshold-final payload inside the same evidence window.
            timeConfig: { evidenceTime: 10 }
        });
        const forkId = await h.dispute.openOrdinaryDisputeWindow({
            maliciousPeerIndex: 1,
            excludedPeerIndex: 3
        });
        const releaseHeld = await h.rpcStub.holdDisputeCommittedEvents(
            targetPeerIndex,
            {
                passFirst: false
            }
        );

        try {
            const staged = await h.dispute.submitFinalDisputeFromStoredEvidence(
                {
                    forkId,
                    finalAuthorPeerIndex: 3
                }
            );
            await h.dispute.resolveFinalDispute(staged, {
                expectedDisputesCommittedPerPeer: 2
            });
            expect(
                await h.rpcStub.getHeldDisputeCommittedCount(targetPeerIndex)
            ).to.be.greaterThan(0);
            // the final upload settles the window directly: the earlier
            // ordinary disputes stay in it, unkilled
            const [window] = await h.channelManager.getDisputeWindows(
                h.channelId,
                [forkId]
            );
            expect(window.evidence.disputeCommitments).to.have.length(3);
            expect(window.evidence.isKilled).to.deep.equal([
                false,
                false,
                false
            ]);
            expect(
                (await h.peerForkIds([h.getPeer(targetPeerIndex)]))[0]
            ).to.equal(staged.finalResolution.forkId);
            expect(
                await h
                    .control(h.getPeer(targetPeerIndex))
                    .query.getGenesisSnapshotTimestamp(
                        staged.finalResolution.forkId
                    )
                    .request()
            ).to.equal(staged.finalResolution.genesisTimestamp);
        } finally {
            await releaseHeld(false).catch(() => {});
        }
    });

    it("failed final-dispute preparation propagates without abandoning participation", async function () {
        const h = TestSession.getHarness();
        const targetPeerIndex = 0;
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            timeConfig: { evidenceTime: 3 }
        });
        const restorePreparation =
            await h.rpcStub.failNextFinalDisputePreparation(targetPeerIndex);

        try {
            const staged = await h.dispute.submitFinalDispute({
                maliciousPeerIndex: 1
            });
            await h.dispute.resolveFinalDispute(staged, {
                honestPeerIndices: [2, 3],
                syntheticOnChainParticipants: 1
            });
            await TestSession.settleDetached({
                expectedErrorIncludes:
                    "Forced final-dispute output preparation failure"
            });
            expect(
                await h
                    .control(h.getPeer(targetPeerIndex))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PARTICIPATING);
        } finally {
            await restorePreparation().catch(() => {});
        }
    });

    it("a threshold-final dispute ends at an unfinalized tail the slashed, excluded peer never received → the slashed peer replays the dispute's proof, installs the successor without a seat and leaves the channel with no abort, the honest peers author on the successor", async function () {
        const h = TestSession.getHarness();
        const { forkId, slashed, honest, submitted } =
            await stageFinalDisputeOverTailTheSlashedPeerLacks(h);

        await resolveFinalDisputeOnHonest(h, forkId, honest, submitted);
        await h.event.waitUntilLeftChannel(slashed.index);
        expect((await h.peerForkIds([slashed]))[0]).to.equal(
            submitted.finalResolution.forkId
        );
        expect(await h.control(slashed).query.getStatus().request()).to.equal(
            Status.SYNCED
        );
        for (const { index } of h.peers)
            expect(h.event.getEventCallCount(index, "onAbort")).to.equal(0);
    });

    it("the slashed, excluded peer holds neither the unfinalized tail of a threshold-final dispute nor the state the tail starts from → it fails fatally on the missing latest state and aborts, the honest peers author on the successor", async function () {
        const h = TestSession.getHarness();
        const { forkId, slashed, honest, submitted } =
            await stageFinalDisputeOverTailTheSlashedPeerLacks(
                h,
                // no state to replay from
                (peer) =>
                    h.execOnHost(peer, (sm) => {
                        sm.stateProof.getReductionState = () => undefined;
                    })
            );

        await resolveFinalDisputeOnHonest(h, forkId, honest, submitted);
        await h.event.waitForPeers("onAbort", [slashed.index], 1);
        await h.event.waitForPeers("onStatusChanged", [slashed.index], 1);
        expect(slashed.eventSpies.onStatusChanged?.lastCall.args).to.deep.equal(
            [Status.PARTICIPATING, Status.OPENED]
        );
        for (const index of honest)
            expect(h.event.getEventCallCount(index, "onAbort")).to.equal(0);
    });
});
