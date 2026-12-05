import Clock from "@/Clock";
import { BlockOrigin } from "@/storage/QueueStorage";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import { Codec, tryDecodeCustomError, Type } from "@/utils";
import type { BlockBundle } from "@test/fixtures/customRpc/harnessControl/services/query/QueryRpcMethods";
import { craftCoSignedConflict } from "@test/fixtures/DoubleSignStaging";
import { keepFinalPointThrough } from "@test/fixtures/ProofOwnerStaging";
import { stageChainPastGenesis } from "@test/fixtures/WrongGenesisPastGenesisStaging";
import { MathTestSession as TestSession, sleep } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/**
 * E2E Tests: Fraud Proofs — onBlockConfirmation (BlockValidationStrategy)
 */

describe("E2E: Block Fraud Proofs", function () {
    it("queued future block accepts later calldata event and executes after predecessor", async function () {
        const h = TestSession.getHarness();
        // A queued future block lives for agreementTime. The calldata post
        // below is an on-chain round trip on a chain mining once a second, so
        // the window must outlast it or the entry times out first.
        const timeConfig = {
            p2pTime: 3,
            agreementTime: 5,
            chainFallbackTime: 30,
            evidenceTime: 8
        };
        await h.lifecycle.start(4, 0, { timeConfig });

        const forkId = h.activeForkId;
        expect(forkId).to.not.be.undefined;
        // Suppress every peer posting its own block on-chain (forces the
        // calldata path).
        await Promise.all(
            h.peers.map((peer) =>
                h
                    .control(peer)
                    .stub.stubSuppressMaybePostBlockOnChain()
                    .request()
            )
        );

        const observerIndex = 3;
        const observer = h.getPeer(observerIndex);
        await h.network.blacklistAndDisconnectPeer(observerIndex);
        const observerInitialSum = await observer.contractInstance.getSum();

        await h.transition.advanceState({
            count: 2,
            waitForPeers: [0, 1, 2],
            waitForFinalization: false
        });

        const source = await h.peerWithHighestBlock(forkId!);
        const block1 = await h
            .control(source)
            .query.getBlockByHeight(forkId!, 0)
            .request();
        const block2 = await h
            .control(source)
            .query.getBlockByHeight(forkId!, 1)
            .request();
        expect(block1).to.not.be.null;
        expect(block2).to.not.be.null;
        expect(
            Number(
                await h
                    .control(observer)
                    .query.getNextBlockHeight(forkId!)
                    .request()
            )
        ).to.equal(0);

        await h.transition.ingestBlockConfirmationWait({
            peerIndex: observerIndex,
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: source.address
            },
            blockConfirmation: Codec.decode(
                block2!.encodedBlockConfirmation,
                Type.BlockConfirmation
            ),
            keepConnection: true,
            waitForProcessed: false
        });
        expect(
            await h
                .control(observer)
                .query.getBlockByHash(block2!.hash)
                .request()
        ).to.be.null;

        // Posts the block's calldata on-chain via the author's host-backed SCM
        // and returns the mined block's timestamp — what an event (re)read
        // would deliver as onChainTimestamp.
        const postBlockCalldata = async (block: BlockBundle) => {
            const author = h.peers.find(
                (peer) =>
                    peer.address.toLowerCase() === block.author.toLowerCase()
            );
            expect(author).to.not.be.undefined;

            const tx =
                await author!.p2pInstance.stateChannelManagerContract.postBlockCalldata(
                    Codec.decode(block.encodedSignedBlock, Type.SignedBlock),
                    Clock.getTimeInSeconds() + 1000
                );
            const receipt = await tx.wait();
            const minedBlock = await h.provider.getBlock(receipt!.blockNumber);
            return Number(minedBlock!.timestamp);
        };

        h.event.resetEventSpies(observerIndex);
        const block2OnChainTimestamp = await postBlockCalldata(block2!);
        await h.event.waitUntilEventOccurs("onBlockCalldataPosted", 5000, [
            observerIndex
        ]);
        expect(
            await h
                .control(observer)
                .query.getBlockByHash(block2!.hash)
                .request()
        ).to.be.null;

        const entry = await h
            .control(observer)
            .query.getQueuedRetention(block2!.hash)
            .request();
        expect(entry?.perSource.map((source) => source.source)).to.deep.equal([
            source.address
        ]);
        expect(entry?.onChainTimestamp).to.equal(block2OnChainTimestamp);

        await sleep((timeConfig.agreementTime + 1) * 1000);

        // The future calldata copy was evicted at the queue timeout — the
        // chain still holds it, so nothing is lost.
        expect(
            await h
                .control(observer)
                .query.isBlockQueued(block2!.hash)
                .request()
        ).to.equal(false);

        // maybePostBlockOnChain is stubbed ()=>{} + after AgreementTime the subjective check each peer does would fail, so if the block is accepted -> calldata path
        await postBlockCalldata(block1!);

        await waitFor(
            async () =>
                (await h
                    .control(observer)
                    .query.getBlockByHash(block1!.hash)
                    .request()) !== null,
            h.event.protocolEventTimeoutMs()
        );

        // Re-deliver block2 from the chain (as an event re-read would) — it
        // is next now and applies through the calldata path.
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: observerIndex,
            blockConfirmation: Codec.decode(
                block2!.encodedBlockConfirmation,
                Type.BlockConfirmation
            ),
            ingestOptions: {
                origin: BlockOrigin.CALLDATA,
                onChainTimestamp: block2OnChainTimestamp
            },
            keepConnection: true,
            waitForProcessed: false
        });
        await waitFor(
            async () =>
                (await h
                    .control(observer)
                    .query.getBlockByHash(block2!.hash)
                    .request()) !== null,
            h.event.protocolEventTimeoutMs()
        );

        const storedBlock2 = await h
            .control(observer)
            .query.getBlockByHash(block2!.hash)
            .request();
        expect(storedBlock2?.onChainTimestamp).to.not.be.null;
        expect(await observer.contractInstance.getSum()).to.equal(
            observerInitialSum + 2n
        );
    });

    it("queued duplicate block does not fall through to double sign", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1);

        const observer = h.getPeer(0);
        const forkId = h.activeForkId;
        expect(forkId).to.not.be.undefined;

        const block = await h
            .control(observer)
            .query.getLatestBlockBundle(forkId!)
            .request();
        expect(block).to.not.be.null;

        // One-off white-box mutation: queue the latest block host-side.
        await h.execOnHost(
            observer,
            (sm, args) => {
                const latest = sm.stateProofModule.latest(args.forkId)?.block;
                if (!latest) throw new Error("no latest block to queue");
                sm.storage.queues.queueBlock(latest, { origin: args.origin });
            },
            { origin: BlockOrigin.PROOF as const, forkId: forkId! }
        );

        await h.transition.ingestBlockConfirmationWait({
            peerIndex: observer.index,
            ingestOptions: { origin: BlockOrigin.PROOF },
            blockConfirmation: Codec.decode(
                block!.encodedBlockConfirmation,
                Type.BlockConfirmation
            ),
            keepConnection: true,
            waitForProcessed: true
        });

        expect(observer.eventSpies.onInitiatingDispute!.called).to.equal(false);
    });

    it("stored duplicate merges trusted timestamp without replaying transition", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1);

        const observer = h.getPeer(0);
        const forkId = h.activeForkId;
        expect(forkId).to.not.be.undefined;

        const block = await h
            .control(observer)
            .query.getLatestBlockBundle(forkId!)
            .request();
        expect(block).to.not.be.null;
        await keepFinalPointThrough(h, observer.index, block!.height - 1);

        const initialNextHeight = Number(
            await h
                .control(observer)
                .query.getNextBlockHeight(forkId!)
                .request()
        );
        const initialSum = await observer.contractInstance.getSum();

        const expectedTimestamp = block!.timestamp + 1000;
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: observer.index,
            blockConfirmation: {
                signedBlock: Codec.decode(
                    block!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: []
            },
            ingestOptions: {
                origin: BlockOrigin.CALLDATA,
                onChainTimestamp: expectedTimestamp
            },
            keepConnection: true,
            processedKeepConnection: true
        });

        await waitFor(
            async () =>
                (
                    await h
                        .control(observer)
                        .query.getBlockByHash(block!.hash)
                        .request()
                )?.onChainTimestamp === expectedTimestamp,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            Number(
                await h
                    .control(observer)
                    .query.getNextBlockHeight(forkId!)
                    .request()
            )
        ).to.equal(initialNextHeight);
        expect(await observer.contractInstance.getSum()).to.equal(initialSum);
        expect(
            (
                await h
                    .control(observer)
                    .query.getBlockByHash(block!.hash)
                    .request()
            )?.onChainTimestamp
        ).to.equal(expectedTimestamp);
    });

    it("stored duplicate drops a new signature from a non-participant without dropping or replaying the block", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1);

        const observer = h.getPeer(0);
        const forkId = h.activeForkId;
        expect(forkId).to.not.be.undefined;

        const block = await h
            .control(observer)
            .query.getLatestBlockBundle(forkId!)
            .request();
        expect(block).to.not.be.null;
        await keepFinalPointThrough(h, observer.index, block!.height - 1);
        const initialNextHeight = Number(
            await h
                .control(observer)
                .query.getNextBlockHeight(forkId!)
                .request()
        );
        const initialSum = await observer.contractInstance.getSum();

        const outsider = ethers.Wallet.createRandom();
        const badSignature = await outsider.signMessage(
            ethers.getBytes(block!.hash)
        );
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: observer.index,
            blockConfirmation: {
                signedBlock: Codec.decode(
                    block!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: [...block!.confirmationSignatures, badSignature]
            },
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: h.getPeer(1).address
            },
            keepConnection: true,
            // The merge is a scheduled task and setup echoes of this block
            // fire matching processed events, so waiting on the event races —
            // poll for the strategy's outcome (sender blacklisted) instead.
            waitForProcessed: false
        });

        await waitFor(
            async () =>
                await h
                    .control(observer)
                    .query.isBlacklisted(h.getPeer(1).address)
                    .request(),
            h.event.protocolEventTimeoutMs()
        );
        const storedBlock = await h
            .control(observer)
            .query.getBlockByHash(block!.hash)
            .request();
        expect(
            storedBlock?.confirmationSignatures.includes(badSignature)
        ).to.equal(false);
        expect(
            Number(
                await h
                    .control(observer)
                    .query.getNextBlockHeight(forkId!)
                    .request()
            )
        ).to.equal(initialNextHeight);
        expect(await observer.contractInstance.getSum()).to.equal(initialSum);
    });

    it("fresh block with a non-participant signature applies after dropping it", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);

        const forkId = h.activeForkId;
        expect(forkId).to.not.be.undefined;

        // Keep the observer blind to the next block so it can be hand-fed a
        // tainted copy of it.
        const observerIndex = 3;
        const observer = h.getPeer(observerIndex);
        await h.network.blacklistAndDisconnectPeer(observerIndex);
        const observerInitialSum = await observer.contractInstance.getSum();

        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: false
        });

        const source = await h.peerWithHighestBlock(forkId!);
        const block = await h
            .control(source)
            .query.getBlockByHeight(forkId!, 0)
            .request();
        expect(block).to.not.be.null;

        // Isolation kept the observer blind to block 0. Re-enable
        // observer→peers 0/1/2 after the miss so only the stray-signature
        // supplier can be attributed by the ingest fault.
        await Promise.all(
            [0, 1, 2].map((peerIndex) =>
                h
                    .control(observer)
                    .network.unblacklistPeerByAddress(
                        h.getPeer(peerIndex).address
                    )
                    .request()
            )
        );

        const outsider = ethers.Wallet.createRandom();
        const badSignature = await outsider.signMessage(
            ethers.getBytes(block!.hash)
        );
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: observerIndex,
            blockConfirmation: {
                signedBlock: Codec.decode(
                    block!.encodedSignedBlock,
                    Type.SignedBlock
                ),
                signatures: [...block!.confirmationSignatures, badSignature]
            },
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: h.getPeer(1).address
            },
            keepConnection: true,
            // The block applies; the byzantine signature suppliers are
            // disconnected+blacklisted by the strategy directly.
            processedKeepConnection: true
        });

        // The block applied normally — stray signature dropped, not the block.
        const storedBlock = await h
            .control(observer)
            .query.getBlockByHash(block!.hash)
            .request();
        expect(storedBlock).to.not.be.null;
        expect(
            storedBlock!.confirmationSignatures.includes(badSignature)
        ).to.equal(false);
        expect(await observer.contractInstance.getSum()).to.equal(
            observerInitialSum + 1n
        );
        // The peer that supplied the stray signature is cut.
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(h.getPeer(1).address)
                .request()
        ).to.equal(true);
        for (const nonSupplierIndex of [0, 2]) {
            expect(
                await h
                    .control(observer)
                    .query.isBlacklisted(h.getPeer(nonSupplierIndex).address)
                    .request()
            ).to.equal(
                false,
                `peer ${nonSupplierIndex} did not supply the stray signature`
            );
        }
    });

    it("canonical block encoding rejects Byzantine relay and calldata posting", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);

        const forkId = h.activeForkId;
        expect(forkId).to.not.be.undefined;

        // No peer posts its own block on-chain, so the only posting attempt
        // for the block is the noncanonical one below.
        await Promise.all(
            h.peers.map((peer) =>
                h
                    .control(peer)
                    .stub.stubSuppressMaybePostBlockOnChain()
                    .request()
            )
        );

        // Isolate the observer before any block is produced, mirroring the
        // fresh-block setup: the relay below is the only block data it sees.
        const observerIndex = 3;
        const observer = h.getPeer(observerIndex);
        await h.network.blacklistAndDisconnectPeer(observerIndex);
        const observerInitialSum = await observer.contractInstance.getSum();
        const observerInitialHeight = await h
            .control(observer)
            .query.getNextBlockHeight(forkId!)
            .request();

        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: false
        });

        // The real next block from its real author: structurally valid,
        // state-valid, correctly timed and written by the expected writer.
        const source = await h.peerWithHighestBlock(forkId!);
        const bundle = await h
            .control(source)
            .query.getBlockByHeight(forkId!, 0)
            .request();
        expect(bundle).to.not.be.null;
        const author = h.peers.find((peer) => peer.address === bundle!.author);
        expect(author).to.not.be.undefined;
        const canonicalSignedBlock = Codec.decode(
            bundle!.encodedSignedBlock,
            Type.SignedBlock
        );
        const noncanonicalBytes =
            canonicalSignedBlock.encodedBlock + "00".repeat(32);
        const noncanonicalDigest = ethers.keccak256(noncanonicalBytes);

        // The author signs the raw trailing-word bytes.
        const signature = await author!.signer.signMessage(
            ethers.getBytes(noncanonicalDigest)
        );
        expect(
            ethers.verifyMessage(ethers.getBytes(noncanonicalDigest), signature)
        ).to.equal(bundle!.author);

        // The outer confirmation encoding is untouched; it carries the raw
        // signed block with no confirmation signatures.
        const outer = Codec.decode(
            bundle!.encodedBlockConfirmation,
            Type.BlockConfirmation
        );
        const adversarialConfirmation = Codec.encode(
            {
                ...outer,
                signedBlock: {
                    encodedBlock: noncanonicalBytes,
                    signature
                },
                signatures: []
            },
            Type.BlockConfirmation
        );
        const noncanonicalHash = ethers.keccak256(noncanonicalBytes);
        expect(
            await h
                .control(observer)
                .query.getBlockByHash(bundle!.hash)
                .request()
        ).to.be.null;

        // Re-enable only the observer-to-author link so no other peer can
        // back-fill the missing block before the adversarial relay.
        await h.network.restorePairDiscovery(observerIndex, author!.index);
        await waitFor(async () => {
            const token = await h
                .control(author!)
                .network.getTransportToken(observer.address)
                .request();
            return token !== null;
        }, h.event.protocolEventTimeoutMs());

        // Send the real state-transition RPC and await its terminal response.
        const relay = await h
            .control(author!)
            .byzantine.requestBlockConfirmation(
                ethers.hexlify(adversarialConfirmation),
                observer.address
            )
            .request();
        expect(relay.ok).to.equal(false);
        // The link was clear just before the relay, so a blacklisted author
        // can only come from the observer refusing the bytes at decode.
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(author!.address)
                .request()
        ).to.equal(true);

        // Neither the canonical nor the noncanonical bytes entered history,
        // and the observer head and app state are untouched.
        expect(
            await h
                .control(observer)
                .query.getBlockByHash(bundle!.hash)
                .request()
        ).to.be.null;
        expect(
            await h
                .control(observer)
                .query.getBlockByHash(noncanonicalHash)
                .request()
        ).to.be.null;
        expect(
            await h
                .control(observer)
                .query.getNextBlockHeight(forkId!)
                .request()
        ).to.equal(observerInitialHeight);
        expect(await observer.contractInstance.getSum()).to.equal(
            observerInitialSum
        );

        // The same bytes cannot post on-chain either: canonicality reverts
        // and no commitment is stored.
        const canonicalBlock = Codec.decode(
            canonicalSignedBlock.encodedBlock,
            Type.Block
        );
        let revertError: unknown;
        try {
            const tx =
                await author!.p2pInstance.stateChannelManagerContract.postBlockCalldata(
                    {
                        encodedBlock: noncanonicalBytes,
                        signature
                    },
                    Clock.getTimeInSeconds() + 1000
                );
            await tx.wait();
            expect.fail("expected noncanonical calldata to revert");
        } catch (error) {
            revertError = error;
        }
        expect(
            tryDecodeCustomError(revertError)?.errorDescription.name
        ).to.equal("ErrorNonCanonicalEncoding");
        const [found, commitment] =
            await author!.p2pInstance.stateChannelManagerContract.getBlockCallDataCommitment(
                canonicalBlock.transaction.header.channelId,
                canonicalBlock.transaction.header.forkId,
                Number(canonicalBlock.transaction.header.transactionCnt),
                bundle!.author
            );
        expect(found).to.equal(false);
        expect(commitment).to.equal(ethers.ZeroHash);
    });

    it("double sign → BlockDoubleSign", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        const maliciousPeerIndex = 1;
        const forkId = h.activeForkId!;
        await h.byzantine.submitDoubleSignBlock(maliciousPeerIndex);

        await h.assert.dispute.initiatedAndCommitedWait();
        await h.assert.storage.honestPeersStoredFraudProof({
            fraudProofType: FraudProofType.BlockDoubleSign,
            maliciousPeerIndex
        });

        await h.dispute.resolveDisputeWait({ forkId });
        await h.assert.sync.onlyHonestPeersInSync();
    });

    it("a block at a taken height by another author, confirmed by another signer of the stored block, reaches one honest participant → it proves both signers' double signs and disputes; the chain slashes the two of them and not the honest participant", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 2);
        const forkId = h.activeForkId!;
        const honest = h.getPeer(0);
        const conflict = await craftCoSignedConflict(h, honest, {
            forkId,
            height: 1
        });
        const offenders = [conflict.author, conflict.coSigner].map(
            (address) => h.peers.find((peer) => peer.address === address)!
        );
        for (const offender of offenders)
            h.contextApi.markMaliciousPeer({
                maliciousPeerIndex: offender.index
            });

        await h
            .control(offenders[0]!)
            .byzantine.sendBlockConfirmation(conflict.encoded, honest.address)
            .request();

        await h.assert.dispute.committedWait({
            peersIndices: [honest.index],
            expectedCount: 1
        });
        const slashed = await h.channelManager.getOnChainSlashedParticipants(
            h.channelId
        );
        expect(slashed).to.include.members([
            conflict.author,
            conflict.coSigner
        ]);
        expect(slashed).to.not.include(honest.address);
        await h.dispute.resolveDisputeWait({ forkId });
    });

    it("wrong genesis → WrongGenesis, then BlockDoubleSign: the forger also signed the stored block 0", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1);
        const forkId = h.activeForkId!;

        // Peer 2 submits a competing block at height 0 with a wrong previousBlockHash.
        const maliciousPeerIndex = 2;
        await h.byzantine.submitWrongGenesisBlock(maliciousPeerIndex);

        await h.assert.dispute.initiatedAndCommitedWait();
        const forger = h.getPeer(maliciousPeerIndex).address;
        for (const index of [0, 1])
            expect(
                await h
                    .control(h.getPeer(index))
                    .query.getFraudProofTypes(forger)
                    .request()
            ).to.deep.equal(
                [
                    FraudProofType.WrongGenesis,
                    FraudProofType.BlockDoubleSign
                ].map((type) => String(toSolidityFraudProofType(type)))
            );

        await h.dispute.resolveDisputeWait({ forkId });
        await h.assert.sync.onlyHonestPeersInSync();
    });

    // the chain no longer judges block 0 once it holds the fork past genesis -> filing the proof would only revert
    it("wrong genesis after a snapshot moved the fork past genesis → the forger is cut and no wrong-genesis proof is built; it also signed the stored block 0, so the honest peers prove its double sign, dispute, and the chain slashes it alone", async function () {
        const h = TestSession.getHarness();
        const { forkId, blockZeroAuthor } = await stageChainPastGenesis(h, {
            blocks: 1
        });
        const maliciousPeerIndex = h.peers.find(
            (p) => p.address !== blockZeroAuthor
        )!.index;
        const forger = h.getPeer(maliciousPeerIndex);
        const honestPeerIndices = h.peers
            .filter((p) => p.index !== maliciousPeerIndex)
            .map((p) => p.index);
        const slashedBefore = await h.query.onChainSlashedParticipants();

        await h.byzantine.submitWrongGenesisBlock(maliciousPeerIndex, {
            forkId
        });

        // another author's block 0 against the stored one -> each honest peer cuts the forger
        for (const index of honestPeerIndices)
            await waitFor(
                () =>
                    h
                        .control(h.getPeer(index))
                        .query.isBlacklisted(forger.address)
                        .request(),
                h.event.protocolEventTimeoutMs()
            );
        h.contextApi.markMaliciousPeer({ maliciousPeerIndex });
        await h.assert.dispute.committedWait({
            peersIndices: honestPeerIndices,
            expectedCount: 1
        });
        for (const index of honestPeerIndices)
            expect(
                await h
                    .control(h.getPeer(index))
                    .query.getFraudProofType(forger.address)
                    .request()
            ).to.equal(
                String(toSolidityFraudProofType(FraudProofType.BlockDoubleSign))
            );
        expect(await h.query.onChainSlashedParticipants()).to.deep.equal([
            ...slashedBefore,
            forger.address
        ]);
        await h.dispute.resolveDisputeWait({ forkId });
    });

    it("unexpected next leader → BlockInvalidStateTransition", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 3);
        const forkId = h.activeForkId!;

        const maliciousPeerIndex = 1; // NOT the expected next leader
        await h.byzantine.submitUnexpectedNextLeaderBlock(maliciousPeerIndex);

        await h.assert.dispute.initiatedAndCommitedWait();
        await h.assert.storage.honestPeersStoredFraudProof({
            fraudProofType: FraudProofType.BlockInvalidStateTransition,
            maliciousPeerIndex
        });

        await h.dispute.resolveDisputeWait({ forkId });
        await h.assert.sync.onlyHonestPeersInSync();
    });

    it("invalid timestamp → InvalidTimestamp", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        const forkId = h.activeForkId!;

        // Peer 2 submits a block with a timestamp before the previous block's
        // timestamp → objectiveInvalidTimestampDetected → InvalidTimestamp.
        const maliciousPeerIndex = 2;
        await h.byzantine.submitInvalidTimestampBlock(maliciousPeerIndex);

        await h.assert.dispute.initiatedAndCommitedWait();
        await h.assert.storage.honestPeersStoredFraudProof({
            fraudProofType: FraudProofType.InvalidTimestamp,
            maliciousPeerIndex
        });

        await h.dispute.resolveDisputeWait({ forkId });
        await h.assert.sync.onlyHonestPeersInSync();
    });

    it("broken inbound chain → BlockInvalidStateTransition", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        const forkId = h.activeForkId!;

        // Peer 2 submits a block that includes a messageBlock whose
        // previousBlockHash does not chain from the stored inbound state
        // → findBrokenInboundMessageChainBlock fires after validateBlockConfirmation
        // succeeds → invalidStateTransitionDetected → BlockInvalidStateTransition.
        const maliciousPeerIndex = 2;
        await h.byzantine.submitBrokenInboundChainBlock(maliciousPeerIndex);

        await h.assert.dispute.initiatedAndCommitedWait();
        await h.assert.storage.honestPeersStoredFraudProof({
            fraudProofType: FraudProofType.BlockInvalidStateTransition,
            maliciousPeerIndex
        });

        await h.dispute.resolveDisputeWait({ forkId });
        await h.assert.sync.onlyHonestPeersInSync();
    });

    it("forged inbound message → ForgedInboundMessageBlock", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        const forkId = h.activeForkId!;

        // Peer 2 submits a block that contains a fabricated inbound message
        // block that was never actually sent by any peer
        // → detectForgedInboundMessageBlock fires → forgedInboundMessageBlockDetected
        // → ForgedInboundMessageBlock.
        const maliciousPeerIndex = 2;
        await h.byzantine.submitForgedInboundMessageBlock(maliciousPeerIndex);

        await h.assert.dispute.initiatedAndCommitedWait();
        await h.assert.storage.honestPeersStoredFraudProof({
            fraudProofType: FraudProofType.ForgedInboundMessageBlock,
            maliciousPeerIndex
        });

        await h.dispute.resolveDisputeWait({ forkId });
        await h.assert.sync.onlyHonestPeersInSync();
    });

    it("applyTransaction failure → BlockInvalidStateTransition", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        const forkId = h.activeForkId!;

        // Peer 2 submits a block whose transaction body is malformed data that
        // the contract rejects; applyTransaction returns success=false
        // → invalidStateTransitionDetected → BlockInvalidStateTransition.
        const maliciousPeerIndex = 2;
        await h.byzantine.submitInvalidTransactionDataBlock(maliciousPeerIndex);

        await h.assert.dispute.initiatedAndCommitedWait();
        await h.assert.storage.honestPeersStoredFraudProof({
            fraudProofType: FraudProofType.BlockInvalidStateTransition,
            maliciousPeerIndex
        });

        await h.dispute.resolveDisputeWait({ forkId });
        await h.assert.sync.onlyHonestPeersInSync();
    });

    it("stateSnapshotHash mismatch → BlockInvalidStateTransition", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        const forkId = h.activeForkId!;

        // Peer 2 submits a block with a valid transaction but a wrong
        // stateSnapshotHash (ZeroHash).
        const maliciousPeerIndex = 2;
        const honestPeers = h.peers.filter(
            (p) => p.index !== maliciousPeerIndex
        );
        const honestSumsBefore = await Promise.all(
            honestPeers.map((p) => p.contractInstance.getSum())
        );
        const invalidBlock =
            await h.byzantine.submitInvalidStateTransitionBlock(
                maliciousPeerIndex
            );

        await h.assert.dispute.initiatedAndCommitedWait();
        await h.assert.storage.honestPeersStoredFraudProof({
            fraudProofType: FraudProofType.BlockInvalidStateTransition,
            maliciousPeerIndex
        });

        // Fraud-proof persistence happens inside validation, before the
        // onBlockConfirmation finally restores the VM. Wait for the processed
        // hook, which is emitted after that restoration, before reading state.
        await Promise.all(
            honestPeers.map((peer) =>
                h.event.waitForBlockConfirmationProcessed({
                    peerIndex: peer.index,
                    blockHash: invalidBlock.hash
                })
            )
        );

        // The block's add() executed on honest VMs before the snapshot-hash
        // check failed; the abort must have rolled the state back.
        for (let i = 0; i < honestPeers.length; i++) {
            expect(
                await honestPeers[i].contractInstance.getSum(),
                `Peer ${honestPeers[i].index} VM state not restored after rejected block`
            ).to.equal(honestSumsBefore[i]);
        }

        await h.assert.storage.storedDisputeConfirmationsWait();

        await h.dispute.resolveDisputeWait({ forkId });
        await h.assert.sync.onlyHonestPeersInSync();
    });
});
