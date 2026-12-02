import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import {
    DisputeFraudProofType,
    toSolidityDisputeFraudProofType
} from "@/types/sol-enums";
import type { Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { chainAcceptsDisputeProof } from "@test/fixtures/ChainProofVerdict";
import { uploadSelfRemovalDispute } from "@test/fixtures/ChallengeBoundaryStaging";
import {
    committedDisputeLogs,
    killedDisputeLogs
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    forgeSideChainFinalProof,
    type JoinerBypassDispute,
    postJoinerBypassDispute,
    readChainReductionWait,
    readDisputeKill,
    readLocalFinalSnapshot,
    readMathState,
    readStoredSnapshot,
    type SeatedJoinerHistory,
    stageSeatedJoinerHistory
} from "@test/fixtures/OmittedInboundJoinerStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { MathTestSession as TestSession } from "@test/harness";
import type { MathStateDecoded } from "@test/utils/mathHarnessAbi";
import type { StateSnapshotStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type { DisputeAuditingDataStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { ethers } from "ethers";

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
            hash(
                Codec.encode(
                    counter.latestFinalizedSnapshot,
                    Type.StateSnapshot
                )
            ),
            "G is the hop's snapshot"
        ).to.equal(posted.hopSnapshot.hash);
        const final = await h.channelManager.verifyMilestones.staticCall(
            counter.finalProof
        );
        expect(
            final.finalizedSnapshot.snapshotData.latestInboundMessageBlockHash,
            "F is a final point of Charlie's history, past his JOIN"
        ).to.equal(joinHash);
        // the hop G and Charlie's final point F are both signed by Alice and Bob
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

    it("the colluders offer side-chain final points below seated Charlie's JOIN against his honest dispute -> the chain refuses both the regression and the conflict counter, the kill attempt slashes its sender, and Charlie's dispute stays committed", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h);
        const alice = h.getPeer(history.aliceIndex);
        const charlie = h.getPeer(history.charlieIndex);

        let auditingData: DisputeAuditingDataStruct | undefined;
        const dispute = await uploadSelfRemovalDispute(
            h,
            charlie.index,
            async (_dispute, constructed) => {
                auditingData = globalThis.structuredClone(constructed);
            },
            { markMalicious: false }
        );
        await h.assert.dispute.committedWait({
            peersIndices: [charlie.index],
            expectedCount: 1
        });
        expect(auditingData, "Charlie's dispute was built").to.exist;
        const builtAuditingData = auditingData!;
        const lastMilestoneIndex =
            dispute.input.stateProof.milestones.length - 1;
        const latestFinalized = Block.fromBlockConfirmation(
            dispute.input.stateProof.milestones[lastMilestoneIndex]!
                .blockConfirmations[0]!
        );
        const latestFinalizedSnapshot = StateSnapshot.from(
            builtAuditingData.milestoneSnapshots.at(-1)!
        );
        expect(
            latestFinalizedSnapshot.hash,
            "G is the snapshot of the last milestone's first block"
        ).to.equal(latestFinalized.stateSnapshotHash);
        expect(
            latestFinalizedSnapshot.latestInboundMessageBlockHash,
            "G is past Charlie's JOIN"
        ).to.equal(history.charlieFinal.latestInboundMessageBlockHash);
        expect(
            latestFinalized.height - 1,
            "a side-chain height lies between the anchor and G"
        ).to.be.greaterThan(history.anchor.blockHeight);

        const below = await forgeSideChainFinalProof(h, history, {
            height: latestFinalized.height - 1,
            genesisStateSnapshotData: builtAuditingData.genesisStateSnapshotData
        });
        const atG = await forgeSideChainFinalProof(h, history, {
            height: latestFinalized.height,
            genesisStateSnapshotData: builtAuditingData.genesisStateSnapshotData
        });
        for (const side of [below, atG]) {
            const walk = await h.channelManager.verifyMilestones.staticCall(
                side.finalProof
            );
            expect(walk.valid, "the side-chain point is final").to.equal(true);
            expect(StateSnapshot.from(walk.finalizedSnapshot).hash).to.equal(
                side.finalSnapshot.hash
            );
            expect(
                side.finalSnapshot.latestInboundMessageBlockHash,
                "the side chain never consumed the JOIN"
            ).to.equal(history.anchor.latestInboundMessageBlockHash);
        }
        // the side chain consumed no JOIN G skipped: there is no block to name
        const regression = {
            finalProof: below.finalProof,
            latestFinalizedSnapshot: latestFinalizedSnapshot.toStruct(),
            joinInboundBlockHash: ethers.ZeroHash
        };
        const conflict = {
            finalProof: atG.finalProof,
            milestoneIndex: lastMilestoneIndex,
            blockIndex: 0,
            latestFinalizedSnapshot: latestFinalizedSnapshot.toStruct()
        };
        expect(
            (
                await h.channelManager.isDisputeFinalPointRegression.staticCall(
                    dispute,
                    regression
                )
            )[0],
            "the side-chain point's inbound is not above G's"
        ).to.equal(false);
        expect(
            (
                await h.channelManager.isDisputeConflictingWithFinalState.staticCall(
                    dispute,
                    conflict
                )
            )[0],
            "the side-chain point's inbound is below G's"
        ).to.equal(false);

        h.contextApi.markMaliciousPeer({ maliciousPeerIndex: alice.index });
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
                    },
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

    it("T4: seated Charlie, whose stored proof keeps only what it must, disputes without auditing data -> his upload posts, for each milestone above the chain anchor, the snapshot its first block commits to, and the chain commits his dispute", async function () {
        const h = TestSession.getHarness();
        const history = await stageSeatedJoinerHistory(h);
        const charlie = h.getPeer(history.charlieIndex);
        await h.transition.advanceState({
            count: 2,
            waitForPeers: [history.aliceIndex, history.bobIndex, charlie.index],
            waitForFinalization: true
        });
        await h.control(charlie).dispute.setForceExit(true).request();

        await disputeOnHost(h, charlie.index, history.forkId);

        const log = (await committedDisputeLogs(h)).find(
            (entry) =>
                entry.forkId === history.forkId &&
                entry.disputer === charlie.address
        );
        expect(log, "the chain committed Charlie's dispute").to.exist;
        const transaction = await h.provider.getTransaction(
            log!.transactionHash
        );
        const upload = h.channelManager.interface.parseTransaction({
            data: transaction!.data
        })!;
        expect(upload.name, "Charlie omits his auditing data").to.equal(
            "uploadDispute"
        );
        const dispute = Codec.decode(
            upload.args[0].signedDispute.encodedDispute,
            Type.Dispute
        );
        const firstBlocks = dispute.input.stateProof.milestones.map(
            ({ blockConfirmations: [first] }) =>
                Block.fromBlockConfirmation(first)
        );
        const above = firstBlocks
            .map((block, index) => ({ block, index }))
            .filter(({ block }) => block.height > history.anchor.blockHeight);
        expect(
            above.length,
            "premise: Charlie's proof has a milestone above the anchor"
        ).to.be.greaterThan(0);
        const posted = upload.args[1].map(
            (snapshot: StateSnapshotStruct) =>
                StateSnapshot.from(
                    Codec.decode(
                        Codec.encode(snapshot, Type.StateSnapshot),
                        Type.StateSnapshot
                    )
                ).hash
        );
        expect(posted).to.have.length(firstBlocks.length);
        expect(above.map(({ index }) => posted[index])).to.deep.equal(
            above.map(({ block }) => block.stateSnapshotHash)
        );
        expect(
            await h.channelManager.getWindowCommitments(
                h.channelId,
                history.forkId
            )
        ).to.include(log!.commitment);
    });
});

/** The Math state of the dispute Charlie committed as `commitment`. */
async function readOwnDisputeState(
    h: MathPeerTestHarness,
    history: SeatedJoinerHistory,
    commitment: Hash
): Promise<MathStateDecoded> {
    const charlie = h.getPeer(history.charlieIndex);
    const charliesDispute = await h
        .control(charlie)
        .query.getDispute(commitment)
        .request();
    expect(charliesDispute, "Charlie holds his dispute").to.exist;
    const charliesLatest = await readStoredSnapshot(
        h,
        charlie.index,
        Codec.decode(charliesDispute!.encodedDispute, Type.Dispute).input
            .latestStateSnapshotHash as Hash
    );
    return readMathState(h, charlie.index, charliesLatest);
}

/**
 * The reduction continues `charliesState` on the successor fork, where
 * Charlie is seated with his balance. Returns the successor fork's state.
 */
async function expectReductionContinuesCharlie(
    h: MathPeerTestHarness,
    history: SeatedJoinerHistory,
    charliesState: MathStateDecoded
): Promise<MathStateDecoded> {
    const charlie = h.getPeer(history.charlieIndex);
    await h.assert.dispute.reductionCompletedWait({
        sourceForkId: history.forkId,
        peerIndices: [charlie.index]
    });

    const successorForkId = await h
        .control(charlie)
        .query.getCompletedReductionForkId(history.forkId)
        .request();
    expect(successorForkId).to.not.equal(null);
    expect(
        await readChainReductionWait(h, history.forkId),
        "the chain reduced to Charlie's successor fork"
    ).to.equal(successorForkId);
    const genesisHash = await h
        .control(charlie)
        .query.getGenesisSnapshotHash(successorForkId!)
        .request();
    expect(genesisHash, "Charlie holds the successor genesis").to.exist;
    const successorState = await readMathState(
        h,
        charlie.index,
        await readStoredSnapshot(h, charlie.index, genesisHash!)
    );
    expect(
        successorState.number,
        "the successor fork continues Charlie's latest state"
    ).to.equal(charliesState.number);
    const charlieSeat = successorState.participants.indexOf(charlie.address);
    expect(
        charlieSeat,
        "Charlie is seated on the successor fork"
    ).to.be.at.least(0);
    expect(
        successorState.balances[charlieSeat],
        "Charlie keeps his balance from his history"
    ).to.equal(
        charliesState.balances[
            charliesState.participants.indexOf(charlie.address)
        ]
    );
    return successorState;
}

/** The Math state of Charlie's dispute, once it is committed beside the bypass. */
async function readCharliesCommittedState(
    h: MathPeerTestHarness,
    history: SeatedJoinerHistory
): Promise<MathStateDecoded> {
    const charlie = h.getPeer(history.charlieIndex);
    await h.assert.dispute.committedWait({
        peersIndices: [charlie.index],
        expectedCount: 2
    });
    const charliesLog = (await committedDisputeLogs(h)).find(
        (log) =>
            log.forkId === history.forkId && log.disputer === charlie.address
    );
    expect(charliesLog, "Charlie posted his own dispute").to.exist;
    return readOwnDisputeState(h, history, charliesLog!.commitment);
}

/**
 * Alice posts the bypass dispute with its hop, which is also its last block,
 * strictly between the old final point past Charlie's JOIN and Charlie's
 * later one. Checks that Charlie's own proof holds no final point past the
 * JOIN at or below the hop.
 */
async function postBypassBelowFinalPoint(
    h: MathPeerTestHarness,
    history: SeatedJoinerHistory
): Promise<JoinerBypassDispute> {
    const charlie = h.getPeer(history.charlieIndex);
    await h.transition.advanceState({
        count: 3,
        waitForPeers: [history.aliceIndex, charlie.index],
        waitForFinalization: true
    });
    const final = await readLocalFinalSnapshot(
        h,
        charlie.index,
        history.forkId
    );
    const height = history.charlieFinal.blockHeight + 1;
    expect(height, "the hop lies below Charlie's final point").to.be.lessThan(
        final.blockHeight
    );
    const own = await h.dispute.fetchConstructedDispute(
        charlie.index,
        history.forkId
    );
    expect(
        own.auditingData.milestoneSnapshots.map((snapshot) =>
            Number(snapshot.blockHeight)
        ),
        "Charlie's proof holds no final point at or below the hop"
    ).to.deep.equal([final.blockHeight]);

    const posted = await postJoinerBypassDispute(h, history, undefined, {
        height
    });

    expect(
        posted.dispute.input.stateProof.milestones.flatMap((milestone) =>
            milestone.blockConfirmations.map(
                (confirmation) =>
                    Block.fromBlockConfirmation(confirmation).height
            )
        ),
        "no block of the bypass reaches Charlie's final height"
    ).to.deep.equal([height]);
    expect(
        await chainAcceptsDisputeProof(
            h.channelManager,
            posted.dispute,
            posted.auditingData
        ),
        "the chain walks the hop from the anchor without Charlie"
    ).to.equal(true);
    return posted;
}
