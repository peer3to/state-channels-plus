import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import { stageAnchoredSyncPayload } from "@test/fixtures/HistoricSyncStaging";
import {
    chainSnapshot,
    servedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import { proofHeights } from "@test/fixtures/MilestoneSyncStaging";
import {
    stageJoinThenLeave,
    storedConfirmations
} from "@test/fixtures/ProofOwnerStaging";
import {
    advanceCapturing,
    applyOnFreshRequester,
    constructProof,
    craftProofBlock,
    postSnapshotAt,
    servedBlock,
    servedProjections,
    servedRunPayload,
    servingProof,
    servedState,
    snapshotWithout,
    stageAnchoredHistory,
    stageConflictingOverlapPayload,
    stageMergedSignaturePayload,
    stageHeldUnpostedLeave,
    stageSeparatedEvidencePayload,
    storedBlocks,
    syncSpectatorFromAllRunningPeers
} from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";
import { getBytes } from "ethers";

// A fresh requester (a held spectator with no history of its own) applies
// served payloads through the real sync, then rebuilds its
// own proof with `AgreementManager.buildStateProof` and walks it on chain.
describe("Unit: SpectateService sync persistence and reconstruction", function () {
    describe("proof start below the receiver's finalized state", function () {
        it("U54/U56: a proof from the anchor reaching the receiver's own finalized head → accepted again without installing its state again or re-running a block, stored blocks, signers and state unchanged", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor, payload, latestHeight } =
                await stageAnchoredHistory(h, { blocksAfter: 2 });
            const heights = proofHeights(payload).flat();
            const tipStateHash = await h
                .control(h.getPeer(0))
                .query.getLatestStateMachineStateHash(forkId)
                .request();
            const outcome = await applyOnFreshRequester(
                h,
                forkId,
                [payload, payload],
                { inspect: { heights }, readLocalFinality: true }
            );
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: latestHeight },
                { accepted: true, threw: "", head: latestHeight }
            ]);
            // premise: the receiver's finality is above the proof start
            expect(outcome.localFinalizedHeights[0]).to.be.greaterThan(
                anchor.blockHeight
            );
            // the second apply keeps what the receiver already holds
            expect(outcome.stateWrites).to.deep.equal([1, 0]);
            expect(outcome.replays[1]).to.equal(0);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            expect(outcome.installedStateHash).to.equal(tipStateHash);
            expect(outcome.blocks).to.deep.equal(
                servedProjections(payload, heights)
            );
        });

        it("U54/U56: a proof from the anchor reaching past the receiver's finalized head → accepted, the newer state installed and its proof the receiver's", async function () {
            const h = TestSession.getHarness();
            const staged = await stageAnchoredHistory(h, { blocksAfter: 2 });
            const older = staged.payload;
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            const newer = await servedPayload(h, h.getPeer(0), staged.forkId);
            const tip = staged.latestHeight + 2;
            const tipStateHash = await h
                .control(h.getPeer(0))
                .query.getLatestStateMachineStateHash(staged.forkId)
                .request();
            const outcome = await applyOnFreshRequester(
                h,
                staged.forkId,
                [older, newer],
                { readLocalFinality: true, reconstruct: true }
            );
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: staged.latestHeight },
                { accepted: true, threw: "", head: tip }
            ]);
            // premise: the receiver's finality is above the newer proof's start
            expect(outcome.localFinalizedHeights[0]).to.be.greaterThan(
                staged.anchor.blockHeight
            );
            expect(outcome.stateWrites).to.deep.equal([1, 1]);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            expect(outcome.installedStateHash).to.equal(tipStateHash);
            // which served blocks the minimal proof keeps is the module's
            // concern: the receiver's own proof reaches the tip and verifies
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                latestProofHeight: tip
            });
        });

        it("U56/E08: an honest responder's valid proof ending below the receiver's finalized state, open-ended request → no fault: the receiver keeps its newer view and state, nothing installed, responder not blacklisted", async function () {
            const h = TestSession.getHarness();
            // the older proof is what an honest responder that restarted
            // before the newer blocks would still serve
            const staged = await stageAnchoredHistory(h, { blocksAfter: 2 });
            const older = staged.payload;
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            const newer = await servedPayload(h, h.getPeer(0), staged.forkId);
            const tip = staged.latestHeight + 2;
            const tipStateHash = await h
                .control(h.getPeer(0))
                .query.getLatestStateMachineStateHash(staged.forkId)
                .request();
            const outcome = await applyOnFreshRequester(h, staged.forkId, [
                newer,
                older
            ]);
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: tip },
                { accepted: true, threw: "", head: tip }
            ]);
            // the older proof installs no state and replays nothing
            expect(outcome.stateWrites).to.deep.equal([1, 0]);
            expect(outcome.replays[1]).to.equal(0);
            expect(outcome.installedStateHash).to.equal(tipStateHash);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
        });

        it("U55: a receiver holding the anchor state is served an earlier genuine state with the run through the tip → its own state replays the run, accepted, not blacklisted", async function () {
            const h = TestSession.getHarness();
            // peer 2 is cut off: the run above the anchor stays unfinal
            const { forkId, anchor, latestHeight, payload } =
                await stageAnchoredHistory(h, {
                    blocksAfter: 2,
                    cutPeer: true
                });
            const a = anchor.blockHeight;
            const anchorBlock = await servedBlock(h, forkId, a);
            const ownAnchor = servingProof(
                payload,
                [[anchorBlock.confirmation]],
                [anchor.toStruct()],
                await servedState(h, anchor.toStruct())
            );
            // the run a..tip served with the state before the anchor
            const earlier = await servedBlock(h, forkId, a - 1);
            const { payload: earlierState } = await servedRunPayload(
                h,
                forkId,
                payload,
                { from: a, to: latestHeight },
                earlier.snapshot
            );
            const tipStateHash = await h
                .control(h.getPeer(0))
                .query.getLatestStateMachineStateHash(forkId)
                .request();
            const outcome = await applyOnFreshRequester(h, forkId, [
                ownAnchor,
                earlierState
            ]);
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: a },
                { accepted: true, threw: "", head: latestHeight }
            ]);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            expect(outcome.installedStateHash).to.equal(tipStateHash);
        });
    });

    describe("persistence from the observed anchor", function () {
        it("U57: a run served from an older anchor while the chain anchor moved into it → accepted, the material from the new anchor on is kept, the rebuilt proof starts at the new anchor and verifies on chain", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor, latestHeight, payload } =
                await stageAnchoredHistory(h, { blocksAfter: 2 });
            const a = anchor.blockHeight;
            const moved = await postSnapshotAt(h, 0, latestHeight);
            await advanceCapturing(h, { count: 2, waitForPeers: [0, 1, 2] });
            const tip = latestHeight + 2;
            // what a responder whose local diamond still holds anchor a serves
            const { payload: lagging } = await servedRunPayload(
                h,
                forkId,
                payload,
                { from: a, to: tip },
                anchor.toStruct()
            );
            const kept = [moved.blockHeight, moved.blockHeight + 1, tip];
            const served = await storedBlocks(h, h.getPeer(0), forkId, kept);
            const outcome = await applyOnFreshRequester(h, forkId, [lagging], {
                inspect: { heights: kept },
                reconstruct: true
            });
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: tip }
            ]);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            expect(outcome.blocks.map((block) => block?.hash)).to.deep.equal(
                served.map((block) => block?.hash)
            );
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                startHeight: moved.blockHeight
            });
            expect(
                outcome
                    .rebuilt!.milestones.flat()
                    .every((height) => height >= moved.blockHeight)
            ).to.equal(true);
        });

        it("a run served from an older anchor while the chain anchor moved into it, a block between the served state and the new anchor carrying another signer's signature as its author's → rejected, tail block not signed by its author, responder blacklisted, nothing installed or stored", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor, latestHeight, payload } =
                await stageAnchoredHistory(h, { blocksAfter: 2 });
            const a = anchor.blockHeight;
            const moved = await postSnapshotAt(h, 0, latestHeight);
            await advanceCapturing(h, { count: 2, waitForPeers: [0, 1, 2] });
            const tip = latestHeight + 2;
            const { payload: lagging } = await servedRunPayload(
                h,
                forkId,
                payload,
                { from: a, to: tip },
                anchor.toStruct()
            );
            // the replay starts above the served state (the older anchor);
            // the chain's walk checks the run only from the new anchor on
            const run = lagging.stateProof.milestones[0].blockConfirmations;
            const genuine = Block.fromBlockConfirmation(run[1]);
            expect(genuine.height).to.equal(a + 1);
            expect(genuine.height).to.be.lessThan(moved.blockHeight);
            run[1] = {
                signedBlock: {
                    ...run[1].signedBlock,
                    signature: run[1].signatures[0]
                },
                signatures: run[1].signatures
            };
            const altered = Block.fromBlockConfirmation(run[1]);
            expect(altered.hash).to.equal(genuine.hash);
            expect(altered.isAuthentic).to.equal(false);
            const heights = [a, a + 1, moved.blockHeight, tip];
            const outcome = await applyOnFreshRequester(h, forkId, [lagging], {
                inspect: { heights }
            });
            expect(outcome.outcomes).to.deep.equal([
                { accepted: false, threw: "", head: -1 }
            ]);
            expect(outcome.rejections).to.deep.equal([
                "tail block not signed by its author"
            ]);
            expect(outcome.blacklisted).to.equal(true);
            expect(outcome.stateWrites).to.deep.equal([0]);
            expect(outcome.replays).to.deep.equal([0]);
            expect(outcome.blocks).to.deep.equal(heights.map(() => null));
        });

        it("U58: a proof carrying a finalized participant change above the construction anchor → the change point is stored and the rebuilt proof proves that hop and verifies on chain", async function () {
            const h = TestSession.getHarness();
            const { forkId, changeHeight, remaining, release } =
                await stageHeldUnpostedLeave(h);
            try {
                expect(
                    (await chainSnapshot(h)).isGenesis,
                    "exit unposted"
                ).to.equal(true);
                const responderIndex = remaining[0];
                const payload = await servedPayload(
                    h,
                    h.getPeer(responderIndex),
                    forkId
                );
                const outcome = await applyOnFreshRequester(
                    h,
                    forkId,
                    [payload],
                    {
                        responderIndex,
                        reconstruct: true
                    }
                );
                expect(outcome.outcomes[0]).to.deep.include({
                    accepted: true,
                    threw: ""
                });
                expect(outcome.rejections).to.deep.equal([]);
                expect(outcome.changeHeights).to.include(changeHeight);
                expect(outcome.rebuilt!.chainValid).to.equal(true);
                expect(
                    outcome.rebuilt!.milestones.map((milestone) => milestone[0])
                ).to.include(changeHeight);
                expect(outcome.rebuilt!.milestones.length).to.be.greaterThan(1);
            } finally {
                await release();
            }
        });

        it("U59: a second proof verified from the receiver's local finalized state, ahead of the chain anchor → the rebuilt proof still starts at the chain anchor and verifies on chain", async function () {
            const h = TestSession.getHarness();
            const staged = await stageAnchoredHistory(h, { blocksAfter: 2 });
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            const newer = await servedPayload(h, h.getPeer(0), staged.forkId);
            const tip = staged.latestHeight + 2;
            const outcome = await applyOnFreshRequester(
                h,
                staged.forkId,
                [staged.payload, newer],
                { observeWalks: true, reconstruct: true }
            );
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: staged.latestHeight },
                { accepted: true, threw: "", head: tip }
            ]);
            // the first proof meets no local final point (the chain decides);
            // the second is accepted from the local finalized state, and no
            // chain walk refuses either
            expect(outcome.walks!.storage.local.reads).to.equal(0);
            expect(outcome.walks!.storage.chain.answers).to.not.include(false);
            expect(outcome.walks!.trustedStart.chain.answers).to.include(true);
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                startHeight: staged.anchor.blockHeight,
                latestProofHeight: tip
            });
        });

        it("U60: already-known verified data applied again, then a proof adding later data → the view is kept without a state install or block re-run, then the newer state installs and the rebuilt proof verifies", async function () {
            const h = TestSession.getHarness();
            const staged = await stageAnchoredHistory(h, { blocksAfter: 2 });
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            const newer = await servedPayload(h, h.getPeer(0), staged.forkId);
            const tip = staged.latestHeight + 2;
            const tipStateHash = await h
                .control(h.getPeer(0))
                .query.getLatestStateMachineStateHash(staged.forkId)
                .request();
            const outcome = await applyOnFreshRequester(
                h,
                staged.forkId,
                [staged.payload, staged.payload, newer],
                { reconstruct: true }
            );
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: staged.latestHeight },
                { accepted: true, threw: "", head: staged.latestHeight },
                { accepted: true, threw: "", head: tip }
            ]);
            expect(outcome.stateWrites).to.deep.equal([1, 0, 1]);
            expect(outcome.replays[1]).to.equal(0);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            expect(outcome.installedStateHash).to.equal(tipStateHash);
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                latestProofHeight: tip
            });
        });

        it("U61: a valid unfinal replay tail at the spectating entry → its blocks, snapshots and states persist and the view advances to the tail end", async function () {
            const h = TestSession.getHarness();
            // peer 2 is cut off: the run above the anchor stays unfinal
            const { forkId, anchor, latestHeight, payload } =
                await stageAnchoredHistory(h, {
                    blocksAfter: 2,
                    cutPeer: true
                });
            const a = anchor.blockHeight;
            expect(proofHeights(payload)).to.deep.equal([[a, a + 1, a + 2]]);
            const tail = [
                await servedBlock(h, forkId, a + 1),
                await servedBlock(h, forkId, a + 2)
            ];
            const snapshots = tail.map((block) =>
                StateSnapshot.from(block.snapshot)
            );
            const outcome = await applyOnFreshRequester(h, forkId, [payload], {
                inspect: {
                    heights: [a + 1, a + 2],
                    snapshotHashes: snapshots.map((snapshot) =>
                        String(snapshot.hash)
                    ),
                    stateHashes: snapshots.map((snapshot) =>
                        String(snapshot.stateMachineStateHash)
                    )
                }
            });
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: latestHeight }
            ]);
            expect(outcome.blocks.map((block) => block?.hash)).to.deep.equal(
                tail.map((block) => block.hash)
            );
            expect(outcome.snapshotsStored).to.deep.equal([true, true]);
            expect(outcome.statesStored).to.deep.equal([true, true]);
        });
    });

    describe("skipped material", function () {
        it("U81: a milestone wholly below the anchor whose snapshot drops a participant → accepted, its block, snapshot and change point are not stored, the rebuilt proof verifies from the anchor", async function () {
            const h = TestSession.getHarness();
            const { forkId, onChainSnapshot, payload, latestHeight } =
                await stageAnchoredSyncPayload(h);
            const height = onChainSnapshot.blockHeight - 1;
            const changed = snapshotWithout(
                payload.milestoneSnapshots[0],
                height,
                h.getPeer(2).address
            );
            const forged = await craftProofBlock(h, {
                authorIndex: 0,
                forkId: String(forkId),
                height,
                stateSnapshotHash: changed.hash
            });
            payload.stateProof.milestones.unshift({
                blockConfirmations: [forged.confirmation]
            });
            payload.milestoneSnapshots.unshift(changed.toStruct());
            const outcome = await applyOnFreshRequester(
                h,
                String(forkId),
                [payload],
                {
                    inspect: {
                        heights: [height],
                        snapshotHashes: [String(changed.hash)]
                    },
                    reconstruct: true
                }
            );
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: latestHeight }
            ]);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            expect(outcome.blocks).to.deep.equal([null]);
            expect(outcome.snapshotsStored).to.deep.equal([false]);
            expect(outcome.changeHeights).to.not.include(height);
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                startHeight: onChainSnapshot.blockHeight
            });
        });

        it("U81: a forged block before the anchor inside the run holding the anchor, its snapshot dropping a participant → accepted from the anchor, its block, snapshot and change point are not stored, the rebuilt proof verifies", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor, latestHeight, payload } =
                await stageAnchoredHistory(h, { blocksAfter: 2 });
            const a = anchor.blockHeight;
            const { payload: run } = await servedRunPayload(
                h,
                forkId,
                payload,
                { from: a, to: latestHeight },
                anchor.toStruct()
            );
            const height = a - 1;
            const changed = snapshotWithout(
                anchor.toStruct(),
                height,
                h.getPeer(2).address
            );
            const forged = await craftProofBlock(h, {
                authorIndex: 0,
                forkId,
                height,
                stateSnapshotHash: changed.hash
            });
            run.stateProof.milestones[0].blockConfirmations.unshift(
                forged.confirmation
            );
            run.milestoneSnapshots[0] = changed.toStruct();
            const outcome = await applyOnFreshRequester(h, forkId, [run], {
                inspect: {
                    heights: [height],
                    snapshotHashes: [String(changed.hash)]
                },
                reconstruct: true
            });
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: latestHeight }
            ]);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            expect(outcome.blocks).to.deep.equal([null]);
            expect(outcome.snapshotsStored).to.deep.equal([false]);
            expect(outcome.changeHeights).to.deep.equal([]);
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                startHeight: a
            });
        });
    });

    describe("retained evidence", function () {
        it("U82: a milestone whose threshold needs a signature on its later linked block → accepted with that signature, the gap block is never stored, and the receiver's rebuilt proof verifies", async function () {
            const h = TestSession.getHarness();
            const { forkId, latestHeight, payload, gapHeight } =
                await stageSeparatedEvidencePayload(h);
            const outcome = await applyOnFreshRequester(h, forkId, [payload], {
                inspect: { heights: [gapHeight] },
                reconstruct: true
            });
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: latestHeight }
            ]);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            expect(outcome.blocks).to.deep.equal([null]);
            // which hop blocks the minimal proof keeps is the module's concern
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                latestProofHeight: latestHeight
            });
        });

        it("one hop from the chain anchor to a block after a joiner joined and left, carrying that joiner's signature → accepted: the joiner is a required signer of the hop, the stored block keeps its signature and the receiver's rebuilt proof verifies on chain", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                anchor,
                joinHeight,
                leaveHeight,
                joinerIndex,
                latestHeight
            } = await stageJoinThenLeave(h);
            expect(anchor.height).to.be.lessThan(joinHeight);
            expect(latestHeight).to.be.greaterThan(leaveHeight);
            const joiner = h.getPeer(joinerIndex);
            const payload = await servedPayload(h, h.getPeer(0), forkId);
            // peer 0's latest block, final by the two remaining participants;
            // the joiner signs it too, so one hop over its join and exit holds
            const [latest] = await storedConfirmations(h, 0, [latestHeight]);
            const block = Block.fromBlockConfirmation(latest);
            expect([...block.allSignerAddresses]).to.not.include(
                joiner.address
            );
            const hop = servingProof(
                payload,
                [
                    [
                        {
                            signedBlock: latest.signedBlock,
                            signatures: [
                                ...latest.signatures,
                                await joiner.signer.signMessage(
                                    getBytes(block.hash)
                                )
                            ]
                        }
                    ]
                ],
                [payload.milestoneSnapshots.at(-1)!],
                payload.latestFinalizedEncodedState
            );
            expect(StateSnapshot.from(hop.milestoneSnapshots[0]).hash).to.equal(
                block.stateSnapshotHash
            );
            const outcome = await applyOnFreshRequester(
                h,
                String(forkId),
                [hop],
                {
                    inspect: {
                        heights: [joinHeight, leaveHeight, latestHeight]
                    },
                    reconstruct: true
                }
            );
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: latestHeight }
            ]);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            // only the hop's block is held, with the joiner's signature
            expect(outcome.blocks).to.deep.equal([
                null,
                null,
                {
                    hash: String(block.hash),
                    signers: [
                        h.getPeer(0).address,
                        h.getPeer(1).address,
                        joiner.address
                    ].sort()
                }
            ]);
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                startHeight: anchor.height,
                latestProofHeight: latestHeight
            });
            expect(outcome.rebuilt!.milestones).to.deep.equal([[latestHeight]]);
        });

        it("U82: verified support blocks are not replayed → neither their resulting snapshot nor their state is stored", async function () {
            const h = TestSession.getHarness();
            const { forkId, payload, support } =
                await stageSeparatedEvidencePayload(h);
            const outcome = await applyOnFreshRequester(h, forkId, [payload], {
                inspect: {
                    snapshotHashes: [String(support.snapshot.hash)],
                    stateHashes: [
                        String(support.snapshot.stateMachineStateHash)
                    ]
                }
            });
            expect(outcome.outcomes[0]).to.deep.include({
                accepted: true,
                threw: ""
            });
            expect(outcome.snapshotsStored).to.deep.equal([false]);
            expect(outcome.statesStored).to.deep.equal([false]);
        });

        it("U83: two occurrences of one block carry different signatures the threshold needs → the stored block holds their union, accepted, the tail replays to the served tip and the receiver's rebuilt proof verifies", async function () {
            const h = TestSession.getHarness();
            const { forkId, payload, support, tail } =
                await stageMergedSignaturePayload(h);
            const tipStateHash = await h
                .control(h.getPeer(0))
                .query.getLatestStateMachineStateHash(forkId)
                .request();
            const outcome = await applyOnFreshRequester(h, forkId, [payload], {
                inspect: { heights: [support.height] },
                reconstruct: true
            });
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: tail.height }
            ]);
            expect(outcome.rejections).to.deep.equal([]);
            expect(outcome.blacklisted).to.equal(false);
            expect(outcome.installedStateHash).to.equal(tipStateHash);
            // the first occurrence carries C's signature, the second A's: the
            // retained block is their union, not the later occurrence
            expect(outcome.blocks).to.deep.equal([support.block]);
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                latestProofHeight: tail.height
            });
        });

        it("U123: the second occurrence of the overlapping block carries other contents under the same height and author → two blocks at one height: the whole proof is rejected, the responder blacklisted, nothing of the proof stored", async function () {
            const h = TestSession.getHarness();
            const { forkId, payload, first, support, tail } =
                await stageConflictingOverlapPayload(h);
            const outcome = await applyOnFreshRequester(h, forkId, [payload], {
                inspect: {
                    heights: [first.height, support.height, tail.height]
                }
            });
            expect(outcome.outcomes).to.deep.equal([
                { accepted: false, threw: "", head: -1 }
            ]);
            expect(outcome.rejections).to.deep.equal([
                "the proof holds different blocks at one height"
            ]);
            expect(outcome.blacklisted).to.equal(true);
            expect(outcome.blocks).to.deep.equal([null, null, null]);
        });

        it("U84: a threshold hop above the anchor with no run back to it → accepted, the gap history is never stored, the rebuilt proof verifies from the anchor", async function () {
            const h = TestSession.getHarness();
            const { forkId, onChainSnapshot, payload, latestHeight } =
                await stageAnchoredSyncPayload(h);
            const firstHeight = proofHeights(payload)[0][0];
            const gap: number[] = [];
            for (
                let height = onChainSnapshot.blockHeight;
                height < firstHeight;
                height++
            )
                gap.push(height);
            expect(gap.length).to.be.greaterThan(0);
            const outcome = await applyOnFreshRequester(
                h,
                String(forkId),
                [payload],
                { inspect: { heights: gap }, reconstruct: true }
            );
            expect(outcome.outcomes).to.deep.equal([
                { accepted: true, threw: "", head: latestHeight }
            ]);
            expect(outcome.blocks).to.deep.equal(gap.map(() => null));
            expect(outcome.rebuilt).to.deep.include({
                chainValid: true,
                startHeight: onChainSnapshot.blockHeight
            });
        });

        it("U85: a synced spectator follows two more final blocks → its rebuilt proof reaches the new head and verifies, the synced evidence below its new final point is pruned", async function () {
            const h = TestSession.getHarness();
            const { forkId, latestHeight, payload, first, support } =
                await stageSeparatedEvidencePayload(h);
            const spectator = await syncSpectatorFromAllRunningPeers(
                h,
                payload
            );
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            await h.assert.sync.peersInSyncWait({
                peerIndices: [0, 1, 2, spectator.index]
            });
            const rebuilt = await constructProof(h, spectator.index);
            expect(rebuilt.chainValid).to.equal(true);
            expect(rebuilt.latestProofHeight).to.equal(latestHeight + 2);
            // blocks under the final point are pruned
            expect(
                await storedBlocks(h, spectator, forkId, [
                    first.height,
                    support.height
                ])
            ).to.deep.equal([null, null]);
        });

        it("U85: the chain adopts a newer anchor after the sync and local progress → the rebuilt proof starts at it and the older evidence below it is pruned", async function () {
            const h = TestSession.getHarness();
            const { forkId, latestHeight, payload, first, support } =
                await stageSeparatedEvidencePayload(h);
            const spectator = await syncSpectatorFromAllRunningPeers(
                h,
                payload
            );
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            await h.assert.sync.peersInSyncWait({
                peerIndices: [0, 1, 2, spectator.index]
            });
            const later = await postSnapshotAt(h, 0, latestHeight + 1);
            const rebuilt = await constructProof(h, spectator.index);
            expect(rebuilt).to.deep.include({
                chainValid: true,
                startHeight: later.blockHeight
            });
            expect(
                rebuilt.milestones
                    .flat()
                    .every((height) => height >= later.blockHeight)
            ).to.equal(true);
            // the re-root prunes what is at or below the new anchor
            expect(
                await storedBlocks(h, spectator, forkId, [
                    first.height,
                    support.height
                ])
            ).to.deep.equal([null, null]);
        });
    });
});
