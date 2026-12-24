// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import * as factory from "../factory";
import { signBlockVariant } from "./QueueAdmissionFixture";
import { Block } from "@/models";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import { Codec, Type } from "@/utils";
import { stageUnreducedWindowPayload } from "@test/fixtures/QueueDrainStaging";
import { MathTestSession } from "@test/harness";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

export async function assertIndependentNetworkAllowances(
    validVariants = false
) {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 0, { maxChannelParticipants: 3 });
    const { leader, observer, authored } =
        await h.transition.authorNextBlockOffWireWait();
    await h.control(leader).stub.restoreBroadcast().request();
    const badSource = h.peers.find(
        (peer) => peer.index !== leader.index && peer.index !== observer.index
    )!;
    const hold = await h.rpcStub.holdBlockWork(observer.index, "queueDequeue");
    const confirmation = Codec.decode(
        authored.encodedBlockConfirmation,
        Type.BlockConfirmation
    );
    const malformedValues = [
        "0x" + "00".repeat(64) + "1b",
        "0x" + "00".repeat(64) + "ff",
        "0x" + "00".repeat(63) + "011b"
    ];
    const wallet = h.signerFor(slotAccountIndex(badSource.index));
    expect(wallet.address).to.equal(badSource.address);
    const badValues = validVariants
        ? Array.from({ length: 8 }, (_, index) =>
              signBlockVariant(wallet, authored.hash, index)
          )
        : malformedValues;
    const encodedBad = String(
        Codec.encode(
            { signedBlock: confirmation.signedBlock, signatures: badValues },
            Type.BlockConfirmation
        )
    );
    const validSignatures = await Promise.all(
        h.peers.map((peer) =>
            peer.signer.signMessage(ethers.getBytes(authored.hash))
        )
    );
    const encodedGood = String(
        Codec.encode(
            {
                signedBlock: confirmation.signedBlock,
                signatures: validSignatures
            },
            Type.BlockConfirmation
        )
    );
    const send = (peer: typeof leader, encoded: string) =>
        h
            .control(peer)
            .byzantine.sendBlockConfirmation(encoded, observer.address)
            .request();
    const readRetention = () =>
        h.control(observer).query.getQueuedRetention(authored.hash).request();
    await h
        .control(observer)
        .stub.observeAdmission({ source: badSource.address })
        .request();
    try {
        if (validVariants) {
            // the bad source's own signature is held before its variants
            // arrive: they are another signature of a held signer
            await send(badSource, encodedGood);
            await hold.waitUntilEntered();
            await send(leader, encodedGood);
            await waitFor(
                async () => (await readRetention())?.sourceCount === 2
            );
            await send(badSource, encodedBad);
            await waitFor(
                async () =>
                    (
                        await h
                            .control(observer)
                            .stub.getAdmissionObservation()
                            .request()
                    ).completedIntakes >= 2
            );
        } else {
            await send(badSource, encodedBad);
            await hold.waitUntilEntered();
            await send(badSource, encodedGood);
            await send(leader, encodedGood);
            await waitFor(
                async () => (await readRetention())?.sourceCount === 2
            );
        }
        const retained = await readRetention();
        expect(retained?.perSource).to.have.deep.members([
            { source: badSource.address, count: 3 },
            { source: leader.address, count: 3 }
        ]);
        // the variants add no value: the author's, the observer's and the
        // bad source's own signature
        expect(retained?.retainedSignatures).to.equal(validVariants ? 3 : 5);
        expect(
            Number(await h.channelManager.getMaxChannelParticipants())
        ).to.equal(3);
        expect(retained?.maxChannelParticipants).to.equal(3);
        await hold.release();
        const expected = validSignatures.filter(
            (signature) =>
                ethers.verifyMessage(
                    ethers.getBytes(authored.hash),
                    signature
                ) !== leader.address
        );
        // on timeout fall through -> the members assertion names what is missing
        await waitFor(async () => {
            const block = await h
                .control(observer)
                .query.getBlockByHash(authored.hash)
                .request();
            return expected.every((signature) =>
                block?.confirmationSignatures.includes(signature)
            );
        }).catch(() => undefined);
        const stored = await h
            .control(observer)
            .query.getBlockByHash(authored.hash)
            .request();
        expect(stored?.author).to.equal(leader.address);
        expect(
            stored?.confirmationSignatures,
            "exactly each signer's own signature"
        ).to.have.members(expected);
        for (const value of badValues)
            expect(stored?.confirmationSignatures).not.to.include(value);
        // Malformed values blacklist their supplier and nonce variants are
        // double signatures by its key: no honest supplier overflows.
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(badSource.address)
                .request()
        ).to.equal(true);
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(leader.address)
                .request()
        ).to.equal(false);
        await waitFor(
            async () =>
                (await h
                    .control(observer)
                    .query.getQueuedRetention(authored.hash)
                    .request()) === null
        );
        h.assert.dispute.noDisputes();
    } finally {
        await hold.release();
        await h.control(observer).stub.restoreAdmissionObservation().request();
    }
}

export async function assertStoredMalformedNetworkCopy() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 1, { maxChannelParticipants: 3 });
    const observer = h.getPeer(0),
        source = h.getPeer(1);
    const before = await h
        .control(observer)
        .query.getLatestBlockBundle(h.activeForkId!)
        .request();
    if (!before) throw new Error("Expected a committed block");
    const confirmation = Codec.decode(
        before.encodedBlockConfirmation,
        Type.BlockConfirmation
    );
    const malformed = "0x" + "00".repeat(64) + "ff";
    const encodedBlockConfirmation = String(
        Codec.encode(
            {
                signedBlock: confirmation.signedBlock,
                signatures: [malformed, ...confirmation.signatures]
            },
            Type.BlockConfirmation
        )
    );
    await h
        .control(source)
        .byzantine.sendBlockConfirmation(
            encodedBlockConfirmation,
            observer.address
        )
        .request();
    await waitFor(
        async () =>
            await h
                .control(observer)
                .query.isBlacklisted(source.address)
                .request()
    );
    const after = await h
        .control(observer)
        .query.getBlockByHash(before.hash)
        .request();
    expect(after?.hash).to.equal(before.hash);
    expect(after?.height).to.equal(before.height);
    expect(after?.confirmationSignatures).to.have.members(
        before.confirmationSignatures
    );
    expect(after?.confirmationSignatures).not.to.include(malformed);
    expect(
        await h
            .control(observer)
            .query.isBlacklisted(h.getPeer(2).address)
            .request()
    ).to.equal(false);
    h.assert.dispute.noDisputes();
}

/**
 * A spectator whose own initial sync is held at its application step stays
 * OPENED and sends participant 0 a block. Participant 0's intake gate finds
 * the sender absent and syncs from it for the block's height; the spectator
 * answers at once that it is still syncing, which fails that height: it is
 * blacklisted with no strike and no block is queued. Participant 0 does not
 * abort.
 */
export async function assertSyncingAbsentSenderBlacklisted() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1);
    const observer = h.getPeer(0);
    const spectator = await h.join.createSpectatorPeer();
    const sync = await h.rpcStub.holdSpectateSyncApplication(spectator.index);
    try {
        await h.join.connectSpectator(spectator);
        await waitFor(
            async () => (await sync.entered()) > 0,
            h.event.protocolEventTimeoutMs()
        );
        expect(await h.control(spectator).query.getStatus().request()).to.equal(
            Status.OPENED
        );
        const block = await h.byzantine.craftUnbackedFutureBlockConfirmation(
            1,
            h.activeForkId!,
            5
        );
        await h
            .control(observer)
            .stub.observeAdmission({ source: spectator.address })
            .request();
        await h
            .control(spectator)
            .byzantine.sendBlockConfirmation(
                block.encodedBlockConfirmation,
                observer.address
            )
            .request();
        await waitFor(
            async () =>
                (
                    await h
                        .control(observer)
                        .stub.getAdmissionObservation()
                        .request()
                ).completedIntakes === 1
        );
        const observation = await h
            .control(observer)
            .stub.getAdmissionObservation()
            .request();
        expect({
            syncRequests: observation.syncRequests,
            completedSyncs: observation.completedSyncs,
            provenSources: observation.provenSources,
            networkEntries: observation.networkEntries
        }).to.deep.equal({
            syncRequests: 1,
            completedSyncs: 1,
            provenSources: 0,
            networkEntries: 0
        });
        expect(
            await h.control(observer).query.isBlockQueued(block.hash).request()
        ).to.equal(false);
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(spectator.address)
                .request()
        ).to.equal(true);
        expect(
            await h
                .control(observer)
                .query.getStrikes(spectator.address)
                .request()
        ).to.equal(0);
        expect(await h.control(observer).query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
        expect(observer.eventSpies.onAbort?.called ?? false).to.equal(false);
    } finally {
        await h.control(observer).stub.restoreAdmissionObservation().request();
        await sync.release();
    }
}

export async function assertOutsiderProofDoesNotAdmitCopy(
    mode: "success" | "busy" | "failure" | "invalid" = "success"
) {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const { peer: outsider } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const observer = h.getPeer(0);
    const stored = await h
        .control(outsider)
        .query.getLatestBlockBundle(h.activeForkId!)
        .request();
    if (!stored) throw new Error("Expected a verified spectator block");
    const encodedBlockConfirmation =
        mode === "failure"
            ? await factory.buildAndEncodeBlock(h.getPeer(1).signer, {
                  header: {
                      channelId: h.channelId,
                      forkId: h.activeForkId!,
                      transactionCnt: stored.height + 20,
                      participant: h.getPeer(1).address
                  }
              })
            : // a block the observer does not hold (only those need a proof): the outsider's own block at the stored height
              (
                  await h.byzantine.craftUnbackedFutureBlockConfirmation(
                      outsider.index,
                      h.activeForkId!,
                      stored.height
                  )
              ).encodedBlockConfirmation;
    const block = Block.fromBlockConfirmation(
        Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
    );
    await h
        .control(observer)
        .stub.observeAdmission({ source: outsider.address })
        .request();
    // the outsider answers with bytes that are no sync payload -> the sync
    // itself rejects the sender's data
    if (mode === "invalid")
        await h.control(outsider).stub.stubSpectatePayload("0x1234").request();
    await h.control(outsider).stub.holdSpectateResponses().request();
    const ordinarySync =
        mode === "busy"
            ? h
                  .control(observer)
                  .spectate.sync(
                      outsider.address,
                      h.activeForkId!,
                      stored.height
                  )
                  .request({ timeoutMs: h.event.hostExecTimeoutMs() })
            : undefined;
    try {
        if (ordinarySync)
            await waitFor(
                async () =>
                    (await h
                        .control(outsider)
                        .stub.getHeldSpectateResponseCount()
                        .request()) === 1
            );
        await h
            .control(outsider)
            .byzantine.sendBlockConfirmation(
                encodedBlockConfirmation,
                observer.address
            )
            .request();
        // concurrent syncs run independently: the intake asks for its own
        const askedSyncs = ordinarySync ? 2 : 1;
        if (mode !== "failure") {
            await waitFor(
                async () =>
                    (await h
                        .control(outsider)
                        .stub.getHeldSpectateResponseCount()
                        .request()) === askedSyncs
            );
        }

        if (mode === "failure")
            await waitFor(
                async () =>
                    (
                        await h
                            .control(observer)
                            .stub.getAdmissionObservation()
                            .request()
                    ).completedIntakes === 1
            );
        else if (mode === "success" || mode === "busy")
            expect(
                (
                    await h
                        .control(observer)
                        .stub.getAdmissionObservation()
                        .request()
                ).completedIntakes
            ).to.equal(0);
        expect(
            await h
                .control(observer)
                .query.getQueuedRetention(block.hash)
                .request()
        ).to.equal(null);
        expect(
            (await h.control(observer).stub.getAdmissionObservation().request())
                .syncRequests
        ).to.equal(askedSyncs);
        await h.control(outsider).stub.releaseSpectateResponses().request();
        await waitFor(
            async () =>
                (
                    await h
                        .control(observer)
                        .stub.getAdmissionObservation()
                        .request()
                ).completedIntakes === 1
        );
        if (ordinarySync) await ordinarySync;
        // a verified sync proves the block's fork, not that the outsider is
        // a participant: its block is still refused
        if (mode === "success" || mode === "invalid")
            expect(
                (
                    await h
                        .control(observer)
                        .stub.getAdmissionObservation()
                        .request()
                ).provenSources
            ).to.equal(mode === "success" ? 1 : 0);
        expect(
            await h
                .control(observer)
                .query.getQueuedRetention(block.hash)
                .request()
        ).to.equal(null);
        expect(
            (await h.control(observer).stub.getAdmissionObservation().request())
                .networkEntries
        ).to.equal(0);
        // a valid sync that leaves the sender absent is a verdict, and so is
        // an invalid payload; a failed request is only the counted close the
        // sync already made
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(outsider.address)
                .request()
        ).to.equal(mode !== "failure");
        if (mode === "failure")
            expect(
                await h
                    .control(observer)
                    .query.getStrikes(outsider.address)
                    .request()
            ).to.equal(1);
        expect(
            await h
                .control(observer)
                .query.getSourceEligibility(outsider.address)
                .request()
        ).to.equal(SourceEligibility.ABSENT);
        if (mode === "failure")
            expect(
                await h
                    .control(observer)
                    .query.getBlockByHash(block.hash)
                    .request()
            ).to.equal(null);
        else
            expect(
                (
                    await h
                        .control(observer)
                        .query.getBlockByHash(stored.hash)
                        .request()
                )?.hash
            ).to.equal(stored.hash);
        h.assert.dispute.noDisputes();
    } finally {
        await h.control(outsider).stub.releaseSpectateResponses().request();
        await ordinarySync;
        if (mode === "invalid")
            await h
                .control(outsider)
                .stub.restoreSpectateStaleProof()
                .request();
        await h.control(observer).stub.restoreAdmissionObservation().request();
    }
}

/**
 * A synced spectator, absent from the channel's membership and unaware of the
 * dispute (it would abort on it), gossips peer 0 a block on the successor fork of a dispute window no participant reduces,
 * and answers peer 0's sync with peer 1's real payload, which proves that
 * fork only through the unreduced window. Returns peer 0's state once that
 * intake ended, inside the window's kill period.
 */
export async function stageAbsentGossipAcrossUnreducedWindow() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const { peer: outsider } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const observer = h.getPeer(0);
    const forkId = h.activeForkId!;
    await h.rpcStub.holdDisputeCommittedEvents(outsider.index, {
        passFirst: false
    });
    const encodedBlock = await stageUnreducedWindowPayload(h, outsider.index);
    const intake = async () => {
        const observation = await h
            .control(observer)
            .stub.getAdmissionObservation()
            .request();
        return {
            completedIntakes: observation.completedIntakes,
            completedSyncs: observation.completedSyncs,
            networkEntries: observation.networkEntries,
            outsiderRequests: await h
                .control(outsider)
                .stub.getSpectateRequestCount()
                .request(),
            outsiderBlacklisted: await h
                .control(observer)
                .query.isBlacklisted(outsider.address)
                .request(),
            eligibility: await h
                .control(observer)
                .query.getSourceEligibility(outsider.address)
                .request()
        };
    };
    await h
        .control(observer)
        .stub.observeAdmission({ source: outsider.address })
        .request();
    try {
        expect(
            await h
                .control(observer)
                .query.getSourceEligibility(outsider.address)
                .request()
        ).to.equal(SourceEligibility.ABSENT);
        await h
            .control(outsider)
            .byzantine.sendBlockConfirmation(encodedBlock, observer.address)
            .request();
        await waitFor(
            async () => (await intake()).completedIntakes === 1,
            h.event.protocolEventTimeoutMs()
        );
        return {
            isKillPeriodOpen: !(await h.query.killPeriod(forkId)).isExpired,
            ...(await intake())
        };
    } finally {
        await h.control(observer).stub.restoreAdmissionObservation().request();
    }
}

export async function assertPendingJoinAdmission(dropEvent: boolean) {
    const h = MathTestSession.getHarness();
    const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
    const observer = h.getPeer(0),
        joiner = prepared.joiner;
    const block = await h
        .control(observer)
        .query.getLatestBlockBundle(h.activeForkId!)
        .request();
    if (!block) throw new Error("Expected a committed block");
    const dropped = dropEvent
        ? await h.rpcStub.dropInboundMessageLogs(observer.index)
        : undefined;
    try {
        expect(
            await h
                .control(observer)
                .query.getSourceEligibility(joiner.address)
                .request()
        ).to.equal(SourceEligibility.ABSENT);
        await h.control(observer).stub.observeAdmission().request();
        await joiner.p2pInstance.p2pSigner.joinChannel(
            prepared.confirmation,
            prepared.expectedSnapshotHash,
            prepared.expectedForkId
        );
        if (dropped) await dropped.waitUntilDropped();
        else
            await waitFor(
                async () =>
                    (await h
                        .control(observer)
                        .query.getSourceEligibility(joiner.address)
                        .request()) === SourceEligibility.ELIGIBLE
            );
        expect(
            (await h
                .control(observer)
                .query.getSourceEligibility(joiner.address)
                .request()) === SourceEligibility.ELIGIBLE
        ).to.equal(!dropEvent);
        const validation = await h.rpcStub.holdBlockWork(
            observer.index,
            "confirmationValidation"
        );
        try {
            await h
                .control(joiner)
                .byzantine.sendBlockConfirmation(
                    block.encodedBlockConfirmation,
                    observer.address
                )
                .request();
            await validation.waitUntilEntered();
            // Reaching held validation proves this stored copy passed source admission.
            const thresholdSet = await h.execOnHost(observer, (sm) =>
                sm.stateChannelManagerContract.getOnChainThresholdSet(
                    sm.channelId
                )
            );
            expect(thresholdSet).to.include(joiner.address);
            expect(
                await h
                    .control(observer)
                    .query.getQueuedRetention(block.hash)
                    .request()
            ).to.equal(null);
            expect(
                (await h
                    .control(observer)
                    .query.getSourceEligibility(joiner.address)
                    .request()) === SourceEligibility.ELIGIBLE
            ).to.equal(true);
            expect(
                (
                    await h
                        .control(observer)
                        .stub.getAdmissionObservation()
                        .request()
                ).chainReads
            ).to.equal(dropEvent ? 1 : 0);
            expect(
                (
                    await h
                        .control(observer)
                        .stub.getAdmissionObservation()
                        .request()
                ).syncRequests
            ).to.equal(0);
            expect(
                await h
                    .control(observer)
                    .query.isBlacklisted(joiner.address)
                    .request()
            ).to.equal(false);
        } finally {
            await validation.release();
        }
    } finally {
        await dropped?.release();
        await h.control(observer).stub.restoreAdmissionObservation().request();
    }
}

/**
 * Repeated copies of a stored block above the final point reach the
 * observer from one eligible source (over the network or by direct ingest)
 * while the first copy's merge is held. The block already holds the
 * source's own signature. The first copy fills the source's quota with
 * distinct eligible signers: the author's signature and a confirmation of
 * every other participant (one value per participant, the channel's
 * maximum), among them the signature the block lacks: exactly that
 * signature is added and every held one keeps its bytes. The other copy
 * carries valid signature variants of the source: none is added, the
 * source's held signature bytes stay, and the source is blacklisted for the
 * double signature.
 */
export async function assertStoredCopyQuota(network: boolean) {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 0, { maxChannelParticipants: 3 });
    // peer 2 signs nothing: block one stays above the final point, where late
    // confirmations still merge (at or below it they add nothing)
    await h.network.blacklistAndDisconnectPeer(2);
    await h.transition.advanceState({ count: 1, waitForPeers: [0, 1] });
    const observer = h.getPeer(0),
        source = h.getPeer(1),
        silent = h.getPeer(2);
    const control = h.control(observer);
    const block = await control.query
        .getLatestBlockBundle(h.activeForkId!)
        .request();
    if (!block) throw new Error("Expected stored block");
    const hashBytes = ethers.getBytes(block.hash);
    const wallet = h.signerFor(slotAccountIndex(source.index));
    const sourceSignature = wallet.signMessageSync(hashBytes);
    const silentSignature = h
        .signerFor(slotAccountIndex(silent.index))
        .signMessageSync(hashBytes);
    // every participant but the author confirms: with the author's
    // signature, one distinct eligible value per participant
    const quota = [observer, source, silent]
        .filter((peer) => peer.address !== block.author)
        .map((peer) =>
            h.signerFor(slotAccountIndex(peer.index)).signMessageSync(hashBytes)
        );
    expect(
        quota.length + 1,
        "premise - the copy fills the source's quota"
    ).to.equal(
        await h.execOnHost(
            observer,
            (sm) => sm.storage.queues.maxChannelParticipants
        )
    );
    // the observer holds the source's own signature (as the author or a
    // confirmation) and no queued copy of the block
    const readHeld = async () =>
        (await control.query.getBlockByHash(block.hash).request())!;
    const isSourceHeld = async () => {
        const held = await readHeld();
        return (
            held.author === source.address ||
            held.confirmationSignatures.includes(sourceSignature)
        );
    };
    await waitFor(isSourceHeld);
    await waitFor(
        async () =>
            (await control.query.getQueuedRetention(block.hash).request()) ===
            null
    );
    const before = (await readHeld()).confirmationSignatures;
    expect(before, "premise - the silent signer is missing").not.to.include(
        silentSignature
    );
    const variants = Array.from({ length: 13 }, (_, index) =>
        signBlockVariant(wallet, block.hash, index)
    );
    for (const signature of variants)
        expect(ethers.verifyMessage(hashBytes, signature)).to.equal(
            source.address
        );
    const confirmation = Codec.decode(
        block.encodedBlockConfirmation,
        Type.BlockConfirmation
    );
    const hold = await h.rpcStub.holdBlockWork(
        observer.index,
        "confirmationValidation"
    );
    await control.stub.observeAdmission({ source: source.address }).request();
    await control.stub.recordStoredMerges().request();
    let delivered = 0;
    const deliver = async (signatures: string[]) => {
        const encodedBlockConfirmation = String(
            Codec.encode(
                { signedBlock: confirmation.signedBlock, signatures },
                Type.BlockConfirmation
            )
        );
        if (network)
            await h
                .control(source)
                .byzantine.sendBlockConfirmation(
                    encodedBlockConfirmation,
                    observer.address
                )
                .request();
        else
            await control.transition
                .ingestBlockConfirmation(encodedBlockConfirmation, {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: source.address
                })
                .request();
        delivered++;
        await waitFor(
            async () =>
                (await control.stub.getAdmissionObservation().request())
                    .completedIntakes >= delivered
        );
    };
    try {
        // the source sends its full quota first: the variants blacklist
        // it, which ends its connection
        await deliver(quota);
        await hold.waitUntilEntered();
        await deliver(variants);
        await hold.release();
        // each copy merges in its own task
        await waitFor(
            async () =>
                (await control.stub.getStoredMergeRecords().request()).filter(
                    (record) => record.blockHash === block.hash
                ).length >= 2
        );
        const merges = await control.stub.getStoredMergeRecords().request();
        expect(merges).to.deep.include({
            blockHash: block.hash,
            result: "BROADCAST"
        });
        expect(merges).to.deep.include({
            blockHash: block.hash,
            result: "DUPLICATE"
        });
        const after = await readHeld();
        expect(after.height).to.equal(block.height);
        expect(
            after.confirmationSignatures,
            "the held signatures keep their bytes and only the missing one is added"
        ).to.have.members([...before, silentSignature]);
        expect(quota).to.include(silentSignature);
        expect(
            await control.query.isBlacklisted(source.address).request()
        ).to.equal(true);
    } finally {
        await hold.release();
        await control.stub.restoreStoredMergeRecording().request();
        await control.stub.restoreAdmissionObservation().request();
    }
}

/**
 * One network copy of a held block above the final point: valid signature
 * variants of its source fill the copy's bound, and the one signature the
 * block lacks comes after them. Returns the merge result and the block's
 * confirmation signatures before and after.
 */
export async function mergeStoredCopyPastItsBound() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 0, { maxChannelParticipants: 3 });
    // peer 2 signs nothing: block one stays above the final point, where late
    // confirmations still merge
    await h.network.blacklistAndDisconnectPeer(2);
    await h.transition.advanceState({ count: 1, waitForPeers: [0, 1] });
    const control = h.control(h.getPeer(0));
    const readHeld = async () =>
        (await control.query.getLatestBlockBundle(h.activeForkId!).request())!;
    // the author's signature and the other connected peer's confirmation
    await waitFor(
        async () => (await readHeld()).confirmationSignatures.length === 1
    );
    const block = await readHeld();
    const source = h.getPeer(1);
    const signerOf = (index: number) => h.signerFor(slotAccountIndex(index));
    const { signedBlock } = Codec.decode(
        block.encodedBlockConfirmation,
        Type.BlockConfirmation
    );
    const lacking = signerOf(2).signMessageSync(ethers.getBytes(block.hash));
    const bound = 2;
    await control.stub.recordStoredMerges().request();
    try {
        await control.transition
            .ingestBlockConfirmation(
                String(
                    Codec.encode(
                        {
                            signedBlock,
                            signatures: [
                                ...Array.from({ length: bound }, (_, index) =>
                                    signBlockVariant(
                                        signerOf(source.index),
                                        block.hash,
                                        index
                                    )
                                ),
                                lacking
                            ]
                        },
                        Type.BlockConfirmation
                    )
                ),
                { origin: BlockOrigin.NETWORK, senderAddress: source.address }
            )
            .request();
        const results = async () =>
            (await control.stub.getStoredMergeRecords().request())
                .filter((record) => record.blockHash === block.hash)
                .map((record) => record.result);
        await waitFor(async () => (await results()).length > 0);
        return {
            results: await results(),
            lacking,
            before: block.confirmationSignatures,
            after: (await readHeld()).confirmationSignatures
        };
    } finally {
        await control.stub.restoreStoredMergeRecording().request();
    }
}
