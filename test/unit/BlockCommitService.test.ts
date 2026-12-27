import { Status } from "@/types";
import { addressesEqual } from "@/utils";
import {
    assertCommitCachePreserved,
    assertSpectatorCommit
} from "@test/fixtures/CommitEligibilityFixture";
import { readTrackedJoin } from "@test/fixtures/ForceJoinCountingStaging";
import { assertLeaverRelaysNothingAfterItsLeave } from "@test/fixtures/LeaverRelayFixture";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// shouldSignBlock is the commit step's sign/no-sign policy; its arms are
// driven directly (bracket access - the method is private) against real
// stored blocks, with the disqualifying condition staged per case.

describe("Unit: BlockCommitService", function () {
    it("a spectator commit persists state and calls success without signing or gossip", async () => {
        await assertSpectatorCommit(false);
    });
    it("a commit inserting the spectator promotes it and signs and gossips once", async () => {
        await assertSpectatorCommit(true);
    });

    it("a leaver relays its own leave block but nothing committed after it while its exit is pending", async () => {
        await assertLeaverRelaysNothingAfterItsLeave();
    });

    it("dispute replay with a historical union preserves current off-chain eligibility", async () => {
        await assertCommitCachePreserved();
    });
    describe("shouldSignBlock", function () {
        it("an ordinary block from a participant → signed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;

            const signed = await h.execOnHost(
                h.getPeer(1),
                async (sm, args) => {
                    // the copy its author sent: without this peer's signature
                    const block = sm.stateProof
                        .getTip(args.forkId)!
                        .block.authorSignedCopy();
                    return sm.blockCommitService["shouldSignBlock"](
                        block,
                        sm.stateProof.getParticipantsUnion(
                            block.coordinates,
                            block.stateSnapshotHash
                        ),
                        await sm.diamondStateMachine.getNextToWrite()
                    );
                },
                { forkId }
            );
            expect(signed).to.equal(true);
        });

        it("a block this peer already signed → not signed again", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;

            const r = await h.execOnHost(
                h.getPeer(1),
                async (sm, args) => {
                    const block = sm.stateProof
                        .getTip(args.forkId)!
                        .block.authorSignedCopy();
                    block.expandSignatures([await block.sign(sm.signer)]);
                    return {
                        author: block.author,
                        signed: sm.blockCommitService["shouldSignBlock"](
                            block,
                            sm.stateProof.getParticipantsUnion(
                                block.coordinates,
                                block.stateSnapshotHash
                            ),
                            await sm.diamondStateMachine.getNextToWrite()
                        )
                    };
                },
                { forkId }
            );
            // premise: its own confirmation decides, not its authorship
            expect(r.author).to.not.equal(h.getPeer(1).address);
            expect(r.signed).to.equal(false);
        });

        it("a block authored by a blacklisted peer → not signed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;

            // evaluate on a peer that is not the author, after blacklisting
            // the author
            const author = await h.execOnHost(
                h.getPeer(0),
                async (sm, args) =>
                    String(sm.stateProof.getTip(args.forkId)!.block.author),
                { forkId }
            );
            const observer = h.peers.find(
                (p) => !addressesEqual(p.address, author)
            )!;

            const signed = await h.execOnHost(
                observer,
                async (sm, args) => {
                    // the copy its author sent: without this peer's signature
                    const block = sm.stateProof
                        .getTip(args.forkId)!
                        .block.authorSignedCopy();
                    sm.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
                        block.author
                    );
                    return sm.blockCommitService["shouldSignBlock"](
                        block,
                        sm.stateProof.getParticipantsUnion(
                            block.coordinates,
                            block.stateSnapshotHash
                        ),
                        await sm.diamondStateMachine.getNextToWrite()
                    );
                },
                { forkId }
            );
            expect(signed).to.equal(false);
        });

        it("a SYNCED spectator → not signed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;
            const {
                peer: { index: spectatorIndex }
            } = await h.join.addSpectatorAuthoring({
                authoringPeerIndices: [0, 1, 2],
                minimumBlocks: 2,
                maximumBlocks: 20
            });

            const r = await h.execOnHost(
                h.getPeer(spectatorIndex),
                async (sm, args) => {
                    const block = sm.stateProof.getTip(args.forkId)?.block;
                    if (!block) throw new Error("spectator has no block");
                    return {
                        status: sm.status,
                        signed: sm.blockCommitService["shouldSignBlock"](
                            block,
                            sm.stateProof.getParticipantsUnion(
                                block.coordinates,
                                block.stateSnapshotHash
                            ),
                            await sm.diamondStateMachine.getNextToWrite()
                        )
                    };
                },
                { forkId }
            );
            expect(r.status).to.equal(Status.SYNCED);
            expect(r.signed).to.equal(false);
        });

        it("a participant that joined after the block → outside its union, not signed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(2, 0, {
                timeConfig: {
                    p2pTime: 2,
                    agreementTime: 4,
                    chainFallbackTime: 4,
                    evidenceTime: 6
                }
            });
            const forkId = h.activeForkId!;
            const { peer: joiner } = await h.join.addSpectatorAuthoring({
                authoringPeerIndices: [0, 1],
                minimumBlocks: 2,
                maximumBlocks: 20
            });
            await h.assert.sync.peersInSyncWait();
            // the pre-join tip: the newest block whose union cannot contain
            // the joiner (a joiner does not sync genesis-era history)
            const preJoinHeight =
                (await h
                    .control(h.getPeer(0))
                    .query.getNextBlockHeight(forkId)
                    .request()) - 1;
            // the joiner never holds it: it is read from a participant while
            // it is still the tip (blocks below the final point are pruned)
            const preJoin = await h
                .control(h.getPeer(0))
                .query.getBlockByHeight(forkId, preJoinHeight)
                .request();
            // its previous and resulting participants: the two founders
            const preJoinUnion = [h.getPeer(0).address, h.getPeer(1).address];
            const prepared = await h.join.buildJoinChannelConfirmation({
                joiner,
                channelId: h.channelId
            });
            const joinPromise = joiner.p2pInstance.p2pSigner.joinChannel(
                prepared.confirmation,
                prepared.expectedSnapshotHash,
                prepared.expectedForkId
            );

            // The join lands independently on-chain. Keep the live channel
            // authoring while that happens instead of consuming its next
            // authoring window in a blocking join wait.
            await h.transition.advanceState({ count: 1 });
            await joinPromise;
            await h.assert.storage.honestPeersObserveInboundMessageWait();
            await h.transition.advanceState({ count: 1 });
            await h.event.waitUntilPeerStatus(
                joiner.index,
                Status.PARTICIPATING
            );

            const r = await h
                .control(h.getPeer(joiner.index))
                .validation.probeShouldSignBlock(
                    preJoin!.encodedBlockConfirmation,
                    preJoinUnion
                )
                .request();
            expect(r.status, "the joiner must be PARTICIPATING").to.equal(
                Status.PARTICIPATING
            );
            expect(r.signed).to.equal(false);
        });

        it("a block posted on-chain → the next-to-write peer does not sign, others do", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;

            const next = await h.query.getNextPeerToWrite();

            const evaluate = (peerIndex: number) =>
                h.execOnHost(
                    h.getPeer(peerIndex),
                    async (sm, args) => {
                        const tip = sm.stateProof.getTip(args.forkId)!.block;
                        // the copy its author sent, once posted on chain
                        const posted = tip.authorSignedCopy();
                        posted.onChainTimestamp = Number(tip.timestamp) + 1;
                        return {
                            author: tip.author,
                            signed: sm.blockCommitService["shouldSignBlock"](
                                posted,
                                sm.stateProof.getParticipantsUnion(
                                    posted.coordinates,
                                    posted.stateSnapshotHash
                                ),
                                await sm.diamondStateMachine.getNextToWrite()
                            )
                        };
                    },
                    { forkId }
                );

            const { author, signed } = await evaluate(next.index);
            expect(signed).to.equal(false);
            // neither the next writer nor the author, whose own signature counts
            const other = h.peers.find(
                (p) => p.index !== next.index && p.address !== author
            )!;
            expect((await evaluate(other.index)).signed).to.equal(true);
        });
    });

    describe("success → status promotion", function () {
        it("a PENDING joiner's first committed block includes it → PARTICIPATING and the recorded forceJoin height cleared", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(2, 0, {
                timeConfig: {
                    p2pTime: 2,
                    agreementTime: 4,
                    chainFallbackTime: 4,
                    evidenceTime: 6
                }
            });
            // The spawn is the slow, load-sensitive step; the bounded helper
            // keeps the participants authoring through it so only the join
            // RPCs and one automined transaction sit inside the final window.
            const { peer: joiner } = await h.join.addSpectatorAuthoring({
                authoringPeerIndices: [0, 1],
                minimumBlocks: 2,
                maximumBlocks: 20
            });
            await h.assert.sync.peersInSyncWait();
            await h.join.joinChannelWait({ joiner });

            // mid-point: joinChannel recorded the force-join height and the
            // peer is pending - this is what promotion must clear
            expect(
                await h
                    .control(h.getPeer(joiner.index))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PENDING_PARTICIPANT);
            expect(
                await readTrackedJoin(h, h.getPeer(joiner.index))
            ).to.not.equal(null);

            // the block including the join commits -> promotion; author until
            // it lands rather than assuming which block carries the join
            await h.transition.keepAuthoringUntil({
                until: async () =>
                    (await h
                        .control(h.getPeer(joiner.index))
                        .query.getStatus()
                        .request()) === Status.PARTICIPATING,
                waitForPeers: [0, 1],
                maximumBlocks: 20
            });

            expect(
                await h
                    .control(h.getPeer(joiner.index))
                    .query.getStatus()
                    .request()
            ).to.equal(Status.PARTICIPATING);
            expect(await readTrackedJoin(h, h.getPeer(joiner.index))).to.equal(
                null
            );
        });
    });
});
