import { hash as randomHash, randomAddress } from "../factory";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { BlockHeight } from "@/types/types";
import { Codec, Type } from "@/utils";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

describe("Unit: AgreementManager", function () {
    describe("getLatestSignedBlockByParticipant", function () {
        // no test: a malformed address can't reach this class. disputes are
        // ABI-decoded on arrival, and a bad address makes the decode itself
        // throw.
        it.skip("malformed participant address", function () {});

        // no test: a stored block can't hold a corrupt signature - the
        // store paths check every sig first.
        it.skip("corrupt signature on a stored block", function () {});

        it("a participant signing every block → their latest block, signature recovers to them", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2); // blocks 1..2, latest = 2
            const latestHeight = 2;

            const r = await h
                .control(h.getPeer(0))
                .query.getLatestSignedBlockByParticipant(
                    h.activeForkId!,
                    h.getPeer(0).address
                )
                .request();

            expect(r!.height).to.equal(latestHeight);
            expect(r!.signatureRecoversToParticipant).to.equal(true);
        });

        it("a participant who stopped signing → returns their last signed block, not the latest block", async function () {
            const h = TestSession.getHarness();

            await h.lifecycle.start(4, 1); // peer 3 signs block 1, then...
            await h.network.blacklistAndDisconnectPeer(3);
            await h.transition.advanceState({
                count: 2, // blocks 2..3 land without peer 3's signature
                waitForPeers: [0, 1, 2]
            });

            const r = await h
                .control(h.getPeer(0))
                .query.getLatestSignedBlockByParticipant(
                    h.activeForkId!,
                    h.getPeer(3).address
                )
                .request();

            // stays at block 1 - the walk skips the later blocks it never
            // signed and returns its real last signature, not the latest block
            expect(r!.height).to.equal(1);
            expect(r!.signatureRecoversToParticipant).to.equal(true);
        });

        it("a participant that never signed this fork → null", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);

            const r = await h
                .control(h.getPeer(0))
                .query.getLatestSignedBlockByParticipant(
                    h.activeForkId!,
                    randomAddress()
                )
                .request();

            expect(r).to.be.null;
        });

        // the forkId comes straight from an attacker's dispute and nothing
        // checks it first - the auditor (DisputeValidationService:350) is the
        // thing that checks. unknown fork must mean null, not a crash.
        it("attacker-supplied unknown forkId walks empty → null, not a throw", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);

            const participant = h.getPeer(0).address;

            // bogus forkId (as a crafted dispute would carry) -> null, no throw
            const onBogusFork = await h
                .control(h.getPeer(0))
                .query.getLatestSignedBlockByParticipant(
                    randomHash(),
                    participant
                )
                .request();
            expect(onBogusFork).to.be.null;

            // control: same participant answers on the real fork, so the null
            // above is the junk forkId, not a broken query
            const onRealFork = await h
                .control(h.getPeer(0))
                .query.getLatestSignedBlockByParticipant(
                    h.activeForkId!,
                    participant
                )
                .request();
            expect(onRealFork!.height).to.be.greaterThan(0);
        });
    });

    describe("didEveryoneSignBlock", function () {
        it("a fully-signed block → true", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);

            // block 2, the final point, finalized with every participant's
            // signature (block 1 below it is pruned)
            const everyoneSigned = await h
                .control(h.getPeer(0))
                .query.didEveryoneSignBlockAt(h.activeForkId!, 2)
                .request();

            expect(everyoneSigned).to.equal(true);
        });

        it("a block missing a participant's signature → false", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(4, 1);
            await h.network.blacklistAndDisconnectPeer(3);
            await h.transition.advanceState({
                count: 1, // block 2 lands without peer 3's signature
                waitForPeers: [0, 1, 2],
                waitForFinalization: false
            });

            const everyoneSigned = await h
                .control(h.getPeer(0))
                .query.didEveryoneSignBlockAt(h.activeForkId!, 2)
                .request();

            expect(everyoneSigned).to.equal(false);
        });
    });

    describe("buildStateProof", function () {
        // no test: sync requests can't deliver a bad height - it's range-
        // checked in SpectateService.generateSyncPayload, and the block
        // iterator clamps anyway. forkId is covered by "unknown fork" below.
        it.skip("out-of-range blockHeight from a sync request", function () {});

        it("fully-signed latest block → milestones-only proof, verifyMilestones passes", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);

            const v = await h
                .control(h.getPeer(0))
                .query.getStateProofVerification(h.activeForkId!)
                .request();

            // provable finality -> one threshold milestone
            expect(v).to.not.be.null;
            expect(v!.milestoneCount).to.equal(1);
            expect(v!.latestProofHeight).to.equal(v!.blockHeight);
            // on-chain verifier accepts the proof
            expect(v!.verified).to.equal(true);
            expect(v!.isFinal).to.equal(true);
            expect(v!.onChainFinalizedSnapshotHash).to.equal(
                v!.finalizedSnapshotHash
            );
        });

        it("U22 (genesis): latest block missing a signature → one unfinalized genesis-linked milestone, the chain walk accepts it", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);

            await h.network.blacklistAndDisconnectPeer(2);
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1]
            });

            const forkId = h.activeForkId!;
            const v = await h
                .control(h.getPeer(0))
                .query.getStateProofVerification(forkId)
                .request();
            const everyoneSignedLatest = await h
                .control(h.getPeer(0))
                .query.didEveryoneSignBlockAt(forkId, v!.blockHeight)
                .request();

            expect(everyoneSignedLatest).to.equal(false);
            // no provable finality -> one run from block zero, derived from genesis
            expect(v!.milestoneCount).to.equal(1);
            expect(v!.milestoneConfirmationHeights).to.deep.equal([[0, 1, 2]]);
            expect(v!.latestProofHeight).to.equal(v!.blockHeight);
            // the chain walk accepts it; the run above block zero is the
            // unfinalized tail
            expect(v!.verified).to.equal(true);
            expect(v!.chainReplayBlockIndex).to.equal(1);
            // with no final point above it the finalized snapshot stays genesis
            expect(v!.finalizedSnapshotHash).to.equal(v!.genesisSnapshotHash);
        });

        it("unknown fork → the state-proof module holds no proof, the verification projection → null", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);

            const bogusForkId = randomHash();

            // no genesis -> no projection
            const v = await h
                .control(h.getPeer(0))
                .query.getStateProofVerification(bogusForkId)
                .request();
            expect(v).to.be.null;

            // the module never returns an incomplete proof -> none
            const r = await h.execOnHost(
                h.getPeer(0),
                async (sm, args) => ({
                    isBuilt:
                        sm.stateProof.getProof(args.bogusForkId) !== undefined
                }),
                { bogusForkId }
            );
            expect(r.isBuilt).to.equal(false);
        });

        it("a leave the exits' snapshot covers below the on-chain anchor → the maintained proof starts at that anchor, no proof from history below it", async function () {
            const h = TestSession.getHarness();
            await h.scenario.setupTwoLeaversAcrossMilestones();
            await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1, 3] });

            const forkId = h.activeForkId!;
            const anchorHeight = Number(
                (await h.channelManager.getStateSnapshot(h.channelId))
                    .blockHeight
            );

            const v = await h
                .control(h.getPeer(0))
                .query.getStateProofVerification(forkId)
                .request();
            expect(v!.startHeight).to.equal(anchorHeight);
            expect(v!.verified).to.equal(true);
            for (const heights of v!.milestoneConfirmationHeights)
                expect(heights.at(-1)!).to.be.at.least(anchorHeight);
        });

        it("proofs sampled while 10 blocks are produced → each verifies on-chain at its sampled height", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(4, 1);

            // what's concurrent here: blocks + confirmation sigs keep landing
            // on peer 0 while we sample, so each sample catches storage in
            // whatever half-signed state it is in at that moment. a single
            // assembly is atomic (sync walk) - the variety is across samples.
            const forkId = h.activeForkId!;
            const blockCount = 10;
            const failures: string[] = [];
            const heightsSeen = new Set<BlockHeight>();

            // assembles + on-chain-verifies in one host call
            const sample = async () => {
                try {
                    const v = await h
                        .control(h.getPeer(0))
                        .query.getStateProofVerification(forkId)
                        .request();
                    if (!v) return;
                    heightsSeen.add(v.blockHeight);
                    if (v.latestProofHeight !== v.blockHeight) {
                        failures.push(
                            `sampled at height ${v.blockHeight} but the proof tops out at ${v.latestProofHeight}`
                        );
                    } else if (!v.verified) {
                        failures.push(
                            `proof at height ${v.blockHeight} failed the on-chain verifier`
                        );
                    }
                } catch (e) {
                    failures.push(
                        `buildStateProof threw: ${e instanceof Error ? e.message : String(e)}`
                    );
                }
            };

            await sample();
            let advanceDone = false;
            const advancing = h.transition
                .advanceState({ count: blockCount, waitForFinalization: false })
                .finally(() => {
                    advanceDone = true;
                });
            while (!advanceDone) {
                await sample();
                await new Promise((res) => setTimeout(res, 50));
            }
            await advancing;
            // advanceState waits for peers to hold each block, so this sample
            // is guaranteed to see the latest block
            await sample();

            expect(failures).to.deep.equal([]);
            const heights = [...heightsSeen];
            expect(Math.max(...heights) - Math.min(...heights)).to.equal(
                blockCount
            );

            await h.assert.sync.peersInSyncWait();
        });
    });

    describe("getSnapshotFromMilestone", function () {
        // empty-milestone throw is unreachable - a hostile stateProof is gated
        // on-chain first
        it.skip("empty milestone throws", function () {});

        // two participant joins -> a change point per join -> >=2 milestones.
        // (leaves post their exit snapshot, an anchor above both changes.)
        it("multi-milestone proof → snapshot per milestone tracks its first block; finalized + latest select the LAST", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(2, 0);
            for (const authors of [
                [0, 1],
                [0, 1, 2]
            ]) {
                const { peer: joiner } = await h.join.addSpectatorAuthoring({
                    authoringPeerIndices: authors,
                    minimumBlocks: 2,
                    maximumBlocks: 20
                });
                const members = [...authors, joiner.index];
                await h.assert.sync.peersInSyncWait({ peerIndices: members });
                await h.join.joinChannelWait({ joiner });
                await h.assert.storage.honestPeersObserveInboundMessageWait();
                // the join's block, then enough for the raised set to prove it
                await h.transition.advanceState({
                    count: members.length + 1,
                    waitForPeers: members
                });
            }
            const v = await h
                .control(h.getPeer(0))
                .query.getStateProofVerification(h.activeForkId!)
                .request();

            // the maintained proof may keep or compact the join milestones
            // (the farthest-reach compaction elides a hop whose signers later
            // blocks carry): its shape is not asserted, only what each
            // milestone and the proof as a whole designate
            expect(v!.milestoneCount).to.be.at.least(1);
            // getSnapshotFromMilestone reads the milestone's FIRST confirmation,
            // so milestones sharing a first block share a snapshot. the latest
            // milestone reaches back to the last change-point block whenever the
            // head isn't threshold-signed on its own -> distinct snapshots track
            // distinct first blocks, not the milestone count.
            const firstBlocks = v!.milestoneConfirmationHeights.map(
                (h) => h[0]
            );
            expect(new Set(v!.milestoneSnapshotHashes).size).to.equal(
                new Set(firstBlocks).size
            );
            // the builder's final point is the LAST milestone's first block
            expect(v!.finalizedSnapshotHash).to.equal(
                v!.milestoneSnapshotHashes.at(-1)
            );
            // getLatestBlockFromStateProof returns the LAST milestone's last
            // (highest) block
            const highest = Math.max(...v!.milestoneConfirmationHeights.flat());
            expect(v!.latestProofHeight).to.equal(highest);
            expect(v!.latestProofHeight).to.equal(
                v!.milestoneConfirmationHeights.at(-1)!.at(-1)
            );
            // and the assembled proof still verifies on-chain
            expect(v!.verified).to.equal(true);
        });
    });

    describe("buildStateProof final point", function () {
        it("block zero alone (the genesis proof) → genesis", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0); // no produced block -> block zero alone

            // height 0 is block zero: the genesis
            const v = await h
                .control(h.getPeer(0))
                .query.getStateProofVerification(h.activeForkId!, 0)
                .request();

            expect(v!.finalizedSnapshotHash).to.equal(v!.genesisSnapshotHash);
        });

        it("unfinalized genesis-linked milestone (no provable finality) → stays genesis", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);

            // peer 2 disconnected before any block -> nothing ever finalizes
            await h.network.blacklistAndDisconnectPeer(2);
            await h.transition.advanceState({
                count: 2, // blocks 1..2 land unfinalized
                waitForPeers: [0, 1]
            });

            const v = await h
                .control(h.getPeer(0))
                .query.getStateProofVerification(h.activeForkId!)
                .request();

            // one unfinalized run from block 0 -> finalized never leaves genesis...
            expect(v!.milestoneCount).to.equal(1);
            expect(v!.finalizedSnapshotHash).to.equal(v!.genesisSnapshotHash);
            // ...while the latest block has advanced (finalized and latest diverge maximally)
            expect(v!.latestSnapshotHash).to.not.equal(v!.genesisSnapshotHash);
            expect(v!.latestSnapshotHash).to.not.equal(
                v!.finalizedSnapshotHash
            );
        });
    });

    describe("getLatestSnapshotFromStateProof", function () {
        it("block zero alone (the genesis proof) → genesis", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);

            // height 0 is block zero, which commits the genesis
            const v = await h
                .control(h.getPeer(0))
                .query.getStateProofVerification(h.activeForkId!, 0)
                .request();

            expect(v!.latestSnapshotHash).to.equal(v!.genesisSnapshotHash);
        });

        it("milestone carrier → the latest block's snapshot, not genesis", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2); // fully-signed -> milestone proof, latest = 2
            const forkId = h.activeForkId!;

            const [v, latestBundle] = await Promise.all([
                h
                    .control(h.getPeer(0))
                    .query.getStateProofVerification(forkId)
                    .request(),
                h
                    .control(h.getPeer(0))
                    .query.getBlockByHeight(forkId, 2)
                    .request()
            ]);

            expect(v!.milestoneCount).to.be.greaterThan(0);
            expect(v!.latestSnapshotHash).to.equal(
                latestBundle!.stateSnapshotHash
            );
            expect(v!.latestSnapshotHash).to.not.equal(v!.genesisSnapshotHash);
        });

        // finality-independent: it follows the latest block of an unfinalized
        // run too, where the builder's final point is still the genesis
        it("unfinalized genesis-linked milestone → still the latest block's snapshot", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);

            await h.network.blacklistAndDisconnectPeer(2); // no finality -> one unfinalized run
            await h.transition.advanceState({
                count: 2, // latest = block 2
                waitForPeers: [0, 1]
            });
            const forkId = h.activeForkId!;

            const [v, latestBundle] = await Promise.all([
                h
                    .control(h.getPeer(0))
                    .query.getStateProofVerification(forkId)
                    .request(),
                h
                    .control(h.getPeer(0))
                    .query.getBlockByHeight(forkId, 2)
                    .request()
            ]);

            // one run [0, 1, 2] from block zero: block zero is final, the
            // replay starts at block one
            expect(v!.milestoneCount).to.equal(1);
            expect(v!.chainReplayBlockIndex).to.equal(1);
            expect(v!.latestSnapshotHash).to.equal(
                latestBundle!.stateSnapshotHash
            );
        });
    });

    describe("getLastBlockFromMilestone", function () {
        // empty milestone → undefined is unreachable: buildStateProof never builds
        // a milestone with no confirmations, and a hostile proof is gated
        it.skip("empty milestone → undefined", function () {});

        // no test: one-line accessor (blockConfirmations[-1]). its last-block
        // result feeds latestProofHeight, asserted by:
        //   "fully-signed latest block → milestones-only proof, verifyMilestones passes"
        //   "multi-milestone proof → snapshot per milestone tracks its first block; finalized + latest select the LAST"
    });

    describe("getLatestBlockFromStateProof", function () {
        it("block zero alone (the genesis proof) → height 0", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);

            // a proof is never empty: at the genesis it is block zero alone
            const v = await h
                .control(h.getPeer(0))
                .query.getStateProofVerification(h.activeForkId!, 0)
                .request();

            expect(v!.milestoneCount).to.equal(1);
            expect(v!.latestProofHeight).to.equal(0);
        });

        // no test for non-empty proofs: latestProofHeight pins them in
        //   "fully-signed latest block → milestones-only proof, verifyMilestones passes" (threshold milestone)
        //   "multi-milestone proof → snapshot per milestone tracks its first block; finalized + latest select the LAST" (threshold milestones)
        //   "latest block missing a signature → one unfinalized genesis-linked milestone, the chain walk accepts it" (unfinalized run)
    });

    describe("tryBuildMilestone (virtual voting)", function () {
        it("[a] -> [a,b] -> [c] -> [d] → milestone [2..4] final at block 2, block 1 excluded", async function () {
            const h = TestSession.getHarness();
            // d disconnected before any block; a,b,c produce blocks 1..3. block 4's
            // turn is d's - long chainFallbackTime so the others don't fire a
            // writer-timeout dispute while d reconnects and syncs (verified:
            // default config reduces the fork mid-staging)
            await h.lifecycle.start(4, 0, {
                timeConfig: { chainFallbackTime: 60 }
            });
            await h.network.blacklistAndDisconnectPeer(3);
            await h.transition.advanceState({
                count: 3,
                waitForPeers: [0, 1, 2]
            });
            const forkId = h.activeForkId!;

            // d returns and syncs. d now holds:  [a] -> [b] -> [c]
            // (d sometimes also countersigns a synced block - varies per run,
            // harmless: d only ever signs the latest block)
            // Peer 3↔peers 0/1/2 is reopened after peer 3 missed three
            // blocks so it can sync for the virtual-voting assertion.
            await h.network.reconnectPeers([3]);
            await waitFor(
                async () =>
                    (await h
                        .control(h.getPeer(3))
                        .query.getNextBlockHeight(forkId)
                        .request()) === 4,
                h.event.protocolEventTimeoutMs()
            );

            const qd = h.control(h.getPeer(3)).query;
            const signersAt = async (height: number) => {
                const bl = await qd.getBlockByHeight(forkId, height).request();
                return [
                    ...new Set([bl!.author, ...bl!.confirmationSignerAddresses])
                ].sort();
            };

            // deliver a's real block-2 signature to d (partial confirmation
            // delivery, absorbed by the stored-block merge):
            //   [a] -> [a,b] -> [c]
            const b1 = await h
                .control(h.getPeer(0))
                .query.getBlockByHeight(forkId, 2)
                .request();
            const aSig =
                b1!.confirmationSignatures[
                    b1!.confirmationSignerAddresses.indexOf(
                        h.getPeer(0).address
                    )
                ];
            await h.transition.ingestBlockConfirmationWait({
                peerIndex: 3,
                blockConfirmation: {
                    signedBlock: Codec.decode(
                        b1!.encodedSignedBlock,
                        Type.SignedBlock
                    ),
                    signatures: [aSig]
                },
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: h.getPeer(0).address
                },
                keepConnection: true,
                waitForProcessed: false
            });
            await waitFor(
                async () => (await signersAt(2)).includes(h.getPeer(0).address),
                h.event.protocolEventTimeoutMs()
            );

            // d stops broadcasting and authors the latest block alone:
            //   [a] -> [a,b] -> [c] -> [d]
            await h.byzantine.stubBroadcast(3);
            await h.getPeer(3).p2pInstance.p2pContractInstance.add(1);
            await waitFor(
                async () =>
                    (await qd.getNextBlockHeight(forkId).request()) === 5,
                h.event.protocolEventTimeoutMs()
            );

            const [a, b, c, d] = h.peers.map((peer) => peer.address);
            const s2 = await signersAt(2);
            expect(s2).to.include(a);
            expect(s2).to.include(b);
            const s3 = await signersAt(3);
            expect(s3).to.include(c);
            expect(s3).to.not.include(a);
            expect(s3).to.not.include(b);
            expect(await signersAt(4)).to.deep.equal([d]);

            const [v, finalizedBundle, latestBundle] = await Promise.all([
                qd.getStateProofVerification(forkId).request(),
                qd.getBlockByHeight(forkId, 2).request(),
                qd.getBlockByHeight(forkId, 4).request()
            ]);

            // walk from the latest block: [d] + [c] + [a,b] covers everyone at
            // block 2 -> milestone [2..4]
            expect(v!.milestoneCount).to.equal(1);
            expect(v!.milestoneConfirmationHeights).to.deep.equal([[2, 3, 4]]);
            // block 2 is finalized - final without ever being fully signed
            expect(v!.onChainFinalizedSnapshotHash).to.equal(
                finalizedBundle!.stateSnapshotHash
            );
            expect(v!.verified).to.equal(true);
            expect(v!.isFinal).to.equal(true);
            expect(v!.latestProofHeight).to.equal(4);
            expect(v!.latestSnapshotHash).to.equal(
                latestBundle!.stateSnapshotHash
            );
        });
    });

    describe("getForkDisputes / getForkDisputeConfirmations / getReduceData", function () {
        // no test: these never take remote input. forkId comes from our own
        // traversal, reducedOutput from reduce.staticCall over our own stored
        // disputes.
        it.skip("hostile reducedOutput / dispute commitment", function () {});

        // no test for a populated window: getForkDisputes /
        // getForkDisputeConfirmations sit on the reduce path, so the dispute
        // E2E suite (test/e2e/dispute) covers the happy path transitively - a
        // wrong struct or count would break the reduce outcome it asserts. their
        // inputs are trusted too (see the hostile-reducedOutput skip above). the
        // only thing that suite never hits is the empty window below.

        it("getForkDisputes / getForkDisputeConfirmations on a fork with no dispute window → empty, not a throw", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1); // a running channel, no dispute raised

            const observerIndex = 0;
            const r = await h.execOnHost(
                h.getPeer(observerIndex),
                async (sm, args) => {
                    // our own untouched fork - no commitments, so no structs
                    const ownForkCommitments =
                        await sm.stateChannelManagerContract.getWindowCommitments(
                            sm.channelId,
                            sm.forkId
                        );
                    const disputes =
                        await sm.agreementManager.getForkDisputes(
                            ownForkCommitments
                        );
                    const confirmations =
                        sm.agreementManager.getForkDisputeConfirmations(
                            ownForkCommitments
                        );
                    // a forkId an attacker could carry in a crafted dispute -
                    // unknown to us, still empty not a throw
                    const bogusDisputes =
                        await sm.agreementManager.getForkDisputes(
                            await sm.stateChannelManagerContract.getWindowCommitments(
                                sm.channelId,
                                args.bogusForkId
                            )
                        );
                    return {
                        disputeCount: disputes.length,
                        confirmationCount: confirmations.length,
                        bogusDisputeCount: bogusDisputes.length
                    };
                },
                { bogusForkId: randomHash() }
            );

            expect(r.disputeCount).to.equal(0);
            expect(r.confirmationCount).to.equal(0);
            expect(r.bogusDisputeCount).to.equal(0);
        });

        it("reduced head the node never received → undefined, not a throw", async function () {
            const h = TestSession.getHarness();
            // a spectator cut off before the participants' last block: the
            // window reduces to that block, whose snapshot it never stored
            const { forkId, spectatorIndex } =
                await h.scenario.stageSpectatedDisputeAboveSpectatorHead();

            const r = await h.query.reduceData(forkId, spectatorIndex);
            const localHeight = await h
                .control(h.getPeer(spectatorIndex))
                .query.getLatestBlockHeight(forkId)
                .request();

            // premise - the reduced head is above everything the node holds
            expect(r.reducedHeight).to.be.greaterThan(Number(localHeight));
            expect(r.threw).to.equal("");
            expect(r.blockCount).to.equal(null);
        });

        // no test: the missing-state half of the guard needs a reduced head
        // whose snapshot the node stored without its state. only a verified
        // proof hop is stored that way (stageVerifiedProof stores hop
        // snapshots without executing their blocks), and no staging makes
        // such a hop the reduced head of a window the node then reads.
        // missing input: a synced state proof whose hop block is the window's
        // reduced head
        it.skip("reduced head snapshot held without its state → undefined, not a throw (needs a synced proof hop that is the reduced head)", function () {});

        // the reduce applies the chain's inbound run, which a peer whose
        // InboundMessagesProcessed log never landed cannot walk
        describe("inbound run the reduce applied", function () {
            it("unrecoverable reduce run → undefined, not a throw", async function () {
                const h = TestSession.getHarness();
                // a spectator: it does not audit, so it holds the window
                // while the run stays unavailable. a participant's audit of
                // the same window throws on that run (fatal)
                const { forkId, spectatorIndex } =
                    await h.scenario.stageSpectatedDisputeOverHeldInboundGap();

                const r = await h.query.reduceData(forkId, spectatorIndex);

                expect(r.disputeCount).to.be.greaterThan(0);
                expect(r.threw).to.equal("");
                expect(r.blockCount).to.equal(null);
            });

            it("recoverable reduce run → the full applied run", async function () {
                const h = TestSession.getHarness();
                await h.setup(3);
                await h.lifecycle.openChannel();
                await h.transition.advanceState({
                    count: 2,
                    waitForFinalization: true
                });
                await h.assert.sync.peersInSyncWait();
                const lagging = 2;
                const dropped = await h.rpcStub.dropInboundMessageLogs(lagging);
                const { forkId, disputerIndex } =
                    await h.scenario.stageCommittedDisputeOverInboundGap({
                        laggingIndex: lagging
                    });
                await dropped.waitUntilDropped();

                const lagged = await h.query.reduceData(forkId, lagging);
                const healthy = await h.query.reduceData(forkId, disputerIndex);

                expect(lagged.threw).to.equal("");
                // the same run a peer that never lost the log computes
                expect(lagged.blockCount).to.be.greaterThan(0);
                expect(lagged.blockCount).to.equal(healthy.blockCount);
                await dropped.release();
            });
        });

        // getReduceData's common branch (reduce keeps a real block -> resolve
        // its stored snapshot) is on the reduce path -> covered by the dispute
        // E2E suite. only the genesis branch below is a scenario that suite
        // never stages, so it's the one pinned here.
        it("reduce to block zero → getReduceData resolves the genesis snapshot", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(4, 0); // no produced block yet

            // an invalid block one -> no produced block survives -> the reduce
            // falls back to block zero, the fork's genesis block
            await h.byzantine.submitInvalidStateTransitionBlock(0);
            await h.assert.dispute.initiatedAndCommitedWait();

            const observerIndex = 1;
            const r = await h.execOnHost(
                h.getPeer(observerIndex),
                async (sm) => {
                    const disputes = await sm.agreementManager.getForkDisputes(
                        await sm.stateChannelManagerContract.getWindowCommitments(
                            sm.channelId,
                            sm.forkId
                        )
                    );
                    const reducedOutput =
                        await sm.stateChannelManagerContract.reduce.staticCall(
                            disputes
                        );
                    const reduceData = await sm.agreementManager.getReduceData(
                        sm.forkId,
                        reducedOutput
                    );
                    // the genesis reduce spans no inbound blocks, so the run is
                    // trivially available - a miss here is a real regression
                    if (!reduceData)
                        throw new Error(
                            "expected reduce data for the genesis reduce"
                        );
                    const genesis = sm.stateProof.getGenesis(sm.forkId)!;
                    return {
                        reducedForkId: String(
                            reducedOutput.latestBlock.transaction.header.forkId
                        ),
                        reducedHeight: Number(
                            reducedOutput.latestBlock.transaction.header
                                .transactionCnt
                        ),
                        resolvedStateHash: String(
                            reduceData.latestStateSnapshot.snapshotData
                                .stateMachineStateHash
                        ),
                        genesisStateHash: String(
                            genesis.snapshotData.stateMachineStateHash
                        ),
                        reduceForkId: String(reduceData.forkId),
                        forkId: String(sm.forkId)
                    };
                }
            );

            // the reduce keeps block zero: a real block of this fork at height
            // zero that commits the genesis snapshot
            expect(r.reducedForkId).to.equal(r.forkId);
            expect(r.reducedHeight).to.equal(0);
            expect(r.resolvedStateHash).to.equal(r.genesisStateHash);
            expect(r.reduceForkId).to.equal(r.forkId);
        });
    });
});
