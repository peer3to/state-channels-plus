import StateSnapshot from "@/models/StateSnapshot";
import {
    EARLY_TIMEOUT_RECHECK_REASON,
    MISMATCH_TIMEOUT_RECHECK_REASON
} from "@/stateManager/chainFallback/ParticipantTimeoutService";
import { Status } from "@/types";
import {
    DisputeFraudProofType,
    FraudProofType,
    toSolidityDisputeFraudProofType,
    toSolidityFraudProofType
} from "@/types/sol-enums";
import type { Hash } from "@/types/types";
import { Codec, hash, sleep, Type } from "@/utils";
import { config } from "@/utils/config";
import { withGasHeadroom } from "@/utils/gas";
import { disputeOnHostObserved } from "@test/fixtures/AtomicDisputeSubmissionStaging";
import {
    type DrainedBalance,
    drainNativeBalance,
    stageInboundBlockedExit
} from "@test/fixtures/BotConnectionFixesStaging";
import { chainAcceptsDisputeProof } from "@test/fixtures/ChainProofVerdict";
import {
    BLOCK_READ_STUB_FAILURE,
    REPLAY_GAS_READ_STUB_FAILURE
} from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { assertDisputeAdmissionRefuses } from "@test/fixtures/DisputeAdmissionStaging";
import { recordAuditorDisputeRequests } from "@test/fixtures/DisputeAuditStaging";
import {
    constructDisputeAgainstStoredBlocks,
    stageUnfinalizedTail,
    uploadOwnDispute
} from "@test/fixtures/DisputeProofTrimStaging";
import {
    assertDisputeRefreshPolicy,
    assertBackgroundDisputeFailure,
    assertInboundHeadMovedDuringUpload,
    assertInboundRefusalAtOwnAnchor,
    assertInboundRefusalOfKillCarryingDispute,
    assertInboundRetryRefusedAtSameHead
} from "@test/fixtures/DisputeRefreshStaging";
import { assertDisputedForkDoesNotSign } from "@test/fixtures/DisputeSigningStaging";
import {
    assertAdmittedBlockPrecedesDispute,
    assertBlockWorkAfterDisputeRollback
} from "@test/fixtures/DisputeSigningStaging";
import {
    holdReductions,
    killedDisputeLogs,
    latestProofBlock,
    waitPastKillPeriod
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    MISMATCH_TIMEOUT_ERROR,
    mismatchRefusalArgs
} from "@test/fixtures/EarlyTimeoutRetryStaging";
import {
    committedDisputes,
    killAndDisputeStoredDispute,
    waitForCommittedDisputeOf
} from "@test/fixtures/EvidenceComparisonStaging";
import { killAgainInsideKillPeriod } from "@test/fixtures/ExpiredWindowStaging";
import { stageOutboundAroundAnchor } from "@test/fixtures/HistoricSyncStaging";
import {
    runKillSentAfterKillPeriod,
    runKillWithApplyRace,
    runKillWithUnrecognizedApplyFailure
} from "@test/fixtures/KillDisputeApplyStaging";
import { constructDisputeCountingProofBuilds } from "@test/fixtures/LatestStateProofStaging";
import {
    disputeAboveMilestoneBound,
    disputeAtSizeCap
} from "@test/fixtures/OwnDisputeBoundStaging";
import { constructOwnDispute } from "@test/fixtures/OwnDisputeConstruction";
import { runTimeoutRefusedWithPendingJoin } from "@test/fixtures/PendingJoinRetryStaging";
import {
    findCarrier,
    stagePrunedGenuineInbound,
    storeForgedInboundProof,
    storeForgedInboundProofAboveHead
} from "@test/fixtures/PrunedInboundStaging";
import { assertRefusalAfterLiveForkSwitch } from "@test/fixtures/ReductionForkSwitchStaging";
import {
    DISPUTE_RESEND_TASK,
    holdDisputeResends,
    hostBlockSpanMs,
    recordLogs,
    resendKillInLastBlock
} from "@test/fixtures/RefusedSubmissionStaging";
import {
    disputeOnHost,
    disputeThenKillRecordingReads,
    disputeWithScaledEstimate,
    disputeWithDoubleSignProof,
    killAndDisputeTimeoutCalldataRefutationWithScaledEstimate,
    killAndDisputeWithScaledEstimate,
    killStateProofChallengeWithScaledEstimate,
    killStoredDisputeOnHost,
    killTimeoutCalldataRefutationWithScaledEstimate,
    killWithScaledEstimate,
    stageUnkilledTimeoutCalldataDispute
} from "@test/fixtures/ReplayGasLimitStaging";
import { killStoredDispute } from "@test/fixtures/StoredDisputeKillStaging";
import {
    stageChainPastGenesis,
    storeWrongGenesisProof,
    storeWrongGenesisProofAndConstruct
} from "@test/fixtures/WrongGenesisPastGenesisStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

/** The bundle sender's refusal to send a call the chain just refused. */
const REPEATED_CALL_FAILURE =
    "dispute - the next attempt would repeat a call the chain refused";
/** The bundle sender's log of a transaction the node refused at submission. */
const REFUSED_AT_SUBMISSION =
    "dispute: the node refused the transaction at submission";
/** Its log of a resend, after a mined failure, the node refused at submission. */
const RESEND_REFUSED_AT_SUBMISSION =
    "dispute: the node refused the resend at submission";
/** The manager's wait of one block before it sends a refused submission again. */
/** The manager's error when a refused kill's period ends before the next block. */
const KILL_PERIOD_ENDED =
    "dispute: the kill period ended while the node refused the kill";
/** The manager's info when a kill has nothing left to send. */
const NOTHING_OUTSTANDING = "no kill: nothing of it is outstanding";

describe("Unit: DisputeManager", function () {
    it("dispute admission refuses a changed fork before construction", async function () {
        await assertDisputeAdmissionRefuses(TestSession.getHarness());
    });
    it("inline background fraud dispute reports an unexpected recovery error to top-level handling", async function () {
        const h = TestSession.getHarness();
        await assertBackgroundDisputeFailure(h, false);
        await TestSession.expectFirstDetachedError({
            includes: "authoritative slash read failed",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        await TestSession.settleDetached({
            expectedErrorIncludes: "authoritative slash read failed"
        });
    });
    it("worker background fraud dispute reports an unexpected recovery error to top-level handling", async function () {
        const h = TestSession.getHarness();
        await assertBackgroundDisputeFailure(h, true);
        await TestSession.expectFirstDetachedError({
            includes: "authoritative slash read failed",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        await TestSession.settleDetached({
            expectedErrorIncludes: "authoritative slash read failed"
        });
    });
    it("a live fork change during a refused upload prevents obsolete recovery and re-entry", async function () {
        await assertRefusalAfterLiveForkSwitch(TestSession.getHarness());
    });
    it("a refused contribution does not turn an already removed on-chain slash into a reason", async function () {
        await assertDisputeRefreshPolicy(
            TestSession.getHarness(),
            "ineligible"
        );
    });

    it("an existing-window refusal with no new slashes stops after one attempt", async function () {
        await assertDisputeRefreshPolicy(TestSession.getHarness(), "empty");
    });
    it("repeated existing-window refusals with unchanged slashes do not spin", async function () {
        await assertDisputeRefreshPolicy(TestSession.getHarness(), "repeat");
    });
    it("concurrent existing-window refusals release the dispute mutex before recovery", async function () {
        await assertDisputeRefreshPolicy(
            TestSession.getHarness(),
            "concurrent"
        );
    });
    it("a failed authoritative slash read remains visible after marker rollback", async function () {
        await assertDisputeRefreshPolicy(
            TestSession.getHarness(),
            "read-failure"
        );
    });
    it("an unrelated upload error does not enter slash recovery", async function () {
        await assertDisputeRefreshPolicy(TestSession.getHarness(), "unrelated");
    });

    it("authoring already admitted finishes before a dispute task captures its state", async function () {
        await assertAdmittedBlockPrecedesDispute(
            TestSession.getHarness(),
            "authoring"
        );
    });
    it("a block admitted to commit finishes before a dispute task captures its state", async function () {
        await assertAdmittedBlockPrecedesDispute(
            TestSession.getHarness(),
            "commit"
        );
    });
    it("a counter-signature already requested finishes before a dispute task captures its state", async function () {
        await assertAdmittedBlockPrecedesDispute(
            TestSession.getHarness(),
            "signature"
        );
    });
    it("a refused dispute reopens own-turn authoring before a retry", async function () {
        await assertBlockWorkAfterDisputeRollback(
            TestSession.getHarness(),
            true
        );
    });
    it("a refused dispute reopens counter-signing before a retry", async function () {
        await assertBlockWorkAfterDisputeRollback(
            TestSession.getHarness(),
            false
        );
    });
    it("a non-timeout dispute refused as a predecessor mismatch contradicts our input → fatal: one upload, no rebuilt dispute, no mismatch recheck, and the proof stays frozen", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        const peer = h.getPeer(0);
        await h.control(peer).dispute.setForceExit(true).request();
        const tasks = await h.rpcStub.recordScheduledTasks(peer.index);
        const recorder = await h.rpcStub.recordDisputeSubmissions(peer.index, {
            failWith: {
                customError: MISMATCH_TIMEOUT_ERROR,
                customErrorArgs: mismatchRefusalArgs(ZeroAddress, 0, {
                    expectedPosted: false,
                    foundPosted: true
                }),
                at: "send",
                times: 1
            }
        });
        try {
            const result = await disputeOnHostObserved(
                h,
                peer,
                h.activeForkId!
            );
            expect(result.error).to.include(MISMATCH_TIMEOUT_ERROR);
            expect(result.disputed).to.equal(true);
            expect(result.stopped).to.equal(true);
            const submissions = await recorder.submissions();
            expect(submissions).to.have.length(1);
            expect(
                Codec.decode(submissions[0].encodedDispute, Type.Dispute).input
                    .timeout.participant
            ).to.equal(ZeroAddress);
            expect(
                (await tasks.tasks()).filter((task) =>
                    task.taskName.startsWith(MISMATCH_TIMEOUT_RECHECK_REASON)
                )
            ).to.have.length(0);
            await TestSession.settleDetached({
                expectedErrorIncludes: MISMATCH_TIMEOUT_ERROR
            });
        } finally {
            await recorder.restore();
            await tasks.restore();
        }
    });
    it("our own dispute whose state proof has a milestone above the chain's block bound → fatal before upload: nothing is uploaded", async function () {
        const outcome = await disputeAboveMilestoneBound(
            TestSession.getHarness()
        );
        expect(outcome.error).to.include("above the bound of");
        await TestSession.settleDetached({
            expectedErrorIncludes: "above the bound of"
        });
        expect(outcome.uploads).to.equal(0);
    });

    it("our own encoded dispute is one word above the size cap → fatal before upload: nothing is uploaded", async function () {
        const outcome = await disputeAtSizeCap(TestSession.getHarness(), {
            wordsAboveCap: 1
        });
        expect(outcome.error).to.include(
            `our encoded dispute is ${outcome.size} bytes, above the chain's cap`
        );
        await TestSession.settleDetached({
            expectedErrorIncludes: "above the chain's cap"
        });
        expect(outcome.sentSizes).to.deep.equal([]);
        expect(outcome.commitments).to.equal(0);
    });

    it("our own encoded dispute is exactly at the size cap → it is uploaded and lands", async function () {
        const outcome = await disputeAtSizeCap(TestSession.getHarness(), {
            wordsAboveCap: 0
        });
        expect(outcome.error).to.equal("");
        expect(outcome.sentSizes).to.deep.equal([outcome.size]);
        expect(outcome.commitments).to.equal(1);
    });

    describe("constructDispute", function () {
        it("successor fork: the ancestor fork's slash, also one a kill lands first, is not listed", async function () {
            const h = TestSession.getHarness();
            const { newForkId, maliciousPeerIndices, honestPeerIndices } =
                await h.scenario.fourPeersDisputeResolution();
            const removed = h.getPeer(maliciousPeerIndices[0]!).address;

            const { dispute } = await constructOwnDispute(
                h,
                h.getPeer(honestPeerIndices[0]!),
                newForkId,
                { expectedSlashes: [removed] }
            );
            expect(await h.query.onChainSlashedParticipants()).to.include(
                removed
            );
            expect(dispute.input.onChainSlashes).to.not.include(removed);
        });
        it("successor fork while the chain anchor is still on the parent fork (no successor snapshot posted) → the dispute built on the successor is accepted by an honest auditor, and the chain accepts its proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(4, 2);
            await h.assert.sync.peersInSyncWait();
            // A peer whose reduction is mined adopts the reduced fork on chain
            // at once; parked, the chain anchor stays on the parent fork. The
            // parked posts are sent once the test is done.
            const adoptionHolds = [];
            for (const peer of h.peers)
                adoptionHolds.push(
                    await h.rpcStub.holdSnapshotPostSend(peer.index, {
                        adoptionOnly: true
                    })
                );
            try {
                const { newForkId, honestPeerIndices } =
                    await h.scenario.disputeWithReduction({
                        maliciousPeerIndex: (await h.query.getNextPeerToWrite())
                            .index
                    });
                const [disputerIndex, auditorIndex] = honestPeerIndices;
                await h.transition.fromHonestPeersOnly((c) => c.add(1));
                expect(
                    StateSnapshot.from(
                        await h.channelManager.getStateSnapshot(h.channelId)
                    ).forkID,
                    "the chain anchor is on the parent fork"
                ).to.not.equal(newForkId);

                const { dispute, auditingData } =
                    await h.dispute.fetchConstructedDispute(
                        disputerIndex!,
                        newForkId
                    );
                expect(dispute.input.forkId).to.equal(newForkId);
                expect(
                    await chainAcceptsDisputeProof(
                        h.channelManager,
                        dispute,
                        auditingData
                    )
                ).to.equal(true);
                // Conditional admission supplies a reason, never an exception to proof validation.
                dispute.input.requireExistingDisputeWindow = true;
                dispute.postedAuditingData = true;
                const run = await h.dispute.auditDispute(
                    auditorIndex!,
                    dispute,
                    auditingData
                );
                expect(run).to.include({ outcome: "returned", isValid: true });
                expect(run.disputeFraudProofCount).to.equal(0);
            } finally {
                await Promise.all(adoptionHolds.map((hold) => hold.release()));
            }
        });
        it("healthy fork → well-formed dispute, the chain accepts its proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3); // fully-signed -> milestone proof
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const { dispute, auditingData, fraudProofs } =
                await constructOwnDispute(h, peer, forkId);

            expect(
                await chainAcceptsDisputeProof(
                    h.channelManager,
                    dispute,
                    auditingData
                )
            ).to.equal(true);
            expect(dispute.input.forkId).to.equal(forkId);
            expect(dispute.input.channelId).to.equal(h.channelId);
            expect(dispute.input.disputer).to.equal(peer.address);
            // no faults staged -> nothing to slash, latest is final -> no calldata
            expect(fraudProofs).to.deep.equal([]);
            expect(dispute.postedAuditingData).to.equal(false);
            // no timeout planted -> empty timeout struct (getEmptyTimeoutStruct)
            expect(dispute.input.timeout.participant).to.equal(ZeroAddress);
        });

        it("no block produced yet → the dispute's proof is block zero alone and pins the genesis snapshot", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0); // channel open, nothing written
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const { dispute, auditingData, fraudProofs } =
                await constructOwnDispute(h, peer, forkId);
            const { input } = dispute;
            const query = h.control(peer).query;
            const genesis = Codec.decode(
                (await h
                    .control(peer)
                    .dispute.getGenesisSnapshotStruct(forkId)
                    .request())!.encodedSnapshot,
                Type.StateSnapshot
            );

            // block zero is the fork's genesis block: a proof is never empty
            expect(
                (await query.getNextBlockHeight(forkId).request()) - 1
            ).to.equal(0);
            expect(
                await chainAcceptsDisputeProof(
                    h.channelManager,
                    dispute,
                    auditingData
                )
            ).to.equal(true);
            expect(
                input.stateProof.milestones.map(
                    (milestone) => milestone.blockConfirmations.length
                )
            ).to.deep.equal([1]);
            expect(fraudProofs).to.deep.equal([]);
            // the head is genesis -> the dispute pins the genesis snapshot
            expect(input.latestStateSnapshotHash).to.equal(
                StateSnapshot.from(genesis).hash
            );
            expect(input.timeout.participant).to.equal(ZeroAddress);
            expect(Number(input.timeout.blockHeight)).to.equal(0);
            expect(input.selfRemoval).to.equal(false);
            expect(input.onChainSlashes).to.deep.equal([]);
            // the channel-open join already left an inbound head - the dispute
            // copies it verbatim rather than defaulting to zero
            expect(input.latestInboundMessageBlockHash).to.equal(
                await query.getLatestInboundMessageHash().request()
            );
            expect(Number(input.lastInboundMessageBlockHeight)).to.equal(
                await query.getInboundLatestHeight().request()
            );
        });

        it("a fork reduced past a lagging inbound store head → the auditing data still matches what an auditor recomputes", async function () {
            const h = TestSession.getHarness();
            const lagging = 3;
            const attacker = 1;
            await h.scenario.preDisputeSetup({
                peerCount: 4,
                timeConfig: { evidenceTime: 12 }
            });

            // held after the channel-open inbound block landed -> the lagging
            // peer keeps that block as its store head and learns nothing after it
            const held = await h.rpcStub.holdInboundMessageEvents(lagging);
            // only the final dispute's event reduces here: an ordinary
            // reduction recovers the missed inbound run from the chain logs,
            // and the held handler would lose it again
            await h.rpcStub.holdReductionRace(lagging);
            // no block consumes the top-up -> only the reduced genesis moves the
            // inbound head
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(0).address,
                observePeerIndices: [0, 1, 2]
            });
            // the final dispute posts its inbound run: the lagging peer
            // installs the reduced genesis from it, and stores none of it
            const submitted = await h.dispute.submitFinalDispute({
                maliciousPeerIndex: attacker,
                finalAuthorPeerIndex: 0,
                isAuditingDataPosted: true
            });
            const { newForkId } =
                await h.dispute.resolveFinalDispute(submitted);

            const disputer = h.control(h.getPeer(lagging));
            const genesis = Codec.decode(
                (await disputer.dispute
                    .getGenesisSnapshotStruct(newForkId)
                    .request())!.encodedSnapshot,
                Type.StateSnapshot
            );
            const storedHead = await disputer.query
                .getLatestInboundMessageHash()
                .request();
            const storedHeight = await disputer.query
                .getInboundLatestHeight()
                .request();

            // premise - a non-empty store head, strictly below the inbound head
            // the new fork's genesis snapshot sits on. an empty store hides the
            // divergence: both bounds yield []
            expect(await held.heldCount()).to.be.greaterThan(0);
            expect(storedHead).to.not.equal(null);
            expect(storedHeight).to.equal(1);
            expect(
                Number(genesis.snapshotData.latestInboundMessageBlockHeight)
            ).to.equal(2);

            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(lagging, newForkId);
            // the anchor is the pinned snapshot's inbound head, not the stale
            // store head: no provable fraud
            expect(
                await h.channelManager.isDisputeInboundHashValid.staticCall(
                    dispute
                )
            ).to.equal(true);
            expect(
                Number(dispute.input.lastInboundMessageBlockHeight)
            ).to.equal(
                Number(
                    auditingData.latestStateSnapshot.snapshotData
                        .latestInboundMessageBlockHeight
                )
            );
            const statedInboundHash = dispute.input
                .latestInboundMessageBlockHash as Hash;
            expect(statedInboundHash).to.equal(
                genesis.snapshotData.latestInboundMessageBlockHash
            );
            // a proof is never empty: its tip is block zero or above
            const proofHeight = latestProofBlock(dispute).height;

            // a synced auditor recomputes from the hash the dispute states
            const audited = await h
                .control(h.getPeer(0))
                .dispute.buildOwnAuditingData(newForkId, proofHeight, {
                    disputeLatestInboundMessageBlockHash: statedInboundHash
                })
                .request();
            expect(hash(audited.encodedAuditingData)).to.equal(
                dispute.input.disputeAuditingDataHash
            );

            // An unbounded read also refuses to start below the pinned
            // snapshot head, so it produces the same complete bytes.
            const unbounded = await disputer.dispute
                .buildOwnAuditingData(newForkId, proofHeight)
                .request();
            expect(hash(unbounded.encodedAuditingData)).to.equal(
                dispute.input.disputeAuditingDataHash
            );
        });

        it("a peer behind the head → constructDispute builds a complete dispute over what it has", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            await h.network.blacklistAndDisconnectPeer(2); // peer 2 misses blocks 1..2
            await h.transition.advanceState({ count: 2, waitForPeers: [0, 1] });
            const forkId = h.activeForkId!;

            const peer = h.getPeer(2);
            const { dispute, auditingData } = await constructOwnDispute(
                h,
                peer,
                forkId
            );

            expect(
                await chainAcceptsDisputeProof(
                    h.channelManager,
                    dispute,
                    auditingData
                )
            ).to.equal(true);
            // behind the peers that kept writing, yet still self-consistent
            expect(latestProofBlock(dispute).height).to.be.lessThan(2);
        });

        it("constructDispute reads its maintained proof once and the chain accepts the dispute", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            await h.transition.advanceState({ count: 2 });
            const r = await constructDisputeCountingProofBuilds(h, 0);
            expect(r.builds).to.equal(1);
            expect(r.otherBuilds).to.equal(0);
            expect(r.verified).to.equal(true);
        });

        it("an unfinalized tail above the final point, both other participants authoring its blocks → the dispute proof's last milestone carries no confirmation signature (every required signer authors a block of the run), while the stored blocks keep theirs; the chain walks the proof and accepts its latest state", async function () {
            const h = TestSession.getHarness();
            const { disputer, second, silent } = await stageUnfinalizedTail(
                h,
                2
            );
            const r = await constructDisputeAgainstStoredBlocks(h, disputer);

            const [final, ...tail] = r.proved;
            const participants = h.peers.map((peer) => peer.address);
            // premise - the silent writer authored the final block, then the
            // two-block unfinalized tail by the other two, each tail block
            // stored with its other writer's signature (and its author's own)
            expect(tail.map((block) => block.height)).to.deep.equal([
                final.height + 1,
                final.height + 2
            ]);
            expect([final, ...tail].map((block) => block.author)).to.deep.equal(
                [silent.address, disputer.address, second.address]
            );
            expect(
                r.stored
                    .slice(1)
                    .map(
                        (block) =>
                            block.signers.filter(
                                (signer) => signer !== block.author
                            ).length
                    )
            ).to.deep.equal([1, 1]);
            expect(
                r.stored[0].signers,
                "premise - the stored final block keeps every other participant's confirmation"
            ).to.deep.equal(
                participants
                    .filter((address) => address !== final.author)
                    .sort()
            );
            expect(
                r.proved.map((block) => block.signers),
                "every run block linked by its author's signature alone: the run's authors are every required signer"
            ).to.deep.equal([[], [], []]);
            expect(r.isWalked).to.equal(true);
            expect(r.isLatestStateCorrect).to.equal(true);
        });

        it("an unfinalized one-block tail above the final point → the final block's confirmation by the tail block's author is dropped (its author signature counts) and the other participant's is kept; the tail block carries none, the stored blocks keep theirs; the chain walks the proof and accepts its latest state", async function () {
            const h = TestSession.getHarness();
            const { disputer, second, silent } = await stageUnfinalizedTail(
                h,
                2,
                1
            );
            const r = await constructDisputeAgainstStoredBlocks(h, disputer);

            const [final, ...tail] = r.proved;
            // premise - the silent writer authored the final block, the
            // disputer the one tail block above it, and the stored final
            // block holds both other participants' confirmations
            expect(
                [final, ...tail].map((block) => ({
                    height: block.height,
                    author: block.author
                }))
            ).to.deep.equal([
                { height: final.height, author: silent.address },
                { height: final.height + 1, author: disputer.address }
            ]);
            expect(r.stored[0].signers).to.deep.equal(
                [disputer.address, second.address].sort()
            );
            expect(
                r.stored.map((block) => block.height),
                "the stored blocks are the proof's heights"
            ).to.deep.equal([final.height, final.height + 1]);
            expect(
                r.stored[1].signers.filter(
                    (signer) => signer !== disputer.address
                ),
                "the stored tail block keeps the second participant's confirmation"
            ).to.deep.equal([second.address]);
            expect(
                r.proved.map((block) => block.signers),
                "the final block keeps only the confirmation of the participant authoring no run block"
            ).to.deep.equal([[second.address], []]);
            expect(r.isWalked).to.equal(true);
            expect(r.isLatestStateCorrect).to.equal(true);
        });

        it("no final point above the genesis, an unfinalized tail → the dispute proof's single run carries no confirmation signature while the stored tail blocks keep theirs; the chain walks the proof and accepts its latest state", async function () {
            const h = TestSession.getHarness();
            const { disputer } = await stageUnfinalizedTail(h, 0);
            const r = await constructDisputeAgainstStoredBlocks(h, disputer);

            // premise - one run: block zero, then the two tail blocks
            expect(r.milestoneCount).to.equal(1);
            expect(r.proved.map((block) => block.height)).to.deep.equal([
                0, 1, 2
            ]);
            expect(
                r.stored
                    .slice(1)
                    .map(
                        (block) =>
                            block.signers.filter(
                                (signer) => signer !== block.author
                            ).length
                    )
            ).to.deep.equal([1, 1]);
            expect(r.proved.map((block) => block.signers)).to.deep.equal([
                [],
                [],
                []
            ]);
            expect(r.isWalked).to.equal(true);
            expect(r.isLatestStateCorrect).to.equal(true);
        });

        it("a dispute over an unfinalized tail whose blocks both other participants author uploads with its trimmed proof → committed on chain with no confirmation signature on any run block (the run's authors are every required signer)", async function () {
            const h = TestSession.getHarness();
            const { disputer, second } = await stageUnfinalizedTail(h, 2);
            const r = await uploadOwnDispute(h, disputer, second);

            expect(r.submittedSignatureCounts).to.deep.equal([0, 0, 0]);
            expect(r.committedSignatureCounts).to.deep.equal([0, 0, 0]);
        });

        it("latest block final → the dispute's last milestone is that block with its required signatures alone; sent without calldata and committed on chain", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3); // fully-signed latest -> final
            const disputer = h.getPeer(0);
            const r = await constructDisputeAgainstStoredBlocks(h, disputer);
            expect(r.proved).to.have.length(1);
            expect(r.proved[0].signers).to.deep.equal(
                h.peers
                    .map((peer) => peer.address)
                    .filter((address) => address !== r.proved[0].author)
                    .sort()
            );
            expect(r.postedAuditingData).to.equal(false);

            const upload = await uploadOwnDispute(h, disputer, h.getPeer(1));
            expect(upload.method).to.equal("uploadDispute");
            expect(upload.committedSignatureCounts).to.deep.equal([2]);
        });

        it("a participant has a stored fraud proof → constructDispute bundles it + marks them slashed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2); // blocks 1..2 above block zero, next = 3
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const offender = await h.byzantine.storeInvalidTransitionFraudProof(
                observer.index
            );

            const { dispute, fraudProofs } = await constructOwnDispute(
                h,
                observer,
                forkId
            );

            expect(fraudProofs).to.have.length(1);
            expect(dispute.input.onChainSlashes).to.include(offender.address);
        });

        // the proof lost the race to a snapshot -> on chain it would revert the whole multicall
        it("stored forged-inbound proof whose inbound block is the snapshot's inbound head → constructDispute leaves it out, author not marked slashed", async function () {
            const h = TestSession.getHarness();
            const { prunedInbound, forkId, carrier } =
                await stagePrunedGenuineInbound();
            const observer = h.getPeer(1);

            const { author, storedCount } = await storeForgedInboundProof(
                h,
                observer,
                carrier.hash,
                Number(prunedInbound.blockHeight)
            );
            const { dispute, fraudProofs } = await constructOwnDispute(
                h,
                observer,
                forkId
            );

            expect(storedCount).to.equal(1);
            expect(fraudProofs).to.deep.equal([]);
            expect(dispute.input.onChainSlashes).to.not.include(author);
        });

        it("stored forged-inbound proof above the snapshot's inbound head → constructDispute bundles it, author marked slashed", async function () {
            const h = TestSession.getHarness();
            const { prunedInbound, forkId } = await stagePrunedGenuineInbound();
            const { author, observer } =
                await storeForgedInboundProofAboveHead(prunedInbound);

            const { dispute, fraudProofs } = await constructOwnDispute(
                h,
                observer,
                forkId
            );

            expect(fraudProofs).to.have.length(1);
            expect(dispute.input.onChainSlashes).to.include(author);
        });

        // a stale proof stored first must not hide a later valid one
        it("stale forged-inbound proof stored before a valid proof against the same author → constructDispute applies the valid one", async function () {
            const h = TestSession.getHarness();
            const { prunedInbound, forkId, carrier } =
                await stagePrunedGenuineInbound();
            const author = h.peers.find((p) => p.address === carrier.author)!;
            const observer = h.peers.find((p) => p.index !== author.index)!;
            // premise - the wrong-leader proof needs an author whose turn it is not
            expect((await h.query.getNextPeerToWrite()).index).to.not.equal(
                author.index
            );
            await storeForgedInboundProof(
                h,
                observer,
                carrier.hash,
                Number(prunedInbound.blockHeight)
            );
            await h.byzantine.storeInvalidTransitionFraudProof(observer.index, {
                offenderIndex: author.index
            });

            const { dispute, fraudProofs } = await constructOwnDispute(
                h,
                observer,
                forkId
            );

            expect(
                await h.execOnHost(
                    observer,
                    (sm, args) =>
                        sm.storage.fraudProofs.getFraudProofsForParticipant(
                            args.author
                        ).length,
                    { author: author.address }
                )
            ).to.equal(2);
            expect(fraudProofs.map((proof) => proof.proofType)).to.deep.equal([
                toSolidityFraudProofType(
                    FraudProofType.BlockInvalidStateTransition
                )
            ]);
            expect(dispute.input.onChainSlashes).to.include(author.address);
        });

        // the chain still holds the cited block above the head -> applying the proof would slash us
        it("stored forged-inbound proof citing a genuine inbound block still held above the head → constructDispute leaves it out", async function () {
            const h = TestSession.getHarness();
            const { forkId } = await stagePrunedGenuineInbound();
            const observer = h.getPeer(1);
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(0).address
            });
            const topUpHash = await h
                .control(observer)
                .query.getLatestInboundMessageHash()
                .request();
            // the next block consumes the top-up; it stays retained as the
            // final point (a later final block would prune it)
            await h.transition.advanceState({
                count: 1,
                waitForFinalization: true
            });
            const topUp = await findCarrier(forkId, String(topUpHash));

            const topUpBlock = Codec.decode(
                (await h
                    .control(observer)
                    .query.getInboundMessageBlock(topUpHash!)
                    .request())!.encodedMessageBlock,
                Type.MessageBlock
            );
            const { author, storedCount } = await storeForgedInboundProof(
                h,
                observer,
                topUp.hash,
                Number(topUpBlock.blockHeight)
            );
            const { dispute, fraudProofs } = await constructOwnDispute(
                h,
                observer,
                forkId
            );

            expect(storedCount).to.equal(1);
            expect(fraudProofs).to.deep.equal([]);
            expect(dispute.input.onChainSlashes).to.not.include(author);
        });

        it("latest block final by everyone → postedAuditingData false", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3); // fully-signed latest -> final
            const forkId = h.activeForkId!;

            const { dispute } = await constructOwnDispute(
                h,
                h.getPeer(0),
                forkId
            );

            expect(dispute.postedAuditingData).to.equal(false);
        });

        it("unfinalized inbound join at the head → postedAuditingData true (calldata needed)", async function () {
            const h = TestSession.getHarness();
            // a pending inbound join leaves the head not-final-by-everyone, so
            // the last milestone isn't final -> auditing data must be posted
            await h.scenario.preDisputeSetupCalldataPath();
            const forkId = h.activeForkId!;

            const { dispute } = await constructOwnDispute(
                h,
                h.getPeer(0),
                forkId
            );

            expect(dispute.postedAuditingData).to.equal(true);
        });

        it("a fresh timeout planted for the next writer → carried into dispute.input.timeout", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const nextWriter = await h
                .control(peer)
                .query.getNextToWrite()
                .request();
            await h
                .control(peer)
                .dispute.plantFreshTimeout(forkId, nextWriter)
                .request();

            const { dispute } = await constructOwnDispute(h, peer, forkId);

            expect(dispute.input.timeout.participant).to.equal(nextWriter);
        });
        it("a stored timeout at a height a later accepted block passed → the next dispute carries no timeout, drops it, and no auditor kills it", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            for (const p of h.peers)
                await h.rpcStub.suppressTimeoutCheck(p.index);
            const nextWriter = await h
                .control(peer)
                .query.getNextToWrite()
                .request();
            // left stored at height 3, as after a failed timeout upload
            await h
                .control(peer)
                .dispute.plantFreshTimeout(forkId, nextWriter)
                .request();
            await h.transition.advanceState();
            // the dropped timeout leaves no reason: a self-removal is one
            await h.control(peer).dispute.setForceExit(true).request();
            const probe = await h.rpcStub.recordDisputeSubmissions(peer.index);
            try {
                await h.execOnHost(
                    peer,
                    (sm, args) => sm.disputeManager.dispute(args.forkId),
                    { forkId },
                    { timeoutMs: h.event.hostExecTimeoutMs() }
                );

                const [submission] = await probe.submissions();
                const dispute = Codec.decode(
                    submission.encodedDispute,
                    Type.Dispute
                );
                expect(dispute.input.timeout.participant).to.equal(ZeroAddress);
                expect(
                    await h.control(peer).query.getTimeout(forkId).request()
                ).to.equal(null);
                const run = await h.dispute.auditDispute(
                    1,
                    dispute,
                    submission.encodedAuditingData
                        ? Codec.decode(
                              submission.encodedAuditingData,
                              Type.DisputeAuditingData
                          )
                        : undefined
                );
                expect(run.storedProof?.disputeFraudProofType).to.not.equal(
                    DisputeFraudProofType.TimeoutNotLinkedToLatestState
                );
                expect(run.disputeFraudProofCount).to.equal(0);
            } finally {
                await probe.restore();
            }
        });

        it("a stored timeout above the proof's next height → not attached and kept stored", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const nextWriter = await h
                .control(peer)
                .query.getNextToWrite()
                .request();

            await h.execOnHost(
                peer,
                (sm, args) => {
                    // stored for height 4, as when block 3 lands during the
                    // construction that read height 2 as latest
                    sm.storage.timeout.storeTimeout(args.forkId, {
                        participant: args.nextWriter,
                        blockHeight: 4n,
                        minTimeStamp: 0n,
                        isForced: false,
                        previousBlockProducer: args.zero,
                        previousBlockProducerPostedCalldata: false,
                        participantSignatureOnPreviousBlock: "0x"
                    });
                    return true;
                },
                { forkId, nextWriter, zero: ZeroAddress }
            );

            const { dispute } = await constructOwnDispute(h, peer, forkId);
            expect(dispute.input.timeout.participant).to.equal(ZeroAddress);
            expect(
                await h.execOnHost(
                    peer,
                    (sm, args) =>
                        Number(
                            sm.storage.timeout.getTimeout(args.forkId)
                                ?.blockHeight ?? -1
                        ),
                    { forkId }
                )
            ).to.equal(4);
        });

        // the chain no longer judges a WrongGenesis proof once it holds the fork past genesis
        it("stored WrongGenesis proof while the chain holds the fork past genesis → constructDispute leaves it out and drops it, author not marked slashed", async function () {
            const h = TestSession.getHarness();
            const { forkId } = await stageChainPastGenesis(h);
            const r = await storeWrongGenesisProofAndConstruct(
                h,
                h.getPeer(1),
                forkId
            );
            expect(r.stored).to.equal(true);
            // the refused proof is not kept for a later retry
            expect(r.storedAfter).to.equal(false);
            expect(r.fraudProofCount).to.equal(0);
            expect(r.authorMarkedSlashed).to.equal(false);
        });

        it("stored WrongGenesis proof while the chain still holds the genesis → constructDispute bundles it, author marked slashed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const r = await storeWrongGenesisProofAndConstruct(
                h,
                h.getPeer(1),
                h.activeForkId!
            );
            expect(r.stored).to.equal(true);
            expect(r.storedAfter).to.equal(true);
            expect(r.fraudProofCount).to.equal(1);
            expect(r.authorMarkedSlashed).to.equal(true);
        });

        // the chain answers an invalid proof by slashing its sender
        it("stored WrongGenesis proof whose block one its named author did not sign → the chain's simulation slashes the sender, not the address the proof names: constructDispute leaves it out and drops it, and nobody is slashed on chain", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;
            const observer = h.getPeer(1);
            const slashedBefore = await h.query.onChainSlashedParticipants();

            const r = await storeWrongGenesisProofAndConstruct(
                h,
                observer,
                forkId,
                { author: h.getPeer(0), signer: h.getPeer(2) }
            );

            expect(r.stored).to.equal(true);
            // the refused proof is not kept for a later retry
            expect(r.storedAfter).to.equal(false);
            expect(r.fraudProofCount).to.equal(0);
            expect(r.authorMarkedSlashed).to.equal(false);
            expect(await h.query.onChainSlashedParticipants()).to.deep.equal(
                slashedBefore
            );
        });

        // the proof was the dispute's only reason -> construction drops it and nothing is left to send
        it("WrongGenesis proof stored, then the chain passes genesis before dispute() → the proof is left out, the dispute has no reason and is not sent, nobody slashed", async function () {
            const h = TestSession.getHarness();
            const { forkId } = await stageChainPastGenesis(h);
            const slashedBefore = await h.query.onChainSlashedParticipants();
            const observer = h.getPeer(1);
            const probe = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { forward: true }
            );

            await storeWrongGenesisProof(h, observer, forkId);
            const r = await disputeOnHostObserved(h, observer, forkId);

            // plan "A submission requires a dispute reason": without the
            // proof and with no known window nothing is sent
            expect(r.error).to.equal(null);
            expect(await probe.submissions()).to.deep.equal([]);
            expect(r.disputed).to.equal(false);
            expect(await h.query.onChainSlashedParticipants()).to.deep.equal(
                slashedBefore
            );
        });
    });

    describe("auditing data", function () {
        it("own fully-synced fork proof → one milestoneSnapshot per proof milestone", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3); // fully-signed -> milestone proof

            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);

            const proofMilestoneCount =
                dispute.input.stateProof.milestones.length;
            expect(proofMilestoneCount).to.be.greaterThan(0);
            expect(auditingData.milestoneSnapshots.length).to.equal(
                proofMilestoneCount
            );
        });

        it("the chain anchor holds the fork's first outbound block and a later exit sits above it → the outbound run is only the block above the anchor, the chain accepts the dispute", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor, remaining } =
                await stageOutboundAroundAnchor(h, { finalBlocks: 2 });
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(remaining[0], forkId);
            expect(
                auditingData.outboundMessageBlocks.map((block) => ({
                    previousBlockHash: block.previousBlockHash,
                    blockHeight: Number(block.blockHeight)
                }))
            ).to.deep.equal([
                {
                    previousBlockHash: anchor.latestOutboundMessageBlockHash,
                    blockHeight: 2
                }
            ]);
            expect(
                await chainAcceptsDisputeProof(
                    h.channelManager,
                    dispute,
                    auditingData
                )
            ).to.equal(true);
        });

        // the inbound run the dispute names is rebuilt from the auditor's own
        // store, so an auditor that never received the log has to recover it
        describe("inbound run", function () {
            /**
             * A settled-path dispute from `disputerIndex` whose stated inbound
             * head the lagging peer does not hold. Returns what an auditor needs
             * to recompute the run.
             */
            const stageStatedInboundHead = async (
                h: ReturnType<typeof TestSession.getHarness>,
                laggingIndex: number,
                disputerIndex: number
            ) => {
                await h.join.forceInboundJoinWait({
                    participant: h.getPeer(disputerIndex).address,
                    observePeerIndices: h.peers
                        .map((peer) => peer.index)
                        .filter((index) => index !== laggingIndex)
                });
                const forkId = h.activeForkId!;
                const { encodedDispute } = await h
                    .control(h.getPeer(disputerIndex))
                    .dispute.constructDispute(forkId)
                    .request();
                const dispute = Codec.decode(encodedDispute, Type.Dispute);
                const statedInboundHash = dispute.input
                    .latestInboundMessageBlockHash as Hash;
                // premise - the lagging peer cannot walk to the stated head
                expect(
                    await h
                        .control(h.getPeer(laggingIndex))
                        .query.getInboundMessageBlock(statedInboundHash)
                        .request()
                ).to.equal(null);
                return {
                    forkId,
                    dispute,
                    statedInboundHash,
                    // a proof is never empty: its tip is block zero or above
                    proofHeight: latestProofBlock(dispute).height
                };
            };

            it("recoverable gap → complete, and the hash still agrees with the disputer's", async function () {
                const h = TestSession.getHarness();
                await h.setup(3);
                await h.lifecycle.openChannel();
                const lagging = 2;
                const dropped = await h.rpcStub.dropInboundMessageLogs(lagging);
                const { forkId, dispute, statedInboundHash, proofHeight } =
                    await stageStatedInboundHead(h, lagging, 0);
                await dropped.waitUntilDropped();

                const audited = await h
                    .control(h.getPeer(lagging))
                    .dispute.buildOwnAuditingData(forkId, proofHeight, {
                        disputeLatestInboundMessageBlockHash: statedInboundHash
                    })
                    .request();

                // recovery restores the agreement, not just liveness
                expect(hash(audited.encodedAuditingData)).to.equal(
                    dispute.input.disputeAuditingDataHash
                );
                await dropped.release();
            });

            it("unrecoverable gap → the auditing-data build throws", async function () {
                const h = TestSession.getHarness();
                await h.setup(3);
                await h.lifecycle.openChannel();
                const lagging = 2;
                // the handler is held, so the recovery's re-dispatch is lost too
                const held = await h.rpcStub.holdInboundMessageEvents(lagging);
                const { forkId, statedInboundHash, proofHeight } =
                    await stageStatedInboundHead(h, lagging, 0);

                const failure = await h
                    .control(h.getPeer(lagging))
                    .dispute.buildOwnAuditingData(forkId, proofHeight, {
                        disputeLatestInboundMessageBlockHash: statedInboundHash
                    })
                    .request()
                    .then(
                        () => null,
                        (error: unknown) =>
                            error instanceof Error
                                ? error.message
                                : String(error)
                    );

                // missing own data is fatal: no partial auditing data
                expect(failure).to.contain(
                    "the inbound run is unavailable after event recovery"
                );
                await held.release({ replay: false });
            });

            it("own head above an unrecoverable mid-gap → our dispute fails fatally with the missing inbound run, not a storage throw", async function () {
                const h = TestSession.getHarness();
                await h.setup(3);
                await h.lifecycle.openChannel();
                const lagging = 2;
                const forkId = h.activeForkId!;
                // exactly one log is lost, so the next one lands and moves the
                // store head above the hole
                const dropped = await h.rpcStub.dropInboundMessageLogs(
                    lagging,
                    {
                        dropCount: 1
                    }
                );
                for (const participantIndex of [0, 1]) {
                    await h.join.forceInboundJoinWait({
                        participant: h.getPeer(participantIndex).address,
                        observePeerIndices: [0, 1]
                    });
                }
                await dropped.waitUntilDropped();

                const laggingCtl = h.control(h.getPeer(lagging));
                await laggingCtl.stub.stubHideChainLogs().request();
                const r = await disputeOnHostObserved(
                    h,
                    h.getPeer(lagging),
                    forkId
                );
                await laggingCtl.stub.restoreChainLogQueries().request();

                // premise - the head moved even though a log below it is missing
                expect(
                    await laggingCtl.query
                        .getLatestInboundMessageHash()
                        .request()
                ).to.not.equal(null);
                // the auditing-data build names the missing run, and not the
                // storage walk's throw
                expect(r.error).to.contain(
                    "the inbound run is unavailable after event recovery"
                );
                expect(r.error).to.not.contain("not found in storage");
                await TestSession.settleDetached({
                    expectedErrorIncludes:
                        "the inbound run is unavailable after event recovery"
                });
                await dropped.release();
            });

            it("own head above a recoverable mid-gap → the self-removal dispute names that head, recovers the missing block and lands on chain", async function () {
                const h = TestSession.getHarness();
                await h.setup(3);
                await h.lifecycle.openChannel();
                const lagging = 2;
                const forkId = h.activeForkId!;
                // exactly one log is lost, so the next one lands and moves the
                // store head above the hole
                const dropped = await h.rpcStub.dropInboundMessageLogs(
                    lagging,
                    {
                        dropCount: 1
                    }
                );
                await h.join.forceInboundJoinWait({
                    participant: h.getPeer(0).address,
                    observePeerIndices: [0, 1]
                });
                await dropped.waitUntilDropped();
                await h.join.forceInboundJoinWait({
                    participant: h.getPeer(1).address,
                    observePeerIndices: [0, 1, lagging]
                });
                const observedInboundHead =
                    await h.query.getLatestInboundMessageHash(0);
                const laggingCtl = h.control(h.getPeer(lagging));
                const storedHead = await laggingCtl.query
                    .getLatestInboundMessageHash()
                    .request();
                const before = await h.execOnHost(h.getPeer(lagging), (sm) => ({
                    missingBlockHash:
                        sm.storage.inboundMessages.tryGetMessageBlocksInRange()
                            .missingBlockHash ?? null
                }));
                // premise - the head is the one the other peers hold, above a
                // block this peer never received
                expect(storedHead).to.equal(observedInboundHead);
                expect(before.missingBlockHash).to.not.equal(null);

                const started = await laggingCtl.dispute
                    .startSelfRemovalDispute(forkId)
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
                expect(started).to.equal(true);
                const committed = await waitForCommittedDisputeOf(
                    h,
                    0,
                    h.getPeer(lagging).address
                );

                expect(committed.input.latestInboundMessageBlockHash).to.equal(
                    observedInboundHead
                );
                // the run was recovered from the base layer, not skipped
                expect(
                    await laggingCtl.query
                        .getInboundMessageBlock(before.missingBlockHash!)
                        .request()
                ).to.not.equal(null);
                await dropped.release();
            });
        });

        it("the genesis proof (block zero alone) → latest state snapshot is the genesis", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0); // no produced block -> block zero alone
            const forkId = h.activeForkId!;
            const ctl = h.control(h.getPeer(0));

            const built = await ctl.dispute
                .buildOwnAuditingData(forkId, 0)
                .request();
            const stateProof = Codec.decode(
                built.encodedStateProof,
                Type.StateProof
            );
            const auditingData = Codec.decode(
                built.encodedAuditingData,
                Type.DisputeAuditingData
            );
            const genesis = Codec.decode(
                (await ctl.dispute.getGenesisSnapshotStruct(forkId).request())!
                    .encodedSnapshot,
                Type.StateSnapshot
            );

            // a proof is never empty: block zero alone commits the genesis
            expect(stateProof.milestones.length).to.equal(1);
            expect(stateProof.milestones[0].blockConfirmations).to.have.length(
                1
            );
            expect(
                auditingData.latestStateSnapshot.snapshotData
                    .stateMachineStateHash
            ).to.equal(genesis.snapshotData.stateMachineStateHash);
        });
    });

    // the four submission branches dispute() picks between: fraud-proof or not
    // (one bundle of independent calls or a bare upload) x calldata or not (which upload). the uploads
    // are recorded instead of sent - a real one posts an on-chain dispute
    // against a healthy fork and derails the session; the e2e dispute flows
    // cover the sends for real.
    describe("dispute → submission branch", function () {
        it("no fraud proof, settled fork → uploadDispute alone", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3); // fully-signed head -> no calldata
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // a self-removal is the dispute's own reason: a dispute without
            // one is never sent
            await h.control(peer).dispute.setForceExit(true).request();

            const probe = await h.rpcStub.recordDisputeSubmissions(peer.index);
            const replayReads = await h.rpcStub.recordReplayGasReads(
                peer.index
            );
            const disputed = await h.execOnHost(
                peer,
                async (sm, args) => {
                    await sm.disputeManager.dispute(args.forkId);
                    return sm.storage.disputes.didIDispute(args.forkId);
                },
                { forkId },
                {
                    timeoutMs: h.event.hostExecTimeoutMs()
                }
            );

            const [submission] = await probe.submissions();
            expect(submission.method).to.equal("uploadDispute");
            expect(submission.encodedAuditingData).to.equal(null);
            // the chain's estimate with the signer's headroom
            expect(submission.gasLimit).to.not.equal(null);
            // Without a fraud proof nothing is replayed: no requirement read.
            expect(await replayReads.reads()).to.deep.equal([]);
            expect(submission.waited).to.equal(true);
            const dispute = Codec.decode(
                submission.encodedDispute,
                Type.Dispute
            );
            expect(dispute.input.forkId).to.equal(forkId);
            expect(dispute.input.disputer).to.equal(peer.address);
            expect(dispute.postedAuditingData).to.equal(false);
            expect(disputed).to.equal(true);
            expect(
                h.event.getEventCallCount(peer.index, "onInitiatingDispute")
            ).to.equal(1);
        });

        it("no fraud proof, unfinalized fork → uploadDisputeWithCalldata alone", async function () {
            const h = TestSession.getHarness();
            // a pending inbound join leaves the head not-final-by-everyone
            await h.scenario.preDisputeSetupCalldataPath();
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // a self-removal is the dispute's own reason: a dispute without
            // one is never sent
            await h.control(peer).dispute.setForceExit(true).request();

            const probe = await h.rpcStub.recordDisputeSubmissions(peer.index);
            const replayReads = await h.rpcStub.recordReplayGasReads(
                peer.index
            );
            const disputed = await h.execOnHost(
                peer,
                async (sm, args) => {
                    await sm.disputeManager.dispute(args.forkId);
                    return sm.storage.disputes.didIDispute(args.forkId);
                },
                { forkId },
                {
                    timeoutMs: h.event.hostExecTimeoutMs()
                }
            );

            const [submission] = await probe.submissions();
            expect(submission.method).to.equal("uploadDisputeWithCalldata");
            // the chain's estimate with the signer's headroom
            expect(submission.gasLimit).to.not.equal(null);
            // Without a fraud proof nothing is replayed: no requirement read.
            expect(await replayReads.reads()).to.deep.equal([]);
            expect(submission.waited).to.equal(true);
            const dispute = Codec.decode(
                submission.encodedDispute,
                Type.Dispute
            );
            expect(dispute.postedAuditingData).to.equal(true);
            // the auditing data uploaded is the one the dispute commits to
            expect(hash(submission.encodedAuditingData!)).to.equal(
                dispute.input.disputeAuditingDataHash
            );
            expect(disputed).to.equal(true);
            expect(
                h.event.getEventCallCount(peer.index, "onInitiatingDispute")
            ).to.equal(1);
        });

        it("a fraud proof, settled fork → independent calls applyFraudProofs + uploadDispute", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const offender = await h.byzantine.storeInvalidTransitionFraudProof(
                peer.index
            );

            const probe = await h.rpcStub.recordDisputeSubmissions(peer.index);
            const disputed = await h.execOnHost(
                peer,
                async (sm, args) => {
                    await sm.disputeManager.dispute(args.forkId);
                    return sm.storage.disputes.didIDispute(args.forkId);
                },
                { forkId },
                {
                    timeoutMs: h.event.hostExecTimeoutMs()
                }
            );

            const [submission] = await probe.submissions();
            expect(submission.method).to.equal("multicallIndependent");
            // A fraud-proof replay is funded upfront: estimate plus the
            // manager's replay requirement.
            expect(
                BigInt(submission.gasLimit!) >
                    (await h.channelManager.getStateTransitionReplayGas())
            ).to.equal(true);
            expect(submission.innerMethods).to.deep.equal([
                "applyFraudProofs",
                "uploadDispute"
            ]);
            expect(submission.fraudProofParticipants).to.deep.equal([
                offender.address
            ]);
            expect(submission.encodedAuditingData).to.equal(null);
            expect(submission.waited).to.equal(true);
            const dispute = Codec.decode(
                submission.encodedDispute,
                Type.Dispute
            );
            expect(dispute.postedAuditingData).to.equal(false);
            expect(disputed).to.equal(true);
            expect(
                h.event.getEventCallCount(peer.index, "onInitiatingDispute")
            ).to.equal(1);
        });

        it("a fraud proof, unfinalized fork → independent calls applyFraudProofs + uploadDisputeWithCalldata", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const offender = await h.byzantine.storeInvalidTransitionFraudProof(
                peer.index
            );

            const probe = await h.rpcStub.recordDisputeSubmissions(peer.index);
            const disputed = await h.execOnHost(
                peer,
                async (sm, args) => {
                    await sm.disputeManager.dispute(args.forkId);
                    return sm.storage.disputes.didIDispute(args.forkId);
                },
                { forkId },
                {
                    timeoutMs: h.event.hostExecTimeoutMs()
                }
            );

            const [submission] = await probe.submissions();
            expect(submission.method).to.equal("multicallIndependent");
            // A fraud-proof replay is funded upfront: estimate plus the
            // manager's replay requirement.
            expect(
                BigInt(submission.gasLimit!) >
                    (await h.channelManager.getStateTransitionReplayGas())
            ).to.equal(true);
            expect(submission.innerMethods).to.deep.equal([
                "applyFraudProofs",
                "uploadDisputeWithCalldata"
            ]);
            expect(submission.fraudProofParticipants).to.deep.equal([
                offender.address
            ]);
            expect(submission.waited).to.equal(true);
            const dispute = Codec.decode(
                submission.encodedDispute,
                Type.Dispute
            );
            expect(dispute.postedAuditingData).to.equal(true);
            expect(hash(submission.encodedAuditingData!)).to.equal(
                dispute.input.disputeAuditingDataHash
            );
            expect(disputed).to.equal(true);
            expect(
                h.event.getEventCallCount(peer.index, "onInitiatingDispute")
            ).to.equal(1);
        });
    });

    // how dispute() reacts to a failing upload. the failures are injected at the
    // contract boundary as the real 4-byte custom-error revert data, so the
    // SDK's own decoder + handler table decide the outcome.
    describe("dispute → upload failure policy", function () {
        // FIND-CALLDATA-1-SZ02TK: the node refuses an upload it will not admit
        it("an upload the node refuses at submission, the disputer unable to pay its fee, is logged and not fatal and is disputed again on the next block; once the disputer can pay, its dispute is committed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const writer = await h
                .control(h.getPeer(0))
                .query.getNextToWrite()
                .request();
            const [disputer, observer] = h.peers.filter(
                (peer) => peer.address !== writer
            );
            // only the disputer answers the silent writer
            for (const peer of h.peers)
                if (peer.index !== disputer.index)
                    await h.rpcStub.suppressTimeoutCheck(peer.index);
            const logs = await recordLogs(h, disputer, ["disputeManager"]);
            const tasks = await h.rpcStub.recordScheduledTasks(disputer.index);
            let drained: DrainedBalance | undefined;
            try {
                drained = await drainNativeBalance(h, disputer);
                await waitFor(
                    async () => (await logs.count(REFUSED_AT_SUBMISSION)) >= 2,
                    h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    })
                );
                const [refusal] = (await logs.entries()).filter(
                    (entry) => entry.message === REFUSED_AT_SUBMISSION
                );
                expect(JSON.stringify(refusal.meta)).to.match(
                    /insufficient funds|enough funds/
                );
                expect(
                    (await tasks.tasks()).find(
                        (task) => task.taskName === DISPUTE_RESEND_TASK
                    )?.delayMs
                ).to.equal(await hostBlockSpanMs(h, disputer));
                expect(observer.eventSpies.onDisputeCommitted?.called).to.equal(
                    false
                );
                expect(TestSession.getFirstDetachedError()).to.equal(undefined);

                await drained.refund();
                await waitForCommittedDisputeOf(
                    h,
                    observer.index,
                    disputer.address
                );
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await drained?.refund();
                await tasks.restore();
                await logs.restore();
            }
        });

        it("a lone upload mined without revert data whose resend the node refuses at submission, the disputer unable to pay its fee, is logged and not fatal: the marker rolls back and the fork is disputed again on the next block; once the disputer can pay, its dispute is committed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const writer = await h
                .control(h.getPeer(0))
                .query.getNextToWrite()
                .request();
            const [disputer, observer] = h.peers.filter(
                (peer) => peer.address !== writer
            );
            // only the disputer answers the silent writer
            for (const peer of h.peers)
                if (peer.index !== disputer.index)
                    await h.rpcStub.suppressTimeoutCheck(peer.index);
            const logs = await recordLogs(h, disputer, ["disputeManager"]);
            // the first upload fails at its wait without revert data and its
            // replay passes, so tryHandleEvmError resends it; later uploads
            // are real
            const submissions = await h.rpcStub.recordDisputeSubmissions(
                disputer.index,
                {
                    forward: true,
                    failWith: {
                        at: "wait",
                        message: "upload mined without revert data",
                        times: 1,
                        preflightPasses: true
                    }
                }
            );
            let drained: DrainedBalance | undefined;
            try {
                drained = await drainNativeBalance(h, disputer);
                // the first upload was never broadcast: the first refusal is
                // the resend's. A refusal of the next block's upload follows
                // only once the marker rolled back
                await waitFor(
                    async () =>
                        (await logs.count(RESEND_REFUSED_AT_SUBMISSION)) >= 1 &&
                        (await logs.count(REFUSED_AT_SUBMISSION)) >= 1,
                    h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    })
                );
                const [first] = await submissions.submissions();
                expect(first.method).to.match(/^uploadDispute/);
                const [refusal] = (await logs.entries()).filter(
                    (entry) => entry.message === RESEND_REFUSED_AT_SUBMISSION
                );
                expect(JSON.stringify(refusal.meta)).to.match(
                    /insufficient funds|enough funds/
                );
                expect(observer.eventSpies.onDisputeCommitted?.called).to.equal(
                    false
                );
                expect(TestSession.getFirstDetachedError()).to.equal(undefined);

                await drained.refund();
                await waitForCommittedDisputeOf(
                    h,
                    observer.index,
                    disputer.address
                );
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await drained?.refund();
                await submissions.restore();
                await logs.restore();
            }
        });

        it("a second dispute of the fork while the resend of its upload refused at submission waits joins that resend and sends nothing of its own; once the disputer can pay, the one resend commits the dispute for both: no repeated-call fatal", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            const writer = await h
                .control(h.getPeer(0))
                .query.getNextToWrite()
                .request();
            const [disputer, observer] = h.peers.filter(
                (peer) => peer.address !== writer
            );
            // only the disputer answers the silent writer
            for (const peer of h.peers)
                if (peer.index !== disputer.index)
                    await h.rpcStub.suppressTimeoutCheck(peer.index);
            const logs = await recordLogs(h, disputer, ["disputeManager"]);
            // the resend waits until the test runs it
            const tasks = await holdDisputeResends(h, disputer);
            let drained: DrainedBalance | undefined;
            try {
                drained = await drainNativeBalance(h, disputer);
                await waitFor(
                    async () => (await logs.count(REFUSED_AT_SUBMISSION)) >= 1,
                    h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    })
                );
                await waitFor(
                    async () => (await tasks.resends()) === 1,
                    h.event.protocolEventTimeoutMs()
                );
                const refused = await logs.count(REFUSED_AT_SUBMISSION);
                // dispute() returns once the resend it joined settled
                const second = disputeOnHost(h, disputer.index, forkId);
                // absence window: an upload of its own would be refused by now
                await sleep(2 * (await hostBlockSpanMs(h, disputer)));
                expect(await logs.count(REFUSED_AT_SUBMISSION)).to.equal(
                    refused
                );
                expect(await tasks.resends()).to.equal(1);
                expect(TestSession.getFirstDetachedError()).to.equal(undefined);

                await drained.refund();
                expect(await tasks.runSuppressed()).to.equal(1);
                await second;
                await waitForCommittedDisputeOf(
                    h,
                    observer.index,
                    disputer.address
                );
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
                expect(
                    committedDisputes(h, observer.index, forkId).filter(
                        ({ input }) => input.disputer === disputer.address
                    )
                ).to.have.length(1);
            } finally {
                await drained?.refund();
                await tasks.restore();
                await logs.restore();
            }
        });

        it("a kill-and-dispute bundle the node refuses at submission, the auditor unable to pay its fee, is logged and not fatal and sent again on the next block, the kill still with the upload; once the auditor can pay, the spammer is slashed and the auditor's dispute is committed", async function () {
            const h = TestSession.getHarness();
            // the defaults' ratio: a resend after chainFallbackTime misses the kill period
            const { killer, spammer, forkId } =
                await h.scenario.stageUnkilledSpamDispute({
                    timeConfig: { evidenceTime: 20, chainFallbackTime: 20 }
                });
            const observer = h.peers.find(
                (peer) =>
                    peer.index !== killer.index && peer.index !== spammer.index
            )!;
            const logs = await recordLogs(h, killer, ["disputeManager"]);
            const tasks = await h.rpcStub.recordScheduledTasks(killer.index);
            // a kill sent without our upload is recorded; the real one runs
            const loneKills = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index
            );
            let drained: DrainedBalance | undefined;
            try {
                drained = await drainNativeBalance(h, killer);
                // dispute() returns once its resend settled
                const killed = killAndDisputeStoredDispute(
                    h,
                    killer.index,
                    spammer.address,
                    forkId
                );
                await waitFor(
                    async () => (await logs.count(REFUSED_AT_SUBMISSION)) >= 2,
                    h.event.protocolEventTimeoutMs()
                );
                expect(
                    (await tasks.tasks()).find(
                        (task) => task.taskName === DISPUTE_RESEND_TASK
                    )?.delayMs
                ).to.equal(await hostBlockSpanMs(h, killer));
                expect(
                    await h.query.onChainSlashedParticipants()
                ).to.not.include(spammer.address);
                expect(TestSession.getFirstDetachedError()).to.equal(undefined);

                await drained.refund();
                expect((await killed).rejected).to.equal("");
                expect(await h.query.onChainSlashedParticipants()).to.include(
                    spammer.address
                );
                await waitForCommittedDisputeOf(
                    h,
                    observer.index,
                    killer.address
                );
                expect(await loneKills.applies()).to.deep.equal([]);
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await drained?.refund();
                await loneKills.restore();
                await tasks.restore();
                await logs.restore();
            }
        });

        it("ErrorCantParticipateInDispute while the chain still lists this participant → its dispute is required and refused: fatal, one upload", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            await h.control(peer).dispute.setForceExit(true).request();
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                peer.index,
                {
                    failWith: {
                        customError: "ErrorCantParticipateInDispute",
                        at: "send"
                    }
                }
            );

            const r = await disputeOnHostObserved(h, peer, forkId);

            expect(r.error).to.include("ErrorCantParticipateInDispute");
            expect(await uploads.submissions()).to.have.length(1);
            expect(await h.control(peer).query.getStatus().request()).to.equal(
                Status.PARTICIPATING
            );
            await TestSession.settleDetached({
                expectedErrorIncludes: "ErrorCantParticipateInDispute"
            });
        });

        it("a view behind the chain's anchor (a leaver whose latest block the remaining participants' exit snapshot passed) → dispute() resolves with no upload and the fork stays undisputed", async function () {
            const h = TestSession.getHarness();
            const {
                leaver,
                remainingPeerIndices,
                disputes,
                includeInboundAgain
            } = await stageInboundBlockedExit(h);
            const forkId = h.activeForkId!;
            // blind to gossip: the leaver stays behind the posted snapshot
            const restoreConfirmations =
                await h.rpcStub.dropNetworkConfirmations(leaver.index);
            // its membership check parks: the exit stays pending, the fork active
            const membershipReads = h.control(leaver).stub;
            await membershipReads.recordChainMembershipReads(true).request();
            try {
                await includeInboundAgain();
                await h.transition.advanceState({
                    waitForPeers: remainingPeerIndices,
                    waitForFinalization: true
                });
                await h.transition.postSnapshot({ peerIndex: 0 });
                await waitFor(
                    async () =>
                        !(
                            await h.query.getOnChainStateSnapshot()
                        ).snapshotData.participants.includes(leaver.address),
                    h.event.protocolEventTimeoutMs()
                );
                const anchorHeight = Number(
                    (await h.channelManager.getStateSnapshot(h.channelId))
                        .blockHeight
                );

                const r = await h.execOnHost(
                    leaver,
                    async (sm, args) => {
                        const latestHeight =
                            sm.stateProof.getNextBlockHeight(args.forkId) - 1;
                        const isActive = sm.isActiveFork(args.forkId);
                        await sm.disputeManager.dispute(args.forkId);
                        return {
                            latestHeight,
                            isActive,
                            disputed: sm.storage.disputes.didIDispute(
                                args.forkId
                            )
                        };
                    },
                    { forkId },
                    { timeoutMs: h.event.hostExecTimeoutMs() }
                );

                // staging: admitted on the active fork, below the anchor
                expect(r.isActive).to.equal(true);
                expect(r.latestHeight).to.be.lessThan(anchorHeight);
                expect(r.disputed).to.equal(false);
                expect(await disputes.submissions()).to.deep.equal([]);
            } finally {
                await membershipReads.restoreChainMembershipReads().request();
                await restoreConfirmations();
            }
        });

        it("an inbound block landing after construction refuses the upload → the retry loads the inbound run and lands at the chain's head", async function () {
            await assertInboundHeadMovedDuringUpload(
                TestSession.getHarness(),
                "recoverable"
            );
        });

        it("an inbound block landing after construction refuses the upload and the run cannot be loaded → the dispute fails fatally, its landed fraud proof stays", async function () {
            await assertInboundHeadMovedDuringUpload(
                TestSession.getHarness(),
                "unrecoverable"
            );
        });

        it("a retry refused again at the same chain inbound head → fatal, no third upload", async function () {
            await assertInboundRetryRefusedAtSameHead(TestSession.getHarness());
        });

        it("an inbound refusal naming the dispute's own anchor as the chain head → fatal, no retry", async function () {
            await assertInboundRefusalAtOwnAnchor(TestSession.getHarness());
        });

        it("an inbound refusal of a kill-carrying dispute → the kill of the refused bundle lands, and the retry uploads our dispute alone and lands", async function () {
            await assertInboundRefusalOfKillCarryingDispute(
                TestSession.getHarness()
            );
        });

        it("RaceConditionDisputeTimeoutWindowCreatedTooEarly → the refused timeout is dropped with no recheck; with no other reason nothing more is sent and the marker is reset", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            for (const { index } of h.peers)
                await h.rpcStub.suppressTimeoutCheck(index);
            await h
                .control(peer)
                .dispute.plantFreshTimeout(
                    forkId,
                    await h.control(peer).query.getNextToWrite().request()
                )
                .request();
            const scheduled = await h.rpcStub.recordScheduledTasks(peer.index);

            // the send lands but the window predates the timeout deadline, so
            // the revert surfaces from tx.wait()
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                peer.index,
                {
                    failWith: {
                        customError:
                            "RaceConditionDisputeTimeoutWindowCreatedTooEarly",
                        at: "wait"
                    }
                }
            );

            expect(await disputeOnHostObserved(h, peer, forkId)).to.deep.equal({
                error: null,
                disputed: false,
                stopped: false
            });
            expect(await uploads.submissions()).to.have.length(1);
            expect(
                await h.control(peer).query.getTimeout(forkId).request()
            ).to.equal(null);
            expect(
                (await scheduled.tasks()).filter((task) =>
                    task.taskName.startsWith(EARLY_TIMEOUT_RECHECK_REASON)
                )
            ).to.deep.equal([]);
            await scheduled.restore();
        });

        it("the chain passes genesis while a WrongGenesis proof and the dispute that lists its slash are in flight → the chain refuses the proof (RaceConditionBlockHeightTooOld) and the upload (RaceConditionOnChainSlashes); one rebuilt dispute without the proof is sent and lands", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            const forkId = h.activeForkId!;
            await h.transition.advanceState({
                count: 1,
                waitForFinalization: true
            });
            for (const { index } of h.peers) {
                await h.rpcStub.suppressTimeoutCheck(index);
                await h.rpcStub.holdReductionRace(index);
            }
            await h.dispute.suppressDisputeInitiation([0, 2]);
            const observer = h.getPeer(1);
            // a reason of its own that outlives the proof
            await h.control(observer).dispute.setForceExit(true).request();
            const author = await storeWrongGenesisProof(h, observer, forkId);
            const probe = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { hold: true, forward: true }
            );

            const attempt = disputeOnHostObserved(h, observer, forkId);
            await probe.waitUntilHeld();
            await h.transition.postSnapshot({ peerIndex: 0 });
            await waitFor(
                async () =>
                    Number(
                        (await h.channelManager.getStateSnapshot(h.channelId))
                            .blockHeight
                    ) === 1,
                h.event.protocolEventTimeoutMs()
            );
            await probe.release();

            expect(await attempt).to.deep.equal({
                error: null,
                disputed: true,
                stopped: true
            });
            const [refused, rebuilt, ...rest] = await probe.submissions();
            expect(rest).to.deep.equal([]);
            expect(refused.innerMethods[0]).to.equal("applyFraudProofs");
            expect(refused.revert?.name).to.equal(
                "RaceConditionOnChainSlashes"
            );
            const listedSlashes = (submission: { encodedDispute: string }) =>
                Codec.decode(submission.encodedDispute, Type.Dispute).input
                    .onChainSlashes;
            expect(listedSlashes(refused)).to.deep.equal([author]);
            expect(rebuilt.fraudProofParticipants).to.deep.equal([]);
            expect(listedSlashes(rebuilt)).to.deep.equal([]);
            expect(rebuilt.waited).to.equal(true);
            expect(await h.query.onChainSlashedParticipants()).to.deep.equal(
                []
            );
            await probe.restore();
        });

        it("RaceConditionDisputeTimeoutCalldataPosted → the refused timeout is dropped and the posted block the freeze held queued is stored, with no recheck", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const writer = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            // the other participant must not gossip its copy to the observer
            await h.byzantine.stubBroadcast(1);
            // no timeout check runs -> only the unfreeze can run the block
            await h.rpcStub.suppressTimeoutCheck(observer.index);
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                {
                    hold: true,
                    failWith: {
                        customError:
                            "RaceConditionDisputeTimeoutCalldataPosted",
                        at: "send",
                        times: 1
                    }
                }
            );
            try {
                // the plain timeout upload holds the marker while the post lands
                const refused = h
                    .control(observer)
                    .stub.startTimeoutConstruction(writer, 3)
                    .request({ timeoutMs: h.event.hostExecTimeoutMs() });
                await recorder.waitUntilHeld();
                h.event.resetEventSpies();
                const { authored } =
                    await h.transition.postNextBlockOnlyOnChainWait({
                        observerIndex: observer.index
                    });
                // the handler finished: its ingest met the frozen fork
                await h.event.waitUntilEventOccurs(
                    "onBlockCalldataPosted",
                    undefined,
                    [observer.index]
                );
                const isQueued = () =>
                    h
                        .control(observer)
                        .query.isBlockQueued(authored.hash)
                        .request();
                const isStored = async () =>
                    (await h
                        .control(observer)
                        .query.getBlockByHash(authored.hash)
                        .request()) !== null;
                // the frozen fork's queue holds the posted block
                expect(await isQueued()).to.equal(true);
                expect(await isStored()).to.equal(false);
                expect(
                    await h.control(observer).query.getTimeout(forkId).request()
                ).to.deep.equal({ isForced: false, participant: writer });

                await recorder.release();
                await refused;
                expect(
                    await h.control(observer).query.getTimeout(forkId).request()
                ).to.equal(null);
                // the unfreeze resumes the queue. Timeout checks are suppressed
                // and any chain redelivery is seconds away, so this short
                // bound is the attribution.
                await waitFor(isStored, 3000);
                const timeouts = (await recorder.submissions()).map(
                    (submission) =>
                        Codec.decode(submission.encodedDispute, Type.Dispute)
                            .input.timeout
                );
                expect(timeouts.map((t) => t.isForced)).to.deep.equal([false]);
                expect(
                    (await tasks.tasks()).filter(
                        (task) =>
                            task.taskName.startsWith(
                                EARLY_TIMEOUT_RECHECK_REASON
                            ) ||
                            task.taskName.startsWith(
                                "timeoutParticipantAfterPostedBlockRejected"
                            )
                    )
                ).to.deep.equal([]);
            } finally {
                await recorder.release();
                await recorder.restore();
                await tasks.restore();
            }
        });

        it("the writer posts while the plain timeout upload is in flight and a JOIN is pending → the chain refuses the timeout, and the retry lands at once for the JOIN, without a timeout and without the posted block", async function () {
            const { uploads, own, forkId, bob, hidden } =
                await runTimeoutRefusedWithPendingJoin(
                    TestSession.getHarness()
                );

            expect(uploads).to.have.length(2);
            expect(uploads[0].revert?.name).to.equal(
                "RaceConditionDisputeTimeoutCalldataPosted"
            );
            expect(uploads[0].timeout).to.include({ isForced: false });
            expect(uploads[1].revert).to.equal(null);
            expect(uploads[1].timeout.participant).to.equal(ZeroAddress);
            // a reason of its own: the pending JOIN
            expect(own.input.requireExistingDisputeWindow).to.equal(false);
            expect(own.input.forkId).to.equal(forkId);
            expect(own.input.disputer).to.equal(bob.address);
            expect(latestProofBlock(own).height).to.equal(hidden.height - 1);
        });

        it("an upload the evidence period closed on while a posted block lands → the attempt ends quietly and the posted block the freeze held queued is stored", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const writer = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            // the other participant must not gossip its copy to the observer
            await h.byzantine.stubBroadcast(1);
            // no timeout check runs -> only the unfreeze can run the block
            await h.rpcStub.suppressTimeoutCheck(observer.index);
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                {
                    hold: true,
                    failWith: {
                        customError:
                            "RaceConditionDisputeEvidencePeriodExpired",
                        at: "send",
                        times: 1
                    }
                }
            );
            try {
                const refused = h
                    .control(observer)
                    .stub.startTimeoutConstruction(writer, 3)
                    .request({ timeoutMs: h.event.hostExecTimeoutMs() });
                await recorder.waitUntilHeld();
                h.event.resetEventSpies();
                const { authored } =
                    await h.transition.postNextBlockOnlyOnChainWait({
                        observerIndex: observer.index
                    });
                // the handler finished: its ingest met the frozen fork
                await h.event.waitUntilEventOccurs(
                    "onBlockCalldataPosted",
                    undefined,
                    [observer.index]
                );
                const isQueued = () =>
                    h
                        .control(observer)
                        .query.isBlockQueued(authored.hash)
                        .request();
                const isStored = async () =>
                    (await h
                        .control(observer)
                        .query.getBlockByHash(authored.hash)
                        .request()) !== null;
                // the frozen fork's queue holds the posted block
                expect(await isQueued()).to.equal(true);
                expect(await isStored()).to.equal(false);

                await recorder.release();
                await refused;
                // the unfreeze resumes the queue. Timeout checks are suppressed
                // and any chain redelivery is seconds away, so this short
                // bound is the attribution.
                await waitFor(isStored, 3000);
                expect(
                    (await tasks.tasks()).filter(
                        (task) =>
                            task.taskName.startsWith(
                                EARLY_TIMEOUT_RECHECK_REASON
                            ) ||
                            task.taskName.startsWith(
                                "timeoutParticipantAfterPostedBlockRejected"
                            )
                    )
                ).to.deep.equal([]);
            } finally {
                await recorder.release();
                await recorder.restore();
                await tasks.restore();
            }
        });

        it("RaceConditionDisputeTimeoutNotMinTimestamp while a posted block lands → the refusal re-arms the check and the posted block the freeze held queued is stored", async function () {
            // the unfreeze runs the queued block; the re-arm task assertion
            // below shows the timeout's own flow went on
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const writer = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            // the other participant must not gossip its copy to the observer
            await h.byzantine.stubBroadcast(1);
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                {
                    hold: true,
                    failWith: {
                        customError:
                            "RaceConditionDisputeTimeoutNotMinTimestamp",
                        customErrorArgs: ["2", "1"],
                        at: "send",
                        times: 1
                    }
                }
            );
            try {
                const refused = h
                    .control(observer)
                    .stub.startTimeoutConstruction(writer, 3)
                    .request({ timeoutMs: h.event.hostExecTimeoutMs() });
                await recorder.waitUntilHeld();
                h.event.resetEventSpies();
                const { startHeight } =
                    await h.transition.postNextBlockOnlyOnChainWait({
                        observerIndex: observer.index
                    });
                await h.event.waitUntilEventOccurs(
                    "onBlockCalldataPosted",
                    undefined,
                    [observer.index]
                );
                expect(
                    await h
                        .control(observer)
                        .query.getBlockByHeight(forkId, startHeight)
                        .request()
                ).to.equal(null);

                await recorder.release();
                await refused;
                await waitFor(
                    async () =>
                        (await h
                            .control(observer)
                            .query.getBlockByHeight(forkId, startHeight)
                            .request()) !== null,
                    h.event.hostExecTimeoutMs()
                );
                expect(
                    (await recorder.submissions()).map(
                        (submission) =>
                            Codec.decode(
                                submission.encodedDispute,
                                Type.Dispute
                            ).input.timeout.isForced
                    )
                ).to.deep.equal([false]);
                // the early-refusal re-arm is what carries this fork forward
                expect(
                    (await tasks.tasks()).filter((task) =>
                        task.taskName.startsWith(EARLY_TIMEOUT_RECHECK_REASON)
                    )
                ).to.not.have.length(0);
            } finally {
                await recorder.release();
                await recorder.restore();
                await tasks.restore();
            }
        });

        it("RaceConditionDisputeTimeoutCalldataPosted, then an authentic block failing its state transition → the fraud-proof dispute carries no timeout", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const writer = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            const writerPeer = h.peers.find((p) => p.address === writer)!;
            await h.dispute.suppressDisputeInitiation([1, 2]);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                {
                    hold: true,
                    failWith: {
                        customError:
                            "RaceConditionDisputeTimeoutCalldataPosted",
                        at: "send",
                        times: 1
                    }
                }
            );
            try {
                const refused = h
                    .control(observer)
                    .stub.startTimeoutConstruction(writer, 3)
                    .request({ timeoutMs: h.event.hostExecTimeoutMs() });
                await recorder.waitUntilHeld();
                h.event.resetEventSpies();
                await h.byzantine.postJunkCalldataOnChain(writerPeer.index, {
                    height: 3,
                    authentic: true
                });
                await h.event.waitUntilEventOccurs(
                    "onBlockCalldataPosted",
                    undefined,
                    [observer.index]
                );
                await recorder.release();
                await refused;

                await waitFor(
                    async () => (await recorder.submissions()).length === 2,
                    h.event.protocolEventTimeoutMs()
                );
                const [plain, fraud] = await recorder.submissions();
                expect(
                    Codec.decode(plain.encodedDispute, Type.Dispute).input
                        .timeout.participant
                ).to.equal(writer);
                expect(
                    Codec.decode(fraud.encodedDispute, Type.Dispute).input
                        .timeout.participant
                ).to.equal(ZeroAddress);
                expect(fraud.fraudProofParticipants).to.deep.equal([writer]);
            } finally {
                await recorder.release();
                await recorder.restore();
            }
        });

        it("RaceConditionDisputeEvidencePeriodExpired at send → resolves as a no-op after one upload and the marker rolls back", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            // a self-removal is the dispute's own reason: a dispute without
            // one is never sent
            await h.control(peer).dispute.setForceExit(true).request();
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                peer.index,
                {
                    failWith: {
                        customError:
                            "RaceConditionDisputeEvidencePeriodExpired",
                        at: "send"
                    }
                }
            );

            expect(
                await disputeOnHostObserved(h, peer, h.activeForkId!)
            ).to.deep.equal({ error: null, disputed: false, stopped: false });
            expect(await uploads.submissions()).to.have.length(1);
        });

        it("RaceConditionDisputeEvidencePeriodExpired at wait → resolves as a no-op after one upload and the marker rolls back", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            // a self-removal is the dispute's own reason: a dispute without
            // one is never sent
            await h.control(peer).dispute.setForceExit(true).request();
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                peer.index,
                {
                    failWith: {
                        customError:
                            "RaceConditionDisputeEvidencePeriodExpired",
                        at: "wait"
                    }
                }
            );

            expect(
                await disputeOnHostObserved(h, peer, h.activeForkId!)
            ).to.deep.equal({ error: null, disputed: false, stopped: false });
            expect(await uploads.submissions()).to.have.length(1);
        });

        it("after a late revert on the wait, a retry submits replacement evidence, and the fork is closed to our signing while it holds", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // a self-removal is the dispute's own reason: a dispute without
            // one is never sent
            await h.control(peer).dispute.setForceExit(true).request();

            // The kill of a winning commitment retries dispute() on the same
            // fork. The rolled-back marker lets the retry submit, and the
            // marker it leaves behind keeps this peer's block work off the
            // fork.
            const failing = await h.rpcStub.recordDisputeSubmissions(
                peer.index,
                {
                    failWith: {
                        customError:
                            "RaceConditionDisputeEvidencePeriodExpired",
                        at: "wait"
                    }
                }
            );
            const first = await h.execOnHost(
                peer,
                async (sm, args) => {
                    let rejected = "";
                    try {
                        await sm.disputeManager.dispute(args.forkId);
                    } catch (e) {
                        rejected = e instanceof Error ? e.message : String(e);
                    }
                    return {
                        rejected,
                        disputed: sm.storage.disputes.didIDispute(args.forkId)
                    };
                },
                { forkId },
                {
                    timeoutMs: h.event.hostExecTimeoutMs()
                }
            );
            expect(first.rejected).to.equal("");
            expect(first.disputed).to.equal(false);
            await failing.restore();

            const retry = await h.rpcStub.recordDisputeSubmissions(peer.index);
            const second = await h.execOnHost(
                peer,
                async (sm, args) => {
                    await sm.disputeManager.dispute(args.forkId);
                    return {
                        disputed: sm.storage.disputes.didIDispute(args.forkId)
                    };
                },
                { forkId },
                {
                    timeoutMs: h.event.hostExecTimeoutMs()
                }
            );
            expect(second.disputed).to.equal(true);
            expect(await retry.submissions()).to.have.length(1);
            await retry.restore();

            // Peer 0 is the next writer after three blocks; its turn produces
            // no block on the closed fork.
            const heightBefore = await h
                .control(peer)
                .query.getLatestBlockHeight(forkId)
                .request();
            await h.transition.submit(peer, (contract) => contract.add(1), {
                waitForSync: false
            });
            expect(
                await h
                    .control(peer)
                    .query.getLatestBlockHeight(forkId)
                    .request()
            ).to.equal(heightBefore);
        });

        it("dispute start closes the fork: our turn produces no block", async function () {
            const h = TestSession.getHarness();
            // Three blocks: writers 0, 1, 2 → peer 0 is next.
            await h.lifecycle.start(3, 3);
            const disputer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // a self-removal is the dispute's own reason: a dispute without
            // one is never sent
            await h.control(disputer).dispute.setForceExit(true).request();

            // The upload parks, so the dispute is in flight for the rest of
            // the case; the marker is set before construction.
            const held = await h.rpcStub.recordDisputeSubmissions(
                disputer.index,
                { hold: true }
            );
            const inFlight = h.execOnHost(
                disputer,
                async (sm, args) => {
                    await sm.disputeManager.dispute(args.forkId);
                    return sm.storage.disputes.didIDispute(args.forkId);
                },
                { forkId },
                {
                    timeoutMs: h.event.hostExecTimeoutMs()
                }
            );
            try {
                await held.waitUntilHeld();
                const heightBefore = await h
                    .control(disputer)
                    .query.getLatestBlockHeight(forkId)
                    .request();
                await h.transition.submit(
                    disputer,
                    (contract) => contract.add(1),
                    { waitForSync: false }
                );
                expect(
                    await h
                        .control(disputer)
                        .query.getLatestBlockHeight(forkId)
                        .request()
                ).to.equal(heightBefore);
            } finally {
                await held.release();
                await held.restore();
            }
            expect(await inFlight).to.equal(true);
        });

        it("dispute start closes the fork: a delivered block gets no signature of ours", async function () {
            await assertDisputedForkDoesNotSign(TestSession.getHarness());
        });

        it("an unrecognized send failure → dispute() rejects with it as fatal, the proof stays frozen", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            // a self-removal is the dispute's own reason: a dispute without
            // one is never sent
            await h.control(peer).dispute.setForceExit(true).request();
            await h.rpcStub.recordDisputeSubmissions(peer.index, {
                failWith: { message: "upload rejected by the node", at: "send" }
            });

            expect(
                await disputeOnHostObserved(h, peer, h.activeForkId!)
            ).to.deep.equal({
                error: "upload rejected by the node",
                disputed: true,
                stopped: true
            });
            await TestSession.settleDetached({
                expectedErrorIncludes: "upload rejected by the node"
            });
        });

        it("an unrecognized wait() failure → dispute() rejects with it as fatal, the proof stays frozen", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            // a self-removal is the dispute's own reason: a dispute without
            // one is never sent
            await h.control(peer).dispute.setForceExit(true).request();
            await h.rpcStub.recordDisputeSubmissions(peer.index, {
                failWith: { message: "receipt reverted", at: "wait" }
            });

            expect(
                await disputeOnHostObserved(h, peer, h.activeForkId!)
            ).to.deep.equal({
                error: "receipt reverted",
                disputed: true,
                stopped: true
            });
            await TestSession.settleDetached({
                expectedErrorIncludes: "receipt reverted"
            });
        });
    });

    describe("dispute", function () {
        it("already-disputed fork → dispute() short-circuits before constructDispute", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;

            const r = await h.execOnHost(
                h.getPeer(0),
                async (sm, args) => {
                    // mark the fork disputed via the same setter dispute() uses,
                    // then re-enter: the didIDispute guard must skip everything
                    sm.storage.disputes.storeDisputedFork(args.forkId, true);
                    const builder = sm.disputeManager["disputeBuilder"];
                    const construct = builder.constructDispute;
                    let constructCalls = 0;
                    builder.constructDispute = (...buildArgs) => {
                        constructCalls += 1;
                        return construct.apply(builder, buildArgs);
                    };
                    try {
                        await sm.disputeManager.dispute(args.forkId);
                    } finally {
                        builder.constructDispute = construct;
                    }
                    return {
                        constructCalls,
                        stillDisputed: sm.storage.disputes.didIDispute(
                            args.forkId
                        )
                    };
                },
                { forkId }
            );

            expect(r.constructCalls).to.equal(0);
            expect(r.stillDisputed).to.equal(true);
        });

        it("two concurrent dispute() calls → the mutex serializes them, only the first uploads", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;

            // a self-removal is the dispute's own reason: a dispute without
            // one is never sent
            await h.control(peer).dispute.setForceExit(true).request();
            const probe = await h.rpcStub.recordDisputeSubmissions(peer.index, {
                hold: true
            });

            // the first caller holds the mutex, parked at its upload
            const first = h.execOnHost(
                peer,
                async (sm, args) => {
                    await sm.disputeManager.dispute(args.forkId);
                    return {
                        disputed: sm.storage.disputes.didIDispute(args.forkId)
                    };
                },
                { forkId },
                {
                    timeoutMs: h.event.hostExecTimeoutMs()
                }
            );
            await probe.waitUntilHeld();

            // the second caller queues behind the mutex; when it finally runs it
            // must see didIDispute=true and return before constructing anything
            const second = h.execOnHost(
                peer,
                async (sm, args) => {
                    const builder = sm.disputeManager["disputeBuilder"];
                    const construct = builder.constructDispute;
                    let constructCalls = 0;
                    builder.constructDispute = (...buildArgs) => {
                        constructCalls += 1;
                        return construct.apply(builder, buildArgs);
                    };
                    try {
                        await sm.disputeManager.dispute(args.forkId);
                    } finally {
                        builder.constructDispute = construct;
                    }
                    return {
                        constructCalls,
                        disputed: sm.storage.disputes.didIDispute(args.forkId)
                    };
                },
                { forkId },
                {
                    timeoutMs: h.event.hostExecTimeoutMs()
                }
            );
            await h.rpcStub.waitUntilDisputeMutexContended(peer.index);
            // still parked -> the waiter reached no upload of its own
            expect((await probe.submissions()).length).to.equal(1);

            await probe.release();
            const [firstResult, secondResult] = await Promise.all([
                first,
                second
            ]);

            const submissions = await probe.submissions();
            expect(submissions.length).to.equal(1);
            expect(submissions[0].method).to.equal("uploadDispute");
            expect(submissions[0].waited).to.equal(true);
            expect(firstResult.disputed).to.equal(true);
            // the waiter short-circuited on the marker the first call stored
            expect(secondResult.constructCalls).to.equal(0);
            expect(secondResult.disputed).to.equal(true);
            expect(
                h.event.getEventCallCount(peer.index, "onInitiatingDispute")
            ).to.equal(1);
        });
    });

    describe("dispute with a kill", function () {
        // FIND-CALLDATA-1-SZ02TK: the node refuses a kill it will not admit
        it("a lone kill the node refuses at submission, the killer unable to pay its fee, is logged and not fatal and sent again on the next block; once the killer can pay, it lands within a kill period no longer than chainFallbackTime, as by default, and slashes the spammer", async function () {
            const h = TestSession.getHarness();
            // the defaults' ratio: a resend after chainFallbackTime misses the kill period
            const { killer, spammer } =
                await h.scenario.stageUnkilledSpamDispute({
                    timeConfig: { evidenceTime: 20, chainFallbackTime: 20 }
                });
            const logs = await recordLogs(h, killer, ["disputeManager"]);
            const tasks = await h.rpcStub.recordScheduledTasks(killer.index);
            let drained: DrainedBalance | undefined;
            try {
                drained = await drainNativeBalance(h, killer);
                // dispute() returns once its resend settled
                const killed = killStoredDisputeOnHost(h, killer.index);
                await waitFor(
                    async () => (await logs.count(REFUSED_AT_SUBMISSION)) >= 2,
                    h.event.protocolEventTimeoutMs()
                );
                const [refusal] = (await logs.entries()).filter(
                    (entry) => entry.message === REFUSED_AT_SUBMISSION
                );
                expect(JSON.stringify(refusal.meta)).to.match(
                    /insufficient funds|enough funds/
                );
                expect(
                    (await tasks.tasks()).find(
                        (task) => task.taskName === DISPUTE_RESEND_TASK
                    )?.delayMs
                ).to.equal(await hostBlockSpanMs(h, killer));
                expect(
                    await h.query.onChainSlashedParticipants()
                ).to.not.include(spammer.address);
                expect(TestSession.getFirstDetachedError()).to.equal(undefined);

                await drained.refund();
                await killed;
                expect(await h.query.onChainSlashedParticipants()).to.include(
                    spammer.address
                );
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await drained?.refund();
                await tasks.restore();
                await logs.restore();
            }
        });

        it("a kill the node refuses at submission until its kill period ends before its next block logs an error once, sends nothing then and is not sent again: dispute() resolves, no host error, and the spammer stays unslashed", async function () {
            const h = TestSession.getHarness();
            const { killer, spammer } =
                await h.scenario.stageUnkilledSpamDispute();
            const logs = await recordLogs(h, killer, ["disputeManager"]);
            const errors = await recordLogs(
                h,
                killer,
                ["disputeManager"],
                "error"
            );
            let drained: DrainedBalance | undefined;
            try {
                drained = await drainNativeBalance(h, killer);
                await killStoredDisputeOnHost(h, killer.index);
                const refusals = await logs.count(REFUSED_AT_SUBMISSION);
                expect(refusals).to.be.at.least(1);
                expect(await errors.count(KILL_PERIOD_ENDED)).to.equal(1);
                // one block more: nothing is sent again
                await sleep(await hostBlockSpanMs(h, killer));
                expect(await logs.count(REFUSED_AT_SUBMISSION)).to.equal(
                    refusals
                );
                expect(
                    await h.query.onChainSlashedParticipants()
                ).to.not.include(spammer.address);
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await drained?.refund();
                await errors.restore();
                await logs.restore();
            }
        });

        it("a resend of a refused kill read while its kill period is still open but ends before the next block sends nothing: the period's end is logged as an error, no kill reaches the chain and nothing is fatal", async function () {
            const h = TestSession.getHarness();
            const { killer, spammer, forkId } =
                await h.scenario.stageUnkilledSpamDispute();
            const errors = await recordLogs(
                h,
                killer,
                ["disputeManager"],
                "error"
            );
            // every lone kill is recorded; the real transaction still runs
            const applies = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index
            );
            try {
                const read = await resendKillInLastBlock(h, killer, forkId);
                // read before the period ended: the next block decided it
                expect(read.windowExists).to.equal(true);
                expect(read.blockTimestamp).to.be.below(read.killPeriodEnd);
                const ended = (await errors.entries()).filter(
                    (entry) => entry.message === KILL_PERIOD_ENDED
                );
                expect(ended).to.have.length(1);
                // the manager read the same block: its margin decided it
                const [{ blockTimestamp }] = ended[0].meta as {
                    blockTimestamp: number;
                }[];
                expect(blockTimestamp).to.equal(read.blockTimestamp);
                expect(await applies.applies()).to.deep.equal([]);
                expect(
                    await h.query.onChainSlashedParticipants()
                ).to.not.include(spammer.address);
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await applies.restore();
                await errors.restore();
            }
        });

        it("a resend of a refused kill in its kill period's last block after another member's kill is on chain sends nothing and logs no error: nothing of it is outstanding is logged at info, no kill reaches the chain and nothing is fatal", async function () {
            const h = TestSession.getHarness();
            const { killer, spammer, forkId } =
                await h.scenario.stageUnkilledSpamDispute();
            // peer 2 audit-failed the spam dispute too; its kill goes first
            const other = h.getPeer(2);
            await waitFor(
                async () =>
                    (await h.execOnHost(
                        other,
                        (sm) =>
                            sm.storage.disputeFraudProofs.getDisputeFraudProofs()
                                .length
                    )) > 0,
                h.event.protocolEventTimeoutMs()
            );
            await h.control(other).stub.restoreDisputeKill().request();
            await killStoredDisputeOnHost(h, other.index);
            expect(await h.query.onChainSlashedParticipants()).to.include(
                spammer.address
            );
            const infos = await recordLogs(h, killer, ["disputeManager"]);
            const errors = await recordLogs(
                h,
                killer,
                ["disputeManager"],
                "error"
            );
            const applies = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index
            );
            try {
                const read = await resendKillInLastBlock(h, killer, forkId);
                // the margin applies: the period ends before the next block
                expect(read.windowExists).to.equal(true);
                expect(read.blockTimestamp).to.be.below(read.killPeriodEnd);
                expect(await infos.count(NOTHING_OUTSTANDING)).to.equal(1);
                expect(await errors.count(KILL_PERIOD_ENDED)).to.equal(0);
                expect(await applies.applies()).to.deep.equal([]);
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await applies.restore();
                await errors.restore();
                await infos.restore();
            }
        });

        it("a resend of a refused kill read after its kill period ended, another member's kill on chain, sends nothing and logs no error: nothing of it is outstanding is logged at info, no kill reaches the chain and nothing is fatal", async function () {
            const h = TestSession.getHarness();
            const { killer, spammer, forkId } =
                await h.scenario.stageUnkilledSpamDispute();
            // peer 2 audit-failed the spam dispute too; its kill goes first
            const other = h.getPeer(2);
            await waitFor(
                async () =>
                    (await h.execOnHost(
                        other,
                        (sm) =>
                            sm.storage.disputeFraudProofs.getDisputeFraudProofs()
                                .length
                    )) > 0,
                h.event.protocolEventTimeoutMs()
            );
            await h.control(other).stub.restoreDisputeKill().request();
            await killStoredDisputeOnHost(h, other.index);
            expect(await h.query.onChainSlashedParticipants()).to.include(
                spammer.address
            );
            const infos = await recordLogs(h, killer, ["disputeManager"]);
            const errors = await recordLogs(
                h,
                killer,
                ["disputeManager"],
                "error"
            );
            const applies = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index
            );
            try {
                const read = await resendKillInLastBlock(h, killer, forkId, {
                    isAfterEnd: true
                });
                expect(read.windowExists).to.equal(true);
                expect(read.isExpired).to.equal(true);
                expect(await infos.count(NOTHING_OUTSTANDING)).to.equal(1);
                expect(await errors.count(KILL_PERIOD_ENDED)).to.equal(0);
                expect(await applies.applies()).to.deep.equal([]);
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await applies.restore();
                await errors.restore();
                await infos.restore();
            }
        });

        it("a lone kill mined without revert data whose resend the node refuses at submission, the killer unable to pay its fee, is logged and not fatal and sent again on the next block; once the killer can pay, it lands and slashes the spammer", async function () {
            const h = TestSession.getHarness();
            // the defaults' ratio: a resend after chainFallbackTime misses the kill period
            const { killer, spammer } =
                await h.scenario.stageUnkilledSpamDispute({
                    timeConfig: { evidenceTime: 20, chainFallbackTime: 20 }
                });
            const logs = await recordLogs(h, killer, ["disputeManager"]);
            // the first lone kill fails at its wait without revert data and
            // its replay passes, so tryHandleEvmError resends it; later ones
            // are real
            const applies = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index,
                {
                    failWith: {
                        at: "wait",
                        message: "apply mined without revert data",
                        times: 1,
                        preflightPasses: true
                    }
                }
            );
            let drained: DrainedBalance | undefined;
            try {
                drained = await drainNativeBalance(h, killer);
                // dispute() returns once its resend settled
                const killed = killStoredDisputeOnHost(h, killer.index);
                await waitFor(
                    async () =>
                        (await logs.count(RESEND_REFUSED_AT_SUBMISSION)) >= 1 &&
                        (await logs.count(REFUSED_AT_SUBMISSION)) >= 1,
                    h.event.protocolEventTimeoutMs()
                );
                const [refusal] = (await logs.entries()).filter(
                    (entry) => entry.message === RESEND_REFUSED_AT_SUBMISSION
                );
                expect(JSON.stringify(refusal.meta)).to.match(
                    /insufficient funds|enough funds/
                );
                expect(
                    await h.query.onChainSlashedParticipants()
                ).to.not.include(spammer.address);
                expect(TestSession.getFirstDetachedError()).to.equal(undefined);

                await drained.refund();
                await killed;
                expect(await h.query.onChainSlashedParticipants()).to.include(
                    spammer.address
                );
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                await drained?.refund();
                await applies.restore();
                await logs.restore();
            }
        });

        it("a kill whose counter is no longer stored → nothing is submitted and dispute() resolves", async function () {
            const h = TestSession.getHarness();
            const { killer, spammer } =
                await h.scenario.stageUnkilledSpamDispute();
            const probe = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index
            );

            const { rejected } = await killStoredDispute(h, killer.index, {
                isOwnDisputeAccepted: true,
                isCounterLost: true
            });

            expect(rejected).to.equal("");
            expect(await probe.applies()).to.deep.equal([]);
            expect(await h.query.onChainSlashedParticipants()).to.not.include(
                spammer.address
            );
        });

        it("a reduced fork's stored dispute fraud proofs outlive its cleanup → no kill goes out once a later same-fork snapshot cleared its window", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            const killer = h.getPeer(0);

            await h.tamper.postTamperedDispute(1, (dispute) => {
                dispute.input.stateProof.milestones = [];
            });
            await h.event.waitForPeers("onDisputeKilled", [0, 2], 1, {
                mode: "atLeast"
            });
            // an empty-milestone dispute: the chain's valid kill reason is
            // its missing auditing data
            await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
                disputeFraudProofType:
                    DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData
            });
            await h.dispute.resolveDisputeWait({ forkId });
            // a same-fork post on the reduced fork clears the old windows
            await h.assert.sync.onChainSnapshotAndPeersSameForkWait();
            await h.transition.advanceState();
            expect(
                await h.transition.postSnapshotWait({ peerIndex: 0 })
            ).to.not.equal(undefined);
            const period = await h.query.killPeriod(forkId);
            expect(period.windowExists).to.equal(false);
            expect(period.isExpired).to.equal(false);

            const probe = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index
            );
            // the cleanup keeps the old fork's counters for an audit still
            // running at the settlement; with no window there is nothing
            // left of the kill
            const { rejected } = await killStoredDispute(h, killer.index, {
                isOwnDisputeAccepted: false,
                forkId
            });

            expect(rejected).to.equal("");
            expect(await probe.applies()).to.deep.equal([]);
        });

        it("expired kill period → no dispute fraud proof is sent, not alone and not with an upload: nobody is slashed and the dispute stays, not killed", async function () {
            const h = TestSession.getHarness();
            const { killer, forkId } =
                await h.scenario.stageUnkilledSpamDispute({
                    timeConfig: { evidenceTime: 6 },
                    beforeDispute: () => holdReductions(h)
                });
            const loneKills = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index
            );
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                killer.index,
                { forward: true }
            );
            const period = await waitPastKillPeriod(h, forkId, killer.index);
            expect(period.windowExists).to.equal(true);
            expect(period.isExpired).to.equal(true);

            // before and after our own dispute was accepted
            for (const isOwnDisputeAccepted of [false, true])
                expect(
                    (
                        await killStoredDispute(h, killer.index, {
                            isOwnDisputeAccepted
                        })
                    ).rejected
                ).to.equal("");

            expect(await loneKills.applies()).to.deep.equal([]);
            expect(await uploads.submissions()).to.deep.equal([]);
            expect(await h.query.onChainSlashedParticipants()).to.deep.equal(
                []
            );
            const [window] = await h.channelManager.getDisputeWindows(
                h.channelId,
                [forkId]
            );
            expect(
                [...window.evidence.isKilled],
                "the spammer's commitment stays, not killed"
            ).to.deep.equal([false]);
        });

        it("a kill sent inside the kill period that lands after it → the chain ignores it: no kill, no slash, one send, and dispute() resolves", async function () {
            const h = TestSession.getHarness();
            const { rejected, periodAtRelease, applies, slashed } =
                await runKillSentAfterKillPeriod(h);

            expect(periodAtRelease.isExpired).to.equal(true);
            expect(rejected).to.equal("");
            expect(applies).to.have.length(1);
            expect(applies[0].customError).to.equal(null);
            expect(applies[0].error).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            expect(slashed).to.deep.equal([]);
            expect(await killedDisputeLogs(h)).to.deep.equal([]);
            await TestSession.settleDetached();
        });

        it("the dispute is killed and its slash is on chain, the window is open → nothing is sent", async function () {
            const h = TestSession.getHarness();
            const { rejected, applies, spammer, slashed } =
                await killAgainInsideKillPeriod(h, {
                    hintsMissingSlash: false
                });
            expect(rejected).to.equal("");
            expect(applies).to.deep.equal([]);
            expect(slashed).to.deep.equal([spammer.address]);
        });

        it("the dispute is killed, the window is open and the proof names a slash the chain misses → the proof goes alone once", async function () {
            const h = TestSession.getHarness();
            const { rejected, applies, spammer, slashed } =
                await killAgainInsideKillPeriod(h, {
                    hintsMissingSlash: true
                });
            expect(rejected).to.equal("");
            expect(applies).to.have.length(1);
            expect(applies[0]).to.include({ waited: true, error: null });
            // the hint alone slashes nobody: the chain judges the proof
            expect(slashed).to.deep.equal([spammer.address]);
            expect(await killedDisputeLogs(h)).to.have.length(1);
        });

        // the chain-state races a kill meets, each injected at the contract
        // boundary as the real 4-byte custom-error revert data, so the SDK's
        // own decoder and race rules decide the outcome
        it("RaceConditionOnChainSlashes on a lone kill → the killed dispute is audited again; the fresh audit finds the same kill, which the chain refused, so it is fatal before a second send", async function () {
            const h = TestSession.getHarness();
            const { rejected, spammer, applies, slashed } =
                await runKillWithApplyRace(h, "RaceConditionOnChainSlashes");
            expect(rejected).to.equal(REPEATED_CALL_FAILURE);
            expect(applies).to.have.length(1);
            expect(applies[0].customError).to.equal(
                "RaceConditionOnChainSlashes"
            );
            expect(slashed).to.not.include(spammer.address);
            await TestSession.settleDetached({
                expectedErrorIncludes: REPEATED_CALL_FAILURE
            });
        });

        it("RaceConditionBlockHeightTooOld on a lone kill → the killed dispute is audited again; the fresh audit finds the same kill, which the chain refused, so it is fatal before a second send", async function () {
            const h = TestSession.getHarness();
            const { rejected, spammer, applies, slashed } =
                await runKillWithApplyRace(h, "RaceConditionBlockHeightTooOld");
            expect(rejected).to.equal(REPEATED_CALL_FAILURE);
            expect(applies).to.have.length(1);
            expect(applies[0].customError).to.equal(
                "RaceConditionBlockHeightTooOld"
            );
            expect(slashed).to.not.include(spammer.address);
            await TestSession.settleDetached({
                expectedErrorIncludes: REPEATED_CALL_FAILURE
            });
        });

        it("RaceConditionGenesisTimestampNotAvailable on a lone kill → its WrongGenesis proof is dropped: no second audit, no retry, dispute() resolves", async function () {
            const h = TestSession.getHarness();
            const { rejected, applies, storedCounters } =
                await runKillWithApplyRace(
                    h,
                    "RaceConditionGenesisTimestampNotAvailable"
                );
            expect(rejected).to.equal("");
            expect(applies).to.have.length(1);
            expect(applies[0].customError).to.equal(
                "RaceConditionGenesisTimestampNotAvailable"
            );
            expect(storedCounters).to.equal(0);
        });

        it("an unrecognized apply failure at send → dispute() rejects with it as fatal, nothing retried", async function () {
            const h = TestSession.getHarness();
            const { rejected, spammer, applies, slashed } =
                await runKillWithUnrecognizedApplyFailure(
                    h,
                    "send",
                    "apply rejected by the node"
                );
            expect(rejected).to.equal("apply rejected by the node");
            expect(applies).to.have.length(1);
            expect(applies[0].customError).to.equal(null);
            expect(slashed).to.not.include(spammer.address);
            await TestSession.settleDetached({
                expectedErrorIncludes: "apply rejected by the node"
            });
        });

        it("an unrecognized apply failure at wait → dispute() rejects with it as fatal, nothing retried", async function () {
            const h = TestSession.getHarness();
            const { rejected, spammer, applies, slashed } =
                await runKillWithUnrecognizedApplyFailure(
                    h,
                    "wait",
                    "apply rejected by the node"
                );
            expect(rejected).to.equal("apply rejected by the node");
            expect(applies).to.have.length(1);
            expect(applies[0].customError).to.equal(null);
            expect(slashed).to.not.include(spammer.address);
            await TestSession.settleDetached({
                expectedErrorIncludes: "apply rejected by the node"
            });
        });

        it("live kill window → the stored proof is submitted and its transaction awaited", async function () {
            const h = TestSession.getHarness();
            const { killer, spammer } =
                await h.scenario.stageUnkilledSpamDispute();
            const probe = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index
            );

            const { rejected } = await killStoredDispute(h, killer.index, {
                isOwnDisputeAccepted: true
            });

            expect(rejected).to.equal("");
            const applies = await probe.applies();
            expect(applies.length).to.equal(1);
            expect(applies[0].participants).to.deep.equal([
                // a dispute fraud proof slashes its disputer alone
                spammer.address
            ]);
            expect(applies[0].error).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            expect(await h.query.onChainSlashedParticipants()).to.include(
                spammer.address
            );
        });

        it("a participant observing the kill's slash → its slash handler asks the chain whether the fork is disputed, not its local diamond", async function () {
            const h = TestSession.getHarness();
            const { killer } = await h.scenario.stageUnkilledSpamDispute();
            const observer = h.getPeer(2);
            const reads = await h.chainReads.observe(
                observer.index,
                "isForkDisputed"
            );

            await killStoredDisputeOnHost(h, killer.index);
            await h.event.waitForPeers("onChainSlashed", [observer.index], 1, {
                mode: "atLeast"
            });

            const { local, chain } = await reads.observation();
            await reads.restore();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.include(true);
        });

        it("two lone kills inside one live kill window → one slash, the loser lands as a no-op", async function () {
            const h = TestSession.getHarness();
            const { killer, spammer } =
                await h.scenario.stageUnkilledSpamDispute();
            // both kills park before they reach the chain, so the window stays
            // live for both of them
            const probe = await h.rpcStub.recordDisputeFraudProofApplies(
                killer.index,
                { hold: true }
            );

            const kill = () =>
                killStoredDispute(h, killer.index, {
                    isOwnDisputeAccepted: true
                });
            const first = kill();
            await probe.waitUntilHeld(1);
            const second = kill();
            await probe.waitUntilHeld(2);

            const before = await h.query.onChainSlashedParticipants();
            await probe.release();
            expect((await first).rejected).to.equal("");
            expect((await second).rejected).to.equal("");
            expect(
                (await h.quiesceHosts()).map((e) => e.message)
            ).to.deep.equal([]);

            // both applies were sent while the window was live; the loser found
            // the dispute already uncommitted -> it lands without an error and
            // slashes nobody a second time
            const applies = await probe.applies();
            expect(applies.length).to.equal(2);
            expect(applies.map((a) => a.error)).to.deep.equal([null, null]);
            const after = await h.query.onChainSlashedParticipants();
            expect(after.length).to.equal(before.length + 1);
            expect(after).to.include(spammer.address);
        });
    });

    // DisputeBundleSender.gasLimitFor through both fraud-proof send paths.
    // A send whose proof replays a transition declares the chain's estimate
    // (no signer headroom) plus the manager's replay requirement, capped at
    // MAX_TRANSACTION_GAS and the block gas limit; any other send declares
    // the estimate plus the signer's headroom. The estimate is the real one,
    // answered scaled to stand in for an estimator that reports only the gas
    // a run spends.
    describe("fraud-proof replay gas limit", function () {
        it("a dispute sends its bundle at its estimate plus the replay requirement", async function () {
            const { submissions, estimates, replayGas } =
                await disputeWithScaledEstimate(TestSession.getHarness(), {
                    numerator: 1,
                    denominator: 10
                });
            expect(estimates.map((e) => e.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions.map((s) => s.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions[0].gasLimit).to.equal(
                String(BigInt(estimates[0].answer) + replayGas)
            );
        });

        it("a dispute whose estimate plus the replay requirement exceeds MAX_TRANSACTION_GAS sends its bundle at MAX_TRANSACTION_GAS", async function () {
            const transactionCap = BigInt(config.MAX_TRANSACTION_GAS);
            const { submissions, estimates, replayGas } =
                await disputeWithScaledEstimate(TestSession.getHarness(), {
                    numerator: 100_000,
                    denominator: 1
                });
            expect(
                BigInt(estimates[0].answer) + replayGas > transactionCap
            ).to.equal(true);
            expect(submissions.map((s) => s.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions[0].gasLimit).to.equal(String(transactionCap));
        });

        it("a dispute whose estimate plus the replay requirement exceeds the block gas limit sends its bundle at the block gas limit", async function () {
            // below MAX_TRANSACTION_GAS, so the block gas limit is the cap
            const blockGasLimit = 16_000_000n;
            const { submissions, estimates, replayGas, stubbedBlockReads } =
                await disputeWithScaledEstimate(
                    TestSession.getHarness(),
                    { numerator: 100_000, denominator: 1 },
                    { blockRead: { gasLimit: blockGasLimit } }
                );
            expect(stubbedBlockReads).to.equal(1);
            expect(
                BigInt(estimates[0].answer) + replayGas > blockGasLimit
            ).to.equal(true);
            expect(submissions.map((s) => s.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions[0].gasLimit).to.equal(String(blockGasLimit));
        });

        it("a kill whose estimate covers only part of the work still lands at its estimate plus the replay requirement", async function () {
            const { applies, estimates, replayGas, slashed, disputer, sends } =
                await killTimeoutCalldataRefutationWithScaledEstimate(
                    TestSession.getHarness(),
                    // The chain's estimate includes the replay requirement.
                    // With a 2M transition budget, a fifth of it (about
                    // 563k) is below what the kill uses on Hardhat (685k)
                    // and on the parachain (1.52M), and still covers the
                    // work before the replay; the replay requirement funds
                    // the rest.
                    { numerator: 1, denominator: 5 },
                    { stateMachineGasLimit: 2_000_000 }
                );
            expect(estimates.map((e) => e.method)).to.deep.equal([
                "applyDisputeFraudProofs"
            ]);
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.equal(
                String(BigInt(estimates[0].answer) + replayGas)
            );
            expect(applies[0].error).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            expect(slashed).to.include(disputer);
            // the kill used more than its scaled estimate, so the replay
            // requirement funded the rest
            expect(sends.succeeded).to.equal(1);
            expect(
                sends.succeededGasUsed > BigInt(estimates[0].answer)
            ).to.equal(true);
        });

        it("a kill whose proof replays no transition is sent at its estimate plus the signer's headroom, without the replay requirement, and lands", async function () {
            const {
                storedProofTypes,
                applies,
                estimates,
                slashed,
                spammer,
                reads,
                stubbedBlockReads
            } = await killWithScaledEstimate(TestSession.getHarness(), {
                numerator: 1,
                denominator: 1
            });
            // neither the requirement nor the latest block is read
            expect(reads).to.deep.equal([]);
            expect(stubbedBlockReads).to.equal(0);
            // the kill sends a proof that replays nothing
            expect(storedProofTypes[0]).to.equal(
                toSolidityDisputeFraudProofType(
                    DisputeFraudProofType.InvalidDisputeReason
                )
            );
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.equal(
                String(withGasHeadroom(BigInt(estimates[0].answer)))
            );
            expect(applies[0].error).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            expect(slashed).to.include(spammer);
        });

        it("a dispute that kills a dispute whose proof replays no transition sends its bundle at its estimate plus the signer's headroom, without the replay requirement, and the kill lands", async function () {
            const {
                rejected,
                submissions,
                estimates,
                slashed,
                spammer,
                reads,
                stubbedBlockReads
            } = await killAndDisputeWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 1, denominator: 1 }
            );
            // neither the requirement nor the latest block is read
            expect(reads).to.deep.equal([]);
            expect(stubbedBlockReads).to.equal(0);
            expect(rejected).to.equal("");
            expect(estimates.map((e) => e.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions.map((s) => s.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions[0].innerMethods[0]).to.equal(
                "applyDisputeFraudProofs"
            );
            expect(submissions[0].gasLimit).to.equal(
                String(withGasHeadroom(BigInt(estimates[0].answer)))
            );
            expect(submissions[0].revert).to.equal(null);
            expect(slashed).to.include(spammer);
        });

        it("a kill whose proof replays no transition lands while the replay requirement read would fail, without reading it", async function () {
            const { applies, estimates, slashed, spammer, reads } =
                await killWithScaledEstimate(
                    TestSession.getHarness(),
                    { numerator: 1, denominator: 1 },
                    { failReplayGasRead: true }
                );
            expect(reads).to.deep.equal([]);
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.equal(
                String(withGasHeadroom(BigInt(estimates[0].answer)))
            );
            expect(applies[0].error).to.equal(null);
            expect(slashed).to.include(spammer);
        });

        it("a dispute whose only fraud proof replays no transition sends its bundle at its estimate plus the signer's headroom, without reading the replay requirement", async function () {
            const { submissions, estimates, reads, stubbedBlockReads } =
                await disputeWithDoubleSignProof(TestSession.getHarness());
            expect(submissions.map((s) => s.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions[0].innerMethods[0]).to.equal("applyFraudProofs");
            expect(submissions[0].innerMethods).to.not.include(
                "applyDisputeFraudProofs"
            );
            expect(submissions[0].gasLimit).to.equal(
                String(withGasHeadroom(BigInt(estimates[0].answer)))
            );
            expect(reads).to.deep.equal([]);
            expect(stubbedBlockReads).to.equal(0);
        });

        it("a dispute that kills a dispute whose proof replays no transition and bundles a replaying fraud proof sends its bundle at its estimate plus the replay requirement", async function () {
            const {
                rejected,
                submissions,
                estimates,
                slashed,
                spammer,
                reads,
                replayGas
            } = await killAndDisputeWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 1, denominator: 1 },
                { storeTransitionProof: true }
            );
            expect(rejected).to.equal("");
            expect(submissions.map((s) => s.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions[0].innerMethods.slice(0, 2)).to.deep.equal([
                "applyDisputeFraudProofs",
                "applyFraudProofs"
            ]);
            expect(submissions[0].gasLimit).to.equal(
                String(BigInt(estimates[0].answer) + replayGas)
            );
            expect(reads).to.deep.equal([
                { outcome: "resolved", replayGas: String(replayGas) }
            ]);
            expect(slashed).to.include(spammer);
        });

        it("a kill whose estimate plus the replay requirement exceeds the block gas limit is sent at the block gas limit", async function () {
            // below MAX_TRANSACTION_GAS, so the block gas limit is the cap
            const blockGasLimit = 16_000_000n;
            const {
                applies,
                estimates,
                replayGas,
                slashed,
                disputer,
                stubbedBlockReads
            } = await killTimeoutCalldataRefutationWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 100_000, denominator: 1 },
                { blockRead: { gasLimit: blockGasLimit } }
            );
            expect(stubbedBlockReads).to.equal(1);
            expect(
                BigInt(estimates[0].answer) + replayGas > blockGasLimit
            ).to.equal(true);
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.equal(String(blockGasLimit));
            expect(applies[0].error).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            expect(slashed).to.include(disputer);
        });

        it("a kill whose estimate plus the replay requirement exceeds MAX_TRANSACTION_GAS is sent at MAX_TRANSACTION_GAS and lands", async function () {
            const transactionCap = BigInt(config.MAX_TRANSACTION_GAS);
            const { applies, estimates, replayGas, slashed, disputer } =
                await killTimeoutCalldataRefutationWithScaledEstimate(
                    TestSession.getHarness(),
                    { numerator: 100_000, denominator: 1 }
                );
            expect(
                BigInt(estimates[0].answer) + replayGas > transactionCap
            ).to.equal(true);
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.equal(String(transactionCap));
            expect(applies[0].error).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            expect(slashed).to.include(disputer);
        });

        it("a kill capped below what its replay needs is mined and reverts, is not resent, and leaves the timeout dispute committed", async function () {
            // the block gas limit read answers the replay requirement alone:
            // the chain admits the send, which cannot fund the replay
            const {
                applies,
                replayGas,
                slashed,
                disputer,
                committedAfterKill,
                stubbedBlockReads,
                rejected,
                sends
            } = await killTimeoutCalldataRefutationWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 1, denominator: 1 },
                { blockRead: "replayGas" }
            );
            expect(stubbedBlockReads).to.equal(1);
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.equal(String(replayGas));
            expect(applies[0].error).to.not.equal(null);
            expect(applies[0].waited).to.equal(false);
            // one broadcast, mined and reverted: the failure is not resent
            expect(sends).to.include({ succeeded: 0, reverted: 1 });
            expect(rejected).to.not.equal("");
            await TestSession.settleDetached({
                expectedErrorIncludes: rejected
            });
            // no verdict
            expect(committedAfterKill).to.equal(true);
            expect(slashed).to.not.include(disputer);
        });

        it("a capped kill whose preflight at its limit passes is resent at the replay gas, and both sends revert", async function () {
            const {
                applies,
                replayGas,
                slashed,
                disputer,
                committedAfterKill,
                rejected,
                sends,
                minedSends,
                passedPreflights
            } = await killTimeoutCalldataRefutationWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 1, denominator: 1 },
                { blockRead: "replayGas", passPreflight: true }
            );
            expect(passedPreflights).to.equal(1);
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.equal(String(replayGas));
            // the resend keeps the replay gas, below what the transition's
            // budget needs: both sends revert within it
            expect(sends).to.deep.include({
                succeeded: 0,
                succeededGasUsed: 0n,
                reverted: 2
            });
            expect(sends.revertedGasUsed > 0n).to.equal(true);
            expect(sends.revertedGasUsed <= 2n * replayGas).to.equal(true);
            expect(minedSends.map((send) => send.gasLimit)).to.deep.equal([
                replayGas,
                replayGas
            ]);
            // each send is under-funded, never a verdict: it runs out of
            // gas, its machine frame does, or the budget check refuses;
            // which one depends on the proof's size, so the gas used varies
            for (const send of minedSends)
                expect([
                    "outOfGas",
                    "ErrorStateTransitionFrameOutOfGas",
                    "ErrorInsufficientGasForStateTransition"
                ]).to.include(send.failure);
            expect(rejected).to.not.equal("");
            await TestSession.settleDetached({
                expectedErrorIncludes: rejected
            });
            expect(committedAfterKill).to.equal(true);
            expect(slashed).to.not.include(disputer);
        });

        it("a kill whose proof replays no transition and runs out of its headroom is resent at a fresh estimate and lands", async function () {
            const { applies, estimates, slashed, spammer, sends } =
                await killWithScaledEstimate(TestSession.getHarness(), {
                    // only the first send's estimate is short
                    numerator: 1,
                    denominator: 3,
                    times: 1
                });
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.equal(
                String(withGasHeadroom(BigInt(estimates[0].answer)))
            );
            // the resend's receipt is the kill's answer: it landed
            expect(applies[0].error).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            // the resend took the chain's real estimate again
            expect(estimates.length).to.equal(2);
            expect(estimates[1].answer).to.equal(estimates[1].estimate);
            expect(sends).to.include({ succeeded: 1, reverted: 1 });
            expect(slashed).to.include(spammer);
        });

        it("a dispute whose kill-and-dispute bundle is capped below what its replay needs is mined and reverts as a whole without a resend: fatal, no kill sent alone", async function () {
            const {
                rejected,
                submissions,
                applies,
                replayGas,
                slashed,
                disputer,
                committedAfterKill,
                multicallSends
            } = await killAndDisputeTimeoutCalldataRefutationWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 1, denominator: 1 },
                { blockRead: "replayGas" }
            );
            expect(submissions.map((s) => s.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions[0].gasLimit).to.equal(String(replayGas));
            expect(submissions[0].waited).to.equal(false);
            // one broadcast, mined and reverted: it is not resent
            expect(multicallSends).to.include({ succeeded: 0, reverted: 1 });
            expect(rejected).to.not.equal("");
            expect(applies).to.deep.equal([]);
            expect(slashed).to.not.include(disputer);
            expect(committedAfterKill).to.equal(true);
            await TestSession.settleDetached({
                expectedErrorIncludes: rejected
            });
        });

        it("a kill whose latest-block read fails is fatal: nothing is sent and the disputer stays unslashed", async function () {
            const { applies, rejected, slashed, disputer, stubbedBlockReads } =
                await killTimeoutCalldataRefutationWithScaledEstimate(
                    TestSession.getHarness(),
                    { numerator: 1, denominator: 1 },
                    { blockRead: "fail" }
                );
            expect(stubbedBlockReads).to.equal(1);
            expect(rejected).to.include(BLOCK_READ_STUB_FAILURE);
            expect(applies).to.deep.equal([]);
            expect(slashed).to.not.include(disputer);
            await TestSession.settleDetached({
                expectedErrorIncludes: BLOCK_READ_STUB_FAILURE
            });
        });

        it("a kill that refutes a timeout with posted calldata replays the block and lands at its estimate plus the replay requirement", async function () {
            const {
                storedProofTypes,
                applies,
                estimates,
                replayGas,
                slashed,
                disputer,
                committedAfterKill
            } = await killTimeoutCalldataRefutationWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 1, denominator: 1 }
            );
            // the kill sends the refutation that replays a transition
            expect(storedProofTypes[0]).to.equal(
                toSolidityDisputeFraudProofType(
                    DisputeFraudProofType.TimeoutCalldataPosted
                )
            );
            expect(estimates.map((e) => e.method)).to.deep.equal([
                "applyDisputeFraudProofs"
            ]);
            expect(applies.length).to.equal(1);
            expect(applies[0].participants).to.deep.equal([disputer]);
            expect(applies[0].gasLimit).to.equal(
                String(BigInt(estimates[0].answer) + replayGas)
            );
            expect(applies[0].error).to.equal(null);
            expect(applies[0].customError).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            // the replay was funded: the timeout dispute is killed on-chain
            expect(slashed).to.include(disputer);
            expect(committedAfterKill).to.equal(false);
        });

        it("a dispute that kills a timeout dispute by refuting it with posted calldata sends its bundle at its estimate plus the replay requirement, and the kill lands", async function () {
            const {
                rejected,
                submissions,
                estimates,
                replayGas,
                slashed,
                disputer,
                committedAfterKill
            } = await killAndDisputeTimeoutCalldataRefutationWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 1, denominator: 1 }
            );
            expect(rejected).to.equal("");
            expect(estimates.map((e) => e.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions.map((s) => s.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            // the kill is the only replaying proof: no transition fraud proof rides along
            expect(submissions[0].innerMethods[0]).to.equal(
                "applyDisputeFraudProofs"
            );
            expect(submissions[0].innerMethods).to.not.include(
                "applyFraudProofs"
            );
            expect(submissions[0].gasLimit).to.equal(
                String(BigInt(estimates[0].answer) + replayGas)
            );
            expect(slashed).to.include(disputer);
            expect(committedAfterKill).to.equal(false);
        });

        it("a kill whose state proof holds a block with an invalid transition replays it and lands at its estimate plus the replay requirement", async function () {
            const {
                storedProofTypes,
                applies,
                estimates,
                replayGas,
                slashed,
                submitter
            } = await killStateProofChallengeWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 1, denominator: 1 }
            );
            expect(storedProofTypes).to.include(
                toSolidityDisputeFraudProofType(
                    DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
                )
            );
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.equal(
                String(BigInt(estimates[0].answer) + replayGas)
            );
            expect(applies[0].error).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            expect(slashed).to.include(submitter);
        });

        it("a poker-sized transition budget's timeout refutation kill lands within MAX_TRANSACTION_GAS at its estimate plus the replay requirement", async function () {
            // poker's per-transition budget
            const stateMachineGasLimit = 6_500_000;
            const {
                applies,
                estimates,
                replayGas,
                slashed,
                disputer,
                committedAfterKill
            } = await killTimeoutCalldataRefutationWithScaledEstimate(
                TestSession.getHarness(),
                { numerator: 1, denominator: 1 },
                { stateMachineGasLimit }
            );
            expect(replayGas > BigInt(stateMachineGasLimit)).to.equal(true);
            expect(applies.length).to.equal(1);
            const gasLimit = BigInt(estimates[0].answer) + replayGas;
            expect(gasLimit <= BigInt(config.MAX_TRANSACTION_GAS)).to.equal(
                true
            );
            expect(applies[0].gasLimit).to.equal(String(gasLimit));
            expect(applies[0].error).to.equal(null);
            expect(applies[0].waited).to.equal(true);
            expect(slashed).to.include(disputer);
            expect(committedAfterKill).to.equal(false);
        });

        it("the dispute and kill sends share one replay requirement read", async function () {
            const { reads, submissions, applies, replayGas } =
                await disputeThenKillRecordingReads(TestSession.getHarness());
            expect(reads).to.deep.equal([
                { outcome: "resolved", replayGas: String(replayGas) }
            ]);
            expect(submissions.map((s) => s.method)).to.deep.equal([
                "multicallIndependent"
            ]);
            expect(submissions[0].gasLimit).to.not.equal(null);
            expect(applies.length).to.equal(1);
            expect(applies[0].gasLimit).to.not.equal(null);
            expect(applies[0].error).to.equal(null);
        });

        it("a failed replay requirement read is fatal for the dispute: nothing is sent and it is not read again", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const peer = h.getPeer(0);
            await h.byzantine.storeInvalidTransitionFraudProof(peer.index);
            const reads = await h.rpcStub.recordReplayGasReads(peer.index, {
                failFirst: 1
            });
            const recorded = await h.rpcStub.recordDisputeSubmissions(
                peer.index
            );

            const r = await disputeOnHostObserved(h, peer, h.activeForkId!);

            expect(r.error).to.include(REPLAY_GAS_READ_STUB_FAILURE);
            expect(await recorded.submissions()).to.deep.equal([]);
            expect(await reads.reads()).to.deep.equal([
                { outcome: "rejected", replayGas: null }
            ]);
            await TestSession.settleDetached({
                expectedErrorIncludes: REPLAY_GAS_READ_STUB_FAILURE
            });
        });

        it("a failed replay requirement read is fatal for the kill: nothing is sent, it is not read again and the disputer stays unslashed", async function () {
            const h = TestSession.getHarness();
            const { killerIndex, disputerIndex } =
                await stageUnkilledTimeoutCalldataDispute(h);
            const reads = await h.rpcStub.recordReplayGasReads(killerIndex, {
                failFirst: 1
            });
            const applies =
                await h.rpcStub.recordDisputeFraudProofApplies(killerIndex);

            const { rejected } = await killStoredDispute(h, killerIndex, {
                isOwnDisputeAccepted: true
            });

            expect(rejected).to.include(REPLAY_GAS_READ_STUB_FAILURE);
            expect(await applies.applies()).to.deep.equal([]);
            expect(await reads.reads()).to.deep.equal([
                { outcome: "rejected", replayGas: null }
            ]);
            expect(await h.query.onChainSlashedParticipants()).to.not.include(
                h.getPeer(disputerIndex).address
            );
            await TestSession.settleDetached({
                expectedErrorIncludes: REPLAY_GAS_READ_STUB_FAILURE
            });
        });
    });

    describe("constructDispute → concurrency", function () {
        it("fraud proof stored while constructDispute is held at getStateProof → lands in fraudProofsToApply and onChainSlashes", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2); // blocks 1..2 above block zero, next = 3
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // crafted only - nothing is stored until it is validated below
            const { offender, encodedBlock } =
                await h.byzantine.craftInvalidTransitionBlock(observer.index);
            // the proof asks for a dispute of its own: recorded only
            await recordAuditorDisputeRequests(h, [observer.index]);

            // park the construction after it started but before it reads the
            // stored fraud proofs - the on-chain slash set is already being read
            const hold = await h.rpcStub.holdConstructDisputeAtStateProof(
                observer.index,
                forkId
            );
            // built as for an evidence comparison: the fork is not frozen, so the
            // block below is still judged
            const constructing = h.dispute.fetchConstructedDispute(
                observer.index,
                forkId
            );
            // the park is scoped to constructDispute, so this pins that call
            await hold.waitUntilParked();
            expect(await hold.parkedCount()).to.equal(1);

            // store the proof inside the window, then let the construction finish
            const validation = await h
                .control(observer)
                .validation.runBlockValidation(encodedBlock)
                .request();
            expect(validation.fraudProofType).to.not.be.null;

            await hold.release();
            const { dispute, fraudProofCalls } = await constructing;

            // nothing is slashed on-chain, so the proof stored mid-flight must
            // account for exactly one claimed slash - no more, no less
            expect(fraudProofCalls.map(({ slashes }) => slashes)).to.deep.equal(
                [[offender.address]]
            );
            expect(dispute.input.onChainSlashes).to.deep.equal([
                offender.address
            ]);
        });
    });
});
