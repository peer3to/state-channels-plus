import {
    DisputeFraudProofType,
    toSolidityDisputeFraudProofType
} from "@/types/sol-enums";
import { Codec, hash, Type } from "@/utils";
import { chainAcceptsDisputeProof } from "@test/fixtures/ChainProofVerdict";
import {
    committedDisputeLogs,
    killedDisputeLogs
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    expectReductionContinuesCharlie,
    postBypassBelowFinalPoint,
    postJoinerBypassDispute,
    readCharliesCommittedState,
    readDisputeKill,
    readMathState,
    readOwnDisputeState,
    stageSeatedJoinerHistory,
    stageSideChainCountersAgainstCharlie
} from "@test/fixtures/OmittedInboundJoinerStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// Alice and Bob post the chain anchor; Charlie joins,
// the honest history consumes his JOIN and is final past it with his
// signature. Alice then posts a dispute whose only hop jumps from the anchor
// above Charlie's final point, signed by Alice and Bob only, with an inbound
// head below Charlie's JOIN: its walk never needs Charlie.

describe("E2E: dispute validation / dispute final point regression", function () {
    it("the colluders' posted-data dispute that hops from the chain anchor above seated Charlie's final point without his JOIN is killed on chain by Charlie's DisputeFinalPointRegression, and exactly Alice and Bob, who signed both final points, are slashed", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h);
        const alice = h.getPeer(history.aliceIndex);
        const bob = h.getPeer(history.bobIndex);
        const charlie = h.getPeer(history.charlieIndex);
        const joinHash = history.charlieFinal.latestInboundMessageBlockHash;
        expect(
            history.charlieFinal.snapshotData.participants,
            "Charlie is seated in his final history"
        ).to.include(charlie.address);
        expect(
            history.anchor.latestInboundMessageBlockHash,
            "the chain anchor is below Charlie's JOIN"
        ).to.not.equal(joinHash);

        const posted = await postJoinerBypassDispute(h, history);
        expect(posted.dispute.postedAuditingData).to.equal(true);
        expect(
            posted.dispute.input.latestInboundMessageBlockHash,
            "the upload names Charlie's JOIN as the chain inbound head"
        ).to.equal(joinHash);
        expect(posted.hopBlock.height).to.be.greaterThan(
            history.charlieFinal.blockHeight
        );
        expect(
            [...posted.hopBlock.allSignerAddresses],
            "the hop is signed without Charlie"
        ).to.have.members([alice.address, bob.address]);
        expect(
            posted.hopSnapshot.latestInboundMessageBlockHash,
            "the hop's inbound head stays the anchor's"
        ).to.equal(history.anchor.latestInboundMessageBlockHash);
        expect(
            await chainAcceptsDisputeProof(
                h.channelManager,
                posted.dispute,
                posted.auditingData
            ),
            "the chain walks the hop from the anchor without Charlie"
        ).to.equal(true);

        await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
            disputeFraudProofType:
                DisputeFraudProofType.DisputeFinalPointRegression,
            peerIndices: [charlie.index]
        });
        expect(
            await h.control(charlie).query.getDisputeFraudProofTypes().request()
        ).to.deep.equal([
            String(
                toSolidityDisputeFraudProofType(
                    DisputeFraudProofType.DisputeFinalPointRegression
                )
            )
        ]);
        await h.event.waitForPeers("onDisputeKilled", [charlie.index], 1, {
            mode: "atLeast"
        });

        const kill = await readDisputeKill(h, alice.address);
        expect(kill.killer).to.equal(charlie.address);
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeFinalPointRegression
        ]);
        const counter = Codec.decode(
            kill.appliedEncodedProofs[0]!,
            DisputeFraudProofType.DisputeFinalPointRegression
        );
        expect(
            hash(Codec.encode(counter.agreedSnapshot, Type.StateSnapshot)),
            "B is the hop's block"
        ).to.equal(posted.hopSnapshot.hash);
        const final = await h.channelManager.verifyMilestones.staticCall(
            counter.finalProof
        );
        expect(
            final.finalizedSnapshot.snapshotData.latestInboundMessageBlockHash,
            "F is a final point of Charlie's history, past his JOIN"
        ).to.equal(joinHash);
        // the hop B and Charlie's final point F are both signed by Alice and Bob
        await h.assert.dispute.slashedOnChainExactly([
            alice.address,
            bob.address
        ]);
        await h.assert.dispute.mirroredSlashesExactly(
            [charlie.index],
            [alice.address, bob.address]
        );
    });

    it("the colluders' bypass dispute, and Charlie's regression kill does not fit his per-transaction calldata limit while his own upload does -> he stores the counter but sends no kill, his own dispute still lands in the window, and nobody is slashed", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h);
        const alice = h.getPeer(history.aliceIndex);
        const charlie = h.getPeer(history.charlieIndex);
        // the colluders' own audits stay out of the kill race
        await h.rpcStub.suppressDisputeKill(alice.index);
        await h.rpcStub.suppressDisputeKill(history.bobIndex);
        const uploadBytes = await h.dispute.fetchOwnUploadBytes(charlie.index);
        // a small margin over his upload: the kill carries the whole bypass
        // dispute and his final proof, far more
        await h.rpcStub.limitTransactionBytes(charlie.index, uploadBytes + 64);

        await postJoinerBypassDispute(h, history);

        await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
            disputeFraudProofType:
                DisputeFraudProofType.DisputeFinalPointRegression,
            peerIndices: [charlie.index]
        });
        await h.assert.dispute.committedWait({
            peersIndices: [charlie.index],
            expectedCount: 2
        });
        const windowDisputes = (await committedDisputeLogs(h)).filter(
            (log) => log.forkId === history.forkId
        );
        expect(
            windowDisputes.map((log) => log.disputer),
            "Charlie's own dispute was committed beside the bypass"
        ).to.include.members([alice.address, charlie.address]);
        expect(await killedDisputeLogs(h), "no kill was sent").to.deep.equal(
            []
        );
        await h.assert.dispute.slashedOnChainExactly([]);
    });

    it("the colluders' bypass dispute and Charlie's honest dispute share one window: Charlie kills the bypass, and after the window expires the reduction continues Charlie's history on the successor fork, with exactly Alice and Bob, who signed both final points, slashed", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h);
        const alice = h.getPeer(history.aliceIndex);
        const bob = h.getPeer(history.bobIndex);
        const charlie = h.getPeer(history.charlieIndex);
        const posted = await postJoinerBypassDispute(h, history);
        const bypassState = await readMathState(
            h,
            alice.index,
            posted.hopSnapshot
        );

        await h.event.waitForPeers("onDisputeKilled", [charlie.index], 1, {
            mode: "atLeast"
        });
        const kill = await readDisputeKill(h, alice.address);
        expect(kill.killer).to.equal(charlie.address);
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeFinalPointRegression
        ]);
        // Charlie's kill lands with his own dispute in the same window
        await h.assert.dispute.committedWait({
            peersIndices: [charlie.index],
            expectedCount: 2
        });
        const windowDisputes = (await committedDisputeLogs(h)).filter(
            (log) => log.forkId === history.forkId
        );
        expect(
            windowDisputes.map((log) => log.disputer),
            "both disputes were committed in the window"
        ).to.have.members([alice.address, charlie.address]);
        const charliesCommitment = windowDisputes.find(
            (log) => log.disputer === charlie.address
        )!.commitment;
        expect(
            await h.channelManager.getWindowCommitments(
                h.channelId,
                history.forkId
            ),
            "only Charlie's dispute is left to reduce"
        ).to.deep.equal([charliesCommitment]);
        const charliesState = await readOwnDisputeState(
            h,
            history,
            charliesCommitment
        );
        expect(
            charliesState.number,
            "premise: Charlie's history moved past the bypass hop's anchor state"
        ).to.not.equal(bypassState.number);

        const successorState = await expectReductionContinuesCharlie(
            h,
            history,
            charliesState
        );
        expect(
            successorState.participants,
            "the slashed Alice leaves the channel"
        ).to.not.include(alice.address);
        expect(
            successorState.participants,
            "the slashed Bob leaves the channel"
        ).to.not.include(bob.address);
        await h.assert.dispute.slashedOnChainExactly([
            alice.address,
            bob.address
        ]);
    });

    it("the colluders' bypass hop and last block lie below seated Charlie's final point, whose stored proof dropped his JOIN hop -> Charlie kills it with Alice's later signature, his own dispute lands in the window, and the reduction continues his history with only Alice slashed", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h);
        const alice = h.getPeer(history.aliceIndex);
        const bob = h.getPeer(history.bobIndex);
        const charlie = h.getPeer(history.charlieIndex);
        const posted = await postBypassBelowFinalPoint(h, history);
        const bypassState = await readMathState(
            h,
            alice.index,
            posted.hopSnapshot
        );

        await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
            disputeFraudProofType: DisputeFraudProofType.DisputeNotLatestState,
            peerIndices: [charlie.index]
        });
        await h.event.waitForPeers("onDisputeKilled", [charlie.index], 1, {
            mode: "atLeast"
        });
        const kill = await readDisputeKill(h, alice.address);
        expect(kill.killer).to.equal(charlie.address);
        expect(
            kill.appliedProofTypes,
            "no final-history kill reaches a final point below Charlie's"
        ).to.deep.equal([DisputeFraudProofType.DisputeNotLatestState]);
        const charliesState = await readCharliesCommittedState(h, history);
        expect(
            charliesState.number,
            "premise: Charlie's history moved past the bypass hop's anchor state"
        ).to.not.equal(bypassState.number);

        const successorState = await expectReductionContinuesCharlie(
            h,
            history,
            charliesState
        );

        expect(
            successorState.participants,
            "only the submitter leaves the channel"
        ).to.have.members([bob.address, charlie.address]);
        await h.assert.dispute.slashedOnChainExactly([alice.address]);
    });

    it("the same bypass below Charlie's final point, and Charlie posts his own dispute without the kill -> both disputes stay in the window, his higher latest block wins the reduction, and nobody is slashed", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h);
        const alice = h.getPeer(history.aliceIndex);
        const bob = h.getPeer(history.bobIndex);
        const charlie = h.getPeer(history.charlieIndex);
        // skips the kill together with the dispute that carries it
        const skippedKill = await h.rpcStub.suppressDisputeKill(charlie.index);
        const posted = await postBypassBelowFinalPoint(h, history);
        const bypassState = await readMathState(
            h,
            alice.index,
            posted.hopSnapshot
        );
        await skippedKill.waitUntilSkipped();
        await h.execOnHost(
            charlie,
            (sm, args) => sm.disputeManager.dispute(args.forkId),
            { forkId: history.forkId }
        );

        const charliesState = await readCharliesCommittedState(h, history);
        expect(
            charliesState.number,
            "premise: Charlie's history moved past the bypass hop's anchor state"
        ).to.not.equal(bypassState.number);
        expect(
            await h.channelManager.getWindowCommitments(
                h.channelId,
                history.forkId
            ),
            "both disputes are left to reduce"
        ).to.have.length(2);

        const successorState = await expectReductionContinuesCharlie(
            h,
            history,
            charliesState
        );

        expect(await killedDisputeLogs(h), "no kill was sent").to.deep.equal(
            []
        );
        expect(
            successorState.participants,
            "Bob and Charlie stay; Alice asked to leave"
        ).to.have.members([bob.address, charlie.address]);
        await h.assert.dispute.slashedOnChainExactly([]);
    });

    it("the colluders' dispute omits its auditing data and lists seated Charlie in onChainSlashes, which drops him from the set that must sign its hop -> Charlie's DisputeOnChainSlashesNotSubset kills it on chain, and only its submitter is slashed", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h);
        const alice = h.getPeer(history.aliceIndex);
        const charlie = h.getPeer(history.charlieIndex);

        const posted = await postJoinerBypassDispute(h, history, (dispute) => {
            dispute.input.onChainSlashes = [charlie.address];
            dispute.postedAuditingData = false;
        });
        expect(posted.dispute.postedAuditingData).to.equal(false);
        expect(
            await h.channelManager.isAuditingDataOmissionAllowed.staticCall(
                posted.dispute
            ),
            "without Charlie, Alice and Bob alone make the hop final"
        ).to.equal(true);
        expect(
            await h
                .control(charlie)
                .query.getStateSnapshotStructByHash(posted.hopSnapshot.hash)
                .request(),
            "Charlie never held the hop's snapshot"
        ).to.equal(null);

        await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
            disputeFraudProofType:
                DisputeFraudProofType.DisputeOnChainSlashesNotSubset,
            peerIndices: [charlie.index]
        });
        await h.event.waitForPeers("onDisputeKilled", [charlie.index], 1, {
            mode: "atLeast"
        });

        const kill = await readDisputeKill(h, alice.address);
        expect(kill.killer).to.equal(charlie.address);
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeOnChainSlashesNotSubset
        ]);
        await h.assert.dispute.slashedOnChainExactly([alice.address]);
    });

    it("the colluders offer a side-chain final point below seated Charlie's JOIN and below his last milestone's first block B, which consumed the JOIN -> the chain refuses the regression, the attempt slashes its sender, and Charlie's dispute stays committed", async function () {
        const h = TestSession.getHarness();
        const { history, dispute, regression } =
            await stageSideChainCountersAgainstCharlie(h);
        const alice = h.getPeer(history.aliceIndex);
        const charlie = h.getPeer(history.charlieIndex);

        const tx =
            await alice.p2pInstance.stateChannelManagerContract.applyDisputeFraudProofs(
                [
                    {
                        proofType: toSolidityDisputeFraudProofType(
                            DisputeFraudProofType.DisputeFinalPointRegression
                        ),
                        participant: charlie.address,
                        dispute,
                        encodedProof: Codec.encode(
                            regression,
                            DisputeFraudProofType.DisputeFinalPointRegression
                        )
                    }
                ]
            );
        await tx.wait();

        const kills = await h.channelManager.queryFilter(
            h.channelManager.filters.DisputeKilled(h.channelId)
        );
        expect(
            kills.filter((log) => log.args.disputer === charlie.address),
            "no kill of Charlie's dispute lands"
        ).to.have.length(0);
        expect(
            await h.channelManager.getWindowCommitments(
                h.channelId,
                dispute.input.forkId
            )
        ).to.include(hash(Codec.encode(dispute, Type.Dispute)));
        await h.assert.dispute.slashedOnChainExactly([alice.address]);
    });

    it("the colluders prove a side-chain final point below seated Charlie's JOIN at the height of his last milestone's first block B, which consumed the JOIN -> the chain refuses the conflict, the attempt slashes its sender, and Charlie's dispute stays committed", async function () {
        const h = TestSession.getHarness();
        const { history, dispute, conflict } =
            await stageSideChainCountersAgainstCharlie(h);
        const alice = h.getPeer(history.aliceIndex);
        const charlie = h.getPeer(history.charlieIndex);

        const tx =
            await alice.p2pInstance.stateChannelManagerContract.applyDisputeFraudProofs(
                [
                    {
                        proofType: toSolidityDisputeFraudProofType(
                            DisputeFraudProofType.DisputeConflictsWithFinalState
                        ),
                        participant: charlie.address,
                        dispute,
                        encodedProof: Codec.encode(
                            conflict,
                            DisputeFraudProofType.DisputeConflictsWithFinalState
                        )
                    }
                ]
            );
        await tx.wait();

        // the inbound B consumed above the side-chain point's head holds Charlie's JOIN, outside its participants
        const kills = await h.channelManager.queryFilter(
            h.channelManager.filters.DisputeKilled(h.channelId)
        );
        expect(
            kills.filter((log) => log.args.disputer === charlie.address),
            "no kill of Charlie's dispute lands"
        ).to.have.length(0);
        expect(
            await h.channelManager.getWindowCommitments(
                h.channelId,
                dispute.input.forkId
            )
        ).to.include(hash(Codec.encode(dispute, Type.Dispute)));
        await h.assert.dispute.slashedOnChainExactly([alice.address]);
    });
});
