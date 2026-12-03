import * as factory from "../factory";
import { DEFAULT_LOCAL_EVM_CALL_GAS_LIMIT } from "@/evm/contractExecutor/ContractExecutor";
import Block from "@/models/Block";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { Address, Bytes, Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import {
    encodeLinkedNextBlock,
    signEncodedBlock
} from "@test/fixtures/BlockEncodingFixture";
import { disposeAndRelease } from "@test/fixtures/DisposeCutOffStaging";
import {
    BUDGET_ABOVE_DEFAULT,
    TRANSACTION_CAP_ABOVE_BUDGET
} from "@test/fixtures/LocalEvmCallGas.fixture";
import {
    decodeConfirmation,
    keepFinalPointThrough,
    localFinalizedView,
    stageJoinThenLeave
} from "@test/fixtures/ProofOwnerStaging";
import {
    holdUnobservedInboundTopUp,
    stageDepartureHopNotFinal,
    ingestFreshBlockAwaitingLostRun,
    stageHopRunRecoverable,
    stageJoinAndExitInOneHop,
    stageUnobservedInboundTopUp,
    waitForConfirmationsProcessed,
    waitUntilBlockLeftQueue
} from "@test/fixtures/SignerAdmissionStaging";
import { queueHeldReRoot } from "@test/fixtures/StoredProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

// the pipeline is entered the way production does: through the queue
// (transition.ingestBlockConfirmation) or, for callers with no transport, by
// handing a confirmation straight to onBlockConfirmationStruct.

describe("Unit: BlockIngestService", function () {
    it("fresh signer validation reads the resulting participant union before persisting the snapshot", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        const { observer, authored } =
            await h.transition.authorNextBlockOffWireWait();
        const result = await h.execOnHost(
            observer,
            async (sm, args) => {
                const union = sm.storage.getParticipantsUnionFromSnapshots.bind(
                    sm.storage
                );
                const observed: {
                    resultStored: boolean;
                    participants: string[];
                }[] = [];
                sm.storage.getParticipantsUnionFromSnapshots = (
                    previous,
                    resulting
                ) => {
                    const participants = union(previous, resulting);
                    if (resulting?.hash === args.snapshotHash)
                        observed.push({
                            resultStored:
                                sm.storage.stateSnapshots.getStateSnapshotByHash(
                                    resulting.hash
                                ) !== undefined,
                            participants: participants.map(String)
                        });
                    return participants;
                };
                try {
                    const run =
                        await sm.p2pManager.localRpc.validation.runBlockIngest(
                            args.encodedBlockConfirmation
                        );
                    return { run, observed };
                } finally {
                    sm.storage.getParticipantsUnionFromSnapshots = union;
                }
            },
            {
                encodedBlockConfirmation: authored.encodedBlockConfirmation,
                snapshotHash: Codec.decode(
                    Codec.decode(
                        authored.encodedBlockConfirmation,
                        Type.BlockConfirmation
                    ).signedBlock.encodedBlock,
                    Type.Block
                ).stateSnapshotHash
            }
        );
        expect(result.run.keepConnection).to.equal(true);
        expect(result.observed.some((entry) => !entry.resultStored)).to.equal(
            true
        );
        expect(result.observed[0].participants).to.have.members(
            h.peers.map((peer) => peer.address)
        );
    });

    describe("isKnownStaleFork", function () {
        it("current fork, zero hash and an invented fork → all not stale", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);

            const verdicts = await h.execOnHost(
                h.getPeer(0),
                async (sm, args) => ({
                    current: await sm.validationService.isKnownStaleFork(
                        sm.forkId
                    ),
                    zero: await sm.validationService.isKnownStaleFork(
                        args.zero
                    ),
                    invented: await sm.validationService.isKnownStaleFork(
                        args.invented
                    )
                }),
                {
                    zero: factory.zeroHash(),
                    invented: factory.hash()
                }
            );

            // an unknown fork must stay "not stale" so it is sync-probed
            // instead of silently dropped
            expect(verdicts.current).to.equal(false);
            expect(verdicts.zero).to.equal(false);
            expect(verdicts.invented).to.equal(false);
        });

        it("the fork we left behind after a dispute → stale", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup({ peerCount: 3 });
            const oldForkId = h.activeForkId!;

            await h.byzantine.submitInvalidStateTransitionBlock(2);
            await h.assert.dispute.initiatedAndCommitedWait();
            await h.dispute.resolveDisputeWait({ forkId: oldForkId });

            const observer = h.peers.find((p) => p.index !== 2)!;
            const stale = await h.execOnHost(
                observer,
                async (sm, args) =>
                    sm.validationService.isKnownStaleFork(args.oldForkId),
                { oldForkId }
            );

            expect(stale).to.equal(true);
        });

        it("a non-current fork whose genesis snapshot we hold → stale", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;

            const stale = await h.execOnHost(
                h.getPeer(0),
                async (sm, args) => {
                    const next = sm.stateProofModule.nextHeight(args.forkId);
                    const model =
                        sm.snapshotAssemblyService.getPreviousStateSnapshotOrThrow(
                            { forkId: args.forkId, height: next }
                        );
                    // a genesis fork id IS the hash of its snapshot data;
                    // the StateSnapshot class is reached through the live
                    // instance (closures are closure-free)
                    const otherForkId = model.snapshotDataHash;
                    const SnapshotC = model.constructor as unknown as {
                        from: (s: unknown) => NonNullable<typeof model>;
                    };
                    sm.storage.stateSnapshots.storeStateSnapshot(
                        SnapshotC.from({
                            forkId: otherForkId,
                            blockHeight: 0,
                            timestamp: model.timestamp,
                            snapshotData: model.snapshotData
                        })
                    );
                    return await sm.validationService.isKnownStaleFork(
                        otherForkId
                    );
                },
                { forkId }
            );

            // a fork we recognize from our own history is known past ->
            // silently droppable, no sync probe
            expect(stale).to.equal(true);
        });
    });

    describe("onBlockConfirmation → an already stored block", function () {
        it("the same confirmation ingested twice → accepted, signatures unchanged", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            await h.assert.sync.peersInSyncWait();

            const observer = h.getPeer(0);
            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request();
            const signaturesBefore = [
                ...stored!.confirmationSignerAddresses
            ].sort();

            h.event.resetEventSpies(observer.index);
            const accepted = await h
                .control(observer)
                .transition.ingestBlockConfirmation(
                    stored!.encodedBlockConfirmation,
                    {
                        origin: BlockOrigin.NETWORK,
                        senderAddress: h.getPeer(0).address
                    }
                )
                .request();
            await h.event.waitForBlockConfirmationProcessed({
                peerIndex: observer.index,
                blockHash: stored!.hash,
                keepConnection: true
            });

            const after = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request();

            expect(accepted).to.equal(true);
            expect(
                [...after!.confirmationSignerAddresses].sort()
            ).to.deep.equal(signaturesBefore);
            // a duplicate is not a peer fault
            expect(
                await h
                    .control(observer)
                    .query.isBlacklisted(h.getPeer(1).address)
                    .request()
            ).to.equal(false);
        });

        it("a confirmation carrying an on-chain timestamp → the stored block records it", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            await h.assert.sync.peersInSyncWait();

            const observer = h.getPeer(0);
            await keepFinalPointThrough(h, observer.index, 0);
            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request();
            expect(stored!.onChainTimestamp).to.equal(null);

            const onChainTimestamp = await h
                .control(observer)
                .query.getClockTimeInSeconds()
                .request();

            h.event.resetEventSpies(observer.index);
            await h
                .control(observer)
                .transition.ingestBlockConfirmation(
                    stored!.encodedBlockConfirmation,
                    { origin: BlockOrigin.CALLDATA, onChainTimestamp }
                )
                .request();
            await h.event.waitForBlockConfirmationProcessed({
                peerIndex: observer.index,
                blockHash: stored!.hash,
                keepConnection: true
            });
            // Peers keep gossiping copies of the same block; a copy without
            // the timestamp can be the first "processed" for this hash, so
            // wait for the merge that carries it.
            await waitFor(
                async () =>
                    (await h
                        .control(observer)
                        .query.getBlockByHeight(forkId, 1)
                        .request())!.onChainTimestamp === onChainTimestamp
            );

            const after = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request();
            expect(after!.onChainTimestamp).to.equal(onChainTimestamp);
        });

        it("stray signatures on a stored block → stripped and supplier cut", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            await h.assert.sync.peersInSyncWait();

            const observer = h.getPeer(0);
            await keepFinalPointThrough(h, observer.index, 0);
            const supplier = h.getPeer(1);
            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request();
            const confirmation = Codec.decode(
                stored!.encodedBlockConfirmation,
                Type.BlockConfirmation
            );
            // a real signature over the block by a key outside the channel
            const straySignature = signEncodedBlock(
                factory.randomWallet(),
                confirmation.signedBlock.encodedBlock as Bytes
            );

            await h.transition.ingestBlockConfirmationWait({
                peerIndex: observer.index,
                blockConfirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures,
                        straySignature as Bytes
                    ]
                },
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: supplier.address
                },
                waitForProcessed: false
            });

            await waitFor(
                async () =>
                    await h
                        .control(observer)
                        .query.isBlacklisted(supplier.address)
                        .request(),
                h.event.protocolEventTimeoutMs()
            );
            const after = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request();
            expect(after!.hash).to.equal(stored!.hash);
            // the valid confirmations stay, the stray one is stripped
            expect(after!.confirmationSignatures).to.include.members(
                stored!.confirmationSignatures
            );
            expect(after!.confirmationSignatures).to.not.include(
                straySignature
            );
            // only the supplier of the stray signature is cut
            expect(
                await h
                    .control(observer)
                    .query.isBlacklisted(h.getPeer(2).address)
                    .request()
            ).to.equal(false);
        });
    });

    describe("onBlockConfirmation → signer admission", function () {
        it("a leaver signs a fresh block above its exit at a peer whose final point is past the exit → its signature is stripped, the sender is kept and not cut", async function () {
            const h = TestSession.getHarness();
            const { leaveHeight, joinerIndex } = await stageJoinThenLeave(h);
            const { leader, observer, authored, startHeight, forkId } =
                await h.transition.authorNextBlockOffWireWait();
            const confirmation = decodeConfirmation(
                authored.encodedBlockConfirmation
            );
            const leaverSignature = await h
                .getPeer(joinerIndex)
                .signer.signMessage(ethers.getBytes(authored.hash));
            // premise - the leaver is outside this peer's hop
            expect(
                (await localFinalizedView(h, observer.index))!.height
            ).to.be.at.least(leaveHeight);

            await h.transition.ingestBlockConfirmationWait({
                peerIndex: observer.index,
                blockConfirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures,
                        leaverSignature as Bytes
                    ]
                },
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: leader.address
                },
                keepConnection: true,
                processedKeepConnection: true
            });

            const stored = await h
                .control(observer)
                .query.getBlockByHeight(forkId, startHeight)
                .request();
            expect(stored!.hash).to.equal(authored.hash);
            expect(stored!.confirmationSignatures).to.not.include(
                leaverSignature
            );
            // another honest peer can count it: no penalty for its sender
            expect(
                await h
                    .control(observer)
                    .query.isBlacklisted(leader.address)
                    .request()
            ).to.equal(false);
        });

        it("a key that was never in the channel signs a fresh block → its signature is stripped, the sender cut, and the block stored", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            const { leader, observer, authored, startHeight, forkId } =
                await h.transition.authorNextBlockOffWireWait();
            const confirmation = decodeConfirmation(
                authored.encodedBlockConfirmation
            );
            const straySignature = signEncodedBlock(
                factory.randomWallet(),
                confirmation.signedBlock.encodedBlock as Bytes
            );

            await h.transition.ingestBlockConfirmationWait({
                peerIndex: observer.index,
                blockConfirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures,
                        straySignature as Bytes
                    ]
                },
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: leader.address
                },
                waitForProcessed: false
            });

            const query = h.control(observer).query;
            await h.event.waitForBlockConfirmationProcessed({
                peerIndex: observer.index,
                blockHash: authored.hash
            });
            expect(
                await query.isBlacklisted(leader.address).request()
            ).to.equal(true);
            const stored = await query
                .getBlockByHeight(forkId, startHeight)
                .request();
            expect(stored!.hash).to.equal(authored.hash);
            expect(stored!.confirmationSignatures).to.not.include(
                straySignature
            );
        });

        it("a fresh block whose confirmations carry a signature that recovers no signer → its admission loads no run for it: the signature is stripped, the sender cut, and the block stored", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            const { leader, observer, authored, startHeight, forkId } =
                await h.transition.authorNextBlockOffWireWait();
            const confirmation = decodeConfirmation(
                authored.encodedBlockConfirmation
            );
            // r = 0: the contracts reject it, so no signer recovers
            const malformedSignature = "0x" + "00".repeat(64) + "1b";

            await h.transition.ingestBlockConfirmationWait({
                peerIndex: observer.index,
                blockConfirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures,
                        malformedSignature as Bytes
                    ]
                },
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: leader.address
                },
                waitForProcessed: false
            });

            const query = h.control(observer).query;
            await h.event.waitForBlockConfirmationProcessed({
                peerIndex: observer.index,
                blockHash: authored.hash
            });
            expect(
                await query.isBlacklisted(leader.address).request()
            ).to.equal(true);
            const stored = await query
                .getBlockByHeight(forkId, startHeight)
                .request();
            expect(stored!.hash).to.equal(authored.hash);
            expect(stored!.confirmationSignatures).to.not.include(
                malformedSignature
            );
        });

        it("a never-member key signs a fresh block whose own carried inbound run the peer cannot fetch → judged at once: its signature is stripped, the sender cut, and the block stored while the run's events are still held", async function () {
            const h = TestSession.getHarness();
            const lagging = 2;
            const { held, topUpHash } = await stageUnobservedInboundTopUp(
                h,
                lagging
            );
            const { leader, observer, authored, startHeight, forkId } =
                await h.transition.authorNextBlockOffWireWait({
                    observerIndex: lagging
                });
            const confirmation = decodeConfirmation(
                authored.encodedBlockConfirmation
            );
            const query = h.control(observer).query;
            // premise - the block consumes the top-up the observer never stored
            expect(
                Block.fromBlockConfirmation(confirmation).messageBlocks.map(
                    (messageBlock) =>
                        hash(Codec.encode(messageBlock, Type.MessageBlock))
                )
            ).to.include(topUpHash);
            expect(
                await query.getInboundMessageBlock(topUpHash).request()
            ).to.equal(null);
            const straySignature = signEncodedBlock(
                factory.randomWallet(),
                confirmation.signedBlock.encodedBlock as Bytes
            );

            await h.transition.ingestBlockConfirmationWait({
                peerIndex: observer.index,
                blockConfirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures,
                        straySignature as Bytes
                    ]
                },
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: leader.address
                },
                waitForProcessed: false
            });

            await h.event.waitForBlockConfirmationProcessed({
                peerIndex: observer.index,
                blockHash: authored.hash
            });
            expect(
                await query.isBlacklisted(leader.address).request()
            ).to.equal(true);
            const stored = await query
                .getBlockByHeight(forkId, startHeight)
                .request();
            expect(stored!.hash).to.equal(authored.hash);
            expect(stored!.confirmationSignatures).to.not.include(
                straySignature
            );
            // the verdict did not wait for the run: its event is still held
            expect(await held.heldCount()).to.be.greaterThan(0);
        });

        it("a leaver signs a fresh block above its exit, the block carrying an inbound run the peer cannot fetch, at a peer whose departure hop is not final → admitted at once: the block is stored with that signature and the sender is not cut", async function () {
            const h = TestSession.getHarness();
            const { forkId, joinerIndex } = await stageDepartureHopNotFinal(h);
            const { held, topUpHash } = await holdUnobservedInboundTopUp(h, {
                laggingIndex: 0,
                participantIndices: [0, 1],
                topUpIndex: 1
            });
            const { leader, observer, authored, startHeight } =
                await h.transition.authorNextBlockOffWireWait({
                    observerIndex: 0
                });
            const confirmation = decodeConfirmation(
                authored.encodedBlockConfirmation
            );
            const query = h.control(observer).query;
            // premise - the block consumes the top-up the observer never stored
            expect(
                Block.fromBlockConfirmation(confirmation).messageBlocks.map(
                    (messageBlock) =>
                        hash(Codec.encode(messageBlock, Type.MessageBlock))
                )
            ).to.include(topUpHash);
            expect(
                await query.getInboundMessageBlock(topUpHash).request()
            ).to.equal(null);
            const leaverSignature = await h
                .getPeer(joinerIndex)
                .signer.signMessage(ethers.getBytes(authored.hash));

            await h.transition.ingestBlockConfirmationWait({
                peerIndex: observer.index,
                blockConfirmation: {
                    signedBlock: confirmation.signedBlock,
                    signatures: [
                        ...confirmation.signatures,
                        leaverSignature as Bytes
                    ]
                },
                ingestOptions: {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: leader.address
                },
                keepConnection: true,
                processedKeepConnection: true
            });

            const stored = await query
                .getBlockByHeight(forkId, startHeight)
                .request();
            expect(stored, "stored on its first judgement").to.not.equal(null);
            expect(stored!.hash).to.equal(authored.hash);
            expect(stored!.confirmationSignatures).to.include(leaverSignature);
            expect(
                await query.isBlacklisted(leader.address).request()
            ).to.equal(false);
            // the verdict did not wait for the run: its event is still held
            expect(await held.heldCount()).to.be.greaterThan(0);
        });

        it("a joiner added and removed in one hop signs a fresh block above its exit, with the stored-proof writes held → the inbound run its admission reads is loaded once, before the state mutex, the judgement under the mutex loads none, and the signature is admitted", async function () {
            const h = TestSession.getHarness();
            const { forkId, joinerIndex } = await stageJoinAndExitInOneHop(h, {
                otherNextWriter: true
            });
            const { leader, observer, authored, startHeight } =
                await h.transition.authorNextBlockOffWireWait({
                    observerIndex: 0
                });
            expect(
                await h
                    .control(observer)
                    .query.getBlockByHeight(forkId, startHeight)
                    .request(),
                "premise: the block is fresh at peer 0"
            ).to.equal(null);
            const confirmation = decodeConfirmation(
                authored.encodedBlockConfirmation
            );
            const joinerSignature = await h
                .getPeer(joinerIndex)
                .signer.signMessage(ethers.getBytes(authored.hash));
            const loads = await h.rpcStub.recordInboundRunLoads(observer.index);
            // the advance the commit queues loads runs too, and it runs
            // beside the mutex holder, not under the mutex: parked here, so
            // every load recorded is the ingest's own
            const writes = await h.rpcStub.holdStoredProofWrites(
                observer.index
            );
            try {
                await h.transition.ingestBlockConfirmationWait({
                    peerIndex: observer.index,
                    blockConfirmation: {
                        signedBlock: confirmation.signedBlock,
                        signatures: [
                            ...confirmation.signatures,
                            joinerSignature as Bytes
                        ]
                    },
                    ingestOptions: {
                        origin: BlockOrigin.NETWORK,
                        senderAddress: leader.address
                    },
                    keepConnection: true,
                    processedKeepConnection: true
                });

                const stored = await h
                    .control(observer)
                    .query.getBlockByHeight(forkId, startHeight)
                    .request();
                expect(stored!.hash).to.equal(authored.hash);
                expect(stored!.confirmationSignatures).to.include(
                    joinerSignature
                );
                expect(
                    await loads.mutexTasks(),
                    "one load, the admission's, with the state mutex free"
                ).to.deep.equal([null]);
            } finally {
                await writes.release();
                await loads.restore();
            }
        });

        it("a joiner added and removed in one hop signs a fresh block above its exit, and this peer lost the newest inbound block of that hop's run while the chain keeps its log → the run is recovered from the chain before the state mutex, never under it: the block is never held and is stored on its first judgement with the signature", async function () {
            const h = TestSession.getHarness();
            const { forkId, joinerIndex, lostInboundBlockHash } =
                await stageHopRunRecoverable(h, { otherNextWriter: true });
            const { leader, observer, authored, startHeight } =
                await h.transition.authorNextBlockOffWireWait({
                    observerIndex: 0
                });
            const confirmation = decodeConfirmation(
                authored.encodedBlockConfirmation
            );
            const joinerSignature = await h
                .getPeer(joinerIndex)
                .signer.signMessage(ethers.getBytes(authored.hash));
            const query = h.control(observer).query;
            expect(
                await query
                    .getInboundMessageBlock(lostInboundBlockHash)
                    .request(),
                "premise: only the chain holds the run's newest block"
            ).to.equal(null);
            const loads = await h.rpcStub.recordInboundRunLoads(observer.index);
            const holds = await h.rpcStub.recordInboundRunHolds(observer.index);
            try {
                await h.transition.ingestBlockConfirmationWait({
                    peerIndex: observer.index,
                    blockConfirmation: {
                        signedBlock: confirmation.signedBlock,
                        signatures: [
                            ...confirmation.signatures,
                            joinerSignature as Bytes
                        ]
                    },
                    ingestOptions: {
                        origin: BlockOrigin.NETWORK,
                        senderAddress: leader.address
                    },
                    keepConnection: true,
                    processedKeepConnection: true
                });

                const stored = await query
                    .getBlockByHeight(forkId, startHeight)
                    .request();
                expect(stored, "stored on its first judgement").to.not.equal(
                    null
                );
                expect(stored!.hash).to.equal(authored.hash);
                expect(stored!.confirmationSignatures).to.include(
                    joinerSignature
                );
                expect(
                    await holds.holds(),
                    "never held for the run"
                ).to.deep.equal([]);
                expect(
                    await query
                        .getInboundMessageBlock(lostInboundBlockHash)
                        .request(),
                    "the run's newest block is recovered"
                ).to.not.equal(null);
                // the one chain read is the admission's load before the
                // mutex; loads under it find the recovered run held
                expect(
                    await loads.chainLoadMutexTasks(),
                    "the run read from the chain once, with the state mutex free"
                ).to.deep.equal([null]);
            } finally {
                await holds.restore();
                await loads.restore();
            }
        });

        it("a joiner's signature on a fresh block needs an inbound run this peer lost → the block is held off the queue with no retry and not stored, then judged once the run arrives: stored with the signature", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                observer,
                blockHash,
                startHeight,
                joinerSignature,
                arrive
            } = await ingestFreshBlockAwaitingLostRun(h);
            const query = h.control(observer).query;

            // held for the run: not queued again, not judged again
            expect(
                await query.getBlocksAwaitingInboundRun().request()
            ).to.deep.equal([blockHash]);
            expect(await query.isBlockQueued(blockHash).request()).to.equal(
                false
            );
            expect(
                await query.getBlockByHeight(forkId, startHeight).request()
            ).to.equal(null);

            await arrive();
            await waitForConfirmationsProcessed(
                h,
                observer.index,
                blockHash,
                2
            );

            const stored = await query
                .getBlockByHeight(forkId, startHeight)
                .request();
            expect(stored!.hash).to.equal(blockHash);
            expect(stored!.confirmationSignatures).to.include(joinerSignature);
            expect(
                await query.getBlocksAwaitingInboundRun().request()
            ).to.deep.equal([]);
        });

        it("a fresh block held for an inbound run this peer lost, and the run never arrives → at the end of its agreement window it leaves the hold and expires: not held, not queued, not stored", async function () {
            const h = TestSession.getHarness();
            const { forkId, observer, blockHash, startHeight } =
                await ingestFreshBlockAwaitingLostRun(h);
            const query = h.control(observer).query;
            expect(
                await query.getBlocksAwaitingInboundRun().request(),
                "premise: the block waits for the run"
            ).to.deep.equal([blockHash]);

            await waitUntilBlockLeftQueue(h, observer.index, blockHash);

            expect(
                await query.getBlockByHeight(forkId, startHeight).request()
            ).to.equal(null);
        });

        it("a fresh block held for an inbound run this peer lost, and the run never arrives → it leaves the hold only once its agreement window has ended, so the next judgment expires it: it is never held again", async function () {
            const h = TestSession.getHarness();
            const { forkId, observer, blockHash, startHeight } =
                await ingestFreshBlockAwaitingLostRun(h);
            const query = h.control(observer).query;
            expect(
                await query.getBlocksAwaitingInboundRun().request(),
                "premise: the block waits for the run"
            ).to.deep.equal([blockHash]);
            const holds = await h.rpcStub.recordInboundRunHolds(observer.index);
            try {
                // the judgment after the release (the first one held it)
                await waitForConfirmationsProcessed(
                    h,
                    observer.index,
                    blockHash,
                    2
                );
                expect(await holds.holds()).to.deep.equal([]);
                await waitUntilBlockLeftQueue(h, observer.index, blockHash);
                expect(
                    await query.getBlockByHeight(forkId, startHeight).request()
                ).to.equal(null);
            } finally {
                await holds.restore();
            }
        });

        it("a leaver signs a fresh block above its exit at a peer whose departure hop is not final, while a queued stored-proof write is held → judged without waiting for the write: the block is stored with that signature while the write is still held", async function () {
            const h = TestSession.getHarness();
            const { forkId, joinerIndex } = await stageDepartureHopNotFinal(h);
            const { leader, observer, authored, startHeight } =
                await h.transition.authorNextBlockOffWireWait({
                    observerIndex: 0
                });
            const confirmation = decodeConfirmation(
                authored.encodedBlockConfirmation
            );
            const leaverSignature = await h
                .getPeer(joinerIndex)
                .signer.signMessage(ethers.getBytes(authored.hash));
            const reRoot = await queueHeldReRoot(h, observer.index);
            const stub = h.control(observer).stub;
            try {
                await h.transition.ingestBlockConfirmationWait({
                    peerIndex: observer.index,
                    blockConfirmation: {
                        signedBlock: confirmation.signedBlock,
                        signatures: [
                            ...confirmation.signatures,
                            leaverSignature as Bytes
                        ]
                    },
                    ingestOptions: {
                        origin: BlockOrigin.NETWORK,
                        senderAddress: leader.address
                    },
                    keepConnection: true,
                    processedKeepConnection: true
                });

                const stored = await h
                    .control(observer)
                    .query.getBlockByHeight(forkId, startHeight)
                    .request();
                expect(stored, "stored while the write is held").to.not.equal(
                    null
                );
                expect(stored!.hash).to.equal(authored.hash);
                expect(stored!.confirmationSignatures).to.include(
                    leaverSignature
                );
                // the queued write is still parked at its walk
                expect(
                    await stub.getStoredProofWalkHoldEntered().request()
                ).to.equal(1);
            } finally {
                await reRoot.release();
            }
        });
    });

    describe("onBlockConfirmationStruct", function () {
        it("a sourceless bad confirmation → rejected without cutting any peer", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const observer = h.getPeer(0);

            // authentic signature, but the author is not in the channel
            const outsider = factory.randomWallet();
            const encoded = await factory.buildAndEncodeBlock(outsider, {
                header: {
                    channelId: h.channelId,
                    forkId: h.activeForkId!,
                    transactionCnt: 1,
                    participant: outsider.address as Address
                }
            });
            const blockConfirmation = Codec.decode(
                encoded,
                Type.BlockConfirmation
            );

            const accepted = await h.execOnHost(
                observer,
                async (sm, args) =>
                    sm.blockIngestService.onBlockConfirmationStruct(
                        args.blockConfirmation
                    ),
                { blockConfirmation },
                {
                    timeoutMs: h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    })
                }
            );

            expect(accepted).to.equal(false);
            // no transport supplied it, so there is nobody to punish
            for (const peer of h.peers) {
                expect(
                    await h
                        .control(observer)
                        .query.isBlacklisted(peer.address)
                        .request()
                ).to.equal(false);
            }
        });
    });

    describe("onBlockConfirmationStruct → undecodable bytes under the dispute strategy", function () {
        // The dispute audit replays the unfinalized tail of the last milestone
        // through onBlockConfirmationStruct. The state-proof structure is
        // judged before the replay by the canonical Solidity predicate, so a
        // block the client cannot decode is not a replay verdict.
        it("an undecodable replayed block whose state-proof structure is valid → true, no proof, no throw", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute } = await h.dispute.fetchConstructedDispute(3);
            // nothing is final: one genesis-linked run from block 0
            expect(dispute.input.stateProof.milestones.length).to.equal(1);
            // the state proof keeps its honest first block, which the
            // contracts decode; only the client's copy does not decode
            const replayed = {
                ...dispute.input.stateProof.milestones[0].blockConfirmations[0]
                    .signedBlock,
                encodedBlock: factory.hash()
            };
            const auditor = h.getPeer(1);

            const probe = await h
                .control(auditor)
                .validation.runBlockConfirmationStructUnderDispute(
                    Codec.encode(
                        { signedBlock: replayed, signatures: [] },
                        Type.BlockConfirmation
                    ) as string,
                    Codec.encode(dispute, Type.Dispute) as string
                )
                .request();

            // SUCCESS continues the replay: this proof type does not apply
            expect(probe).to.deep.equal({ accepted: true, threw: null });
            expect(
                await h
                    .control(auditor)
                    .query.getDisputeFraudProofTypes()
                    .request()
            ).to.deep.equal([]);
        });
    });

    describe("onBlockConfirmation → a local EVM failure is not an invalid state transition", function () {
        // Only a failure inside the EVM may become a fraud proof. Peer 2's
        // local EVM grants the EVM default call gas, below what the machine's
        // 17M budget needs, so it refuses a transition every other peer runs.
        it("a block one peer's local EVM refuses to run throws out of its ingest with no fraud proof, no dispute and the VM restored, while another peer commits it", async function () {
            const h = TestSession.getHarness();
            const limited = 2;
            await h.lifecycle.start(3, 0, {
                stateMachineGasLimit: Number(BUDGET_ABOVE_DEFAULT),
                configOverrides: {
                    MAX_TRANSACTION_GAS: TRANSACTION_CAP_ABOVE_BUDGET
                },
                executorCallGasLimitByPeer: {
                    [limited]: Number(DEFAULT_LOCAL_EVM_CALL_GAS_LIMIT)
                }
            });
            const forkId = h.activeForkId!;
            const { leader, authored } =
                await h.transition.authorNextBlockOffWireWait({
                    observerIndex: limited
                });
            // premise: the limited peer judges the block, it does not author it
            expect(leader.index).to.not.equal(limited);
            const other = h.peers.find(
                (p) => p.index !== leader.index && p.index !== limited
            )!;
            const turnBefore = await h
                .control(h.getPeer(limited))
                .query.getNextToWrite()
                .request();
            const heightBefore = await h
                .control(h.getPeer(limited))
                .query.getNextBlockHeight(forkId)
                .request();

            const refused = await h
                .control(h.getPeer(limited))
                .validation.runBlockIngest(authored.encodedBlockConfirmation)
                .request();

            // the local failure surfaces instead of judging the block
            expect(refused.threw).to.include(
                "ErrorInsufficientGasForStateTransition"
            );
            expect(refused.keepConnection).to.equal(null);
            expect(refused.firedHooks).to.not.include(
                "invalidStateTransitionDetected"
            );
            expect(refused.fraudProofType).to.equal(null);
            expect(refused.disputedForkIds).to.deep.equal([]);
            expect(refused.disconnectedAddresses).to.deep.equal([]);
            // the VM and storage are where they were
            expect(
                await h
                    .control(h.getPeer(limited))
                    .query.getNextToWrite()
                    .request()
            ).to.equal(turnBefore);
            expect(
                await h
                    .control(h.getPeer(limited))
                    .query.getNextBlockHeight(forkId)
                    .request()
            ).to.equal(heightBefore);

            // a peer whose local EVM funds the transition commits the block
            const committed = await h
                .control(other)
                .validation.runBlockIngest(authored.encodedBlockConfirmation)
                .request();
            expect(committed).to.include({
                keepConnection: true,
                threw: null,
                fraudProofType: null
            });
            expect(committed.firedHooks).to.deep.equal([]);
            expect(
                await h
                    .control(other)
                    .query.getNextBlockHeight(forkId)
                    .request()
            ).to.equal(heightBefore + 1);
        });
    });

    describe("onBlockConfirmation → carried inbound message blocks", function () {
        it("a run linked to a held inbound block → the store head advances with the snapshot", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            const forkId = h.activeForkId!;

            // held after the channel-open inbound block landed -> peer 2 holds
            // inbound block 1, only the top-up chain event is withheld
            const lagging = 2;
            const held = await h.rpcStub.holdInboundMessageEvents(lagging);
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(0).address,
                observePeerIndices: [0, 1]
            });
            const topUpHash = (await h
                .control(h.getPeer(0))
                .query.getLatestInboundMessageHash()
                .request()) as Hash;
            // two writers -> at least one non-lagging author carries the top-up
            await h.transition.advanceState({
                count: 2,
                waitForFinalization: true
            });
            await h.assert.sync.peersInSyncWait();
            // in sync only means the carrying block is stored; its run is
            // persisted once that block's commit returns, so wait for the run
            await waitFor(
                async () =>
                    (await h
                        .control(h.getPeer(lagging))
                        .query.getInboundMessageBlock(topUpHash)
                        .request()) !== null
            );

            const r = await h.execOnHost(
                h.getPeer(lagging),
                async (sm, args) => {
                    const next = sm.stateProofModule.nextHeight(args.forkId);
                    const snapshot =
                        sm.snapshotAssemblyService.getPreviousStateSnapshotOrThrow(
                            { forkId: args.forkId, height: next }
                        );
                    return {
                        storedHash:
                            sm.storage.inboundMessages.getLatestBlockHash() ??
                            null,
                        storedHeight: Number(
                            sm.storage.inboundMessages.getLatestBlockHeight() ??
                                0
                        ),
                        snapshotHash: snapshot.latestInboundMessageBlockHash,
                        snapshotHeight: Number(
                            snapshot.latestInboundMessageBlockHeight
                        )
                    };
                },
                { forkId }
            );

            // premise - the chain event really never landed on this peer
            expect(await held.heldCount()).to.be.greaterThan(0);
            // premise - the blocks it ingested carried the top-up
            expect(r.snapshotHeight).to.equal(2);
            expect(r.storedHash).to.equal(r.snapshotHash);
            expect(r.storedHeight).to.equal(r.snapshotHeight);
        });

        it("runs with no reachable ancestor → persisted, the head never moves above the gap", async function () {
            const h = TestSession.getHarness();
            await h.setup(3);
            // held from before the channel opens -> peer 2 never stores inbound
            // block 1, so a run starting at block 2 links to nothing it holds
            const lagging = 2;
            const held = await h.rpcStub.holdInboundMessageEvents(lagging);
            await h.lifecycle.openChannel();
            const forkId = h.activeForkId!;
            const synced = h.control(h.getPeer(0));

            // round 1 - a run linked to inbound block 1, which the gapped peer
            // does not hold at all
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(0).address,
                observePeerIndices: [0, 1]
            });
            const firstTopUpHash = (await synced.query
                .getLatestInboundMessageHash()
                .request()) as Hash;
            await h.transition.advanceState({
                count: 2,
                waitForFinalization: true
            });
            await h.assert.sync.peersInSyncWait();

            // round 2 - a run linked to the block round 1 just persisted: held
            // in the map, but itself sitting above the missing block 1
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(0).address,
                observePeerIndices: [0, 1]
            });
            const secondTopUpHash = (await synced.query
                .getLatestInboundMessageHash()
                .request()) as Hash;
            await h.transition.advanceState({
                count: 2,
                waitForFinalization: true
            });
            await h.assert.sync.peersInSyncWait();
            // in sync only means the carrying block is stored; its run is
            // persisted once that block's commit returns, so wait for the run
            await waitFor(
                async () =>
                    (await h
                        .control(h.getPeer(lagging))
                        .query.getInboundMessageBlock(secondTopUpHash)
                        .request()) !== null
            );

            const r = await h.execOnHost(
                h.getPeer(lagging),
                async (sm, args) => {
                    const next = sm.stateProofModule.nextHeight(args.forkId);
                    const snapshot =
                        sm.snapshotAssemblyService.getPreviousStateSnapshotOrThrow(
                            { forkId: args.forkId, height: next }
                        );
                    return {
                        storedHash:
                            sm.storage.inboundMessages.getLatestBlockHash() ??
                            null,
                        snapshotHash: snapshot.latestInboundMessageBlockHash,
                        snapshotHeight: Number(
                            snapshot.latestInboundMessageBlockHeight
                        ),
                        // both carried runs are looked up by hash even though
                        // the head did not move to either
                        firstRunPersisted:
                            sm.storage.inboundMessages.getMessageBlock(
                                args.firstTopUpHash
                            ) !== undefined,
                        secondRunPersisted:
                            sm.storage.inboundMessages.getMessageBlock(
                                args.secondTopUpHash
                            ) !== undefined,
                        // walking back from the head must not hit the gap
                        rangeLength:
                            sm.storage.inboundMessages.getMessageBlocksInRange()
                                .length
                    };
                },
                { forkId, firstTopUpHash, secondTopUpHash }
            );

            expect(await held.heldCount()).to.be.greaterThan(0);
            // premise - two distinct top-ups, and the pinned snapshot sits on
            // the second one
            expect(firstTopUpHash).to.not.equal(secondTopUpHash);
            expect(r.snapshotHash).to.equal(secondTopUpHash);
            expect(r.snapshotHeight).to.equal(3);
            expect(r.firstRunPersisted).to.equal(true);
            expect(r.secondRunPersisted).to.equal(true);
            // holding the link block is not reaching it -> moving the head
            // onto either run puts it above the missing block 1
            expect(r.storedHash).to.equal(null);
            expect(r.rangeLength).to.equal(0);
        });
    });

    describe("onBlockConfirmation → parked behind the mutex while the runtime is disposed", function () {
        it("a valid block parked on the state mutex when the runtime is disposed → nothing leaves the runtime once the mutex frees", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const { observer, authored } =
                await h.transition.authorNextBlockOffWireWait();
            const hold = await h.rpcStub.holdStateMutex(observer.index);
            await waitFor(
                async () => (await hold.entered()) === 1,
                h.event.protocolEventTimeoutMs()
            );
            const parked = h
                .control(observer)
                .validation.runBlockIngest(authored.encodedBlockConfirmation)
                .request()
                .catch(() => undefined);
            await waitFor(
                async () =>
                    (await h.rpcStub.getStateMutexWaitingCount(
                        observer.index
                    )) === 1,
                h.event.protocolEventTimeoutMs()
            );
            await disposeAndRelease(h, observer, () => hold.release());
            await parked;
        });
    });

    describe("onBlockConfirmation → reject paths (full pipeline probe)", function () {
        it("a linked writer block with a wrong snapshot hash → invalid transition, VM turn restored", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;
            const writer = await h.query.getNextPeerToWrite();
            const observer = h.peers.find((p) => p.index !== writer.index)!;

            const encoded = await encodeLinkedNextBlock(
                h,
                writer.index,
                observer.index,
                forkId
            );

            const turnBefore = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            const probe = await h
                .control(observer)
                .validation.runBlockIngest(encoded)
                .request();
            const turnAfter = await h
                .control(observer)
                .query.getNextToWrite()
                .request();

            expect(probe.keepConnection).to.equal(false);
            expect(probe.firedHooks).to.include(
                "invalidStateTransitionDetected"
            );
            // the rewind's projection: the transition rotated the VM's turn
            // index past the writer; the restore puts it back
            expect(turnAfter).to.equal(turnBefore);
        });

        it("a linked writer block with a wrong snapshot hash whose restore fails → invalid transition, the runtime aborts", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;
            const writer = await h.query.getNextPeerToWrite();
            const observer = h.peers.find((p) => p.index !== writer.index)!;

            const encoded = await encodeLinkedNextBlock(
                h,
                writer.index,
                observer.index,
                forkId
            );
            const failedRestore = await h.rpcStub.failNextRestoreAndHoldAbort(
                observer.index
            );

            const probe = await h
                .control(observer)
                .validation.runBlockIngest(encoded)
                .request();

            // the verdict stands: the failed restore neither throws nor
            // replaces it
            expect(probe.keepConnection).to.equal(false);
            expect(probe.threw).to.equal(null);
            expect(probe.firedHooks).to.include(
                "invalidStateTransitionDetected"
            );
            expect(await failedRestore.read()).to.deep.equal({
                restoreErrors: [
                    "failed to restore local state after a block that was not committed; aborting"
                ],
                heldAborts: 1
            });

            await failedRestore.releaseAbort();
            await h.event.waitForPeers("onAbort", [observer.index], 1);
        });

        it("a forged inbound message block → forged hook fires, block rejected", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;
            const writer = await h.query.getNextPeerToWrite();
            const observer = h.peers.find((p) => p.index !== writer.index)!;

            const bundle = await h
                .control(observer)
                .query.getLatestBlockBundle(forkId)
                .request();
            const height = await h
                .control(observer)
                .query.getNextBlockHeight(forkId)
                .request();
            // inside the previous block's p2pTime window regardless of how
            // long the test staging took
            const timestamp = bundle!.timestamp + 1;
            const call = await h
                .getPeer(writer.index)
                .p2pInstance.p2pContractInstance.add.populateTransaction(1);
            // chains correctly from the previous snapshot's real inbound head
            // (so the chain check passes), but no peer stores it and the chain
            // has no commitment for it -> invented
            const prevSnapRes = await h
                .control(observer)
                .query.getStateSnapshotStructAt(forkId, height - 1)
                .request();
            const prevSnap = Codec.decode(
                prevSnapRes!.encodedSnapshot,
                Type.StateSnapshot
            );
            const forgedInbound = {
                previousBlockHash:
                    prevSnap.snapshotData.latestInboundMessageBlockHash ??
                    factory.zeroHash(),
                blockHeight:
                    Number(
                        prevSnap.snapshotData.latestInboundMessageBlockHeight ??
                            0
                    ) + 1,
                messages: [],
                totalBalance: { amount: 0, data: "0x" },
                timestamp
            };
            const encoded = await factory.buildAndEncodeBlock(
                h.getPeer(writer.index).signer,
                {
                    header: {
                        channelId: h.channelId,
                        forkId,
                        transactionCnt: height,
                        participant: writer.address as Address,
                        timestamp
                    },
                    transaction: factory.transaction({
                        body: {
                            data: call.data
                        }
                    }),
                    previousBlockHash: bundle!.hash,
                    messageBlocks: [forgedInbound]
                }
            );

            for (const strategy of ["active", "spectating"] as const) {
                const probe = await h
                    .control(observer)
                    .validation.runBlockIngest(encoded, { strategy })
                    .request();

                expect(probe.keepConnection).to.equal(false);
                expect(probe.firedHooks).to.include(
                    "forgedInboundMessageBlockDetected"
                );
                expect(probe.disputedForkIds).to.deep.equal([forkId]);
                expect(probe.fraudProofType).to.not.equal(null);
            }
        });

        it("a rejected block carrying a real inbound run → the run is not stored, the head stays put", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;
            const writer = await h.query.getNextPeerToWrite();
            const observer = h.peers.find((p) => p.index !== writer.index)!;
            const synced = h.peers.find(
                (p) => p.index !== observer.index && p.index !== writer.index
            )!;

            // the observer stops learning inbound blocks from the chain -> the
            // top-up reaches it only via the block it is about to reject
            const held = await h.rpcStub.holdInboundMessageEvents(
                observer.index
            );
            await h.join.forceInboundJoinWait({
                participant: h.getPeer(0).address,
                observePeerIndices: [writer.index, synced.index]
            });
            const topUpHash = (await h
                .control(synced)
                .query.getLatestInboundMessageHash()
                .request()) as Hash;
            const topUp = Codec.decode(
                (await h
                    .control(synced)
                    .query.getInboundMessageBlock(topUpHash)
                    .request())!.encodedMessageBlock,
                Type.MessageBlock
            );

            const headBefore = await h
                .control(observer)
                .query.getLatestInboundMessageHash()
                .request();
            // premise - the observer's head is the channel-open block, and the
            // top-up is a real on-chain block it does not hold
            expect(headBefore).to.not.equal(null);
            expect(headBefore).to.not.equal(topUpHash);
            expect(
                await h
                    .control(observer)
                    .query.getInboundMessageBlock(topUpHash)
                    .request()
            ).to.equal(null);

            // carries the chain's real top-up
            const encoded = await encodeLinkedNextBlock(
                h,
                writer.index,
                observer.index,
                forkId,
                [topUp]
            );

            const probe = await h
                .control(observer)
                .validation.runBlockIngest(encoded)
                .request();
            const headAfter = await h
                .control(observer)
                .query.getLatestInboundMessageHash()
                .request();
            const runStored = await h
                .control(observer)
                .query.getInboundMessageBlock(topUpHash)
                .request();

            expect(await held.heldCount()).to.be.greaterThan(0);
            expect(probe.keepConnection).to.equal(false);
            expect(probe.firedHooks).to.include(
                "invalidStateTransitionDetected"
            );
            // a rejected block leaves no trace: nothing to move the head onto,
            // and nothing for detectForgedInboundMessageBlock to accept later
            // as "already in our store"
            expect(headAfter).to.equal(headBefore);
            expect(runStored).to.equal(null);
        });
    });
});
