import { BlockValidationResult, Status } from "@/types";
import { Codec, Type } from "@/utils";
import {
    assertIneligibleLateFinalSignatureNotMergedNorPunished,
    assertLateFinalSignatureShrinksJoinRun
} from "@test/fixtures/LateFinalSignatureStaging";
import {
    mergeHeldBlockFromMixedSources,
    relayHeldBlockFromOutsider
} from "@test/fixtures/OutsiderRelayStaging";
import {
    assertStoredCopyQuota,
    assertStoredMalformedNetworkCopy,
    mergeStoredCopyPastItsBound
} from "@test/fixtures/QueueNetworkRetentionFixture";
import {
    assertGossipedSignatureVariantsKeepOne,
    assertOtherAuthorSignatureNotRelayed
} from "@test/fixtures/SignatureVariantStaging";
import { assertSpectatorStoredMerge } from "@test/fixtures/SpectatorSilenceFixture";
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
    it("a retained JOIN milestone below the final point whose run needs supporting blocks gets the change block's missing direct signatures by gossip → merged, the run shrinks to the change block, its supporting blocks pruned; DUPLICATE: not relayed, no verdict on the relayer", async function () {
        await assertLateFinalSignatureShrinksJoinRun(TestSession.getHarness());
    });

    it("a gossiped copy of a retained block below the final point with an added signature of a signer outside the channel → that signature not merged and not judged: DUPLICATE, the relayer not blacklisted and still connected, its eligible signatures merged", async function () {
        await assertIneligibleLateFinalSignatureNotMergedNorPunished(
            TestSession.getHarness()
        );
    });

    it("a gossiped copy of a block above the final point carrying many valid signatures of its author with other bytes → none stored: one signature per signer, the proof bytes unchanged, no snapshot post or force exit; DUPLICATE: not relayed; the double signer blacklisted, the relayer not", async function () {
        await assertGossipedSignatureVariantsKeepOne(TestSession.getHarness());
    });

    it("a gossiped copy of a block above the final point with another valid author signature and a missing confirmation → the confirmation merges; BROADCAST relays the held author signature, the other one neither stored nor relayed; the double signer blacklisted, the relayer not", async function () {
        await assertOtherAuthorSignatureNotRelayed(TestSession.getHarness());
    });

    it("a live copy of a held block above the final point from a sender outside its participants → no sync, that sender is blacklisted and its real missing signature is not merged", async () => {
        expect(
            await relayHeldBlockFromOutsider(TestSession.getHarness())
        ).to.deep.equal({
            mergedSignatures: 0,
            isOutsiderBlacklisted: true,
            syncRequests: 0,
            status: Status.PARTICIPATING
        });
    });

    it("one entry of a held block supplied by an outsider and by a participant, each with another missing signature → only the outsider is blacklisted; the participant's signature merges, the outsider's does not", async () => {
        expect(
            await mergeHeldBlockFromMixedSources(TestSession.getHarness())
        ).to.deep.equal({
            result: BlockValidationResult.BROADCAST,
            isParticipantSignatureMerged: true,
            isOutsiderSignatureMerged: false,
            isParticipantBlacklisted: false,
            isOutsiderBlacklisted: true
        });
    });

    it("a real synced spectator persists late signatures without an outgoing confirmation", async () => {
        await assertSpectatorStoredMerge();
    });

    it("a pending joiner persists late signatures without relaying before participant promotion", async () => {
        await assertSpectatorStoredMerge(true);
    });

    it("repeated stored copies from one source while the first merge is held: a copy filling the source's quota with distinct eligible signers adds exactly the missing signature, the held bytes stay; valid signature variants of the held source add none, its held bytes stay and it is blacklisted", async () => {
        await assertStoredCopyQuota(false);
    });
    it("a stored copy whose missing signature comes after its participant bound → the signature is ignored, nothing is merged", async () => {
        const { results, lacking, before, after } =
            await mergeStoredCopyPastItsBound();
        expect(before).to.not.include(lacking);
        expect(results).to.deep.equal(["DUPLICATE"]);
        expect(after).to.have.members(before);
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
        await h.lifecycle.start(3, 1);
        const forkId = h.activeForkId!;

        const bundle = await h
            .control(h.getPeer(0))
            .query.getLatestBlockBundle(forkId)
            .request();
        const confirmation = Codec.decode(
            bundle!.encodedBlockConfirmation,
            Type.BlockConfirmation
        );

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: 0,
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
        // silent until after the merge, so no live gossip can deliver its
        // signature first
        await h.control(silenced).stub.restoreBroadcast().request();
        expect(r.result).to.equal(BlockValidationResult.BROADCAST);
        expect(r.persistedSignatures).to.include.members(newSignatures);
    });

    it("stray signature only → stripped, post-strip re-check lands DUPLICATE", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1);
        const forkId = h.activeForkId!;

        const bundle = await h
            .control(h.getPeer(0))
            .query.getLatestBlockBundle(forkId)
            .request();
        const outsider = ethers.Wallet.createRandom();
        const straySignature = await outsider.signMessage(
            ethers.getBytes(bundle!.hash)
        );

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: 0,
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
        // silent until after the merge, so no live gossip can deliver its
        // signature first
        await h.control(silenced).stub.restoreBroadcast().request();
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
        // silent until after the merge, so no live gossip can deliver its
        // signature first
        await h.control(silenced).stub.restoreBroadcast().request();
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
        await h.lifecycle.start(3, 1);
        const forkId = h.activeForkId!;

        const bundle = await h
            .control(h.getPeer(0))
            .query.getLatestBlockBundle(forkId)
            .request();

        // EventHandler always builds {signedBlock, signatures: []} from a
        // CalldataPosted event, so the merge must exit through
        // noNewSignaturesOnExistingBlock
        const r = await h.transition.runStoredBlockMerge({
            peerIndex: 0,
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
        // silent until after the merge, so no live gossip can deliver its
        // signature first
        await h.control(silenced).stub.restoreBroadcast().request();
        expect(r.result).to.equal(BlockValidationResult.BROADCAST);
        expect(r.persistedSignatures).to.include.members(newSignatures);
    });

    it("under CalldataCommittedStrategy a stray signature → stripped as the live strategy does, lands DUPLICATE", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1);
        const forkId = h.activeForkId!;

        const bundle = await h
            .control(h.getPeer(0))
            .query.getLatestBlockBundle(forkId)
            .request();
        const outsider = ethers.Wallet.createRandom();
        const straySignature = await outsider.signMessage(
            ethers.getBytes(bundle!.hash)
        );

        const r = await h.transition.runStoredBlockMerge({
            peerIndex: 0,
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

    it("under DisputeValidationStrategy a genuine new signature → DUPLICATE: not merged into the active proof, not re-gossiped", async function () {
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

        const newSignatures = silencedBundle!.confirmationSignatures.filter(
            (s) => !writerBundle!.confirmationSignatures.includes(s)
        );
        expect(newSignatures.length).to.be.greaterThan(0);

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
        // the silenced peer stays silent until after the merge, so no live
        // gossip can deliver its signature first
        await h.control(silenced).stub.restoreBroadcast().request();
        expect(r.result).to.equal(BlockValidationResult.DUPLICATE);
        // auditing never merges into the active proof (plan: "Auditing
        // leaves the active proof unchanged")
        // the silenced peer's own signature: no other path delivered it
        const silencedSignature = silencedBundle!.confirmationSignatures.find(
            (signature) =>
                ethers.verifyMessage(
                    ethers.getBytes(writerBundle!.hash),
                    signature
                ) === silenced.address
        );
        expect(newSignatures).to.include(silencedSignature);
        expect(r.persistedSignatures).to.not.include(silencedSignature);
    });
});
