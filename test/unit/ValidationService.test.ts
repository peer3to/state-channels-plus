import { Block } from "@/models";
import { Status } from "@/types";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import type { Address } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import * as factory from "@test/factory";

import { normalizeRealConfirmations } from "@test/fixtures/ConfirmationNormalizationFixture";
import {
    craftCoSignedConflict,
    doubleSignProofHashes
} from "@test/fixtures/DoubleSignStaging";
import { probeWrongLeaderInsertion } from "@test/fixtures/MathInsertionFixture";
import { keepFinalPointThrough } from "@test/fixtures/ProofOwnerStaging";
import { stagePrunedGenuineInbound } from "@test/fixtures/PrunedInboundStaging";
import { waitForPrunedBlock } from "@test/fixtures/PruningStaging";
import {
    assertSpectatingFraud,
    assertObserverHook
} from "@test/fixtures/SpectatingFraudStaging";
import {
    encodeUnlinkedBlockZero,
    runSpectatorWrongGenesisPastGenesis,
    stageChainPastGenesis
} from "@test/fixtures/WrongGenesisPastGenesisStaging";
import {
    MathTestSession as TestSession,
    MIN_TEST_TIME_CONFIG
} from "@test/harness";
import { expect } from "chai";
import { ethers } from "ethers";

// crafted confirmations run through validateBlockConfirmation host-side via
// stub.runBlockValidation (record-only side effects). asserts input -> result
// + which strategy hook fired. the queue layer is E2E-BlockQueueManager's.

const solProofType = (type: FraudProofType): string =>
    String(toSolidityFraudProofType(type));

// a wide evidence window keeps the height-0 participant timeout clear of the
// deliberate waits in the timestamp cases
const TIMESTAMP_TIME_CONFIG = { ...MIN_TEST_TIME_CONFIG, evidenceTime: 20 };

// wide enough that the deliberate waits in the parent-recovery cases stay
// clear of the participant timeout
const RECOVERY_TIME_CONFIG = {
    p2pTime: 2,
    agreementTime: 8,
    chainFallbackTime: 10,
    evidenceTime: 20
};
// the ordinary post window; height 0 additionally gets the evidenceTime grace
const HEIGHT_ONE_POST_WINDOW =
    TIMESTAMP_TIME_CONFIG.p2pTime +
    TIMESTAMP_TIME_CONFIG.agreementTime +
    TIMESTAMP_TIME_CONFIG.chainFallbackTime;
const HEIGHT_ZERO_POST_WINDOW =
    TIMESTAMP_TIME_CONFIG.p2pTime +
    TIMESTAMP_TIME_CONFIG.agreementTime +
    TIMESTAMP_TIME_CONFIG.chainFallbackTime +
    TIMESTAMP_TIME_CONFIG.evidenceTime;

describe("Unit: ValidationService", function () {
    it("a linked insertion from the wrong leader reaches the SDK deviation without changing state or eligibility", async () => {
        const result = await probeWrongLeaderInsertion(
            TestSession.getHarness()
        );
        expect(result.validation.resultName).to.equal("DISPUTE");
        expect(result.validation.firedHooks).to.include(
            "invalidStateTransitionDetected"
        );
        expect(result.validation.fraudProofType).to.equal(
            solProofType(FraudProofType.BlockInvalidStateTransition)
        );
        expect(result.after).to.deep.equal(result.before);
    });

    it("live normalization without source attribution strips bad confirmations without blaming the author", async () => {
        const result = await normalizeRealConfirmations({
            strategy: "live",
            internal: true
        });
        expect(result.result).to.equal("SUCCESS");
        expect(result.signatures).not.to.include(result.malformed);
        expect(result.signatures).to.include.members(result.good);
        expect(result.sources).to.deep.equal([]);
        expect(result.authorBlacklisted).to.equal(false);
    });

    it("a malformed-only copy retains its author envelope and charges the rejected confirmation", async () => {
        const result = await normalizeRealConfirmations({
            strategy: "live",
            malformedOnly: true
        });
        expect(result.result).to.equal("SUCCESS");
        expect(result.signatures).to.deep.equal([]);
        expect(
            result.sources.find((source) => source.source === result.badSource)!
                .charged
        ).to.equal(2);
        expect(
            result.sources
                .filter((source) => source.blacklisted)
                .map((source) => source.source)
        ).to.deep.equal([result.badSource]);
    });

    it("normalization strips an unrecoverable confirmation and punishes only its supplier", async () => {
        const result = await normalizeRealConfirmations({ strategy: "live" });
        expect(result.result).to.equal("SUCCESS");
        expect(result.signatures).not.to.include(result.malformed);
        expect(result.signatures).to.include.members(result.good);
        expect(
            result.sources
                .filter((source) => source.blacklisted)
                .map((source) => source.source)
        ).to.deep.equal([result.badSource]);
    });

    it("normalization strips a confirmation in an encoding the contracts reject and punishes only its supplier", async () => {
        const result = await normalizeRealConfirmations({
            strategy: "live",
            contractRejectedEncoding: true
        });
        expect(result.result).to.equal("SUCCESS");
        expect(result.signatures).not.to.include(result.malformed);
        expect(result.signatures).to.include.members(result.good);
        expect(
            result.sources
                .filter((source) => source.blacklisted)
                .map((source) => source.source)
        ).to.deep.equal([result.badSource]);
    });

    it("spectating normalization preserves valid confirmations after a malformed first value", async () => {
        const result = await normalizeRealConfirmations({
            strategy: "spectating",
            invalidV: true
        });
        expect(result.result).to.equal("SUCCESS");
        expect(result.signatures).not.to.include(result.malformed);
        expect(result.signatures).to.include.members(result.good);
        expect(
            result.sources
                .filter((source) => source.blacklisted)
                .map((source) => source.source)
        ).to.deep.equal([result.badSource]);
    });

    it("shared malformed confirmation punishes both actual suppliers", async () => {
        const result = await normalizeRealConfirmations({
            strategy: "live",
            sharedBad: true
        });
        expect(result.result).to.equal("SUCCESS");
        expect(
            result.sources
                .filter((source) => source.blacklisted)
                .map((source) => source.source)
        ).to.have.members([result.badSource, result.otherSource]);
        expect(result.signatures).not.to.include(result.malformed);
    });

    it("duplicate malformed bytes use one charged slot and are removed once", async () => {
        const result = await normalizeRealConfirmations({
            strategy: "live",
            duplicateBad: true,
            malformedOnly: true
        });
        expect(result.result).to.equal("SUCCESS");
        expect(result.signatures).to.deep.equal([]);
        expect(
            result.sources.find((source) => source.source === result.badSource)!
                .charged
        ).to.equal(2);
    });

    it("sourceless replay strips irrelevant malformed confirmations without transport punishment", async () => {
        const result = await normalizeRealConfirmations({
            strategy: "dispute",
            internal: true
        });
        expect(result.result).to.equal("SUCCESS");
        expect(result.signatures).not.to.include(result.malformed);
        expect(result.signatures).to.include.members(result.good);
        expect(result.sources).to.deep.equal([]);
        expect(result.authorBlacklisted).to.equal(false);
    });

    it("calldata strategy strips a merged malformed confirmation as the live strategy does", async () => {
        const result = await normalizeRealConfirmations({
            strategy: "calldata",
            internal: true
        });
        expect(result.result).to.equal("SUCCESS");
        expect(result.signatures).not.to.include(result.malformed);
        expect(result.signatures).to.include.members(result.good);
        expect(result.sources).to.deep.equal([]);
        expect(result.authorBlacklisted).to.equal(false);
    });

    it("observer proof replay aborts on a real double sign without requesting a dispute", async function () {
        await assertSpectatingFraud("observer", true);
    });
    it("participant proof replay records double-sign fraud and requests a dispute", async function () {
        await assertSpectatingFraud("participant", true);
    });
    it("pending participant proof replay records double-sign fraud and stays pending", async function () {
        await assertSpectatingFraud("pending", true);
    });
    it("pending participant records live double-sign fraud and stays pending", async function () {
        await assertSpectatingFraud("pending", false);
    });
    it("observer live arrivals abort on double-sign fraud without requesting a dispute", async function () {
        await assertSpectatingFraud("observer", false);
    });
    // past genesis on chain nobody can prove a block-0 conflict -> a spectator keeps spectating
    it("observer wrongGenesisDetected while the chain holds the fork past genesis, no block 0 stored → dropped, no abort, no fraud proof, no dispute, nobody disconnected", async function () {
        const { probe } = await runSpectatorWrongGenesisPastGenesis(
            TestSession.getHarness()
        );
        expect(probe.firedHooks).to.include("wrongGenesisDetected");
        expect(probe.resultName).to.equal("DUPLICATE");
        expect(probe.abortCalled).to.equal(false);
        expect(probe.fraudProofType).to.equal(null);
        expect(probe.disputedForkIds).to.deep.equal([]);
        expect(probe.disconnectedAddresses).to.deep.equal([]);
    });

    it("observer wrongGenesisDetected keeps the spectator reaction without submitting a dispute", async function () {
        await assertObserverHook("wrongGenesisDetected");
    });
    it("observer invalidStateTransitionDetected keeps the spectator reaction without submitting a dispute", async function () {
        await assertObserverHook("invalidStateTransitionDetected");
    });
    it("observer objectiveInvalidTimestampDetected keeps the spectator reaction without submitting a dispute", async function () {
        await assertObserverHook("objectiveInvalidTimestampDetected");
    });
    it("observer forgedInboundMessageBlockDetected keeps the spectator reaction without submitting a dispute", async function () {
        await assertObserverHook("forgedInboundMessageBlockDetected");
    });
    it("observer blockForkIsDisputed keeps the spectator reaction without submitting a dispute", async function () {
        await assertObserverHook("blockForkIsDisputed");
    });
    describe("detectForgedInboundMessageBlock", function () {
        // the spectator synced after the prune -> the sync served the fork's inbound run, so it holds the top-up
        it("genuine inbound consumed as the snapshot's inbound head, held from the sync -> not flagged", async function () {
            const h = TestSession.getHarness();
            const { prunedInbound, forkId } = await stagePrunedGenuineInbound();
            const spectator = await h.join.addSpectatorDetached();
            await h.event.waitUntilPeerStatus(spectator.index, Status.SYNCED);
            const prunedHash = hash(
                Codec.encode(prunedInbound, Type.MessageBlock)
            );
            expect(
                await h
                    .control(spectator)
                    .query.getInboundMessageBlock(prunedHash)
                    .request(),
                "the sync served the fork's inbound run"
            ).to.not.equal(null);
            const encoded = await factory.buildAndEncodeBlock(
                h.getPeer(0).signer,
                {
                    header: {
                        channelId: h.channelId,
                        forkId,
                        transactionCnt: 1
                    },
                    messageBlocks: [prunedInbound]
                }
            );

            const forged = await h
                .control(spectator)
                .validation.detectForgedInboundMessageBlock(encoded)
                .request();

            expect(forged).to.equal(null);
        });

        it("fabricated inbound one above the snapshot's inbound head -> flagged", async function () {
            const h = TestSession.getHarness();
            const { prunedInbound, snapshotInboundHeight, forkId } =
                await stagePrunedGenuineInbound();
            const spectator = await h.join.addSpectatorDetached();
            await h.event.waitUntilPeerStatus(spectator.index, Status.SYNCED);
            const fabricated = factory.messageBlock({
                previousBlockHash: hash(
                    Codec.encode(prunedInbound, Type.MessageBlock)
                ),
                blockHeight: BigInt(snapshotInboundHeight + 1)
            });
            const encoded = await factory.buildAndEncodeBlock(
                h.getPeer(0).signer,
                {
                    header: {
                        channelId: h.channelId,
                        forkId,
                        transactionCnt: 1
                    },
                    messageBlocks: [fabricated]
                }
            );

            const forged = await h
                .control(spectator)
                .validation.detectForgedInboundMessageBlock(encoded)
                .request();

            expect(forged, "fabricated block flagged").to.not.equal(null);
            expect(hash(forged!.encodedForgedInboundMessageBlock)).to.equal(
                hash(Codec.encode(fabricated, Type.MessageBlock))
            );
        });
    });

    describe("isChannelOpen", function () {
        it("open fork (non-zero) → true", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);

            const open = await h.execOnHost(
                h.getPeer(0),
                async (sm, args) =>
                    sm.validationService.isChannelOpen(args.forkId),
                { forkId: h.activeForkId! }
            );

            expect(open).to.equal(true);
        });
    });

    describe("validateBlockConfirmation → pre-transition guards", function () {
        it("connected to the channel but not yet synced → channelNotOpened → NOT_READY, requeued", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);

            // participants stop serving state, so a joining peer takes the
            // channelId but never learns a fork -> its forkId stays ZeroHash
            const restores = await Promise.all(
                h.peers.map((p) =>
                    h.rpcStub.recordSpectateSync(p.index, { forward: false })
                )
            );

            // Spawn-only, classified (plan 30 item 5): the participants never serve
            // sync here and nothing authors while the spectator connects.
            const { index: spectatorIndex } = await h.join.addSpectator();
            await h.event.waitUntilPeerStatus(spectatorIndex, Status.OPENED);
            const spectator = h.getPeer(spectatorIndex);

            const open = await h.execOnHost(spectator, async (sm) =>
                sm.validationService.isChannelOpen(sm.forkId)
            );
            expect(open, "a pre-sync peer holds no fork").to.equal(false);

            // a real block on the real channel - only the local fork is missing
            const encoded = await factory.buildAndEncodeBlock(
                h.getPeer(0).signer,
                {
                    header: {
                        channelId: h.channelId,
                        forkId: h.activeForkId!,
                        transactionCnt: 0
                    }
                }
            );

            const r = await h
                .control(spectator)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("NOT_READY");
            expect(r.firedHooks).to.include("channelNotOpened");
            expect(r.restoreQueuedEntryCalled).to.equal(true);
            expect(r.disputedForkIds).to.deep.equal([]);

            await Promise.all(restores.map((restore) => restore()));
        });

        it("block for a different channel → wrongChannel → DISCONNECT", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const observer = h.getPeer(0);

            // authentic block, but a channel this peer is not in
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: factory.hash(),
                    forkId: h.activeForkId!,
                    transactionCnt: 0,
                    participant: observer.address as Address
                }
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.firedHooks).to.include("wrongChannel");
        });

        it("author outside the participant set → blockAuthorIsNotParticipant → DISCONNECT", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const observer = h.getPeer(0);

            // right channel, but the author isn't in the participant set
            const outsider = factory.randomWallet();
            const encoded = await factory.buildAndEncodeBlock(outsider, {
                header: {
                    channelId: h.channelId,
                    forkId: h.activeForkId!,
                    transactionCnt: 0,
                    participant: outsider.address as Address
                }
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.firedHooks).to.include("blockAuthorIsNotParticipant");
            // no transport supplied this copy -> the author is the whole
            // attribution set
            expect(r.sourcePeers).to.deep.equal([]);
            expect(r.disconnectedAddresses).to.deep.equal([outsider.address]);
        });

        it("under CalldataCommittedStrategy an author outside the participant set → blockAuthorIsNotParticipant → DISCONNECT, as the live strategy", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const observer = h.getPeer(0);

            const outsider = factory.randomWallet();
            const encoded = await factory.buildAndEncodeBlock(outsider, {
                header: {
                    channelId: h.channelId,
                    forkId: h.activeForkId!,
                    transactionCnt: 0,
                    participant: outsider.address as Address
                }
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded, {
                    strategy: "calldata"
                })
                .request();

            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.firedHooks).to.include("blockAuthorIsNotParticipant");
            expect(r.disconnectedAddresses).to.deep.equal([outsider.address]);
        });

        it("height above nextHeight → blockIsNotNextAndIsInTheFuture → NOT_READY, requeued", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const nextHeight = 1;

            // participant author, at a height the peer can't execute yet
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: nextHeight + 2,
                    participant: observer.address as Address
                }
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            // not a peer fault -> restored for a timeout sync, no dispute
            expect(r.resultName).to.equal("NOT_READY");
            expect(r.restoreQueuedEntryCalled).to.equal(true);
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.firedHooks).to.include("blockIsNotNextAndIsInTheFuture");
        });

        it("next block, wrong previousBlockHash → blockIsNotLinkedAndIsNotFirstBlock → DISCONNECT", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const nextHeight = 2;

            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: nextHeight,
                    participant: observer.address as Address
                },
                // not linked
                previousBlockHash: factory.hash()
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.firedHooks).to.include(
                "blockIsNotLinkedAndIsNotFirstBlock"
            );
        });

        it("height-0 block not linked to genesis → wrongGenesisDetected → DISPUTE + WrongGenesis proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            // block 0 not linked to genesis
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 0,
                    participant: observer.address as Address
                },
                previousBlockHash: factory.hash()
            });

            for (const strategy of ["active", "spectating"] as const) {
                const r = await h
                    .control(observer)
                    .validation.runBlockValidation(encoded, { strategy })
                    .request();

                // genesis snapshot present -> real fraud proof + dispute on the fork
                expect(r.resultName).to.equal("DISPUTE");
                expect(r.disputedForkIds).to.deep.equal([forkId]);
                expect(r.fraudProofType).to.equal(
                    solProofType(FraudProofType.WrongGenesis)
                );
            }
        });

        // the chain no longer judges block 0 once it holds the fork past genesis -> a proof would revert
        it("height-0 block not linked to genesis while the chain holds the fork past genesis, no block 0 stored → dropped, no fraud proof, no dispute, nobody disconnected", async function () {
            const h = TestSession.getHarness();
            const { forkId, blockZeroAuthor } = await stageChainPastGenesis(h);
            const observer = h.getPeer(0);
            // history below the anchor pruned, as a sync above the anchor leaves it
            await waitForPrunedBlock(h, 0, forkId, 0);
            const author = h.peers.find((p) => p.address === blockZeroAuthor)!;
            const encoded = await encodeUnlinkedBlockZero(h, author, forkId);

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.firedHooks).to.include("wrongGenesisDetected");
            expect(r.resultName).to.equal("DUPLICATE");
            expect(r.fraudProofType).to.equal(null);
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.disconnectedAddresses).to.deep.equal([]);
        });

        it("conflict at height 0 from another author while the chain holds the fork past genesis → DISCONNECT of sources and author and no wrong-genesis proof; that author also signed the stored block 0, so it gets a double-sign proof and the fork is disputed", async function () {
            const h = TestSession.getHarness();
            const { forkId, blockZeroAuthor } = await stageChainPastGenesis(h, {
                blocks: 1
            });
            const observer = h.getPeer(0);
            const other = h.peers.find((p) => p.address !== blockZeroAuthor)!;
            const encoded = await encodeUnlinkedBlockZero(h, other, forkId);

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.firedHooks).to.deep.equal([
                "wrongGenesisDetected",
                "doubleSignDetected"
            ]);
            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.storedFraudProofs).to.deep.equal([
                {
                    participant: other.address,
                    proofType: solProofType(FraudProofType.BlockDoubleSign)
                }
            ]);
            expect(r.disputedForkIds).to.deep.equal([forkId]);
            expect(r.disconnectedAddresses).to.include(other.address);
        });

        it("linked next block by the wrong leader → invalidStateTransitionDetected → DISPUTE + InvalidStateTransition proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const nextHeight = 2;

            const [nextWriter, prevBlock] = await Promise.all([
                h.control(observer).query.getNextToWrite().request(),
                h.control(observer).query.getBlockByHeight(forkId, 1).request()
            ]);

            const nonLeader = h.peers.find((p) => p.address !== nextWriter)!;
            const encoded = await factory.buildAndEncodeBlock(
                nonLeader.signer,
                {
                    header: {
                        channelId: h.channelId,
                        forkId,
                        transactionCnt: nextHeight,
                        // non-leader author
                        participant: nonLeader.address as Address
                    },
                    previousBlockHash: prevBlock!.hash
                }
            );

            for (const strategy of ["active", "spectating"] as const) {
                const r = await h
                    .control(observer)
                    .validation.runBlockValidation(encoded, { strategy })
                    .request();

                expect(r.resultName).to.equal("DISPUTE");
                expect(r.disputedForkIds).to.deep.equal([forkId]);
                expect(r.fraudProofType).to.equal(
                    solProofType(FraudProofType.BlockInvalidStateTransition)
                );
            }
        });
    });
    describe("validateBlockConfirmation → punishment attribution", function () {
        it("outsider author relayed by another peer → relayer and author both cut", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const observer = h.getPeer(0);
            const relayer = h.getPeer(1);

            const outsider = factory.randomWallet();
            const { encodedBlockConfirmation } =
                await h.byzantine.craftOutsiderAuthoredBlockConfirmation(
                    observer.index,
                    h.activeForkId!,
                    outsider
                );

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encodedBlockConfirmation, {
                    senderAddress: relayer.address
                })
                .request();

            expect(r.strategyName).to.equal("BlockValidationStrategy");
            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.firedHooks).to.include("blockAuthorIsNotParticipant");
            expect(r.sourcePeers).to.deep.equal([relayer.address]);
            expect(r.disconnectedAddresses).to.have.members([
                relayer.address,
                outsider.address
            ]);
        });

        // an unknown-fork entry never reaches validateBlockConfirmation:
        // BlockQueueManager.scheduleQueueExecution and tryExecuteFromQueue both
        // return early when the entry's fork is not the current one. so this
        // branch is driven by invoking the hook directly
        it("spectating: missing genesis → supplier and author both cut, spectator keeps spectating", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            // The hook under test is invoked directly with a crafted block, so
            // the height it syncs to does not matter; authoring through the
            // spawn keeps the writer slot alive (a starved farm otherwise let
            // a timeout dispute move the fork under the sync).
            const { peer: spectator } = await h.join.addSpectatorAuthoring({
                authoringPeerIndices: [0, 1, 2],
                minimumBlocks: 1,
                maximumBlocks: 20,
                waitForFinalization: false
            });
            const author = h.getPeer(1);
            const supplier = h.getPeer(2);

            const { blockConfirmation } =
                await h.byzantine.craftBogusForkBlockZero(author.index);

            const r = await h
                .control(spectator)
                .validation.runBlockValidation(
                    Codec.encode(
                        blockConfirmation,
                        Type.BlockConfirmation
                    ) as string,
                    {
                        senderAddress: supplier.address,
                        hook: "wrongGenesisDetected"
                    }
                )
                .request();

            expect(r.strategyName).to.equal("SpectatingValidationStrategy");
            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.firedHooks).to.include("wrongGenesisDetected");
            expect(r.disconnectedAddresses).to.have.members([
                supplier.address,
                author.address
            ]);

            expect(
                await h.control(spectator).query.getStatus().request()
            ).to.equal(Status.SYNCED);
        });
    });

    // the local union is read from the previous + resulting snapshots. a block
    // on a fork we hold no snapshots for leaves it empty -> the contract is the
    // only source of truth for who may author.
    describe("getParticipantsUnionOrOnChain → on-chain fallback", function () {
        it("empty local union, author in the on-chain active set → passes the author guard", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const author = h.getPeer(1);

            const onChainParticipants = await h.channelManager.getParticipants(
                h.channelId
            );
            expect(
                onChainParticipants,
                "author must be an on-chain active participant"
            ).to.include(author.address);

            // unknown fork -> no previous snapshot, and the random resulting
            // stateSnapshotHash resolves to nothing -> empty local union
            const unknownForkId = factory.hash();
            const localUnion = await h.execOnHost(
                h.getPeer(0),
                async (sm, args) =>
                    sm.stateProofModule.getParticipantsUnion({
                        forkId: args.forkId,
                        height: 1
                    }),
                { forkId: unknownForkId }
            );
            expect(
                localUnion,
                "local union must be empty so the contract is the only source"
            ).to.deep.equal([]);

            const encoded = await factory.buildAndEncodeBlock(author.signer, {
                header: {
                    channelId: h.channelId,
                    forkId: unknownForkId,
                    transactionCnt: 1
                }
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            // the chain accepted the author -> a later guard is what stops it
            expect(r.firedHooks).to.not.include("blockAuthorIsNotParticipant");
            expect(r.firedHooks).to.include("blockIsNotNextAndIsInTheFuture");
            expect(r.resultName).to.equal("NOT_READY");
            expect(r.disputedForkIds).to.deep.equal([]);
        });

        it("empty local union, author only in the on-chain pending set → passes the author guard", async function () {
            const h = TestSession.getHarness();
            const {
                joiner,
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            } = await h.scenario.syncSpectatorAndPrepareJoin();

            await joiner.p2pInstance.p2pSigner.joinChannel(
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            );

            const [pending, active] = await Promise.all([
                h.channelManager.getPendingParticipants(h.channelId),
                h.channelManager.getParticipants(h.channelId)
            ]);
            const joinerAddress = joiner.address;
            expect(pending, "joiner must be on-chain pending").to.include(
                joinerAddress
            );
            expect(
                active,
                "joiner must not be an active participant yet"
            ).to.not.include(joinerAddress);

            const observer = h.getPeer(0);
            const unknownForkId = factory.hash();
            const encoded = await factory.buildAndEncodeBlock(joiner.signer, {
                header: {
                    channelId: h.channelId,
                    forkId: unknownForkId,
                    transactionCnt: 1
                }
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            // pending participants are merged into the on-chain union
            expect(r.firedHooks).to.not.include("blockAuthorIsNotParticipant");
            expect(r.firedHooks).to.include("blockIsNotNextAndIsInTheFuture");
            expect(r.resultName).to.equal("NOT_READY");
            expect(r.disputedForkIds).to.deep.equal([]);
        });
    });

    describe("validateBlockConfirmation → checkConflictingBlock", function () {
        it("second block at a taken height by the same author → doubleSignDetected → DISPUTE + DoubleSign proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const [stored, prevBlock] = await Promise.all([
                h.control(observer).query.getBlockByHeight(forkId, 1).request(),
                h.control(observer).query.getBlockByHeight(forkId, 0).request()
            ]);
            const author = h.peers.find((p) => p.address === stored!.author)!;

            // same author + height + link to the real prev, different content
            // (random stateSnapshotHash from the factory default) -> double sign
            const encoded = await factory.buildAndEncodeBlock(author.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 1,
                    participant: author.address as Address
                },
                previousBlockHash: prevBlock!.hash
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            expect(r.disputedForkIds).to.deep.equal([forkId]);
            expect(r.fraudProofType).to.equal(
                solProofType(FraudProofType.BlockDoubleSign)
            );
        });

        it("linked conflict at a taken height by a different author → invalidStateTransitionDetected → DISPUTE", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // the taken height is in the tail, above the final point
            await keepFinalPointThrough(h, observer.index, -1);

            const [stored, prevBlock] = await Promise.all([
                h.control(observer).query.getBlockByHeight(forkId, 1).request(),
                h.control(observer).query.getBlockByHeight(forkId, 0).request()
            ]);
            // different author but linked to the real prev -> slashable divergence
            const other = h.peers.find((p) => p.address !== stored!.author)!;
            const encoded = await factory.buildAndEncodeBlock(other.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 1,
                    participant: other.address
                },
                previousBlockHash: prevBlock!.hash
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            expect(r.disputedForkIds).to.deep.equal([forkId]);
            expect(r.fraudProofType).to.equal(
                solProofType(FraudProofType.BlockInvalidStateTransition)
            );
        });

        it("linked conflict below the executed head by a different author → invalidStateTransitionDetected → DISPUTE + InvalidStateTransition proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // the taken height is in the tail, above the final point
            await keepFinalPointThrough(h, observer.index, -1);

            const [stored, prevBlock, head] = await Promise.all([
                h.control(observer).query.getBlockByHeight(forkId, 1).request(),
                h.control(observer).query.getBlockByHeight(forkId, 0).request(),
                h.control(observer).query.getLatestBlockHeight(forkId).request()
            ]);
            // premise - the taken height is below the executed head
            expect(head).to.be.greaterThan(1);
            const other = h.peers.find((p) => p.address !== stored!.author)!;
            const encoded = await factory.buildAndEncodeBlock(other.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 1,
                    participant: other.address
                },
                previousBlockHash: prevBlock!.hash
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            expect(r.disputedForkIds).to.deep.equal([forkId]);
            expect(r.fraudProofType).to.equal(
                solProofType(FraudProofType.BlockInvalidStateTransition)
            );
        });

        it("the leader's real next block over another author's block a dispute replay persisted above the executed head on the disputed fork → no conflict, the disputed-fork gate discards it: not executed, head unchanged, no fraud proof, no dispute", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const { leader, observer, authored, startHeight, forkId } =
                await h.transition.authorNextBlockOffWireWait();
            const head = await h
                .control(observer)
                .query.getBlockByHeight(forkId, startHeight - 1)
                .request();
            const sideAuthor = h.peers.find(
                (p) =>
                    p.address !== leader.address && p.index !== observer.index
            )!;
            // another author's block at the next height, linked to the head,
            // stored without moving the head, as a side dispute's replay does
            const side = await factory.buildAndEncodeBlock(sideAuthor.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: startHeight,
                    participant: sideAuthor.address
                },
                previousBlockHash: head!.hash
            });
            await h
                .control(observer)
                .validation.storeBlockFixture(side)
                .request();
            // premise - the side block sits above the executed head
            expect(
                await h
                    .control(observer)
                    .query.getLatestBlockHeight(forkId)
                    .request()
            ).to.equal(startHeight - 1);
            expect(
                (
                    await h
                        .control(observer)
                        .query.getBlockByHeight(forkId, startHeight)
                        .request()
                )?.author
            ).to.equal(sideAuthor.address);
            // a side block exists only after a dispute on its fork; this
            // peer's own dispute marker makes the fork disputed for the gate
            const disputed = await h
                .control(observer)
                .validation.probeIsDisputedFork(forkId, true)
                .request();
            expect(disputed.disputed).to.equal(true);
            const stateBefore = await h
                .control(observer)
                .query.getLiveStateMachineStateHash()
                .request();

            const r = await h
                .control(observer)
                .validation.runBlockIngest(authored!.encodedBlockConfirmation)
                .request();

            // no conflict hook fired; the disputed-fork gate discarded it
            expect(r.threw).to.be.null;
            expect(r.resultName).to.equal("NOT_READY");
            expect(r.firedHooks).to.deep.equal(["blockForkIsDisputed"]);
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.fraudProofType).to.be.null;
            // not executed: the VM state and the head did not move, and the
            // side block still holds the coordinate
            expect(
                await h
                    .control(observer)
                    .query.getLiveStateMachineStateHash()
                    .request()
            ).to.equal(stateBefore);
            expect(
                await h
                    .control(observer)
                    .query.getLatestBlockHeight(forkId)
                    .request()
            ).to.equal(startHeight - 1);
            expect(
                (
                    await h
                        .control(observer)
                        .query.getBlockByHeight(forkId, startHeight)
                        .request()
                )?.author
            ).to.equal(sideAuthor.address);
            expect(
                await h
                    .control(observer)
                    .query.getFraudProofType(leader.address)
                    .request()
            ).to.be.null;
        });

        it("conflict at height 0, not linked, different author → wrongGenesisDetected → DISPUTE + WrongGenesis proof, then a double-sign proof against that author, which signed the stored block 0 too", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1); // block 0 stored
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 0)
                .request();
            // different author's block 0, unlinked. an unlinked conflict alone
            // DISCONNECTs, but at height 0 it's a wrong-genesis claim -> dispute.
            const other = h.peers.find((p) => p.address !== stored!.author)!;
            const encoded = await factory.buildAndEncodeBlock(other.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 0,
                    participant: other.address
                },
                previousBlockHash: factory.hash()
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            // the wrong genesis and the double sign each ask for the dispute
            expect(r.disputedForkIds).to.deep.equal([forkId, forkId]);
            expect(r.storedFraudProofs).to.deep.equal([
                {
                    participant: other.address,
                    proofType: solProofType(FraudProofType.WrongGenesis)
                },
                {
                    participant: other.address,
                    proofType: solProofType(FraudProofType.BlockDoubleSign)
                }
            ]);
        });

        it("the peer's own stored block replayed verbatim → no conflict, never a double-sign of its honest author", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            // feed block 1 back verbatim. an identical stored block is no
            // conflict (dispute replay re-judges stored blocks), so the
            // conflict check never flags its honest author.
            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request();

            const r = await h
                .control(observer)
                .validation.runBlockValidation(stored!.encodedBlockConfirmation)
                .request();

            expect(r.firedHooks).to.not.include("doubleSignDetected");
            expect(r.firedHooks).to.not.include(
                "conflictingButNotLinkedBlockDetected"
            );
            expect(r.fraudProofType).to.not.equal(
                solProofType(FraudProofType.BlockDoubleSign)
            );
        });

        it("conflict at a taken height, not linked, different author → conflictingButNotLinkedBlockDetected → DISCONNECT", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request();
            const other = h.peers.find((p) => p.address !== stored!.author)!;
            // unlinked conflict could sit on a double-signer's reality -> no slash
            const encoded = await factory.buildAndEncodeBlock(other.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 1,
                    participant: other.address
                },
                previousBlockHash: factory.hash()
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.firedHooks).to.include(
                "conflictingButNotLinkedBlockDetected"
            );
        });

        it("an unlinked block at a taken height by another author, confirmed by another signer of the stored block → each of the two signed both blocks: one BlockDoubleSign proof per signer over the stored and the arriving block, the fork is disputed, and the unlinked block still cuts its senders", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const conflict = await craftCoSignedConflict(h, observer, {
                forkId,
                height: 1
            });
            // premise: both signed the stored block
            expect(conflict.storedSigners).to.include.members([
                conflict.author,
                conflict.coSigner
            ]);

            const r = await h
                .control(observer)
                .validation.runBlockValidation(conflict.encoded)
                .request();

            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.firedHooks).to.include.members([
                "conflictingButNotLinkedBlockDetected",
                "doubleSignDetected"
            ]);
            expect(r.disputedForkIds).to.deep.equal([forkId]);
            const doubleSign = solProofType(FraudProofType.BlockDoubleSign);
            expect(
                r.storedFraudProofs
                    .map(({ participant, proofType }) => [
                        participant,
                        proofType
                    ])
                    .sort()
            ).to.deep.equal(
                [
                    [conflict.author, doubleSign],
                    [conflict.coSigner, doubleSign]
                ].sort()
            );
            expect(
                await doubleSignProofHashes(h, observer, [
                    conflict.author,
                    conflict.coSigner
                ])
            ).to.deep.equal({
                [conflict.author]: [[conflict.storedHash, conflict.hash]],
                [conflict.coSigner]: [[conflict.storedHash, conflict.hash]]
            });
        });

        it("a linked block at a taken height by another author, confirmed by another signer of the stored block → the author's invalid-state-transition proof is stored first, then a BlockDoubleSign proof for each signer of both blocks, and the fork is disputed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // the taken height is in the tail, above the final point
            await keepFinalPointThrough(h, observer.index, -1);
            const conflict = await craftCoSignedConflict(h, observer, {
                forkId,
                height: 1,
                linked: true
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(conflict.encoded)
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            expect(r.firedHooks).to.deep.equal([
                "invalidStateTransitionDetected",
                "doubleSignDetected"
            ]);
            expect(r.disputedForkIds[0]).to.equal(forkId);
            const doubleSign = solProofType(FraudProofType.BlockDoubleSign);
            expect(r.storedFraudProofs[0]).to.deep.equal({
                participant: conflict.author,
                proofType: solProofType(
                    FraudProofType.BlockInvalidStateTransition
                )
            });
            expect(
                r.storedFraudProofs
                    .slice(1)
                    .map(({ participant, proofType }) => [
                        participant,
                        proofType
                    ])
                    .sort()
            ).to.deep.equal(
                [
                    [conflict.author, doubleSign],
                    [conflict.coSigner, doubleSign]
                ].sort()
            );
        });

        it("a conflicting block at a taken height that the peer itself also confirmed → the peer builds no proof against its own address", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const conflict = await craftCoSignedConflict(h, observer, {
                forkId,
                height: 1,
                withOwnSignature: true
            });
            // premise: the peer signed the stored block too
            expect(conflict.storedSigners).to.include(observer.address);

            const r = await h
                .control(observer)
                .validation.runBlockValidation(conflict.encoded)
                .request();

            expect(
                r.storedFraudProofs.map(({ participant }) => participant)
            ).to.not.include(observer.address);
            expect(
                await doubleSignProofHashes(h, observer, [observer.address])
            ).to.deep.equal({ [observer.address]: [] });
        });

        it("dispute replay meets a block at a taken height confirmed by another signer of the stored block → both signers' double-sign proofs are stored and the peer's own dispute lists both as slashed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // the taken height is in the tail, above the final point
            await keepFinalPointThrough(h, observer.index, -1);
            const { dispute } = await h.dispute.fetchConstructedDispute(1);
            const conflict = await craftCoSignedConflict(h, observer, {
                forkId,
                height: 1,
                linked: true
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(conflict.encoded, {
                    strategy: "dispute",
                    encodedDispute: Codec.encode(
                        dispute,
                        Type.Dispute
                    ) as string
                })
                .request();

            expect(r.strategyName).to.equal("DisputeValidationStrategy");
            expect(r.firedHooks).to.include("doubleSignDetected");
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(
                await doubleSignProofHashes(h, observer, [
                    conflict.author,
                    conflict.coSigner
                ])
            ).to.deep.equal({
                [conflict.author]: [[conflict.storedHash, conflict.hash]],
                [conflict.coSigner]: [[conflict.storedHash, conflict.hash]]
            });
            const own = await h.dispute.fetchConstructedDispute(0);
            expect(own.dispute.input.onChainSlashes).to.include.members([
                conflict.author,
                conflict.coSigner
            ]);
        });
    });

    describe("validateBlockConfirmation → validateTimeLogic", function () {
        it("first block with a timestamp before genesis → objectiveInvalidTimestampDetected → DISPUTE + InvalidTimestamp proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0); // no blocks -> block 0 is next
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const [nextWriter, genesisHash] = await Promise.all([
                h.control(observer).query.getNextToWrite().request(),
                h
                    .control(observer)
                    .query.getGenesisSnapshotHash(forkId)
                    .request()
            ]);
            const leader = h.peers.find((p) => p.address === nextWriter)!;

            // valid block 0 except a timestamp before genesis
            const encoded = await factory.buildAndEncodeBlock(leader.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 0,
                    participant: leader.address as Address,
                    timestamp: 1
                },
                previousBlockHash: genesisHash!
            });

            for (const strategy of ["active", "spectating"] as const) {
                const r = await h
                    .control(observer)
                    .validation.runBlockValidation(encoded, { strategy })
                    .request();

                expect(r.resultName).to.equal("DISPUTE");
                expect(r.disputedForkIds).to.deep.equal([forkId]);
                expect(r.fraudProofType).to.equal(
                    solProofType(FraudProofType.InvalidTimestamp)
                );
            }
        });

        it("non-first block, bad timestamp, previous block not on-chain → DISPUTE + InvalidTimestamp", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const nextHeight = 2;

            const [nextWriter, prevBlock] = await Promise.all([
                h.control(observer).query.getNextToWrite().request(),
                h.control(observer).query.getBlockByHeight(forkId, 1).request()
            ]);
            const leader = h.peers.find((p) => p.address === nextWriter)!;

            // linked next block, timestamp before its parent's. NOT block 0, so
            // it tries an on-chain fetch for the parent; the parent isn't
            // on-chain -> nothing schedules -> fraud proof.
            const encoded = await factory.buildAndEncodeBlock(leader.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: nextHeight,
                    participant: leader.address as Address,
                    timestamp: 1
                },
                previousBlockHash: prevBlock!.hash
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            expect(r.disputedForkIds).to.deep.equal([forkId]);
            expect(r.fraudProofType).to.equal(
                solProofType(FraudProofType.InvalidTimestamp)
            );
        });

        it("previous-block calldata recovered, candidate now valid → recursive pass returns SUCCESS and caches the timestamp", async function () {
            const h = TestSession.getHarness();
            const staged = await h.scenario.previousBlockUnsignedByNextWriter({
                timeConfig: RECOVERY_TIME_CONFIG
            });
            const { observer, author, previous, forkId, parentPostTimestamp } =
                staged;

            // stamped at the parent's real post time: outside the parent's
            // own-timestamp window, inside the recovered one
            const candidateTimestamp = parentPostTimestamp;
            expect(candidateTimestamp).to.be.greaterThan(
                previous.timestamp + RECOVERY_TIME_CONFIG.p2pTime
            );

            const encoded = await factory.buildAndEncodeBlock(author.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: previous.height + 1,
                    timestamp: candidateTimestamp
                },
                previousBlockHash: previous.hash
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("SUCCESS");
            expect(r.disputedForkIds).to.deep.equal([]);
            // one recovery for the parent, then the recursive pass looks up the
            // candidate's own (unposted) calldata
            expect(r.calldataRecoveryQueries).to.equal(2);

            const cached = await h
                .control(observer)
                .query.getBlockByHeight(forkId, previous.height)
                .request();
            expect(cached!.onChainTimestamp).to.equal(parentPostTimestamp);
        });

        it("previous-block calldata recovered but the candidate is still invalid → objectiveInvalidTimestampDetected", async function () {
            const h = TestSession.getHarness();
            const staged = await h.scenario.previousBlockUnsignedByNextWriter({
                timeConfig: RECOVERY_TIME_CONFIG
            });
            const { observer, author, previous, forkId, parentPostTimestamp } =
                staged;

            // past the recovered post time's window too, so the better parent
            // data still can't legalise it
            const candidateTimestamp =
                parentPostTimestamp + RECOVERY_TIME_CONFIG.p2pTime + 2;
            expect(parentPostTimestamp).to.be.greaterThan(previous.timestamp);

            const encoded = await factory.buildAndEncodeBlock(author.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: previous.height + 1,
                    timestamp: candidateTimestamp
                },
                previousBlockHash: previous.hash
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            expect(r.firedHooks).to.include(
                "objectiveInvalidTimestampDetected"
            );
            expect(r.disputedForkIds).to.deep.equal([forkId]);
            expect(r.fraudProofType).to.equal(
                solProofType(FraudProofType.InvalidTimestamp)
            );
            // exactly one recheck: the recursive pass sees the parent's cached
            // timestamp and proves the violation instead of re-querying
            expect(r.calldataRecoveryQueries).to.equal(1);
        });

        it("block replayed from a synchronization proof outside agreementTime → the subjective window does not apply → SUCCESS", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { observer, authored } =
                await h.transition.authorNextBlockOffWireWait();

            // Leave the subjective window: a live arrival would now park as
            // NOT_ENOUGH_TIME; the same block replayed from a verified proof
            // is history and applies.
            const clockGap = await h.event.waitPastAgreementTime(
                observer.index,
                authored.timestamp
            );
            expect(clockGap).to.be.greaterThan(
                TIMESTAMP_TIME_CONFIG.agreementTime
            );

            const live = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored.encodedBlockConfirmation
                )
                .request();
            expect(live.resultName).to.equal("NOT_ENOUGH_TIME");
            expect(live.subjectiveWarningCount).to.equal(1);

            const replayed = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored.encodedBlockConfirmation,
                    { strategy: "spectating" }
                )
                .request();
            expect(replayed.subjectiveWarningCount).to.equal(0);
            expect(replayed.resultName).to.equal("SUCCESS");
            expect(replayed.firedHooks).to.deep.equal([
                "subjectiveInvalidTimestampDetected"
            ]);
            expect(replayed.fraudProofType).to.be.null;
        });

        it("on-chain timestamp exactly at the post deadline → ON_TIME → SUCCESS even outside agreementTime", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { observer, authored, forkId } =
                await h.transition.authorNextBlockOffWireWait();

            const genesisTimestamp = await h
                .control(observer)
                .query.getGenesisSnapshotTimestamp(forkId)
                .request();
            const deadline = genesisTimestamp! + HEIGHT_ZERO_POST_WINDOW;
            await h
                .control(observer)
                .validation.stageBlockCalldata(
                    authored.encodedSignedBlock,
                    deadline
                )
                .request();

            // leave the subjective window, so only the ON_TIME early return
            // can still yield SUCCESS
            const clockGap = await h.event.waitPastAgreementTime(
                observer.index,
                authored.timestamp
            );
            expect(clockGap).to.be.greaterThan(
                TIMESTAMP_TIME_CONFIG.agreementTime
            );

            const r = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored.encodedBlockConfirmation
                )
                .request();

            expect(r.resultName).to.equal("SUCCESS");
            expect(r.firedHooks).to.deep.equal([]);
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.fraudProofType).to.be.null;
        });

        it("on-chain timestamp one second past the deadline → objectiveInvalidTimestampDetected → DISPUTE + InvalidTimestamp", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { observer, authored, forkId } =
                await h.transition.authorNextBlockOffWireWait();

            const genesisTimestamp = await h
                .control(observer)
                .query.getGenesisSnapshotTimestamp(forkId)
                .request();
            const deadline = genesisTimestamp! + HEIGHT_ZERO_POST_WINDOW;
            await h
                .control(observer)
                .validation.stageBlockCalldata(
                    authored.encodedSignedBlock,
                    deadline + 1
                )
                .request();

            const r = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored.encodedBlockConfirmation
                )
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            expect(r.firedHooks).to.include(
                "objectiveInvalidTimestampDetected"
            );
            expect(r.disputedForkIds).to.deep.equal([forkId]);
            expect(r.fraudProofType).to.equal(
                solProofType(FraudProofType.InvalidTimestamp)
            );
        });

        it("no cached timestamp, calldata recoverable on-chain → recovered, persisted, ON_TIME → SUCCESS", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { leader, observer, authored, forkId } =
                await h.transition.authorNextBlockOffWireWait();

            // every non-leader loses the subscribed calldata delivery: the
            // observer holds no timestamp until validation queries the chain
            // itself, and the third participant cannot ingest, sign, and
            // gossip the block to the observer first
            await h.rpcStub.holdCalldataPostedEventsExceptLeader(leader.index);

            await h.transition.postBlockCalldataOnChainWait(
                leader,
                authored.encodedSignedBlock
            );

            await h
                .control(observer)
                .stub.waitForHeldCalldataPostedEvent()
                .request();

            const before = await h
                .control(observer)
                .query.getBlockByHeight(forkId, authored.height)
                .request();
            expect(before, "the observer must not hold the block yet").to.be
                .null;

            const r = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored.encodedBlockConfirmation
                )
                .request();

            // no cached timestamp -> validation asked EventSyncService, which
            // re-queried the log and stored the real on-chain timestamp
            expect(r.calldataRecoveryQueries).to.be.greaterThan(0);
            expect(r.resultName).to.equal("SUCCESS");
            expect(r.disputedForkIds).to.deep.equal([]);

            const recovered = await h
                .control(observer)
                .query.getBlockCalldataTimestamp(
                    forkId,
                    authored.height,
                    authored.author as Address
                )
                .request();
            expect(recovered, "recovered timestamp must be persisted").to.not.be
                .null;
        });

        it("height 1 posted one second past the no-grace deadline → TOO_LATE → DISPUTE", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { observer, authored, forkId } =
                await h.transition.authorNextBlockOffWireWait();
            expect(authored.height, "this pins the height-1 window").to.equal(
                1
            );

            const parent = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 0)
                .request();
            // height >= 1 gets no evidenceTime grace on the post window
            const deadline = parent!.timestamp + HEIGHT_ONE_POST_WINDOW;
            const postedAt = deadline + 1;
            // still inside the height-0 window, so wrongly applying the grace
            // here would return ON_TIME and fail this test
            expect(postedAt).to.be.at.most(
                parent!.timestamp + HEIGHT_ZERO_POST_WINDOW
            );

            await h
                .control(observer)
                .validation.stageBlockCalldata(
                    authored.encodedSignedBlock,
                    postedAt
                )
                .request();

            const r = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored.encodedBlockConfirmation
                )
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            expect(r.firedHooks).to.include(
                "objectiveInvalidTimestampDetected"
            );
            expect(r.fraudProofType).to.equal(
                solProofType(FraudProofType.InvalidTimestamp)
            );
        });

        it("objectively valid but never posted, received outside agreementTime → subjectiveInvalidTimestampDetected → NOT_ENOUGH_TIME", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { observer, authored } =
                await h.transition.authorNextBlockOffWireWait();

            // no calldata staged -> NOT_POSTED, so the subjective clock decides
            const clockGap = await h.event.waitPastAgreementTime(
                observer.index,
                authored.timestamp
            );
            expect(clockGap).to.be.greaterThan(
                TIMESTAMP_TIME_CONFIG.agreementTime
            );

            const r = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored.encodedBlockConfirmation
                )
                .request();

            expect(r.resultName).to.equal("NOT_ENOUGH_TIME");
            expect(r.firedHooks).to.include(
                "subjectiveInvalidTimestampDetected"
            );
            expect(r.disputedForkIds).to.deep.equal([]);
        });

        it("the same stale unposted block under the dispute strategy → subjective hook accepts history → SUCCESS", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { observer, authored } =
                await h.transition.authorNextBlockOffWireWait();

            await h.event.waitPastAgreementTime(
                observer.index,
                authored.timestamp
            );

            // The dispute strategy accepts historical timestamps through its hook.
            const r = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored.encodedBlockConfirmation,
                    {
                        strategy: "dispute"
                    }
                )
                .request();

            expect(r.resultName).to.equal("SUCCESS");
            expect(r.firedHooks).to.include(
                "subjectiveInvalidTimestampDetected"
            );
            expect(r.disputedForkIds).to.deep.equal([]);
        });
    });

    describe("validateBlockConfirmation → input envelope", function () {
        // no test: a forged author sig is rejected upstream (BlockQueueManager
        // isAuthentic), pinned by E2E-BlockQueueManager's forged-sig test.
        it.skip("forged author signature", function () {});

        it("stray confirmation signatures on an otherwise valid block → ignored, still SUCCESS", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);

            // real next block, authored off-wire
            const { leader, observer, authored } =
                await h.transition.authorNextBlockOffWireWait();

            // valid block re-wrapped with an outsider's stray confirmation sig -
            // confirmation sigs are the merge layer's concern, must not flip the verdict
            const block = Block.fromSignedBlock(
                Codec.decode(authored!.encodedSignedBlock, Type.SignedBlock)
            );
            const outsider = factory.randomWallet();
            const straySig = await outsider.signMessage(
                ethers.getBytes(block.hash)
            );
            const encoded = await factory.encodeAuthoredConfirmation(
                block,
                leader.signer,
                [straySig]
            );

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("SUCCESS");
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.fraudProofType).to.be.null;
        });
    });

    describe("validateBlockConfirmation → happy path", function () {
        it("a valid next block from the expected leader → SUCCESS, no dispute", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);

            // real next block kept off-wire, so the observer hasn't stored it
            const { leader, observer, authored } =
                await h.transition.authorNextBlockOffWireWait();

            const r = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored!.encodedBlockConfirmation
                )
                .request();

            expect(r.resultName).to.equal("SUCCESS");
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.fraudProofType).to.be.null;
            expect(r.firedHooks).to.deep.equal([]);
            expect(r.signerAddress).to.equal(leader.address);
        });
    });

    describe("isDisputedFork", function () {
        it("an undisputed fork (and an unknown forkId) → false, no throw", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);

            const r = await h.execOnHost(
                h.getPeer(0),
                async (sm, args) => ({
                    current: await sm.validationService.isDisputedFork(
                        args.forkId,
                        sm.channelId
                    ),
                    // a forkId a crafted block could carry - unknown to us,
                    // still false not a throw
                    bogus: await sm.validationService.isDisputedFork(
                        args.bogusForkId,
                        sm.channelId
                    )
                }),
                { forkId: h.activeForkId!, bogusForkId: factory.hash() }
            );

            expect(r.current).to.equal(false);
            expect(r.bogus).to.equal(false);
        });

        it("a block on the current fork while it is disputed → blockForkIsDisputed → NOT_READY, discarded", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 0;
            const maliciousPeerIndex = 2;
            await h.lifecycle.start(4, 2, {
                timeConfig: {
                    p2pTime: 3,
                    agreementTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: MIN_TEST_TIME_CONFIG.evidenceTime
                }
            });
            const forkId = h.activeForkId!;
            const observer = h.getPeer(observerIndex);

            // hold the observer's reduction so the disputed fork stays current
            const race = await h.rpcStub.holdReductionRace(observerIndex);

            // real invalid transition -> the fork is disputed on-chain
            await h.byzantine.submitInvalidStateTransitionBlock(
                maliciousPeerIndex
            );
            await h.assert.dispute.initiatedAndCommitedWait();

            // the disputed-fork gate fires before future/linkage, so any
            // participant block on the fork reaches blockForkIsDisputed
            const nextHeight = await h
                .control(observer)
                .query.getNextBlockHeight(forkId)
                .request();
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: nextHeight,
                    participant: observer.address as Address
                }
            });

            for (const strategy of ["active", "spectating"] as const) {
                const r = await h
                    .control(observer)
                    .validation.runBlockValidation(encoded, { strategy })
                    .request();

                // Discard a sourceless entry without disconnecting or scheduling a retry.
                expect(r.resultName).to.equal("NOT_READY");
                expect(r.restoreQueuedEntryCalled).to.equal(false);
                expect(r.disconnectedAddresses).to.deep.equal([]);
                expect(r.disputedForkIds).to.deep.equal([]);
                expect(r.firedHooks).to.include("blockForkIsDisputed");
            }

            await race.release({ replayEvents: false, runHeldTasks: false });
        });

        it("local dispute marker set while the contract still reports false → true, no on-chain query", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const observer = h.getPeer(0);

            // a fork this peer disputed locally that was never disputed on-chain
            const localOnlyForkId = factory.hash();
            const r = await h
                .control(observer)
                .validation.probeIsDisputedFork(localOnlyForkId, true)
                .request();

            expect(r.disputed).to.equal(true);
            // the local marker short-circuits the OR
            expect(r.onChainQueries).to.equal(0);
        });

        it("no local marker but the contract reports disputed → true from the contract branch", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 0;
            const byzantineIndex = 1;

            await h.lifecycle.start(3, 2);
            // the observer never files its own dispute, so only the contract
            // can tell it the fork is dead
            await h.dispute.suppressDisputeInitiation([
                h.getPeer(observerIndex).index
            ]);
            await h.byzantine.submitDoubleSignBlock(byzantineIndex);
            // only the other honest peer files one - the observer is suppressed
            await h.assert.dispute.committedWait({
                expectedCount: 1,
                mode: "atLeast"
            });

            const forkId = h.activeForkId!;
            const observer = h.getPeer(observerIndex);

            const didIDispute = await h.execOnHost(
                observer,
                async (sm, args) =>
                    sm.storage.disputes.didIDispute(args.forkId),
                { forkId }
            );
            expect(
                didIDispute,
                "this observer must hold no local dispute marker"
            ).to.equal(false);

            const r = await h
                .control(observer)
                .validation.probeIsDisputedFork(forkId, false)
                .request();

            expect(r.disputed).to.equal(true);
            // no local marker -> the verdict can only have come on-chain
            expect(r.onChainQueries).to.equal(1);
        });

        it("a disputed-fork block supplied by a peer that acknowledged the dispute → supplier disconnected, DISCONNECT", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 0;
            const byzantineIndex = 1;
            const supplierIndex = 2;

            await h.scenario.activeChannelWithDispute({
                numPeers: 3,
                numBlocks: 2,
                byzantinePeer: byzantineIndex
            });
            const forkId = h.activeForkId!;
            const observer = h.getPeer(observerIndex);
            const supplier = h.getPeer(supplierIndex);

            // real acknowledgment exchange -> the observer records that the
            // supplier knows the fork is dead
            await h.rpc.requestDisputeAcknowledgment({
                peerIndex: observerIndex
            });
            await h.assert.rpc.allPeersAcknowledgedDispute({
                requestingPeer: observerIndex,
                excludePeers: [byzantineIndex]
            });

            const nextHeight = await h
                .control(observer)
                .query.getNextBlockHeight(forkId)
                .request();
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: nextHeight
                }
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded, {
                    senderAddress: supplier.address as Address
                })
                .request();

            expect(r.sourcePeers).to.deep.equal([supplier.address]);
            expect(r.firedHooks).to.include("blockForkIsDisputed");
            // every supplier knowingly built on the dead fork -> nothing honest
            // left to wait for
            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.disconnectedAddresses).to.deep.equal([supplier.address]);
            expect(r.restoreQueuedEntryCalled).to.equal(false);
        });

        it("a disputed-fork block from a supplier with no acknowledgment on record → discarded, NOT_READY", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 0;
            const byzantineIndex = 1;

            await h.scenario.activeChannelWithDispute({
                numPeers: 3,
                numBlocks: 2,
                byzantinePeer: byzantineIndex
            });
            const forkId = h.activeForkId!;
            const observer = h.getPeer(observerIndex);
            // a supplier the observer holds no acknowledgment for - an honest
            // peer that hasn't seen the dispute yet
            const unacknowledgedSupplier = factory.randomAddress();

            const nextHeight = await h
                .control(observer)
                .query.getNextBlockHeight(forkId)
                .request();
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: nextHeight
                }
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded, {
                    senderAddress: unacknowledgedSupplier
                })
                .request();

            expect(r.sourcePeers).to.deep.equal([unacknowledgedSupplier]);
            expect(r.firedHooks).to.include("blockForkIsDisputed");
            // Discard without punishing a supplier that has not acknowledged the dispute.
            expect(r.resultName).to.equal("NOT_READY");
            expect(r.restoreQueuedEntryCalled).to.equal(false);
            expect(r.disconnectedAddresses).to.deep.equal([]);
        });
    });

    // the dispute strategy runs during dispute auditing (replaying a dispute's
    // state-proof blocks). it skips the disputed-fork/future gates; the replay
    // positions the state machine at the block's predecessor before the
    // leader check (BlockIngestService). deviation hooks -> disputeValidation/*.
    describe("DisputeValidationStrategy divergences", function () {
        // no test: these hooks need a real committed dispute to build fraud-proof
        // evidence against - beyond unit scope, covered in disputeValidation/* e2e.
        it.skip("deviation hooks build dispute evidence (see disputeValidation/*)", function () {});

        it("a block on a disputed fork → blockForkIsDisputed is skipped, validation continues", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 0;
            const maliciousPeerIndex = 2;
            await h.lifecycle.start(4, 2, {
                timeConfig: {
                    p2pTime: 3,
                    agreementTime: 2,
                    chainFallbackTime: 2,
                    evidenceTime: MIN_TEST_TIME_CONFIG.evidenceTime
                }
            });
            const forkId = h.activeForkId!;
            const observer = h.getPeer(observerIndex);

            // hold the observer's reduction so the disputed fork stays current
            const race = await h.rpcStub.holdReductionRace(observerIndex);
            await h.byzantine.submitInvalidStateTransitionBlock(
                maliciousPeerIndex
            );
            await h.assert.dispute.initiatedAndCommitedWait();

            const nextHeight = await h
                .control(observer)
                .query.getNextBlockHeight(forkId)
                .request();
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: nextHeight
                }
            });

            const error = await h
                .control(observer)
                .validation.runBlockValidation(encoded, { strategy: "dispute" })
                .request()
                .then(
                    () => null,
                    (e: unknown) => String(e)
                );

            // both hooks throw on this strategy (a replayed block is always
            // linked), so reaching the later linkage guard is proof the gate
            // was skipped rather than merely quiet
            expect(error).to.not.match(/blockForkIsDisputed/);
            expect(error).to.match(
                /blockIsNotLinkedAndIsNotFirstBlock should not be called/
            );

            await race.release({ replayEvents: false, runHeldTasks: false });
        });

        it("a block above the next height → blockIsNotNextAndIsInTheFuture is skipped, validation continues", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const nextHeight = await h
                .control(observer)
                .query.getNextBlockHeight(forkId)
                .request();
            // well beyond what active storage can execute
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: nextHeight + 5
                }
            });

            const active = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();
            expect(active.firedHooks).to.include(
                "blockIsNotNextAndIsInTheFuture"
            );

            const error = await h
                .control(observer)
                .validation.runBlockValidation(encoded, { strategy: "dispute" })
                .request()
                .then(
                    () => null,
                    (e: unknown) => String(e)
                );

            // dispute replay walks a proof's blocks, so height ordering against
            // active storage is not its concern: validation reaches the
            // linkage guard, which throws on this strategy
            expect(error).to.not.match(/blockIsNotNextAndIsInTheFuture/);
            expect(error).to.match(
                /blockIsNotLinkedAndIsNotFirstBlock should not be called/
            );
        });

        it("a valid linked next block by the leader passes the leader check → SUCCESS", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);

            // real next block, off-wire, validated under the dispute strategy
            const { observer, authored } =
                await h.transition.authorNextBlockOffWireWait();

            const r = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored!.encodedBlockConfirmation,
                    {
                        strategy: "dispute"
                    }
                )
                .request();

            expect(r.resultName).to.equal("SUCCESS");
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.firedHooks).to.deep.equal([]);
        });

        it("a linked block authored by the wrong leader in the restored state → invalidStateTransitionDetected", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const nextHeight = 2;
            const [nextWriter, prevBlock] = await Promise.all([
                h.control(observer).query.getNextToWrite().request(),
                h.control(observer).query.getBlockByHeight(forkId, 1).request()
            ]);
            const nonLeader = h.peers.find((p) => p.address !== nextWriter)!;

            const encoded = await factory.buildAndEncodeBlock(
                nonLeader.signer,
                {
                    header: {
                        channelId: h.channelId,
                        forkId,
                        transactionCnt: nextHeight
                    },
                    previousBlockHash: prevBlock!.hash
                }
            );

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded, { strategy: "dispute" })
                .request();

            // the linkage guard passed, so the leader check judged the block
            expect(r.firedHooks).to.deep.equal([
                "invalidStateTransitionDetected"
            ]);
        });

        it("repositions the state machine to the block's predecessor before the leader check", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);

            // a real valid next block, authored off-wire; the observer's live
            // machine is still positioned at the block's predecessor
            const { observer, authored, forkId } =
                await h.transition.authorNextBlockOffWireWait();

            // mis-position the observer's machine at genesis - a different valid
            // stored state whose next writer differs from the block's leader
            const { correctLeader, wrongLeader } = await h.execOnHost(
                observer,
                async (sm, args) => {
                    const correctLeader =
                        await sm.diamondStateMachine.getNextToWrite();
                    const genesis =
                        sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                            args.forkId
                        )!;
                    const genesisState =
                        sm.storage.stateMachineStates.getStateMachineState(
                            genesis.stateMachineStateHash
                        )!;
                    await sm.diamondStateMachine.setState(genesisState);
                    const wrongLeader =
                        await sm.diamondStateMachine.getNextToWrite();
                    return { correctLeader, wrongLeader };
                },
                { forkId }
            );

            // preconditions that make the preload observable: the block's real
            // leader is the predecessor's next writer, and genesis names another
            expect(authored!.author).to.equal(correctLeader);
            expect(
                wrongLeader,
                "genesis must name a different next writer"
            ).to.not.equal(correctLeader);

            // only the replay's setState of the predecessor state
            // (BlockIngestService) can move the machine back; without it
            // getNextToWrite returns wrongLeader and the leader check flags
            // the block instead
            const r = await h
                .control(observer)
                .validation.runBlockIngest(authored!.encodedBlockConfirmation, {
                    strategy: "dispute"
                })
                .request();

            expect(r.threw).to.equal(null);
            expect(r.resultName).to.equal("SUCCESS");
            expect(r.firedHooks).to.deep.equal([]);
        });
    });

    // the probe replaces shared live methods (dispute/disconnect/restore) while
    // it runs, so probes never overlap live state advancement - storage is
    // advanced between probes, never underneath one.
    describe("validateBlockConfirmation → storage interleaving", function () {
        it("the same candidate crosses the future→next boundary as storage advances → NOT_READY then DISCONNECT", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(4, 1);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const startHeight = await h
                .control(observer)
                .query.getNextBlockHeight(forkId)
                .request();

            const advanceCount = 2;
            const candidateHeight = startHeight + advanceCount;

            // participant author, unlinked, two heights ahead of storage
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: candidateHeight
                },
                previousBlockHash: factory.hash()
            });

            // before: the height is unreachable -> deferred, no punishment
            const beforeAdvance = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(beforeAdvance.resultName).to.equal("NOT_READY");
            expect(beforeAdvance.restoreQueuedEntryCalled).to.equal(true);
            expect(beforeAdvance.firedHooks).to.include(
                "blockIsNotNextAndIsInTheFuture"
            );
            expect(beforeAdvance.disputedForkIds).to.deep.equal([]);
            expect(beforeAdvance.disconnectedAddresses).to.deep.equal([]);

            // storage advances with no probe in flight
            await h.transition.advanceState({ count: advanceCount });

            const heightAfterAdvance = await h
                .control(observer)
                .query.getNextBlockHeight(forkId)
                .request();
            // the candidate is now exactly the next height, not the future
            expect(heightAfterAdvance).to.equal(candidateHeight);

            // after: the same bytes are now judged on linkage instead
            const afterAdvance = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(afterAdvance.resultName).to.equal("DISCONNECT");
            expect(afterAdvance.firedHooks).to.include(
                "blockIsNotLinkedAndIsNotFirstBlock"
            );
            expect(afterAdvance.firedHooks).to.not.include(
                "blockIsNotNextAndIsInTheFuture"
            );
            // an unlinked block is not slashable - no fork dispute either way
            expect(afterAdvance.disputedForkIds).to.deep.equal([]);

            await h.assert.sync.peersInSyncWait();
        });

        it("concurrent probes are serialized → every one gets an uncorrupted patch/restore", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(4, 1);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const startHeight = await h
                .control(observer)
                .query.getNextBlockHeight(forkId)
                .request();

            // far-future height -> NOT_READY is the only reachable verdict, so
            // any deviation is a probe clobbering another probe's replacements
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: startHeight + 100
                }
            });

            const probeCount = 5;
            const results = await Promise.all(
                Array.from({ length: probeCount }, () =>
                    h
                        .control(observer)
                        .validation.runBlockValidation(encoded)
                        .request()
                )
            );

            expect(results).to.have.lengthOf(probeCount);
            for (const r of results) {
                expect(r.resultName).to.equal("NOT_READY");
                // the restore replacement was still installed when the hook ran
                expect(r.restoreQueuedEntryCalled).to.equal(true);
                expect(r.firedHooks).to.deep.equal([
                    "blockIsNotNextAndIsInTheFuture"
                ]);
                expect(r.disputedForkIds).to.deep.equal([]);
                expect(r.disconnectedAddresses).to.deep.equal([]);
            }

            await h.assert.sync.peersInSyncWait();
        });
    });
});
