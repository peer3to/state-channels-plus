import { randomWallet } from "../factory";
import { BlockOrigin } from "@/storage/QueueStorage";
import { BlockValidationResult } from "@/types";
import { Codec, Type } from "@/utils";
import { stageMissingParticipantSignature } from "@test/fixtures/LateSignatureStaging";
import {
    decodeConfirmation,
    keepFinalPointThrough,
    localFinalizedView,
    stageJoinThenLeave
} from "@test/fixtures/ProofOwnerStaging";
import {
    assertStoredCopyQuota,
    assertStoredMalformedNetworkCopy
} from "@test/fixtures/QueueNetworkRetentionFixture";
import {
    signStoredBlockAs,
    stageDepartureHopNotFinal,
    stageJoinAndExitInOneHop,
    stageSpectatorTailBlockWithoutGenesisRun
} from "@test/fixtures/SignerAdmissionStaging";
import { assertSpectatorStoredMerge } from "@test/fixtures/SpectatorSilenceFixture";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";
import { ethers } from "ethers";

// the merge is driven directly through transition.runStoredBlockMerge, which
// runs tryMergeStoredBlockConfirmation on the host under the peer's live
// block-validation strategy.

// long chainFallbackTime keeps timeout disputes away while a peer's broadcast
// is suppressed to stage a missing signature
const MERGE_TIME_CONFIG = {
    p2pTime: 4,
    agreementTime: 8,
    chainFallbackTime: 30,
    evidenceTime: 6
};

describe("Unit: StoredBlockMergeService", function () {
    it("a real synced spectator persists late signatures without an outgoing confirmation", async () => {
        await assertSpectatorStoredMerge();
    });

    it("a pending joiner persists late signatures without relaying before participant promotion", async () => {
        await assertSpectatorStoredMerge(true);
    });

    it("each stored copy is bounded before ordinary signature validation", async () => {
        await assertStoredCopyQuota(false);
    });
    it("unrecoverable confirmations are removed while the stored block remains committed", async () => {
        await assertStoredMalformedNetworkCopy();
    });

    it("a block this peer never stored → undefined, nothing persisted", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1);
        const forkId = h.activeForkId!;

        const bundle = await h
            .control(h.getPeer(0))
            .query.getLatestBlockBundle(forkId)
            .request();
        // same block, nudged timestamp -> different hash the peer never stored
        const signedBlock = Codec.decode(
            bundle!.encodedSignedBlock,
            Type.SignedBlock
        );
        const blockStruct = Codec.decode(
            String(signedBlock.encodedBlock),
            Type.Block
        );
        blockStruct.transaction.header.timestamp =
            BigInt(blockStruct.transaction.header.timestamp) + 1n;
        const unknownConfirmation = {
            signedBlock: {
                encodedBlock: Codec.encode(blockStruct, Type.Block),
                signature: signedBlock.signature
            },
            signatures: [] as string[]
        };

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: 0,
            confirmation: unknownConfirmation
        });
        expect(r.result).to.equal(null);
        expect(r.persistedSignatures).to.equal(null);
    });

    it("an identical stored confirmation → DUPLICATE, signature set untouched", async function () {
        const h = TestSession.getHarness();
        // one signature is missing, so no final point takes the block
        const { forkId, writer } = await stageMissingParticipantSignature(h);

        const bundle = await h
            .control(writer)
            .query.getLatestBlockBundle(forkId)
            .request();
        const confirmation = Codec.decode(
            bundle!.encodedBlockConfirmation,
            Type.BlockConfirmation
        );

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: {
                signedBlock: confirmation.signedBlock,
                signatures: confirmation.signatures.map(String)
            }
        });
        expect(r.result).to.equal(BlockValidationResult.DUPLICATE);
        expect(r.persistedSignatures).to.have.members(
            bundle!.confirmationSignatures
        );
    });

    it("a genuine new participant signature → BROADCAST and the signature is persisted", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1, { timeConfig: MERGE_TIME_CONFIG });
        const forkId = h.activeForkId!;

        // silence a non-writer so its confirmation never reaches the writer
        const writer = await h.query.getNextPeerToWrite();
        const silenced = h.peers.find((p) => p.index !== writer.index)!;
        const heightBefore = await h
            .control(writer)
            .query.getNextBlockHeight(forkId)
            .request();
        await h.byzantine.stubBroadcast(silenced.index);
        // add() resolves after the writer's own playTransaction commit, so the
        // block is stored on the writer when this returns
        await h.getPeer(writer.index).p2pInstance.p2pContractInstance.add(1);
        const writerBundle = await h
            .control(writer)
            .query.getLatestBlockBundle(forkId)
            .request();
        expect(writerBundle!.height).to.equal(heightBefore);
        // the silenced peer signed its own copy; that signature is the one the
        // writer never saw
        await h.event.waitForBlockConfirmationProcessed({
            peerIndex: silenced.index,
            blockHash: writerBundle!.hash,
            keepConnection: true
        });
        const silencedBundle = await h
            .control(silenced)
            .query.getLatestBlockBundle(forkId)
            .request();
        await h.control(silenced).stub.restoreBroadcast().request();

        expect(writerBundle!.hash).to.equal(silencedBundle!.hash);
        const newSignatures = silencedBundle!.confirmationSignatures.filter(
            (s) => !writerBundle!.confirmationSignatures.includes(s)
        );
        expect(
            newSignatures.length,
            "silenced signature is missing on writer"
        ).to.be.greaterThan(0);

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: {
                signedBlock: Codec.decode(
                    writerBundle!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: silencedBundle!.confirmationSignatures.map(String)
            }
        });
        expect(r.result).to.equal(BlockValidationResult.BROADCAST);
        expect(r.persistedSignatures).to.include.members(newSignatures);
    });

    it("a genuine new participant signature merged in a dispute audit → not stored; the final point moves only once a live copy arrives", async function () {
        const h = TestSession.getHarness();
        const {
            forkId,
            writer,
            silenced,
            height,
            signedBlock,
            lateSignatures
        } = await stageMissingParticipantSignature(h);
        const audited = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: { signedBlock, signatures: lateSignatures },
            strategy: "dispute"
        });
        await h.execOnHost(writer, (sm) =>
            sm.stateProofModule.advanceStoredProof(sm.forkId)
        );
        const beforeLive = await storedProofView(h, writer.index, forkId);

        const merge = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: { signedBlock, signatures: lateSignatures }
        });
        const afterLive = await storedProofView(h, writer.index, forkId);

        expect(audited.result).to.equal(BlockValidationResult.DUPLICATE);
        expect(audited.persistedSignatures).to.not.include(lateSignatures[0]);
        expect(beforeLive!.finalized.height).to.equal(height - 1);
        expect(merge.result).to.equal(BlockValidationResult.BROADCAST);
        expect(afterLive!.finalized.height).to.equal(height);
    });

    it("stray signature only → stripped, post-strip re-check lands DUPLICATE", async function () {
        const h = TestSession.getHarness();
        // one signature is missing, so no final point takes the block
        const { forkId, writer } = await stageMissingParticipantSignature(h);

        const bundle = await h
            .control(writer)
            .query.getLatestBlockBundle(forkId)
            .request();
        const outsider = ethers.Wallet.createRandom();
        const straySignature = await outsider.signMessage(
            ethers.getBytes(bundle!.hash)
        );

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: {
                signedBlock: Codec.decode(
                    bundle!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: [...bundle!.confirmationSignatures, straySignature]
            }
        });
        expect(r.result).to.equal(BlockValidationResult.DUPLICATE);
        expect(r.persistedSignatures).to.not.include(straySignature);
    });

    it("stray + a real new signature → stray stripped, the real one merges, BROADCAST", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1, { timeConfig: MERGE_TIME_CONFIG });
        const forkId = h.activeForkId!;

        const writer = await h.query.getNextPeerToWrite();
        const silenced = h.peers.find((p) => p.index !== writer.index)!;
        const heightBefore = await h
            .control(writer)
            .query.getNextBlockHeight(forkId)
            .request();
        await h.byzantine.stubBroadcast(silenced.index);
        await h.getPeer(writer.index).p2pInstance.p2pContractInstance.add(1);
        const writerBundle = await h
            .control(writer)
            .query.getLatestBlockBundle(forkId)
            .request();
        expect(writerBundle!.height).to.equal(heightBefore);
        await h.event.waitForBlockConfirmationProcessed({
            peerIndex: silenced.index,
            blockHash: writerBundle!.hash,
            keepConnection: true
        });
        const silencedBundle = await h
            .control(silenced)
            .query.getLatestBlockBundle(forkId)
            .request();
        await h.control(silenced).stub.restoreBroadcast().request();

        const newSignatures = silencedBundle!.confirmationSignatures.filter(
            (s) => !writerBundle!.confirmationSignatures.includes(s)
        );
        expect(newSignatures.length).to.be.greaterThan(0);
        const outsider = ethers.Wallet.createRandom();
        const straySignature = await outsider.signMessage(
            ethers.getBytes(writerBundle!.hash)
        );

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: {
                signedBlock: Codec.decode(
                    writerBundle!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: [
                    ...silencedBundle!.confirmationSignatures,
                    straySignature
                ]
            }
        });
        expect(r.result).to.equal(BlockValidationResult.BROADCAST);
        expect(r.persistedSignatures).to.include.members(newSignatures);
        expect(r.persistedSignatures).to.not.include(straySignature);
    });

    it("a committed participant using SpectatingValidationStrategy broadcasts genuine signature growth", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1, { timeConfig: MERGE_TIME_CONFIG });
        const forkId = h.activeForkId!;

        // A committed participant delegates sync-replay growth to live gossip.
        const writer = await h.query.getNextPeerToWrite();
        const silenced = h.peers.find((p) => p.index !== writer.index)!;
        const heightBefore = await h
            .control(writer)
            .query.getNextBlockHeight(forkId)
            .request();
        await h.byzantine.stubBroadcast(silenced.index);
        await h.getPeer(writer.index).p2pInstance.p2pContractInstance.add(1);
        const writerBundle = await h
            .control(writer)
            .query.getLatestBlockBundle(forkId)
            .request();
        expect(writerBundle!.height).to.equal(heightBefore);
        await h.event.waitForBlockConfirmationProcessed({
            peerIndex: silenced.index,
            blockHash: writerBundle!.hash,
            keepConnection: true
        });
        const silencedBundle = await h
            .control(silenced)
            .query.getLatestBlockBundle(forkId)
            .request();
        await h.control(silenced).stub.restoreBroadcast().request();

        const newSignatures = silencedBundle!.confirmationSignatures.filter(
            (s) => !writerBundle!.confirmationSignatures.includes(s)
        );
        expect(newSignatures.length).to.be.greaterThan(0);

        await h.control(writer).stub.observeAdmission().request();
        const r = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: {
                signedBlock: Codec.decode(
                    writerBundle!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: silencedBundle!.confirmationSignatures.map(String)
            },
            strategy: "spectating"
        });
        expect(
            (await h.control(writer).stub.getAdmissionObservation().request())
                .broadcasts
        ).to.be.greaterThan(0);
        await h.control(writer).stub.restoreAdmissionObservation().request();
        expect(r.result).to.equal(BlockValidationResult.BROADCAST);
        expect(r.persistedSignatures).to.include.members(newSignatures);
    });

    it("under CalldataCommittedStrategy the event-shaped confirmation (no signatures) → DUPLICATE, the tripwire never fires", async function () {
        const h = TestSession.getHarness();
        // one signature is missing, so no final point takes the block
        const { forkId, writer } = await stageMissingParticipantSignature(h);

        const bundle = await h
            .control(writer)
            .query.getLatestBlockBundle(forkId)
            .request();

        // EventHandler always builds {signedBlock, signatures: []} from a
        // CalldataPosted event, so the merge must exit through
        // noNewSignaturesOnExistingBlock
        const r = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: {
                signedBlock: Codec.decode(
                    bundle!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: []
            },
            strategy: "calldata"
        });
        expect(r.result).to.equal(BlockValidationResult.DUPLICATE);
        expect(r.persistedSignatures).to.have.members(
            bundle!.confirmationSignatures
        );
    });

    it("under CalldataCommittedStrategy a genuine new signature from a merged gossip copy → BROADCAST and persisted, as the live strategy", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1, { timeConfig: MERGE_TIME_CONFIG });
        const forkId = h.activeForkId!;

        // a signature the writer never saw: a queued calldata copy that merged
        // a gossip copy carries it, and the calldata strategy judges it as gossip
        const writer = await h.query.getNextPeerToWrite();
        const silenced = h.peers.find((p) => p.index !== writer.index)!;
        await h.byzantine.stubBroadcast(silenced.index);
        await h.getPeer(writer.index).p2pInstance.p2pContractInstance.add(1);
        const writerBundle = await h
            .control(writer)
            .query.getLatestBlockBundle(forkId)
            .request();
        await h.event.waitForBlockConfirmationProcessed({
            peerIndex: silenced.index,
            blockHash: writerBundle!.hash,
            keepConnection: true
        });
        const silencedBundle = await h
            .control(silenced)
            .query.getLatestBlockBundle(forkId)
            .request();
        await h.control(silenced).stub.restoreBroadcast().request();
        expect(
            silencedBundle!.confirmationSignatures.filter(
                (s) => !writerBundle!.confirmationSignatures.includes(s)
            ).length
        ).to.be.greaterThan(0);

        const newSignatures = silencedBundle!.confirmationSignatures.filter(
            (s) => !writerBundle!.confirmationSignatures.includes(s)
        );
        const r = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: {
                signedBlock: Codec.decode(
                    writerBundle!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: silencedBundle!.confirmationSignatures.map(String)
            },
            strategy: "calldata"
        });
        expect(r.result).to.equal(BlockValidationResult.BROADCAST);
        expect(r.persistedSignatures).to.include.members(newSignatures);
    });

    it("under CalldataCommittedStrategy a stray signature → stripped as the live strategy does, lands DUPLICATE", async function () {
        const h = TestSession.getHarness();
        // one signature is missing, so no final point takes the block
        const { forkId, writer } = await stageMissingParticipantSignature(h);

        const bundle = await h
            .control(writer)
            .query.getLatestBlockBundle(forkId)
            .request();
        const outsider = ethers.Wallet.createRandom();
        const straySignature = await outsider.signMessage(
            ethers.getBytes(bundle!.hash)
        );

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: {
                signedBlock: Codec.decode(
                    bundle!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: [...bundle!.confirmationSignatures, straySignature]
            },
            strategy: "calldata"
        });
        expect(r.result).to.equal(BlockValidationResult.DUPLICATE);
        expect(r.persistedSignatures).to.not.include(straySignature);
    });

    it("under DisputeValidationStrategy a genuine new signature → DUPLICATE, not re-gossiped", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1, { timeConfig: MERGE_TIME_CONFIG });
        const forkId = h.activeForkId!;

        // same staging as the live-strategy case: a signature the writer never
        // saw - the only difference is the strategy, so a BROADCAST here would
        // mean dispute replay leaks gossip
        const writer = await h.query.getNextPeerToWrite();
        const silenced = h.peers.find((p) => p.index !== writer.index)!;
        const heightBefore = await h
            .control(writer)
            .query.getNextBlockHeight(forkId)
            .request();
        await h.byzantine.stubBroadcast(silenced.index);
        await h.getPeer(writer.index).p2pInstance.p2pContractInstance.add(1);
        const writerBundle = await h
            .control(writer)
            .query.getLatestBlockBundle(forkId)
            .request();
        expect(writerBundle!.height).to.equal(heightBefore);
        await h.event.waitForBlockConfirmationProcessed({
            peerIndex: silenced.index,
            blockHash: writerBundle!.hash,
            keepConnection: true
        });
        const silencedBundle = await h
            .control(silenced)
            .query.getLatestBlockBundle(forkId)
            .request();
        // the third peer's signature can reach the writer meanwhile
        const silencedSignature = silencedBundle!.confirmationSignatures.find(
            (signature) =>
                ethers.verifyMessage(
                    ethers.getBytes(silencedBundle!.hash),
                    signature
                ) === silenced.address
        );
        expect(silencedSignature, "premise: it signed").to.be.a("string");

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: writer.index,
            confirmation: {
                signedBlock: Codec.decode(
                    writerBundle!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: silencedBundle!.confirmationSignatures.map(String)
            },
            strategy: "dispute"
        });
        expect(r.result).to.equal(BlockValidationResult.DUPLICATE);
        // an audit adds nothing to the stored proof and gossips nothing
        expect(r.persistedSignatures).to.not.include(silencedSignature);
        await h.control(silenced).stub.restoreBroadcast().request();
    });

    describe("signer admission", function () {
        it("a joiner whose JOIN and exit fall in one hop from this peer's final point signs the block after its exit → admitted, BROADCAST and persisted", async function () {
            const h = TestSession.getHarness();
            const { leaveHeight, joinerIndex } =
                await stageJoinAndExitInOneHop(h);
            const { confirmation, signature } = await signStoredBlockAs(
                h,
                0,
                leaveHeight + 1,
                joinerIndex
            );

            const r = await h.transition.runStoredBlockMerge({
                peerIndex: 0,
                confirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures.map(String),
                        signature
                    ]
                }
            });

            // the chain counts a joiner whose JOIN the hop consumes
            expect(r.result).to.equal(BlockValidationResult.BROADCAST);
            expect(r.persistedSignatures).to.include(signature);
        });

        it("a leaver signs a block after its exit while its departure hop is not final at this peer → admitted, BROADCAST and persisted", async function () {
            const h = TestSession.getHarness();
            const { leaveHeight, joinerIndex } =
                await stageDepartureHopNotFinal(h);
            const { confirmation, signature } = await signStoredBlockAs(
                h,
                0,
                leaveHeight + 2,
                joinerIndex
            );

            const r = await h.transition.runStoredBlockMerge({
                peerIndex: 0,
                confirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures.map(String),
                        signature
                    ]
                }
            });

            // the leaver is a participant at this peer's final point
            expect(r.result).to.equal(BlockValidationResult.BROADCAST);
            expect(r.persistedSignatures).to.include(signature);
        });

        it("a leaver signs a block after its exit and this peer's final point is past the exit → stripped, DUPLICATE, and the honest sender is not cut", async function () {
            const h = TestSession.getHarness();
            const { forkId, leaveHeight, joinerIndex } =
                await stageJoinThenLeave(h);
            const { confirmation, blockHash, signature } =
                await signStoredBlockAs(h, 0, leaveHeight + 1, joinerIndex);
            const sender = h.getPeer(1);
            // premise - the leaver is outside peer 0's hop
            await keepFinalPointThrough(h, 0, leaveHeight);
            expect((await localFinalizedView(h, 0))!.height).to.equal(
                leaveHeight
            );

            // the merge itself strips the leaver and adds nothing
            const merged = await h.transition.runStoredBlockMerge({
                peerIndex: 0,
                confirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures.map(String),
                        signature
                    ]
                }
            });
            expect(merged.result).to.equal(BlockValidationResult.DUPLICATE);
            expect(merged.persistedSignatures).to.not.include(signature);

            h.event.resetEventSpies(0);
            await h.transition.ingestBlockConfirmationWait({
                peerIndex: 0,
                blockConfirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [...confirmation.signatures, signature]
                },
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: sender.address
                },
                keepConnection: true,
                processedKeepConnection: true
            });

            const query = h.control(h.getPeer(0)).query;
            const after = await query
                .getBlockByHeight(forkId, leaveHeight + 1)
                .request();
            expect(after!.hash).to.equal(blockHash);
            expect(after!.confirmationSignatures).to.not.include(signature);
            expect(after!.confirmationSignatures).to.include.members(
                confirmation.signatures.map(String)
            );
            // another honest peer can count it: no penalty for its sender
            expect(
                await query.isBlacklisted(sender.address).request()
            ).to.equal(false);
        });

        it("a never-member key signs a stored block at a spectator that holds no inbound run below its synced point and cannot fetch one → stripped, DUPLICATE, not re-queued", async function () {
            const h = TestSession.getHarness();
            const { forkId, spectator, topUpHash, height } =
                await stageSpectatorTailBlockWithoutGenesisRun(h);
            const query = h.control(spectator).query;
            const stored = await query
                .getBlockByHeight(forkId, height)
                .request();
            const confirmation = decodeConfirmation(
                stored!.encodedBlockConfirmation
            );
            const straySignature = await randomWallet().signMessage(
                ethers.getBytes(stored!.hash)
            );

            const r = await h.transition.runStoredBlockMerge({
                peerIndex: spectator.index,
                confirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures.map(String),
                        straySignature
                    ]
                }
            });

            // stripped like a view-dependent signer: no wait for the run
            expect(r.result).to.equal(BlockValidationResult.DUPLICATE);
            expect(r.persistedSignatures).to.not.include(straySignature);
            expect(
                await query.getInboundMessageBlock(topUpHash).request()
            ).to.equal(null);
        });

        it("a second never-member key signs the same stored block at that spectator -> stripped, DUPLICATE, with no new chain log scan for the genesis hop whose recovery already failed", async function () {
            const h = TestSession.getHarness();
            const { forkId, spectator, height } =
                await stageSpectatorTailBlockWithoutGenesisRun(h);
            const query = h.control(spectator).query;
            const stub = h.control(spectator).stub;
            const stored = await query
                .getBlockByHeight(forkId, height)
                .request();
            const confirmation = decodeConfirmation(
                stored!.encodedBlockConfirmation
            );
            const mergeWithStraySignature = async () =>
                h.transition.runStoredBlockMerge({
                    peerIndex: spectator.index,
                    confirmation: {
                        signedBlock: confirmation.signedBlock,
                        signatures: [
                            ...confirmation.signatures.map(String),
                            await randomWallet().signMessage(
                                ethers.getBytes(stored!.hash)
                            )
                        ]
                    }
                });
            await stub.stubCountChainLogQueries().request();

            const first = await mergeWithStraySignature();
            const scansAfterFirst = await stub
                .getChainLogQueryCount()
                .request();
            const second = await mergeWithStraySignature();

            expect(first.result).to.equal(BlockValidationResult.DUPLICATE);
            expect(
                scansAfterFirst,
                "the first stray signer's recovery scanned the chain logs"
            ).to.be.greaterThan(0);
            expect(second.result).to.equal(BlockValidationResult.DUPLICATE);
            expect(
                await stub.getChainLogQueryCount().request(),
                "the second stray signer is stripped without a scan"
            ).to.equal(scansAfterFirst);
        });
    });
});
