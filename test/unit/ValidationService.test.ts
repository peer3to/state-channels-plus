import { Block } from "@/models";
import { Status } from "@/types";
import {
    DisputeFraudProofType,
    FraudProofType,
    toSolidityFraudProofType
} from "@/types/sol-enums";
import type { Address } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import * as factory from "@test/factory";

import { normalizeRealConfirmations } from "@test/fixtures/ConfirmationNormalizationFixture";
import { CHAIN_READ_FAILED_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import { stagePostAroundDeadline } from "@test/fixtures/LatePostStaging";
import { probeWrongLeaderInsertion } from "@test/fixtures/MathInsertionFixture";
import { stagePrunedGenuineInbound } from "@test/fixtures/PrunedInboundStaging";
import { clientRootFor } from "@test/fixtures/RuntimeRootObservation";
import {
    assertSpectatingFraud,
    assertObserverHook
} from "@test/fixtures/SpectatingFraudStaging";
import {
    encodeUnlinkedBlockOne,
    runSpectatorWrongGenesisPastGenesis,
    stageChainPastGenesis
} from "@test/fixtures/WrongGenesisPastGenesisStaging";
import {
    MathTestSession as TestSession,
    MIN_TEST_TIME_CONFIG
} from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

// crafted confirmations run through validateBlockConfirmation host-side via
// stub.runBlockValidation (record-only side effects). asserts input -> result
// + which strategy hook fired. the queue layer is E2E-BlockQueueManager's.

const solProofType = (type: FraudProofType): string =>
    String(toSolidityFraudProofType(type));

// a wide evidence window keeps the block-one participant timeout clear of the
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
// the ordinary post window; block one additionally gets the evidenceTime grace
const POST_WINDOW =
    TIMESTAMP_TIME_CONFIG.p2pTime +
    TIMESTAMP_TIME_CONFIG.agreementTime +
    TIMESTAMP_TIME_CONFIG.chainFallbackTime;
const FIRST_BLOCK_POST_WINDOW =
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
    // past genesis on chain nobody can prove a block-one conflict -> a spectator keeps spectating
    it("observer wrongGenesisDetected while the chain holds the fork past genesis, no block one stored → dropped, no abort, no fraud proof, no dispute, nobody disconnected", async function () {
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

    it("observer wrongGenesisDetected while the chain holds the fork past genesis, block one stored → the author is cut, no abort, no fraud proof, no dispute", async function () {
        const { probe, author } = await runSpectatorWrongGenesisPastGenesis(
            TestSession.getHarness(),
            1
        );
        expect(probe.firedHooks).to.include("wrongGenesisDetected");
        expect(probe.resultName).to.equal("DISCONNECT");
        expect(probe.abortCalled).to.equal(false);
        expect(probe.fraudProofType).to.equal(null);
        expect(probe.disputedForkIds).to.deep.equal([]);
        expect(probe.disconnectedAddresses).to.deep.equal([author.address]);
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
        // the spectator synced after the prune -> it never stored the top-up, so only the chain answers
        it("genuine inbound consumed as the snapshot's inbound head, absent locally -> not flagged", async function () {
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
                    .request()
            ).to.equal(null);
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

            // blocks one and two are stored
            const nextHeight = 3;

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

        it("block one not linked to block zero → wrongGenesisDetected → DISPUTE + WrongGenesis proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            // block one not linked to block zero
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 1,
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

        // the chain no longer judges block one once it holds the fork past genesis -> a proof would revert
        it("block one not linked to block zero while the chain holds the fork past genesis, no block one stored → dropped, no fraud proof, no dispute, nobody disconnected", async function () {
            const h = TestSession.getHarness();
            // the anchor is block two: the re-root onto it pruned block one
            const { forkId, blockOneAuthor } = await stageChainPastGenesis(
                h,
                2
            );
            const observer = h.getPeer(0);
            expect(
                await h
                    .control(observer)
                    .query.getBlockByHeight(forkId, 1)
                    .request()
            ).to.equal(null);
            const author = h.peers.find((p) => p.address === blockOneAuthor)!;
            const encoded = await encodeUnlinkedBlockOne(h, author, forkId);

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

        // the author's support of the stored block one is not provable here,
        // so the hook gets the block directly
        it("block one not linked to block zero while the chain holds the fork past genesis, block one stored → sender and author cut, no fraud proof, no dispute", async function () {
            const h = TestSession.getHarness();
            // the anchor is block one, kept as the proof start
            const { forkId, blockOneAuthor } = await stageChainPastGenesis(h);
            const observer = h.getPeer(0);
            const [author, sender] = [
                h.peers.find((p) => p.address !== blockOneAuthor)!,
                h.peers.find((p) => p.address === blockOneAuthor)!
            ];
            const encoded = await encodeUnlinkedBlockOne(h, author, forkId);

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded, {
                    senderAddress: sender.address,
                    hook: "wrongGenesisDetected"
                })
                .request();

            expect(r.resultName).to.equal("DISCONNECT");
            expect(r.fraudProofType).to.equal(null);
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.disconnectedAddresses).to.have.members([
                sender.address,
                author.address
            ]);
        });

        // a signer of the final block one that authors an unlinked block one
        // supports both histories: provable fraud, acted on at once
        it("conflict at block one from another author while the chain holds the fork past genesis → conflictingHistoriesDetected → DISPUTE + ConflictingHistories proof", async function () {
            const h = TestSession.getHarness();
            // the anchor is block one, kept as the proof start
            const { forkId, blockOneAuthor } = await stageChainPastGenesis(h);
            const observer = h.getPeer(0);
            const other = h.peers.find((p) => p.address !== blockOneAuthor)!;
            const encoded = await encodeUnlinkedBlockOne(h, other, forkId);

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.firedHooks).to.include("conflictingHistoriesDetected");
            expect(r.resultName).to.equal("DISPUTE");
            expect(r.fraudProofType).to.equal(
                solProofType(FraudProofType.ConflictingHistories)
            );
            expect(r.disputedForkIds).to.deep.equal([forkId]);
        });

        it("linked next block by the wrong leader → invalidStateTransitionDetected → DISPUTE + InvalidStateTransition proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            // blocks one and two are stored
            const nextHeight = 3;

            const [nextWriter, prevBlock] = await Promise.all([
                h.control(observer).query.getNextToWrite().request(),
                h.control(observer).query.getBlockByHeight(forkId, 2).request()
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
        it("spectating: missing genesis, supplier and author both participants → both cut and the spectator aborts", async function () {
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
            const host = clientRootFor(
                spectator.p2pInstance
            ).p2pRuntimeHostRemoteRoot!;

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
            expect(r.abortCalled).to.equal(true);
            await waitFor(
                () => host.isClosed,
                h.event.protocolEventTimeoutMs()
            );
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
                    sm.stateProof.getParticipantsUnion({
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
            await h.lifecycle.start(3, 0);
            // peer 2 signs nothing: blocks zero to two stay stored (blocks
            // below the final point are pruned)
            await h.network.blacklistAndDisconnectPeer(2);
            await h.transition.advanceState({ count: 2, waitForPeers: [0, 1] });
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const [stored, prevBlock] = await Promise.all([
                h.control(observer).query.getBlockByHeight(forkId, 2).request(),
                h.control(observer).query.getBlockByHeight(forkId, 1).request()
            ]);
            const author = h.peers.find((p) => p.address === stored!.author)!;

            // same author + height + link to the real prev, different content
            // (random stateSnapshotHash from the factory default) -> double sign
            const encoded = await factory.buildAndEncodeBlock(author.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 2,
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
            await h.lifecycle.start(3, 0);
            // peer 2 signs nothing: blocks zero to two stay stored (blocks
            // below the final point are pruned)
            await h.network.blacklistAndDisconnectPeer(2);
            await h.transition.advanceState({ count: 2, waitForPeers: [0, 1] });
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const [stored, prevBlock] = await Promise.all([
                h.control(observer).query.getBlockByHeight(forkId, 2).request(),
                h.control(observer).query.getBlockByHeight(forkId, 1).request()
            ]);
            // different author but linked to the real prev -> slashable divergence
            // the isolated peer 2 never signed the stored block
            const other = h.getPeer(2);
            const encoded = await factory.buildAndEncodeBlock(other.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 2,
                    participant: other.address as Address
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

        it("conflict at block one, not linked, different author → wrongGenesisDetected → DISPUTE + WrongGenesis proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            // peer 2 signs nothing, so its conflicting block is not a second
            // history it supports (that is ConflictingHistories fraud)
            await h.network.blacklistAndDisconnectPeer(2);
            await h.transition.advanceState({ count: 1, waitForPeers: [0, 1] });
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request();
            // different author's block one, unlinked. an unlinked conflict alone
            // DISCONNECTs, but at block one it's a wrong-genesis claim -> dispute.
            // the isolated peer 2 never signed the stored block
            const other = h.getPeer(2);
            const encoded = await factory.buildAndEncodeBlock(other.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 1,
                    participant: other.address as Address
                },
                previousBlockHash: factory.hash()
            });

            const r = await h
                .control(observer)
                .validation.runBlockValidation(encoded)
                .request();

            expect(r.resultName).to.equal("DISPUTE");
            expect(r.disputedForkIds).to.deep.equal([forkId]);
            expect(r.fraudProofType).to.equal(
                solProofType(FraudProofType.WrongGenesis)
            );
        });

        it("the peer's own stored block replayed verbatim → no conflict, never a double-sign of its honest author", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            // feed the tip (block 2) back verbatim. an identical stored block is no
            // conflict (dispute replay re-judges stored blocks), so the
            // conflict check never flags its honest author.
            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 2)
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
            await h.lifecycle.start(3, 0);
            // peer 2 signs nothing, so its conflicting block is not a second
            // history it supports (that is ConflictingHistories fraud)
            await h.network.blacklistAndDisconnectPeer(2);
            await h.transition.advanceState({ count: 2, waitForPeers: [0, 1] });
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            // the tip: blocks below the final point are pruned
            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 2)
                .request();
            // the isolated peer 2 never signed the stored block
            const other = h.getPeer(2);
            // unlinked conflict could sit on a double-signer's reality -> no slash
            const encoded = await factory.buildAndEncodeBlock(other.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 2,
                    participant: other.address as Address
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
    });

    describe("validateBlockConfirmation → validateTimeLogic", function () {
        it("first block with a timestamp before genesis → objectiveInvalidTimestampDetected → DISPUTE + InvalidTimestamp proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0); // no produced blocks -> block one is next
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;

            const [nextWriter, blockZero] = await Promise.all([
                h.control(observer).query.getNextToWrite().request(),
                h.control(observer).query.getBlockByHeight(forkId, 0).request()
            ]);
            const leader = h.peers.find((p) => p.address === nextWriter)!;

            // valid block one except a timestamp before genesis
            const encoded = await factory.buildAndEncodeBlock(leader.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 1,
                    participant: leader.address as Address,
                    timestamp: 1
                },
                previousBlockHash: blockZero!.hash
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
            // the tip, block 2, is stored (blocks below the final point are pruned)
            const nextHeight = 3;

            const [nextWriter, prevBlock] = await Promise.all([
                h.control(observer).query.getNextToWrite().request(),
                h.control(observer).query.getBlockByHeight(forkId, 2).request()
            ]);
            const leader = h.peers.find((p) => p.address === nextWriter)!;

            // linked next block, timestamp before its parent's. NOT block one, so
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
            // one recovery for the parent; the candidate, received in time, is
            // not looked up on chain in the recursive pass
            expect(r.calldataRecoveryQueries).to.equal(1);

            const cached = await h
                .control(observer)
                .query.getBlockByHeight(forkId, previous.height)
                .request();
            expect(cached!.onChainTimestamp).to.equal(parentPostTimestamp);
        });

        it("the previous block's commitment read and the chain's timestamp check are one chain call: no answer to it fails both", async function () {
            const h = TestSession.getHarness();
            const { observer, author, previous, forkId, parentPostTimestamp } =
                await h.scenario.previousBlockUnsignedByNextWriter({
                    timeConfig: RECOVERY_TIME_CONFIG
                });
            const encoded = await factory.buildAndEncodeBlock(author.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: previous.height + 1,
                    timestamp: parentPostTimestamp
                },
                previousBlockHash: previous.hash
            });
            const commitment = await h.chainReads.observe(
                observer.index,
                "getBlockCallDataCommitment"
            );
            const timestamp = await h.chainReads.observe(
                observer.index,
                "hasInvalidTimestamp"
            );
            try {
                await h.chainReads.failNextChainRead(
                    observer.index,
                    "getBlockCallDataCommitment",
                    "transport"
                );
                const validation = h
                    .control(observer)
                    .validation.runBlockValidation(encoded)
                    .request();
                await expect(validation).to.be.rejectedWith(
                    CHAIN_READ_FAILED_MESSAGE
                );
                await TestSession.settleDetached({
                    expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
                });
                for (const read of [commitment, timestamp]) {
                    const { chain } = await read.observation();
                    expect(chain.reads).to.equal(1);
                    expect(chain.failureCodes).to.deep.equal(["ECONNREFUSED"]);
                }
            } finally {
                await commitment.restore();
                await timestamp.restore();
            }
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
            const deadline = genesisTimestamp! + FIRST_BLOCK_POST_WINDOW;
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

        it("on-chain timestamp one second before and exactly at the post deadline → ON_TIME → SUCCESS, no forced timeout", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { judge } = await stagePostAroundDeadline(h, {
                postWindow: FIRST_BLOCK_POST_WINDOW
            });

            for (const secondsAfterDeadline of [-1, 0])
                for (const strategy of ["calldata", "active"] as const) {
                    const { probe, forcedTimeouts } = await judge(
                        secondsAfterDeadline,
                        strategy
                    );

                    expect(probe.resultName).to.equal("SUCCESS");
                    expect(probe.firedHooks).to.deep.equal([]);
                    expect(forcedTimeouts).to.deep.equal([]);
                }
        });

        it("on-chain timestamp one second past the deadline → latePostDetected → rejected with the author's timeout forced, no fraud proof, no dispute, no disconnect", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { judge, forcedTimeout } = await stagePostAroundDeadline(h, {
                postWindow: FIRST_BLOCK_POST_WINDOW
            });

            // the posted copy, a gossip copy and a synced copy of the same block
            for (const strategy of [
                "calldata",
                "active",
                "spectating"
            ] as const) {
                const { probe, forcedTimeouts } = await judge(1, strategy);

                expect(probe.resultName).to.equal("NOT_ENOUGH_TIME");
                expect(probe.firedHooks).to.deep.equal(["latePostDetected"]);
                expect(probe.fraudProofType).to.equal(null);
                expect(probe.disputedForkIds).to.deep.equal([]);
                expect(probe.disconnectedAddresses).to.deep.equal([]);
                expect(forcedTimeouts).to.deep.equal([forcedTimeout]);
            }
        });

        it("a spectator judges a block posted past the deadline → followed: SUCCESS, no abort, no forced timeout, no fraud proof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.spectatorJoinedAndSynced();
            const spectator = h.getPeer(3);
            const { p2pTime, agreementTime, chainFallbackTime } =
                await h.execOnHost(spectator, (sm) => sm.timeConfig);
            const { authored, judge } = await stagePostAroundDeadline(h, {
                postWindow: p2pTime + agreementTime + chainFallbackTime,
                observerIndex: spectator.index
            });
            expect(authored.height, "no first-block grace").to.be.greaterThan(
                1
            );

            const { probe, forcedTimeouts } = await judge(1, "spectating");

            expect(probe.resultName).to.equal("SUCCESS");
            expect(probe.firedHooks).to.deep.equal(["latePostDetected"]);
            expect(probe.abortCalled).to.equal(false);
            expect(probe.fraudProofType).to.equal(null);
            expect(forcedTimeouts).to.deep.equal([]);
        });

        it("dispute replay of a block posted before, at and past the deadline → SUCCESS, no fraud proof, no forced timeout", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { judge } = await stagePostAroundDeadline(h, {
                postWindow: FIRST_BLOCK_POST_WINDOW
            });

            for (const [secondsAfterDeadline, firedHooks] of [
                [-1, []],
                [0, []],
                [1, ["latePostDetected"]]
            ] as const) {
                const { probe, forcedTimeouts } = await judge(
                    secondsAfterDeadline,
                    "dispute"
                );

                expect(probe.resultName).to.equal("SUCCESS");
                expect(probe.firedHooks).to.deep.equal(firedHooks);
                expect(probe.fraudProofType).to.equal(null);
                expect(probe.disputedForkIds).to.deep.equal([]);
                expect(forcedTimeouts).to.deep.equal([]);
            }
        });

        it("dispute replay of a block with an invalid signed timestamp → the dispute is countered with the InvalidTimestamp proof", async function () {
            const h = TestSession.getHarness();
            // no block is final while peer 2 is away: the proof is one run
            // replayed from genesis
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            const run =
                dispute.input.stateProof.milestones[0].blockConfirmations;
            const genuine = Block.fromBlockConfirmation(run.at(-1)!);
            const author = h.peers.find((p) => p.address === genuine.author)!;
            // authentic and linked, signed before its predecessor's timestamp
            const early = await Block.fromBlockStruct(
                factory.blockStructWithTransactionHeader(genuine.blockStruct, {
                    timestamp: 1
                }),
                author.signer
            );
            run[run.length - 1] = early.blockConfirmationStruct;

            const audit = await h.dispute.auditDispute(
                0,
                dispute,
                auditingData
            );

            expect(audit).to.include({ outcome: "returned", isValid: false });
            const type =
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof;
            expect(audit.storedProof?.disputeFraudProofType).to.equal(type);
            const { fraudProof } = Codec.decode(
                audit.storedProof!.encodedProof,
                type
            );
            expect(String(fraudProof.proofType)).to.equal(
                solProofType(FraudProofType.InvalidTimestamp)
            );
        });

        it("no cached timestamp, received outside agreementTime, calldata recoverable on-chain → recovered, persisted, ON_TIME → SUCCESS", async function () {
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
            // a block received in time is never read on chain
            await h.event.waitPastAgreementTime(
                observer.index,
                authored.timestamp
            );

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

        it("no cached timestamp, received within agreementTime → no on-chain read → SUCCESS", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            const { observer, authored, forkId } =
                await h.transition.authorNextBlockOffWireWait();

            const r = await h
                .control(observer)
                .validation.runBlockValidation(
                    authored.encodedBlockConfirmation
                )
                .request();

            // a post found now could not be too late: validation reads nothing
            expect(r.calldataRecoveryQueries).to.equal(0);
            expect(r.resultName).to.equal("SUCCESS");
            expect(r.disputedForkIds).to.deep.equal([]);
            const timestamp = await h
                .control(observer)
                .query.getBlockCalldataTimestamp(
                    forkId,
                    authored.height,
                    authored.author as Address
                )
                .request();
            expect(timestamp).to.be.null;
        });

        it("height 2 posted one second past the no-grace deadline → latePostDetected → rejected with the author's timeout forced", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1, {
                timeConfig: TIMESTAMP_TIME_CONFIG
            });
            // height >= 2 gets no evidenceTime grace on the post window; one
            // second past it is still inside the block-one window, so wrongly
            // applying the grace here would return ON_TIME and fail this test
            const { authored, judge, forcedTimeout } =
                await stagePostAroundDeadline(h, { postWindow: POST_WINDOW });
            expect(authored.height, "this pins the height-2 window").to.equal(
                2
            );

            const { probe, forcedTimeouts } = await judge(1, "calldata");

            expect(probe.resultName).to.equal("NOT_ENOUGH_TIME");
            expect(probe.firedHooks).to.deep.equal(["latePostDetected"]);
            expect(probe.fraudProofType).to.equal(null);
            expect(forcedTimeouts).to.deep.equal([forcedTimeout]);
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

        it("a chain read of the gate that no RPC provider answers → rejects with a ChainReadFailedError that keeps the read's error as its cause, reported fatal", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const observer = h.getPeer(0);
            const reads = await h.chainReads.observe(
                observer.index,
                "isForkDisputed"
            );
            try {
                await h.chainReads.failNextChainRead(
                    observer.index,
                    "isForkDisputed",
                    "transport"
                );
                const r = await h.execOnHost(
                    observer,
                    async (sm, args) => {
                        try {
                            await sm.validationService.isDisputedFork(
                                args.forkId,
                                sm.channelId
                            );
                            return undefined;
                        } catch (error) {
                            return {
                                name: (error as Error).name,
                                causeCode: (
                                    error as Error & {
                                        cause: Error & { code: string };
                                    }
                                ).cause.code
                            };
                        }
                    },
                    { forkId: h.activeForkId! }
                );

                expect(r).to.deep.equal({
                    name: "ChainReadFailedError",
                    causeCode: "ECONNREFUSED"
                });
                expect((await reads.observation()).chain.reads).to.equal(1);
                await TestSession.settleDetached({
                    expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
                });
            } finally {
                await reads.restore();
            }
        });

        it("a block on the current fork while it is disputed → blockForkIsDisputed → NOT_READY, kept in the paused queue", async function () {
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

                // the entry waits for the unfreeze or the reduction
                expect(r.resultName).to.equal("NOT_READY");
                expect(r.restoreQueuedEntryCalled).to.equal(true);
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
            const disputerIndex = 2;

            await h.lifecycle.start(3, 2);
            // the observer never files its own dispute and misses the dispute
            // events, so only the contract can tell it the fork is dead
            await h.dispute.suppressDisputeInitiation([
                h.getPeer(observerIndex).index
            ]);
            await h
                .control(h.getPeer(observerIndex))
                .stub.stubHoldDisputeCommittedEvents(false)
                .request();
            await h.byzantine.submitDoubleSignBlock(byzantineIndex);
            // only the other honest peer files one - the observer is suppressed
            await h.assert.dispute.committedWait({
                expectedCount: 1,
                peersIndices: [disputerIndex],
                mode: "atLeast"
            });

            const forkId = h.activeForkId!;
            const observer = h.getPeer(observerIndex);

            const marker = await h.execOnHost(
                observer,
                (sm, args) =>
                    sm.validationService.isDisputedLocally(args.forkId),
                { forkId }
            );
            expect(
                marker,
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

        it("no local marker, the chain holds the fork's dispute → true from the chain, not the local diamond", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 0;
            const byzantineIndex = 1;
            const disputerIndex = 2;

            await h.lifecycle.start(3, 2);
            // no own dispute and no dispute event: nothing local knows it
            await h.dispute.suppressDisputeInitiation([
                h.getPeer(observerIndex).index
            ]);
            await h
                .control(h.getPeer(observerIndex))
                .stub.stubHoldDisputeCommittedEvents(false)
                .request();
            await h.byzantine.submitDoubleSignBlock(byzantineIndex);
            await h.assert.dispute.committedWait({
                expectedCount: 1,
                peersIndices: [disputerIndex],
                mode: "atLeast"
            });

            const forkId = h.activeForkId!;
            const observer = h.getPeer(observerIndex);
            const reads = await h.chainReads.observe(
                observer.index,
                "isForkDisputed"
            );
            try {
                const r = await h.execOnHost(
                    observer,
                    async (sm, args) => ({
                        markedLocally: sm.validationService.isDisputedLocally(
                            args.forkId
                        ),
                        disputed: await sm.validationService.isDisputedFork(
                            args.forkId,
                            sm.channelId
                        )
                    }),
                    { forkId }
                );
                const { local, chain } = await reads.observation();

                expect(r.markedLocally).to.equal(false);
                expect(r.disputed).to.equal(true);
                expect(local.reads).to.equal(0);
                expect(chain.answers).to.include(true);
            } finally {
                await reads.restore();
            }
        });

        it("a disputed-fork block supplied by a peer that acknowledged the dispute → kept in the paused queue, NOT_READY, no supplier disconnected", async function () {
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
            // the freeze is no fault of the supplier: the entry waits for the
            // unfreeze or the reduction
            expect(r.resultName).to.equal("NOT_READY");
            expect(r.disconnectedAddresses).to.deep.equal([]);
            expect(r.restoreQueuedEntryCalled).to.equal(true);
        });

        it("a disputed-fork block from a supplier with no acknowledgment on record → kept in the paused queue, NOT_READY", async function () {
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
            expect(r.resultName).to.equal("NOT_READY");
            expect(r.restoreQueuedEntryCalled).to.equal(true);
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

            // the tip, block 2, is stored (blocks below the final point are pruned)
            const nextHeight = 3;
            const [nextWriter, prevBlock] = await Promise.all([
                h.control(observer).query.getNextToWrite().request(),
                h.control(observer).query.getBlockByHeight(forkId, 2).request()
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
            await h.lifecycle.start(4, 0);
            // peer 3 signs nothing: the final point stays at block zero, so
            // the observer keeps the genesis state (states below the final
            // point are pruned)
            await h.network.blacklistAndDisconnectPeer(3);
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2]
            });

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
                    const genesisState = sm.stateProof.getFullState(
                        sm.stateProof.getGenesis(args.forkId)!
                            .stateMachineStateHash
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
