import { Status } from "@/types";
import type { ForkId } from "@/types/types";
import {
    type DrainedBalance,
    drainNativeBalance
} from "@test/fixtures/BotConnectionFixesStaging";
import { observeLeftFork } from "@test/fixtures/LeftForkCleanupObservation";
import { stageUninstalledFinalReducedFork } from "@test/fixtures/ProofOwnerStaging";
import {
    recordLogs,
    stageSilentWriter
} from "@test/fixtures/RefusedSubmissionStaging";
import { clientRootFor } from "@test/fixtures/RuntimeRootObservation";
import {
    MathTestSession as TestSession,
    sleep,
    type MathPeerTestHarness
} from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { id, ZeroHash } from "ethers";

describe("E2E: ReductionManager", function () {
    describe("ordinary reduction submission outcomes", function () {
        let h: MathPeerTestHarness;
        let sourceForkId: ForkId;
        const targetPeerIndex = 0;

        beforeEach(async function () {
            h = TestSession.getHarness();
            ({ sourceForkId } = await h.scenario.stageReducibleDisputedFork({
                peerCount: 4,
                maliciousPeerIndex: 1,
                timeConfig: { evidenceTime: 3 }
            }));
        });

        it("RaceConditionDisputeAlreadyReduced completes the installed reduction as success", async function () {
            await h.rpcStub.releaseReductionWithSimulationError(
                targetPeerIndex,
                "RaceConditionDisputeAlreadyReduced"
            );
            await h.assert.dispute.reductionCompletedWait({
                sourceForkId,
                peerIndices: [targetPeerIndex]
            });
            expect(
                await h
                    .control(h.getPeer(targetPeerIndex))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PARTICIPATING);
        });

        it("RaceConditionBlockHeightTooOld completes the installed reduction as success", async function () {
            await h.rpcStub.releaseReductionWithSimulationError(
                targetPeerIndex,
                "RaceConditionBlockHeightTooOld"
            );
            await h.assert.dispute.reductionCompletedWait({
                sourceForkId,
                peerIndices: [targetPeerIndex]
            });
            expect(
                await h
                    .control(h.getPeer(targetPeerIndex))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PARTICIPATING);
        });

        it("RaceConditionReductionExpectationDoesntMatch aborts and rejects the operation", async function () {
            const targetPeer = h.getPeer(targetPeerIndex);
            const { query } = h.control(targetPeer);
            const host = clientRootFor(
                targetPeer.p2pInstance
            ).p2pRuntimeHostRemoteRoot!;
            // keeps the control RPC reachable after the abort
            const releaseDisposal =
                await h.rpcStub.holdRuntimeDisposal(targetPeerIndex);
            try {
                await h.rpcStub.releaseReductionWithSimulationError(
                    targetPeerIndex,
                    "RaceConditionReductionExpectationDoesntMatch"
                );
                await h.event.waitForPeers("onAbort", [targetPeerIndex], 1);
                expect(
                    await query
                        .getCompletedReductionForkId(sourceForkId)
                        .request()
                ).to.equal(null);
            } finally {
                await releaseDisposal();
            }

            await waitFor(
                () => host.isClosed,
                h.event.protocolEventTimeoutMs()
            );
            await TestSession.settleDetached({
                expectedErrorIncludes:
                    "RaceConditionReductionExpectationDoesntMatch"
            });
        });
    });

    it("dispute-window recovery defeated → the reduction defers, the peer is not evicted", async function () {
        const h = TestSession.getHarness();
        const laggingIndex = 0;
        const maliciousPeerIndex = 2;
        const healthyIndices = [1, 3];
        const { forkId, race, restoreEvents } =
            await h.scenario.disputeWithSuppressedCommitEvents({
                observerIndex: laggingIndex,
                maliciousPeerIndex
            });

        // a healthy reduction landing while the lagging peer is blinded emits
        // StateSnapshotUpdated for a fork it cannot resolve, which is a fatal
        // detached throw of its own - hold them until the queries come back
        const healthyRaces = [];
        for (const peerIndex of healthyIndices) {
            healthyRaces.push(await h.rpcStub.holdReductionRace(peerIndex));
        }

        const blinded = await h.rpcStub.hideChainLogs(laggingIndex);
        // before the kill period expires the attempt exits at the gate and
        // never reaches the window read
        await waitFor(
            async () =>
                h.execOnHost(
                    h.getPeer(laggingIndex),
                    async (sm, a) => {
                        const { isExpired } =
                            await sm.reductionManager.isKillPeriodExpiredCached(
                                a.forkId
                            );
                        return isExpired;
                    },
                    { forkId }
                ),
            h.event.protocolEventTimeoutMs()
        );

        const commitmentsBefore = (
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).length;
        // no reduction timer is armed while dispute events are held, so the
        // attempt has to be triggered. startReduction, not awaitReduction: the
        // shared completion promise stays pending across a deferral
        await h
            .control(h.getPeer(laggingIndex))
            .dispute.startReduction(forkId)
            .request();

        expect(
            await TestSession.consumeFirstDetachedError(
                h.event.protocolEventTimeoutMs()
            ),
            "a deferred reduction must not surface an error"
        ).to.equal(undefined);
        expect(
            await h
                .control(h.getPeer(laggingIndex))
                .query.getStatus()
                .request(),
            "the peer must not be evicted for a window it cannot read"
        ).to.equal(Status.PARTICIPATING);
        expect(
            (await h.channelManager.getWindowCommitments(h.channelId, forkId))
                .length,
            "an unreadable window must not be answered with a fresh dispute"
        ).to.equal(commitmentsBefore);

        // the queries come back before the healthy holds are released, so the
        // lagging peer recovers the window on its own attempt
        await blinded.restore();
        await restoreEvents(false);
        expect(
            await h
                .control(h.getPeer(laggingIndex))
                .dispute.awaitReduction(forkId)
                .request({ timeoutMs: h.event.hostExecTimeoutMs() }),
            "the recovered attempt must complete the reduction"
        ).to.not.equal(null);

        for (const healthy of healthyRaces) {
            await healthy.release({ replayEvents: true, runHeldTasks: true });
        }
        await race.release({
            replayEvents: true,
            runHeldTasks: false,
            keepTasksHeld: true
        });
        await h.assert.sync.forkChangedWait({
            originalForkId: forkId,
            honestPeerIndices: [laggingIndex, ...healthyIndices]
        });

        // the lagging peer audits the honest disputes after the chain paid
        // out the reduction's exits: those later withdrawals accuse nobody
        await TestSession.settleDetached();
        const slashed = await h.query.onChainSlashedParticipants();
        expect(
            [laggingIndex, ...healthyIndices].filter((index) =>
                slashed.includes(h.getPeer(index).address)
            ),
            "an honest disputer was slashed"
        ).to.deep.equal([]);
    });

    it("an empty dispute set posts replacement evidence and resumes the same reduction", async function () {
        const h = TestSession.getHarness();
        // Four peers race one automatic kill against a window of one-second
        // blocks; the harness evidence floor gives that race room.
        await h.scenario.preDisputeSetup({ peerCount: 4 });
        const targetPeer = h.getPeer(0);
        const sourceForkId = h.activeForkId!;

        await h.dispute.suppressDisputeInitiation(
            h.peers.map((peer) => peer.index)
        );

        await h.tamper.postTamperedDispute(2, (dispute) => {
            dispute.outputSnapshotDataHash = id(
                "empty-dispute-set-invalid-output"
            );
        });
        await h.event.waitForPeers("onDisputeKilled", [targetPeer.index], 1, {
            mode: "atLeast"
        });
        // a killed commitment stays in the window, marked killed
        const survivingCommitmentCount = async () => {
            const [window] = await h.channelManager.getDisputeWindows(
                h.channelId,
                [sourceForkId]
            );
            return window.evidence.isKilled.filter((isKilled) => !isKilled)
                .length;
        };
        await waitFor(
            async () => (await survivingCommitmentCount()) === 0,
            h.event.protocolEventTimeoutMs(),
            50
        );

        // The replacement dispute may include the independently elapsed block
        // timeout as evidence, so wait past the harness's full timeout window
        // before asking ReductionManager to construct it.
        await sleep(h.event.participantTimeoutWaitMs(1));
        await h.control(targetPeer).stub.restoreDisputeInitiation().request();
        await h.tamper.stubConstructDispute(0, (dispute) => {
            // This scenario is about the emptied on-chain dispute window. A
            // concurrently detected local block timeout is unrelated evidence
            // and can still be too fresh on another peer's clock, so keep the
            // replacement dispute based only on the persisted on-chain slash.
            const zeroAddress = "0x0000000000000000000000000000000000000000";
            dispute.input.timeout = {
                participant: zeroAddress,
                blockHeight: 0,
                minTimeStamp: 0,
                isForced: false,
                previousBlockProducer: zeroAddress,
                previousBlockProducerPostedCalldata: false,
                participantSignatureOnPreviousBlock: "0x"
            };
        });
        await h
            .control(targetPeer)
            .dispute.startReduction(sourceForkId)
            .request();

        await waitFor(
            async () => (await survivingCommitmentCount()) > 0,
            h.event.protocolEventTimeoutMs(),
            50
        );
        await waitFor(
            async () =>
                (await h
                    .control(targetPeer)
                    .query.getCompletedReductionForkId(sourceForkId)
                    .request()) !== null,
            h.event.protocolEventTimeoutMs(),
            50
        );
        expect(
            await h
                .control(targetPeer)
                .query.getCompletedReductionForkId(sourceForkId)
                .request()
        ).to.equal(await h.control(targetPeer).query.getForkId().request());
    });

    // FIND-CALLDATA-1-SZ02TK: the live failure, every member's reduce refused
    it("a silent writer's timeout dispute whose reduce every remaining member's node refuses at submission, none able to pay its fee → the members stay alive with no host error and send it again; once one can pay, its resend lands, the chain adopts the successor fork and the members play on", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSilentWriter(h);
        const { sourceForkId, silent, members, hostErrors } = staged;
        const REFUSED = "The node refused the reduction at submission";
        const logs = await Promise.all(
            members.map((member) =>
                recordLogs(h, member, ["reductionManager", "reductionExecutor"])
            )
        );
        const drained: DrainedBalance[] = [];
        try {
            await h.assert.dispute.initiatedWait({
                peersIndices: members.map((member) => member.index)
            });
            // the uploads are sent; the members drain before the kill period ends
            for (const member of members)
                drained.push(await drainNativeBalance(h, member, silent));
            for (const log of logs)
                await waitFor(
                    async () => (await log.count(REFUSED)) >= 2,
                    h.event.protocolEventTimeoutMs()
                );
            expect(await h.query.reducedForkOnChain(sourceForkId)).to.equal(
                ZeroHash
            );
            expect(hostErrors).to.deep.equal([]);

            await drained[0].refund();
            const chainForkId = async () =>
                (await h.channelManager.getStateSnapshot(h.channelId))
                    .forkId as ForkId;
            await waitFor(
                async () => (await chainForkId()) !== sourceForkId,
                h.event.protocolEventTimeoutMs()
            );
            expect(await chainForkId()).to.equal(
                await h.query.reducedForkOnChain(sourceForkId)
            );
            // the members play on without the silent writer
            await h.transition.advanceState({
                waitForPeers: members.map((member) => member.index)
            });
            expect(hostErrors).to.deep.equal([]);
            // no detached error: settleDetached throws on one
            await TestSession.settleDetached();
        } finally {
            for (const balance of drained) await balance.refund();
            staged.stopRecordingHostErrors();
            for (const log of logs) await log.restore();
        }
    });

    describe("left-fork cleanup", function () {
        it("reduced fork installed before its reduction is committed on chain → the left fork is kept until the commit (final on chain at once), then deleted with no sync and no snapshot post", async function () {
            const h = TestSession.getHarness();
            const honestIndices = [0, 2, 3];
            await h.scenario.preDisputeSetup({ peerCount: 4 });
            for (const index of [0, 1, 2, 3])
                await h
                    .control(h.getPeer(index))
                    .stub.failStateSnapshotPost()
                    .request();
            for (const index of honestIndices)
                await h.rpcStub.recordSpectateSync(index, { forward: true });
            const forkId = h.activeForkId! as ForkId;
            // every peer installs, then holds its reduction submit: the commit
            // waits until the installed views are read
            const submitHolds = [];
            for (const index of [0, 1, 2, 3])
                submitHolds.push(
                    await h.rpcStub.holdReductionAttempt(index, "submit")
                );

            await h.byzantine.submitInvalidStateTransitionBlock(1);
            await h.dispute.resolveDisputeWait({
                forkId,
                maliciousPeerIndices: [1],
                honestPeerIndices: honestIndices
            });

            for (const index of honestIndices) {
                const installed = await observeLeftFork(h, index, forkId);
                expect(
                    installed.isReductionFinal,
                    `premise: peer ${index} installed before finality`
                ).to.equal(false);
                expect(installed.holdsFork, `peer ${index} holds the proof`).to
                    .be.true;
                expect(installed.isDeleted, `peer ${index} not deleted`).to.be
                    .false;
                expect(
                    installed.storedDisputeCount,
                    `peer ${index} keeps the fork's disputes`
                ).to.be.greaterThan(0);
            }
            for (const hold of submitHolds) await hold.release();

            await waitFor(
                async () =>
                    await h.channelManager.isReduceChallengePeriodExpired(
                        h.channelId,
                        forkId
                    ),
                h.event.protocolEventTimeoutMs()
            );
            for (const index of honestIndices)
                await waitFor(
                    async () =>
                        (await observeLeftFork(h, index, forkId)).isDeleted,
                    h.event.protocolEventTimeoutMs()
                );

            for (const index of honestIndices) {
                const final = await observeLeftFork(h, index, forkId);
                expect(final.holdsFork, `peer ${index} proof deleted`).to.be
                    .false;
                expect(
                    final.storedDisputeCount,
                    `peer ${index} disputes deleted`
                ).to.equal(0);
                expect(final.hasTimeout, `peer ${index} timeout deleted`).to.be
                    .false;
                expect(
                    await h.rpcStub.spectateSyncCallCount(index),
                    `peer ${index} ran no sync`
                ).to.equal(0);
            }
        });

        it("reduction final on chain before this node installs it → the left fork is kept until the install, then deleted with no sync", async function () {
            const h = TestSession.getHarness();
            const laggingIndex = 0;
            const { forkId, release, installedWait } =
                await stageUninstalledFinalReducedFork(h);
            try {
                await h.rpcStub.recordSpectateSync(laggingIndex, {
                    forward: true
                });
                const uninstalled = await observeLeftFork(
                    h,
                    laggingIndex,
                    forkId
                );
                expect(
                    uninstalled.isReductionFinal,
                    "premise: the reduction is final"
                ).to.equal(true);
                expect(uninstalled.holdsFork, "the proof is kept").to.be.true;
                expect(uninstalled.isDeleted, "not deleted").to.be.false;
                expect(
                    uninstalled.storedDisputeCount,
                    "the fork's disputes are kept"
                ).to.be.greaterThan(0);
            } finally {
                await release();
            }

            await installedWait();
            await waitFor(
                async () =>
                    (await observeLeftFork(h, laggingIndex, forkId)).isDeleted,
                h.event.protocolEventTimeoutMs()
            );
            const final = await observeLeftFork(h, laggingIndex, forkId);
            expect(final.holdsFork, "proof deleted").to.be.false;
            expect(final.storedDisputeCount, "disputes deleted").to.equal(0);
            expect(final.hasTimeout, "timeout deleted").to.be.false;
            expect(
                await h.rpcStub.spectateSyncCallCount(laggingIndex),
                "no sync ran"
            ).to.equal(0);
        });
    });
});
