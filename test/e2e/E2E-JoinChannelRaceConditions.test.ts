import Clock from "@/Clock";
import StateSnapshot from "@/models/StateSnapshot";
import { Status } from "@/types";
import { Codec, hash, tryDecodeCustomError, Type } from "@/utils";
import {
    readChannelTotalDeposits,
    readTrackedJoin
} from "@test/fixtures/ForceJoinCountingStaging";
import { expectNoPeerPunished } from "@test/fixtures/JoinSnapshotRetryStaging";
import { rejectionOf } from "@test/fixtures/ProvenSubmissionFailureStaging";
import { runtimeIsClosed } from "@test/fixtures/RuntimeRootObservation";
import { MathTestSession as TestSession } from "@test/harness";
import { expectDecodedError } from "@test/test_utils/customErrorAssertions";
import {
    encodeMathState,
    type MathStateDecoded
} from "@test/utils/mathHarnessAbi";
import { waitFor } from "@test/utils/waitFor";
import { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";

describe("E2E: Join channel race conditions", function () {
    describe("Snapshot vs join race", function () {
        it("U115: new on-chain snapshot causes join confirmation to revert with RaceConditionJoinChannelSnapshotMismatch, and the joiner, still a spectator, aborts the channel on that forged snapshot of its own fork: its status drops from SYNCED to OPENED", async function () {
            const h = TestSession.getHarness();
            const {
                joiner,
                stateSnapshot: stateSnapshot_a,
                confirmation,
                expectedForkId
            } = await h.scenario.syncSpectatorAndPrepareJoin();
            const expectedSnapshotHash =
                StateSnapshot.from(stateSnapshot_a).hash;

            await h.byzantine.postFraudulentSnapshot({
                mutate: ({ originalSnapshotData }) => {
                    const fraudulentEncoded = encodeMathState({
                        number: 999_999n,
                        participants: h.peers.map((p) => p.address),
                        balances: [0n, 0n, 0n],
                        currentTurnIndex: 7n
                    } satisfies MathStateDecoded);
                    return {
                        snapshotData: {
                            ...originalSnapshotData,
                            stateMachineStateHash: hash(fraudulentEncoded)
                        },
                        encodedStateMachineStateOverride: fraudulentEncoded
                    };
                }
            });

            const stateSnapshot_b = await h.channelManager.getStateSnapshot(
                h.channelId
            );
            expect(stateSnapshot_b).to.not.deep.equal(
                stateSnapshot_a,
                "on-chain snapshot S' must differ from S before submitting the join confirmation built against S"
            );

            const channelManager = h.channelManager.connect(joiner.signer);
            let revertError: unknown;
            try {
                const tx = await channelManager.joinChannel(
                    confirmation,
                    expectedSnapshotHash,
                    expectedForkId
                );
                await tx.wait();
                expect.fail(
                    "expected joinChannel to revert: spectator built confirmation against snapshot S, but on-chain snapshot is now the mismatched S'"
                );
            } catch (e) {
                revertError = e;
            }

            const customError = expectDecodedError(
                revertError,
                "RaceConditionJoinChannelSnapshotMismatch",
                "joinChannel must reject the stale snapshot pin by name"
            );
            // Both operands are derived here, independently of the revert: the
            // submitted hash is the pin this test handed to joinChannel, the
            // current hash is the on-chain snapshot S' read back above. They are
            // the two sides of the mismatch, so a payload that swapped them, or
            // that reported the same hash twice, fails.
            const currentSnapshotHash =
                StateSnapshot.from(stateSnapshot_b).hash;
            expect(currentSnapshotHash).to.not.equal(expectedSnapshotHash);
            expect(
                customError.errorDescription.args.submittedSnapshotHash,
                "submittedSnapshotHash must be the stale pin the joiner sent"
            ).to.equal(expectedSnapshotHash);
            expect(
                customError.errorDescription.args.currentSnapshotHash,
                "currentSnapshotHash must be the new on-chain snapshot S'"
            ).to.equal(currentSnapshotHash);

            // the forged snapshot S' is on the spectator's fork and conflicts
            // with its history, so the spectator aborts the channel
            await h.event.waitForPeers("onAbort", [joiner.index], 1);
            await waitFor(
                () => runtimeIsClosed(joiner.p2pInstance),
                h.event.protocolEventTimeoutMs()
            );
            expect(
                (joiner.eventSpies.onStatusChanged?.getCalls() ?? [])
                    .map((call) => call.args)
                    .at(-1)
            ).to.deep.equal([Status.SYNCED, Status.OPENED]);

            // postFraudulentSnapshot marks every signer of the forged balance
            // invariant as malicious, so their resulting host errors are
            // intentionally excluded from detached-error attribution.
        });

        it("pending inbound unconsumed → postStateSnapshot stands down; on-chain snapshot unchanged", async function () {
            const h = TestSession.getHarness();
            const {
                joiner,
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            } = await h.scenario.syncSpectatorAndPrepareJoin();

            // Existing peers ignore the join's inbound message.
            for (const i of [0, 1, 2])
                await h.byzantine.stubPendingInboundInclusion(i);

            await joiner.p2pInstance.p2pSigner.joinChannel(
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            );
            expect(
                await h
                    .control(h.getPeer(joiner.index))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PENDING_PARTICIPANT);

            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2]
            });

            const snapshotBefore = await h.channelManager.getStateSnapshot(
                h.channelId
            );

            const postedSnapshot = await h.transition.postSnapshotWait({
                peerIndex: 0
            });
            expect(postedSnapshot).to.equal(undefined);

            const snapshotAfter = await h.channelManager.getStateSnapshot(
                h.channelId
            );
            expect(snapshotAfter).to.deep.equal(snapshotBefore);
        });

        it("consumed pending join lets the same-fork snapshot advance", async function () {
            const h = TestSession.getHarness();
            const joiner = await h.scenario.spectatorPromotedViaJoinChannelWait(
                {
                    initialPeers: 3
                }
            );
            const snapshotBefore = StateSnapshot.from(
                await h.channelManager.getStateSnapshot(h.channelId)
            );
            const inboundHead = await h
                .control(h.getPeer(0))
                .query.getLatestInboundMessageHash()
                .request();

            const postedSnapshot = await h.transition.postSnapshotWait({
                peerIndex: 0
            });
            expect(postedSnapshot).to.not.equal(undefined);
            expect(postedSnapshot!.latestInboundMessageBlockHash).to.equal(
                inboundHead
            );

            const snapshotAfter = StateSnapshot.from(
                await h.channelManager.getStateSnapshot(h.channelId)
            );
            expect(snapshotAfter.hash).to.equal(postedSnapshot!.hash);
            expect(snapshotAfter.hash).to.not.equal(snapshotBefore.hash);
            expect(snapshotAfter.snapshotData.participants).to.include(
                joiner.address
            );
        });

        it("pending inbound lands after preparation → raw same-fork calldata reverts with RaceConditionPendingInboundNotConsumed", async function () {
            const h = TestSession.getHarness();
            const {
                joiner,
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            } = await h.scenario.syncSpectatorAndPrepareJoin();

            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2]
            });
            const prepared = await h
                .control(h.getPeer(0))
                .transition.prepareUpdateSnapshotSameFork(h.activeForkId!)
                .request();
            expect(prepared.canPost).to.equal(true);
            expect(prepared.callData.length).to.be.greaterThan(0);

            for (const peerIndex of [0, 1, 2]) {
                await h.byzantine.stubPendingInboundInclusion(peerIndex);
            }
            await joiner.p2pInstance.p2pSigner.joinChannel(
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            );

            let revertError: unknown;
            try {
                const transaction = await h
                    .getPeer(0)
                    .p2pInstance.stateChannelManagerContract.multicall(
                        prepared.callData
                    );
                await transaction.wait();
                expect.fail(
                    "expected stale same-fork calldata to reject the newer inbound head"
                );
            } catch (error) {
                revertError = error;
            }
            expect(
                tryDecodeCustomError(revertError)?.errorDescription.name
            ).to.equal("RaceConditionPendingInboundNotConsumed");
        });
    });

    describe("Dispute vs join race", function () {
        it("join on disputed fork reverts", async function () {
            const h = TestSession.getHarness();
            const {
                joiner,
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            } = await h.scenario.syncSpectatorAndPrepareJoin();

            // Existing peers open a dispute on the latest fork
            await h.tamper.postTamperedDispute(0, async () => {});

            expect(
                await joiner.p2pInstance.p2pSigner.joinChannel(
                    confirmation,
                    expectedSnapshotHash,
                    expectedForkId
                )
            ).to.equal(false);

            // the race revert aborts the joiner and disposes its runtime, so
            // its status is read from the forwarded hooks, which cross the
            // port ahead of the joinChannel response, not from the runtime
            expect(joiner.eventSpies.onAbort?.called).to.equal(true);
            const statusChanges = (
                joiner.eventSpies.onStatusChanged?.getCalls() ?? []
            ).map((call): [Status, Status] => [call.args[0], call.args[1]]);
            expect(statusChanges.at(-1)).to.deep.equal([
                Status.SYNCED,
                Status.OPENED
            ]);

            const onChainParticipantUnion = await h
                .control(h.getPeer(0))
                .query.getOnChainParticipantUnion()
                .request({ timeoutMs: h.event.hostExecTimeoutMs() });
            expect(onChainParticipantUnion).to.not.include(joiner.address);
        });

        it("pending joiner participates after dispute reduction", async function () {
            const h = TestSession.getHarness();
            const {
                joiner,
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            } = await h.scenario.syncSpectatorAndPrepareJoin();

            await joiner.p2pInstance.p2pSigner.joinChannel(
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            );
            expect(
                await h
                    .control(h.getPeer(joiner.index))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PENDING_PARTICIPANT);

            const pendingBefore = await h.channelManager.getPendingParticipants(
                h.channelId
            );
            expect(pendingBefore).to.include(joiner.address);

            // Peer 0 voluntarily self-removes by setting forceExit and filing a
            // dispute. The dispute is valid (selfRemoval=true) and not slashed.
            const leaverIndex = 0;
            const leaverAddress = h.getPeer(leaverIndex).address;
            const originalForkId = h.activeForkId!;
            const remainingPeerIndices =
                await h.dispute.selfRemoveViaDisputeWait({ leaverIndex });

            // While the window is open, joiner remains in on-chain pending set
            const pendingDuring = await h.channelManager.getPendingParticipants(
                h.channelId
            );
            expect(
                pendingDuring,
                "joiner must remain in on-chain pendingParticipants during the dispute window"
            ).to.include(joiner.address);

            await h.dispute.resolveDisputeWait({
                forkId: originalForkId,
                honestPeerIndices: remainingPeerIndices,
                assertMaliciousRemoved: false
            });

            await waitFor(async () => {
                const snapshot = await h.channelManager.getStateSnapshot(
                    h.channelId
                );
                return snapshot.forkId !== originalForkId;
            }, h.event.protocolEventTimeoutMs());

            const onChainParticipants = await h.channelManager.getParticipants(
                h.channelId
            );
            expect(
                onChainParticipants,
                "self-removed peer must be dropped on the reduced fork"
            ).to.not.include(leaverAddress);
            expect(
                onChainParticipants,
                "joiner's MESSAGE_TYPE_JOIN was applied during reduction → joiner must be in on-chain getParticipants on the reduced fork"
            ).to.include(joiner.address);

            // Reduction processing is detached from the on-chain fork change.
            // Drain it before teardown so block production has promoted the
            // pending joiner and all remaining peers have reached that fork.
            await h.event.waitUntilPeerStatus(
                joiner.index,
                Status.PARTICIPATING
            );
            await h.assert.sync.peersInSyncWait({
                peerIndices: remainingPeerIndices
            });
        });

        it("one dispute replays a pending join before self-removing that joiner", async function () {
            const h = TestSession.getHarness();
            const {
                joiner,
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            } = await h.scenario.syncSpectatorAndPrepareJoin();
            expect(
                await joiner.p2pInstance.p2pSigner.joinChannel(
                    confirmation,
                    expectedSnapshotHash,
                    expectedForkId
                )
            ).to.equal(true);
            expect(
                await h.control(joiner).query.getStatus().request()
            ).to.equal(Status.PENDING_PARTICIPANT);

            const originalForkId = h.activeForkId!;
            h.context.leftChannelPeerIndices = [
                ...h.context.leftChannelPeerIndices,
                joiner.index
            ];
            // the joiner uploads its self-removal through its SDK, so it holds
            // its own dispute marker and does not dispute its commitment again
            expect(
                await h
                    .control(h.getPeer(joiner.index))
                    .dispute.startSelfRemovalDispute(originalForkId)
                    .request()
            ).to.equal(true);
            const dispute = joiner.eventSpies.onInitiatingDispute!.lastCall
                .args[1] as DisputeStruct;

            expect(dispute.input.selfRemoval).to.equal(true);
            expect(
                Number(dispute.input.lastInboundMessageBlockHeight)
            ).to.be.greaterThan(0);
            await h.assert.dispute.committedWait({
                peersIndices: [0, 1, 2],
                expectedCount: 1
            });
            await h.dispute.resolveDisputeWait({
                forkId: originalForkId,
                honestPeerIndices: [0, 1, 2],
                assertMaliciousRemoved: false
            });
            await waitFor(async () => {
                const snapshot = await h.channelManager.getStateSnapshot(
                    h.channelId
                );
                return snapshot.forkId !== originalForkId;
            }, h.event.protocolEventTimeoutMs());

            const participants = await h.channelManager.getParticipants(
                h.channelId
            );
            expect(participants).to.not.include(joiner.address);
        });

        // the chain refuses the omission at upload, so no commitment exists
        // for an auditor to kill
        it("omitting the newest pending join from a self-removal dispute is refused at upload", async function () {
            const h = TestSession.getHarness();
            const {
                joiner,
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            } = await h.scenario.syncSpectatorAndPrepareJoin();
            expect(
                await joiner.p2pInstance.p2pSigner.joinChannel(
                    confirmation,
                    expectedSnapshotHash,
                    expectedForkId
                )
            ).to.equal(true);
            const forkId = h.activeForkId!;
            const chainInboundHead = (
                await h.channelManager.getChannelBalance(h.channelId)
            ).latestInboundMessageBlockHash;
            // the joiner's own store holds the JOIN the chain's head names
            await waitFor(
                async () =>
                    (await h
                        .control(joiner)
                        .query.getLatestInboundMessageHash()
                        .request()) === chainInboundHead,
                h.event.protocolEventTimeoutMs()
            );
            await h.control(joiner).dispute.setForceExit(true).request();

            const { dispute, disputeConfirmation, auditingData } =
                await h.dispute.fetchConstructedDispute(joiner.index, forkId);
            // premise: the honest self-removal dispute replays the JOIN last
            expect(dispute.input.selfRemoval).to.equal(true);
            const join = auditingData.inboundMessageBlocks.at(-1)!;
            expect(hash(Codec.encode(join, Type.MessageBlock))).to.equal(
                chainInboundHead
            );
            expect(dispute.input.latestInboundMessageBlockHash).to.equal(
                chainInboundHead
            );

            // omit the JOIN: the dispute stops at its predecessor
            auditingData.inboundMessageBlocks =
                auditingData.inboundMessageBlocks.slice(0, -1);
            dispute.input.latestInboundMessageBlockHash =
                join.previousBlockHash;
            dispute.input.lastInboundMessageBlockHeight =
                BigInt(join.blockHeight) - 1n;
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );
            dispute.postedAuditingData = true;
            await h.tamper.resignDispute(
                joiner.signer,
                dispute,
                disputeConfirmation
            );

            const contract = joiner.p2pInstance.stateChannelManagerContract;
            await expect(
                contract.uploadDisputeWithCalldata(
                    disputeConfirmation,
                    auditingData
                )
            )
                .to.be.revertedWithCustomError(
                    contract,
                    "RaceConditionDisputeInboundNotLatest"
                )
                .withArgs(chainInboundHead, join.previousBlockHash);
            expect(
                await h.channelManager.getDisputeWindowCreationTimestamp(
                    h.channelId,
                    forkId
                )
            ).to.equal(0n);
        });

        it("refuses existing and pending participants' top-ups during a dispute and converges after reduction", async function () {
            const h = TestSession.getHarness();
            const {
                joiner,
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            } = await h.scenario.syncSpectatorAndPrepareJoin();
            await joiner.p2pInstance.p2pSigner.joinChannel(
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            );
            await h.assert.storage.honestPeersObserveInboundMessageWait();

            const depositsBefore = BigInt(
                (await h.channelManager.getChannelBalance(h.channelId))
                    .totalDeposits.amount
            );
            const leaverIndex = 0;
            const originalForkId = h.activeForkId!;
            const remainingPeerIndices =
                await h.dispute.selfRemoveViaDisputeWait({ leaverIndex });

            const existingTopUpAmount = 111n;
            const existingParticipant = h.getPeer(1);
            const existingPrepared =
                await existingParticipant.p2pInstance.p2pSigner.collectJoinChannelConfirmation(
                    {
                        participant: existingParticipant.address,
                        channelId: h.channelId,
                        balance: {
                            amount: existingTopUpAmount,
                            data: "0x00"
                        },
                        deadlineTimestamp: BigInt(
                            Clock.getTimeInSeconds() + 120
                        )
                    }
                );
            expect(
                await existingParticipant.p2pInstance.p2pSigner.topUpBalance(
                    existingPrepared.confirmation,
                    existingPrepared.expectedSnapshotHash,
                    existingPrepared.expectedForkId
                )
            ).to.equal(false);
            // pin why the chain refuses: the disputed-fork gate, not another check
            let existingRevert: unknown;
            try {
                await existingParticipant.p2pInstance.stateChannelManagerContract.topUpBalance.staticCall(
                    existingPrepared.confirmation,
                    existingPrepared.expectedSnapshotHash,
                    existingPrepared.expectedForkId
                );
                expect.fail("expected the disputed fork to refuse the top-up");
            } catch (error) {
                existingRevert = error;
            }
            expect(
                tryDecodeCustomError(existingRevert)?.errorDescription.name
            ).to.equal("RaceConditionJoinChannelForkDisputed");

            const pendingTopUpAmount = 222n;
            const pendingPrepared =
                await joiner.p2pInstance.p2pSigner.collectJoinChannelConfirmation(
                    {
                        participant: joiner.address,
                        channelId: h.channelId,
                        balance: { amount: pendingTopUpAmount, data: "0x00" },
                        deadlineTimestamp: BigInt(
                            Clock.getTimeInSeconds() + 120
                        )
                    }
                );
            expect(
                await joiner.p2pInstance.p2pSigner.topUpBalance(
                    pendingPrepared.confirmation,
                    pendingPrepared.expectedSnapshotHash,
                    pendingPrepared.expectedForkId
                )
            ).to.equal(false);
            let pendingRevert: unknown;
            try {
                await joiner.p2pInstance.stateChannelManagerContract.topUpBalance.staticCall(
                    pendingPrepared.confirmation,
                    pendingPrepared.expectedSnapshotHash,
                    pendingPrepared.expectedForkId
                );
                expect.fail("expected the disputed fork to refuse the top-up");
            } catch (error) {
                pendingRevert = error;
            }
            expect(
                tryDecodeCustomError(pendingRevert)?.errorDescription.name
            ).to.equal("RaceConditionJoinChannelForkDisputed");
            // both refusals left the channel's deposits untouched
            expect(
                BigInt(
                    (await h.channelManager.getChannelBalance(h.channelId))
                        .totalDeposits.amount
                )
            ).to.equal(depositsBefore);

            await h.dispute.resolveDisputeWait({
                forkId: originalForkId,
                honestPeerIndices: remainingPeerIndices,
                assertMaliciousRemoved: false
            });
            await waitFor(async () => {
                const snapshot = await h.channelManager.getStateSnapshot(
                    h.channelId
                );
                return snapshot.forkId !== originalForkId;
            }, h.event.protocolEventTimeoutMs());

            const union = await h
                .control(h.getPeer(1))
                .query.getOnChainParticipantUnion()
                .request({ timeoutMs: h.event.hostExecTimeoutMs() });
            expect(new Set(union).size).to.equal(union.length);
            expect(union).to.include(joiner.address);
            expect(union).to.include(existingParticipant.address);
            expect(
                BigInt(
                    (await h.channelManager.getChannelBalance(h.channelId))
                        .totalDeposits.amount
                )
            ).to.equal(depositsBefore);
            expect(
                await h.control(existingParticipant).query.getStatus().request()
            ).to.equal(Status.PARTICIPATING);
            expect(
                await h.control(joiner).query.getStatus().request()
            ).to.equal(Status.PARTICIPATING);
        });

        it("a top-up guarded by a snapshot the chain never had: the chain refuses that guard, the top-up lands once with a fresh confirmation, and no peer is punished", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(2, 1);
            const participant = h.getPeer(0);
            const prepared =
                await participant.p2pInstance.p2pSigner.collectJoinChannelConfirmation(
                    {
                        participant: participant.address,
                        channelId: h.channelId,
                        balance: { amount: 50n, data: "0x00" },
                        deadlineTimestamp: BigInt(
                            Clock.getTimeInSeconds() + 120
                        )
                    }
                );

            const wrongPin = `0x${"77".repeat(32)}`;
            const depositsBefore = await readChannelTotalDeposits(h);
            expectDecodedError(
                await rejectionOf(
                    participant.p2pInstance.stateChannelManagerContract.topUpBalance.staticCall(
                        prepared.confirmation,
                        wrongPin,
                        prepared.expectedForkId
                    )
                ),
                "RaceConditionJoinChannelSnapshotMismatch",
                "the chain refuses the wrong guard"
            );

            expect(
                await participant.p2pInstance.p2pSigner.topUpBalance(
                    prepared.confirmation,
                    wrongPin,
                    prepared.expectedForkId
                )
            ).to.equal(true);
            expect(
                (await readChannelTotalDeposits(h)) - depositsBefore
            ).to.equal(50n);
            await expectNoPeerPunished(h, [0, 1]);
            const state = await h.execOnHost(
                participant,
                async (sm) => ({
                    status: sm.status,
                    isDisposed: sm.isDisposed
                }),
                {}
            );
            expect(state.status).to.equal(Status.PARTICIPATING);
            expect(state.isDisposed).to.equal(false);
            expect(await readTrackedJoin(h, participant)).to.equal(null);
        });
    });
});
