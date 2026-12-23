import {
    BELOW_ANCHOR_AUDITOR,
    stageAuditorBelowChainAnchor
} from "@test/fixtures/ChallengeBoundaryStaging";
import {
    chainSnapshot,
    freshSpectatorSyncedFrom,
    proofHeights,
    servedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import {
    blockSnapshotHashAt,
    buildProofView,
    coversAll,
    heightRange,
    hopUnion,
    localFinalizedView,
    stageFinalBlocks,
    stageFinalJoinThenUnfinalizedTail,
    stageFinalThenUnfinalizedTail,
    stageFinalityFromNextBlock,
    stageJoinThenLeave,
    stageJoinHopWithLaterFinalPoint,
    stageTwoJoins,
    stageSuccessorBlockZero,
    stageUnpostedSuccessorFork,
    storedConfirmations,
    verifyProofView,
    walkAllTiersView,
    walkGenesisProofWithGenesis,
    postSnapshotFrom,
    prepareSameForkView
} from "@test/fixtures/ProofOwnerStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

describe("Unit: AgreementManager proof construction", function () {
    describe("backward search and milestone shape", function () {
        // U22, genesis case (no final point; the genesis-linked block-0 run):
        // "latest block missing a signature → one unfinalized genesis-linked
        // milestone, the chain walk accepts it" in AgreementManager.test.ts

        it("U22: backward construction finds the latest final point and appends the unfinalized tail to its milestone", async function () {
            const h = TestSession.getHarness();
            const { observerIndex, finalHeight, latestHeight } =
                await stageFinalThenUnfinalizedTail(h, { postAnchor: false });

            const view = await buildProofView(h, observerIndex);

            // the latest final point, then its two unfinalized tail blocks
            expect(view.milestoneHeights).to.deep.equal([
                [finalHeight, finalHeight + 1, latestHeight]
            ]);
            expect(view.start.hash).to.equal(view.genesisHash);
            expect(view.finalized.hash).to.equal(
                await blockSnapshotHashAt(h, observerIndex, finalHeight)
            );
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.finalized.hash).to.equal(view.finalized.hash);
            expect(view.chainWalk.replayBlockIndex).to.equal(1);
        });

        it("U23: a later final starting block whose run overlaps the join milestone stays a separate last milestone", async function () {
            const h = TestSession.getHarness();
            const {
                joinHeight: j,
                observerIndex,
                latestHeight: t
            } = await stageJoinHopWithLaterFinalPoint(h, { postAnchor: false });

            const view = await buildProofView(h, observerIndex);

            // the join hop needs j..t (the late signer signs only t); the
            // backward search proves t - 1 final with t - 1 and t
            expect(t - 1).to.be.greaterThan(j);
            expect(view.milestoneHeights).to.deep.equal([
                heightRange(j, t),
                [t - 1, t]
            ]);
            expect(view.finalized.hash).to.equal(
                await blockSnapshotHashAt(h, observerIndex, t - 1)
            );
            // both hops keep their evidence: the chain proves each of them
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.finalized.hash).to.equal(view.finalized.hash);
        });

        it("D6: a hop whose JOIN is consumed after the chain anchor and whose joiner exits within it, to a block after the exit → without the joiner's signature the chain walk does not prove it final; the SDK's maintained hop ends at the joiner's last signed block and keeps that signature", async function () {
            const h = TestSession.getHarness();
            const {
                anchor,
                joinHeight: j,
                leaveHeight: k,
                joinerIndex,
                latestHeight
            } = await stageJoinThenLeave(h);
            const joiner = h.getPeer(joinerIndex).address;
            // one hop from the chain anchor straight to the latest block,
            // which the joiner (gone after k) never signed
            const [latest] = await storedConfirmations(h, 0, [latestHeight]);
            const walkWithout = (
                await walkAllTiersView(h, 0, {
                    milestones: [{ blockConfirmations: [latest] }]
                })
            ).find((walk) => walk.tier === "chain")!;

            const view = await buildProofView(h, 0, { finalizedOnly: true });

            // the hop starts at the chain anchor below the join; the joiner
            // is in neither snapshot of the direct hop
            expect(walkWithout.start!.hash).to.equal(anchor.hash);
            expect(view.start.hash).to.equal(anchor.hash);
            expect(view.startParticipants).to.not.include(joiner);
            expect(walkWithout.valid).to.equal(false);
            // each set change is its own milestone: the join, then the exit
            // block, the last block carrying the joiner's signature, which
            // keeps it; the next hop reaches the latest block
            expect(view.milestoneHeights).to.deep.equal([
                [j],
                [k],
                [latestHeight]
            ]);
            expect(view.milestoneParticipants[0]).to.include(joiner);
            expect(view.milestoneSigners[1][0]).to.include(joiner);
            expect(view.milestoneParticipants[1]).to.not.include(joiner);
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.finalized.height).to.equal(latestHeight);
        });

        it("D6 control: an ordinary join hop → the SDK's set is the previous and resulting participants (the joiner is resulting), and the proof is unchanged", async function () {
            const h = TestSession.getHarness();
            const { joinHeight: j, observerIndex } =
                await stageFinalJoinThenUnfinalizedTail(h);
            const joiner = h.getPeer(2).address;

            const finalized = await buildProofView(h, observerIndex, {
                finalizedOnly: true
            });
            const view = await buildProofView(h, observerIndex);

            expect(finalized.startParticipants).to.not.include(joiner);
            expect(finalized.milestoneParticipants[0]).to.include(joiner);
            // the SDK keeps only the signatures its set requires
            expect(finalized.milestoneHeights).to.deep.equal([[j]]);
            expect([
                ...new Set(finalized.milestoneSigners[0].flat())
            ]).to.have.members(hopUnion(finalized, 0));
            expect(finalized.chainWalk.valid).to.equal(true);
            expect(view.milestoneHeights).to.deep.equal([[j, j + 1, j + 2]]);
            expect(view.chainWalk.valid).to.equal(true);
        });

        it("U104: two joins → each join milestone is the minimum forward run proving its hop, the last milestone is found backward from the latest block", async function () {
            const h = TestSession.getHarness();
            const { changeHeights, latestHeight } = await stageTwoJoins(h);
            expect(changeHeights).to.have.length(2);

            const view = await buildProofView(h, 0);

            expect(view.milestoneHeights).to.have.length(3);
            for (const i of [0, 1]) {
                const blocks = view.milestoneSigners[i];
                expect(view.milestoneHeights[i][0]).to.equal(changeHeights[i]);
                // the run proves its hop, and stops at the block completing it
                expect(coversAll(blocks, hopUnion(view, i))).to.equal(true);
                expect(
                    coversAll(blocks.slice(0, -1), hopUnion(view, i))
                ).to.equal(false);
            }
            // the latest block is fully signed: the backward search from it
            // stops at once, so the last milestone is that block alone and it
            // is the final point
            expect(view.milestoneHeights[2]).to.deep.equal([latestHeight]);
            expect(view.finalized.hash).to.equal(
                await blockSnapshotHashAt(h, 0, latestHeight)
            );
            expect(view.chainWalk.valid).to.equal(true);
        });

        it("U105: no later final point above the join milestone → the join milestone extends to the latest block, no second milestone at its start", async function () {
            const h = TestSession.getHarness();
            const { joinHeight: j, observerIndex } =
                await stageFinalJoinThenUnfinalizedTail(h);

            const view = await buildProofView(h, observerIndex);

            expect(view.milestoneHeights).to.deep.equal([[j, j + 1, j + 2]]);
            expect(view.finalized.hash).to.equal(
                await blockSnapshotHashAt(h, observerIndex, j)
            );
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.replayBlockIndex).to.equal(1);
        });

        it("U103: block n+1 supplies the finality evidence of n → the proof ends at n+1 and its final point is n", async function () {
            const h = TestSession.getHarness();
            const { observerIndex, height: n } =
                await stageFinalityFromNextBlock(h);

            const view = await buildProofView(h, observerIndex);
            const finalizedOnly = await buildProofView(h, observerIndex, {
                finalizedOnly: true
            });
            const prepared = await prepareSameForkView(h, observerIndex);

            const finalPoint = await blockSnapshotHashAt(h, observerIndex, n);
            expect(view.milestoneHeights).to.deep.equal([[n, n + 1]]);
            expect(view.finalized.hash).to.equal(finalPoint);
            expect(view.chainWalk.valid).to.equal(true);
            // block n + 1 is evidence, not an unfinalized tail to drop
            expect(finalizedOnly.milestoneHeights).to.deep.equal([[n, n + 1]]);
            // the snapshot update targets the proven final point
            expect(prepared.callDataCount).to.equal(1);
            expect(prepared.expectedSnapshotHash).to.equal(finalPoint);
        });
    });

    describe("construction start", function () {
        it("U24: a builder whose own finalized state reaches the chain's anchor → construction starts at that anchor, the chain anchor", async function () {
            const h = TestSession.getHarness();
            const { anchor } = await stageFinalBlocks(h, {
                postAnchor: true,
                finalBlocks: 2
            });

            const view = await buildProofView(h, 2);

            expect(view.start.hash).to.equal(anchor!.hash);
            expect(
                view.milestoneHeights
                    .flat()
                    .every((height) => height > anchor!.height)
            ).to.equal(true);
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.start!.hash).to.equal(anchor!.hash);
        });

        it("U24: a builder whose own finalized state is below a newer chain anchor → construction starts at the chain's anchor, which the chain walk accepts", async function () {
            const h = TestSession.getHarness();
            const builder = BELOW_ANCHOR_AUDITOR.belowAnchorIndex;
            const { anchor } = await stageAuditorBelowChainAnchor(h, {
                tailBlocks: 0,
                isAnchorEventHeldBelow: true
            });
            expect(
                (await localFinalizedView(h, builder))?.height ?? -1,
                "the builder's own finalized state is below the chain anchor"
            ).to.be.lessThan(anchor.blockHeight);

            const view = await buildProofView(h, builder);

            expect(view.start.hash).to.equal(anchor.hash);
            expect(view.chainWalk.start!.hash).to.equal(anchor.hash);
            expect(view.chainWalk.valid).to.equal(true);
        });

        it("U25: a local finalized state ahead of the chain anchor → verification starts there, construction still starts at the anchor", async function () {
            const h = TestSession.getHarness();
            const { latestHeight } = await stageFinalBlocks(h, {
                postAnchor: false,
                finalBlocks: 1
            });

            const localFinalized = await localFinalizedView(h, 0);
            const view = await buildProofView(h, 0);
            const verified = await verifyProofView(h, 0, view.stateProof);

            expect(localFinalized!.height).to.equal(latestHeight);
            expect(view.start.hash).to.equal(view.genesisHash);
            expect(verified.thrown).to.equal(null);
            expect(verified.walk!.tier).to.equal("localFinalized");
            expect(verified.walk!.start!.hash).to.equal(localFinalized!.hash);
            expect(verified.walk!.valid).to.equal(true);
        });

        it("U93: verifying from local finalized height 3 while the chain holds anchor 1 → neither moves; construction still starts at anchor 1 and the chain accepts it", async function () {
            const h = TestSession.getHarness();
            const { anchor, latestHeight } = await stageFinalBlocks(h, {
                postAnchor: true,
                finalBlocks: 2
            });

            const localFinalized = await localFinalizedView(h, 0);
            const before = await buildProofView(h, 0);
            const verified = await verifyProofView(h, 0, before.stateProof);
            const after = await buildProofView(h, 0);

            expect(localFinalized!.height).to.equal(latestHeight);
            expect(verified.walk!.tier).to.equal("localFinalized");
            expect(verified.walk!.start!.height).to.equal(latestHeight);
            expect(verified.walk!.valid).to.equal(true);
            // the chain keeps the anchor
            expect((await chainSnapshot(h)).hash).to.equal(anchor!.hash);
            // construction is unchanged by the verification
            expect(after.start.hash).to.equal(anchor!.hash);
            expect(after.milestoneHeights).to.deep.equal(
                before.milestoneHeights
            );
            expect(after.chainWalk.valid).to.equal(true);
            expect(after.chainWalk.start!.hash).to.equal(anchor!.hash);
        });
    });

    describe("successor fork", function () {
        it("U101: successor fork while the chain anchor is on its ancestor → the genesis proof (block zero alone) starts at the successor genesis; the chain tier walks from that genesis", async function () {
            const h = TestSession.getHarness();
            const { successorForkId, ancestorAnchor, release } =
                await stageUnpostedSuccessorFork(h);
            try {
                const view = await buildProofView(h, 0, {
                    forkId: successorForkId
                });
                const tiers = await walkAllTiersView(
                    h,
                    0,
                    view.stateProof,
                    successorForkId
                );

                // a proof is never empty: block zero alone
                expect(view.milestoneHeights).to.deep.equal([[0]]);
                expect(view.start.hash).to.equal(view.genesisHash);
                expect(view.start.forkId).to.equal(successorForkId);
                expect(view.finalized.hash).to.equal(view.genesisHash);
                // no local final state on a fork without produced blocks; the
                // chain walks from the successor genesis
                expect(tiers.map((walk) => walk.tier)).to.deep.equal(["chain"]);
                for (const walk of tiers) {
                    expect(walk.start!.hash, walk.tier).to.equal(
                        view.genesisHash
                    );
                    expect(walk.valid, walk.tier).to.equal(true);
                    expect(walk.finalized.forkId, walk.tier).to.equal(
                        successorForkId
                    );
                    expect(walk.finalized.hash, walk.tier).to.not.equal(
                        ancestorAnchor.hash
                    );
                    expect(walk.finalized.hash, walk.tier).to.equal(
                        view.genesisHash
                    );
                }
            } finally {
                await release();
            }
        });

        it("U101: successor fork while the chain anchor is on its ancestor → a proof of block zero and an unfinalized block 1 starts at the successor genesis; the chain tier walks from that genesis", async function () {
            const h = TestSession.getHarness();
            const { successorForkId, ancestorAnchor, writerIndex, release } =
                await stageSuccessorBlockZero(h);
            try {
                const view = await buildProofView(h, writerIndex, {
                    forkId: successorForkId
                });
                const tiers = await walkAllTiersView(
                    h,
                    writerIndex,
                    view.stateProof,
                    successorForkId
                );

                // block zero is the final point; block 1 is the tail
                expect(view.milestoneHeights).to.deep.equal([[0, 1]]);
                expect(view.start.hash).to.equal(view.genesisHash);
                expect(view.start.forkId).to.equal(successorForkId);
                expect(view.finalized.hash).to.equal(view.genesisHash);
                expect(view.chainWalk.valid).to.equal(true);
                expect(view.chainWalk.start!.hash).to.equal(view.genesisHash);
                expect(view.chainWalk.replayBlockIndex).to.equal(1);
                // nothing is final on the successor; the chain walks from the
                // successor genesis
                expect(tiers.map((walk) => walk.tier)).to.deep.equal(["chain"]);
                for (const walk of tiers) {
                    expect(walk.start!.hash, walk.tier).to.equal(
                        view.genesisHash
                    );
                    expect(walk.valid, walk.tier).to.equal(true);
                    expect(walk.replayBlockIndex, walk.tier).to.equal(1);
                    expect(walk.finalized.forkId, walk.tier).to.equal(
                        successorForkId
                    );
                    expect(walk.finalized.hash, walk.tier).to.not.equal(
                        ancestorAnchor.hash
                    );
                    expect(walk.finalized.hash, walk.tier).to.equal(
                        view.genesisHash
                    );
                }
            } finally {
                await release();
            }
        });

        it("U102: the ancestor fork's genesis data supplied for the successor fork → no tier establishes the successor genesis", async function () {
            const h = TestSession.getHarness();
            const { sourceForkId, successorForkId, release } =
                await stageUnpostedSuccessorFork(h);
            try {
                const tiers = await walkGenesisProofWithGenesis(h, {
                    forkId: successorForkId,
                    genesisForkId: sourceForkId
                });

                expect(tiers.map((walk) => walk.tier)).to.deep.equal(["chain"]);
                expect(tiers.every((walk) => !walk.valid)).to.equal(true);
            } finally {
                await release();
            }
        });

        it("U102: the successor genesis data with a substituted origin fork → no tier establishes the successor genesis", async function () {
            const h = TestSession.getHarness();
            const { successorForkId, release } =
                await stageUnpostedSuccessorFork(h);
            try {
                const control = await walkGenesisProofWithGenesis(h, {
                    forkId: successorForkId,
                    genesisForkId: successorForkId
                });
                const tiers = await walkGenesisProofWithGenesis(h, {
                    forkId: successorForkId,
                    genesisForkId: successorForkId,
                    originForkId: ethers.hexlify(ethers.randomBytes(32))
                });

                // control: the genuine successor genesis verifies
                expect(control.every((walk) => walk.valid)).to.equal(true);
                expect(tiers.map((walk) => walk.tier)).to.deep.equal(["chain"]);
                expect(tiers.every((walk) => !walk.valid)).to.equal(true);
            } finally {
                await release();
            }
        });
    });

    describe("reconstruction", function () {
        it("U117: history pruned below the observed anchor, a join hop and virtual-voting evidence above it → the latest proof and its replay state remain", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                anchor,
                joinHeight: j,
                observerIndex,
                latestHeight: t
            } = await stageJoinHopWithLaterFinalPoint(h, { postAnchor: true });
            const before = await buildProofView(h, observerIndex);
            // the maintained proof pruned the history at and below the anchor
            for (const height of heightRange(0, anchor!.height))
                expect(
                    await h
                        .control(h.getPeer(observerIndex))
                        .query.getBlockByHeight(forkId, height)
                        .request(),
                    `history below the anchor is gone: no block ${height}`
                ).to.equal(null);

            const latest = await buildProofView(h, observerIndex);
            const verified = await verifyProofView(
                h,
                observerIndex,
                latest.stateProof
            );

            // the same proof as before pruning: nothing below the anchor is used
            expect(latest.start.hash).to.equal(anchor!.hash);
            expect(latest.milestoneHeights).to.deep.equal(
                before.milestoneHeights
            );
            expect(latest.milestoneHeights).to.deep.equal([
                heightRange(j, t),
                [t - 1, t]
            ]);
            expect(latest.chainWalk.valid).to.equal(true);
            // the latest final state is verified and its full state is held
            expect(verified.walk!.valid).to.equal(true);
            expect(
                await h
                    .control(h.getPeer(observerIndex))
                    .query.getStateMachineState(latest.finalized.stateHash)
                    .request()
            ).to.not.equal(null);
        });

        it("U117: a spectator synced at the anchor as its latest finalized state → the anchor block, snapshot and full state are stored and its anchor proof verifies", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor } = await stageFinalBlocks(h, {
                postAnchor: true,
                finalBlocks: 0
            });
            const payload = await servedPayload(h, h.getPeer(0), forkId);
            expect(proofHeights(payload)).to.deep.equal([[anchor!.height]]);
            expect(Number(payload.milestoneSnapshots[0].blockHeight)).to.equal(
                anchor!.height
            );
            const spectator = await freshSpectatorSyncedFrom(
                h,
                h.getPeer(0),
                [0, 1, 2],
                [0, 1, 2],
                forkId
            );
            const query = h.control(spectator).query;
            const atAnchor = await buildProofView(h, spectator.index, {
                height: anchor!.height
            });

            expect(atAnchor.start.hash).to.equal(anchor!.hash);
            expect(atAnchor.milestoneHeights).to.deep.equal([[anchor!.height]]);
            expect(atAnchor.chainWalk.valid).to.equal(true);
            expect(atAnchor.finalized.hash).to.equal(anchor!.hash);
            const stored = await query
                .getBlockByHeight(forkId, anchor!.height)
                .request();
            expect(stored?.stateSnapshotHash).to.equal(anchor!.hash);
            expect(
                await query.getStateSnapshotStructByHash(anchor!.hash).request()
            ).to.not.equal(null);
            expect(
                await query
                    .getStateMachineState(atAnchor.finalized.stateHash)
                    .request()
            ).to.equal(payload.latestFinalizedEncodedState);
        });

        it("U117: a spectator synced from a proof with a join hop and virtual-voting evidence above the anchor holds no history below the join → its latest proof rebuilds from the anchor, verifies, and its replay state is held", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                anchor,
                joinHeight: j,
                observerIndex,
                latestHeight: t
            } = await stageJoinHopWithLaterFinalPoint(h, { postAnchor: true });
            const served = await buildProofView(h, observerIndex);
            const payload = await servedPayload(
                h,
                h.getPeer(observerIndex),
                forkId
            );
            expect(proofHeights(payload)).to.deep.equal(
                served.milestoneHeights
            );
            expect(j).to.be.greaterThan(anchor!.height);
            expect(served.finalized.height).to.equal(t - 1);
            expect(served.finalized.height).to.be.greaterThan(anchor!.height);
            expect(
                ethers.keccak256(payload.latestFinalizedEncodedState)
            ).to.equal(served.finalized.stateHash);
            const spectator = await freshSpectatorSyncedFrom(
                h,
                h.getPeer(observerIndex),
                [0, 1, 2],
                [0, 1, 2],
                forkId
            );
            const query = h.control(spectator).query;
            await waitFor(
                async () =>
                    (await query.getNextBlockHeight(forkId).request()) ===
                    t + 1,
                h.event.protocolEventTimeoutMs()
            );

            const latest = await buildProofView(h, spectator.index);
            const verified = await verifyProofView(
                h,
                spectator.index,
                latest.stateProof
            );

            // the sync stored nothing below the join: no older history to keep
            for (const height of heightRange(0, j - 1))
                expect(
                    await query.getBlockByHeight(forkId, height).request(),
                    `no block at height ${height}`
                ).to.equal(null);
            expect(served.milestoneHeights).to.deep.equal([
                heightRange(j, t),
                [t - 1, t]
            ]);
            // the synced evidence rebuilds the served proof from the anchor
            expect(latest.start.hash).to.equal(anchor!.hash);
            expect(latest.milestoneHeights).to.deep.equal(
                served.milestoneHeights
            );
            expect(latest.chainWalk.valid).to.equal(true);
            expect(latest.finalized).to.deep.equal(served.finalized);
            expect(verified.walk!.valid).to.equal(true);
            expect(
                await query
                    .getStateMachineState(latest.finalized.stateHash)
                    .request()
            ).to.equal(payload.latestFinalizedEncodedState);
        });
    });

    describe("consumers of the maintained proof", function () {
        it("U98: snapshot posting takes the maintained proof → the update is sent and the chain adopts the last milestone's first block", async function () {
            const h = TestSession.getHarness();
            const { observerIndex, latestHeight: t } =
                await stageJoinHopWithLaterFinalPoint(h, { postAnchor: true });
            const finalPoint = await blockSnapshotHashAt(
                h,
                observerIndex,
                t - 1
            );
            const sends = await h.rpcStub.failFirstAdoptionPost(
                observerIndex,
                0
            );

            const posted = await postSnapshotFrom(h, observerIndex);
            const sent = await sends.restore();

            expect(posted).to.equal("posted");
            expect(sent.flat()).to.include("updateStateSnapshotSameFork");
            expect((await chainSnapshot(h)).hash).to.equal(finalPoint);
        });
    });
});
