import { Codec, Type } from "@/utils";
import { chainAcceptsDisputeProof } from "@test/fixtures/ChainProofVerdict";
import { stageForcedJoinBeforeHeadFinal } from "@test/fixtures/ConsumedInboundStaging";
import { stageMissingParticipantSignature } from "@test/fixtures/LateSignatureStaging";
import {
    compareWithOwnEvidence,
    constructOwnDispute
} from "@test/fixtures/OwnDisputeConstruction";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

describe("Unit: DisputeBuilder", function () {
    describe("evidence comparison → reuse", function () {
        it("unchanged inputs → the second comparison reuses the dispute built for the first", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            const { dispute } = await h.dispute.fetchConstructedDispute(1);

            const first = await compareWithOwnEvidence(
                h,
                h.getPeer(0),
                forkId,
                dispute
            );
            const second = await compareWithOwnEvidence(
                h,
                h.getPeer(0),
                forkId,
                dispute
            );

            expect(first.isReused).to.equal(false);
            expect(second.isReused).to.equal(true);
        });

        it("the comparison of a dispute with the evidence already built reduces on the chain, never the local diamond", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            const { dispute } = await h.dispute.fetchConstructedDispute(1);
            const reads = await h.chainReads.observe(0, "reduce");
            try {
                await compareWithOwnEvidence(h, h.getPeer(0), forkId, dispute);
                const { local, chain } = await reads.observation();
                expect(local.reads).to.equal(0);
                expect(chain.reads).to.equal(2);
            } finally {
                await reads.restore();
            }
        });

        it("a valid signature merged into the unchanged latest block after a comparison → the next comparison builds again from current storage, at the same height, adds no evidence to the dispute built before the signature, and the chain accepts the rebuilt dispute", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                writer,
                height,
                signedBlock,
                lateSignatures,
                missingSignatures
            } = await stageMissingParticipantSignature(h);
            const storedSignatures = () =>
                h.execOnHost(
                    writer,
                    (sm, args) =>
                        [
                            ...sm.stateProof.getBlock(args.forkId, args.height)!
                                .confirmationSignatures
                        ].map(String),
                    { forkId, height }
                );

            const { dispute: earlier } = await constructOwnDispute(
                h,
                writer,
                forkId
            );
            const first = await compareWithOwnEvidence(
                h,
                writer,
                forkId,
                earlier
            );
            expect(first.isEvidenceAdded).to.equal(false);
            // premise: the comparison's dispute was built without the signature
            expect(
                (await storedSignatures()).filter((signature) =>
                    missingSignatures.includes(signature)
                )
            ).to.deep.equal([]);

            // the late confirmation merges the signature after validation
            const merge = await h.transition.runStoredBlockMerge({
                peerIndex: writer.index,
                confirmation: { signedBlock, signatures: lateSignatures }
            });
            expect(merge.persistedSignatures).to.include.members(
                missingSignatures
            );

            const second = await compareWithOwnEvidence(
                h,
                writer,
                forkId,
                earlier
            );
            expect(
                (await h
                    .control(writer)
                    .query.getNextBlockHeight(forkId)
                    .request()) - 1
            ).to.equal(height);
            // the merged signature changed the maintained proof
            expect(second.isReused).to.equal(false);
            expect(second.isSameInputs).to.equal(false);
            // the same latest state with one more signature ranks the same:
            // no second dispute goes into the window for it
            expect(second.isEvidenceAdded).to.equal(false);
            // the rebuilt dispute passes the chain's full proof check
            const rebuilt = await h.dispute.fetchConstructedDispute(
                writer.index,
                forkId
            );
            expect(
                await chainAcceptsDisputeProof(
                    h.channelManager,
                    rebuilt.dispute,
                    rebuilt.auditingData
                )
            ).to.equal(true);
        });

        it("a dispute built for a comparison omits its auditing data, then the chain no longer allows the omission → the next comparison builds again and posts the data", async function () {
            const h = TestSession.getHarness();
            // the chain has a join the head milestone waits on
            await stageForcedJoinBeforeHeadFinal(h);
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const { dispute } = await h.dispute.fetchConstructedDispute(1);
            const compare = () =>
                compareWithOwnEvidence(h, peer, forkId, dispute);
            const read = "isAuditingDataOmissionAllowed";
            const before = await h.chainReads.observe(peer.index, read);
            // the first comparison reads the chain from before the join
            await h.chainReads.serveChainReadsBefore(
                peer.index,
                read,
                "InboundMessagesProcessed"
            );
            const first = await compare();
            expect(first.postedAuditingData).to.equal(false);
            expect((await before.observation()).chain.answers).to.deep.equal([
                true
            ]);
            // the chain view moves to the join; local inputs stay unchanged
            await before.restore();
            const after = await h.chainReads.observe(peer.index, read);

            const second = await compare();
            const third = await compare();
            expect(second).to.include({
                isReused: false,
                isSameInputs: true,
                postedAuditingData: true
            });
            expect(third).to.include({
                isReused: true,
                postedAuditingData: true
            });
            // the re-check and the build's confirmation read the chain; the
            // posted dispute is reused with no read
            const { local, chain } = await after.observation();
            expect(chain.answers).to.deep.equal([false, false]);
            expect(local.reads).to.equal(0);
        });

        it("the fork's reduced result committed after a comparison → the built dispute is dropped", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            const auditor = h.getPeer(1);
            const hasBuilt = () =>
                h.execOnHost(
                    auditor,
                    async (sm, args) =>
                        sm.disputeManager["disputeBuilder"]["built"].has(
                            args.forkId
                        ),
                    { forkId }
                );
            const { dispute } = await h.dispute.fetchConstructedDispute(2);
            await compareWithOwnEvidence(h, auditor, forkId, dispute);
            expect(await hasBuilt()).to.equal(true);

            await h.dispute.selfRemoveViaDisputeWait({ leaverIndex: 0 });
            await h.event.waitForPeers(
                "onDisputeReducedResultCommitted",
                [auditor.index],
                1
            );

            expect(await hasBuilt()).to.equal(false);
        });
    });

    describe("constructDispute → current storage", function () {
        it("a newer latest block after a construction → the next dispute proves the later block", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2); // blocks 1..2
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const first = await h.dispute.fetchConstructedDispute(
                peer.index,
                forkId
            );
            await h.transition.advanceState(); // block 3
            const second = await h.dispute.fetchConstructedDispute(
                peer.index,
                forkId
            );

            expect(
                Number(first.auditingData.latestStateSnapshot.blockHeight)
            ).to.equal(2);
            expect(
                Number(second.auditingData.latestStateSnapshot.blockHeight)
            ).to.equal(3);
            expect(second.dispute.input.latestStateSnapshotHash).to.not.equal(
                first.dispute.input.latestStateSnapshotHash
            );
            // the chain walks the new proof to the new latest state
            expect(
                await chainAcceptsDisputeProof(
                    h.channelManager,
                    second.dispute,
                    second.auditingData
                )
            ).to.equal(true);
        });

        it("an exit started after a construction → the next dispute carries the self-removal", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const leaver = h.getPeer(0);
            const forkId = h.activeForkId!;

            const first = await h.dispute.fetchConstructedDispute(
                leaver.index,
                forkId
            );
            // the public leave starts the exit, which sets the force-exit flag
            await leaver.p2pInstance.p2pSigner.leaveChannel();
            const second = await h.dispute.fetchConstructedDispute(
                leaver.index,
                forkId
            );

            expect(first.dispute.input.selfRemovals.length).to.equal(0);
            expect(second.dispute.input.selfRemovals.length).to.equal(1);
            // premise: only the flag changed, the latest state did not
            expect(second.dispute.input.latestStateSnapshotHash).to.equal(
                first.dispute.input.latestStateSnapshotHash
            );
            expect(Codec.encode(second.dispute, Type.Dispute)).to.not.equal(
                Codec.encode(first.dispute, Type.Dispute)
            );
        });

        it("a real timeout becoming eligible after a construction → the next dispute claims it and an honest auditor accepts it", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2); // blocks 1..2, peer 2 is next
            const peer = h.getPeer(0);
            const writer = h.getPeer(2);
            const forkId = h.activeForkId!;
            // peer 0 is the only one that times the writer out
            await h.rpcStub.suppressTimeoutCheck(1);
            const control = h.control(peer);
            // the timeout is stored only after its build is released
            await control.stub.holdTimeoutBuild().request();
            try {
                const first = await h.dispute.fetchConstructedDispute(
                    peer.index,
                    forkId
                );
                expect(first.dispute.input.timeout.participant).to.equal(
                    ZeroAddress
                );

                // the writer stays silent past its real deadline
                await waitFor(
                    async () =>
                        (
                            await control.stub
                                .getTimeoutBuildObservation()
                                .request()
                        ).entered >= 1,
                    h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    })
                );
                await control.stub.releaseTimeoutBuild().request();
                await h.assert.dispute.initiatedWait({ peersIndices: [0] });
                // the auditor audits once its handler has committed the dispute window
                await h.assert.dispute.committedWait({
                    peersIndices: [1],
                    expectedCount: 1
                });

                const second = await h.dispute.fetchConstructedDispute(
                    peer.index,
                    forkId
                );
                const { timeout } = second.dispute.input;
                expect(timeout.participant).to.equal(writer.address);
                expect(Number(timeout.blockHeight)).to.equal(3);
                expect(timeout.isForced).to.equal(false);
                expect(second.dispute.input.latestStateSnapshotHash).to.equal(
                    first.dispute.input.latestStateSnapshotHash
                );

                const run = await h.dispute.auditDispute(
                    1,
                    second.dispute,
                    second.auditingData
                );
                expect(run).to.include({ outcome: "returned", isValid: true });
                expect(run.disputeFraudProofCount).to.equal(0);
            } finally {
                await control.stub.restoreTimeoutBuildRecording().request();
            }
        });

        it("real fraud evidence stored after a construction → the next dispute applies its proof and lists the slash", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2); // blocks 1..2, next = 3
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const construct = async () => {
                const { dispute, fraudProofs } = await constructOwnDispute(
                    h,
                    observer,
                    forkId
                );
                return {
                    onChainSlashes: dispute.input.onChainSlashes,
                    fraudProofCount: fraudProofs.length
                };
            };

            const first = await construct();
            // the validation pipeline stores the proof, as for a delivered block
            const offender = await h.byzantine.storeInvalidTransitionFraudProof(
                observer.index
            );
            const second = await construct();

            expect(first).to.deep.equal({
                onChainSlashes: [],
                fraudProofCount: 0
            });
            expect(second).to.deep.equal({
                onChainSlashes: [offender.address],
                fraudProofCount: 1
            });
        });
    });

    describe("constructDispute → restart", function () {
        it("a newer block committed while construction is held after its one read of the maintained proof and tip → that construction proves the block it read throughout; the next construction proves the newer block", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2); // blocks 1..2
            const peer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const control = h.control(peer);
            const decode = (built: {
                encodedDispute: string;
                encodedAuditingData: string;
            }) => ({
                dispute: Codec.decode(built.encodedDispute, Type.Dispute),
                auditingData: Codec.decode(
                    built.encodedAuditingData,
                    Type.DisputeAuditingData
                )
            });

            const hold = await h.rpcStub.holdConstructDisputeAtStateProof(
                peer.index,
                forkId
            );
            const constructing = control.dispute
                .constructDispute(forkId)
                .request({ timeoutMs: h.event.hostExecTimeoutMs() });
            try {
                // the construction read the proof and tip at height 2
                await hold.waitUntilParked();
                expect(await hold.parkedCount()).to.equal(1);

                await h.transition.advanceState(); // block 3
                expect(
                    await control.query.getNextBlockHeight(forkId).request()
                ).to.equal(4);
            } finally {
                await hold.release();
            }
            const held = decode(await constructing);

            // its inputs and its proof are the one view it read
            expect(
                Number(held.auditingData.latestStateSnapshot.blockHeight)
            ).to.equal(2);
            expect(
                await chainAcceptsDisputeProof(
                    h.channelManager,
                    held.dispute,
                    held.auditingData
                )
            ).to.equal(true);

            // the maintained proof changed: the next construction rebuilds
            const next = decode(
                await control.dispute
                    .constructDispute(forkId)
                    .request({ timeoutMs: h.event.hostExecTimeoutMs() })
            );
            expect(
                Number(next.auditingData.latestStateSnapshot.blockHeight)
            ).to.equal(3);
            expect(
                await chainAcceptsDisputeProof(
                    h.channelManager,
                    next.dispute,
                    next.auditingData
                )
            ).to.equal(true);
        });
    });
});
