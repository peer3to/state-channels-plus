// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { readMathPeer } from "./OffChainPromotionFixture";
import { Status } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, Type, tryDecodeCustomError } from "@/utils";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { id } from "ethers";

export async function assertPromotionDisputeStanding() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const { peer: newcomer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const publication = await h.rpcStub.holdSnapshotPostSend(newcomer.index);
    try {
        await h.transition.insertParticipantOffChain(newcomer.address, 5n, {
            waitForPeers: [0, 1, newcomer.index],
            waitForFinalization: true
        });
        const promoted = await readMathPeer(h, newcomer.index);
        expect(promoted.status).to.equal(Status.PARTICIPATING);
        expect(
            await h.channelManager.canParticipateInDisputes(
                h.channelId,
                newcomer.address
            )
        ).to.equal(false);
        const prepared = await h
            .control(newcomer)
            .dispute.constructDispute(h.activeForkId!)
            .request();
        let rejection: string | undefined;
        try {
            await h.channelManager
                .connect(newcomer.signer)
                .uploadDispute.staticCall(
                    Codec.decode(
                        prepared.encodedDisputeConfirmation,
                        Type.DisputeConfirmation
                    )
                );
        } catch (error) {
            rejection = tryDecodeCustomError(error)?.name;
        }
        expect(rejection).to.equal("ErrorCantParticipateInDispute");
        expect((await readMathPeer(h, newcomer.index)).status).to.equal(
            Status.PARTICIPATING
        );
        await h.transition.advanceState({
            count: 2,
            waitForPeers: [0, 1, newcomer.index],
            waitForFinalization: true
        });
        const beforePublication = await readMathPeer(h, newcomer.index);
        await publication.release();
        const snapshot = await h.transition.postSnapshotWait({
            peerIndex: newcomer.index
        });
        expect(snapshot?.snapshotData.participants).to.include(
            newcomer.address
        );
        expect(
            await h.channelManager.canParticipateInDisputes(
                h.channelId,
                newcomer.address
            )
        ).to.equal(true);
        expect(
            await h.channelManager.getOnChainThresholdSet(h.channelId)
        ).to.include(newcomer.address);
        const afterPublication = await readMathPeer(h, newcomer.index);
        expect(afterPublication.state.balances).to.deep.equal(
            beforePublication.state.balances
        );
        expect(afterPublication.status).to.equal(Status.PARTICIPATING);
        await h.transition.increment(1, {
            waitForPeers: [0, 1, newcomer.index],
            waitForFinalization: true
        });
        h.assert.dispute.noDisputes();
    } finally {
        await publication.release();
    }
}

/** Whether the peer signed a dispute of its fork, its own or a merged one. */
function hasSignedDispute(h: MathPeerTestHarness, peerIndex: number) {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm) =>
            sm.storage.disputes["ownDisputes"].get(sm.forkId)?.hasSigned ??
            false
    );
}

export async function assertUnpublishedPromotionTimeout() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const { peer: newcomer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const publication = await h.rpcStub.holdSnapshotPostSend(newcomer.index);
    for (const index of [0, 1])
        await h
            .control(h.getPeer(index))
            .stub.stubSuppressDisputeInitiation()
            .request();
    let restoreDelivery: (() => Promise<void>) | undefined;
    try {
        await h.transition.insertParticipantOffChain(newcomer.address, 5n, {
            waitForPeers: [0, 1, newcomer.index],
            waitForFinalization: true
        });
        if ((await h.query.getNextPeerToWrite()).index === newcomer.index)
            await h.transition.increment(1, {
                waitForPeers: [0, 1, newcomer.index],
                waitForFinalization: true
            });
        expect(
            await h.channelManager.canParticipateInDisputes(
                h.channelId,
                newcomer.address
            )
        ).to.equal(false);
        await h.control(newcomer).stub.observeDisputeParticipation().request();
        await waitFor(
            async () =>
                (
                    await h
                        .control(newcomer)
                        .stub.getDisputeParticipationObservation()
                        .request()
                ).refusals > 0,
            h.event.protocolEventTimeoutMs()
        );
        const observed = await h
            .control(newcomer)
            .stub.getDisputeParticipationObservation()
            .request();
        expect(observed.attempts).to.be.greaterThan(0);
        expect(observed.status).to.equal(Status.PARTICIPATING);
        expect(observed.disposed).to.equal(false);
        // the chain would refuse its dispute: it signed none and is not frozen
        expect(observed.didDispute).to.equal(false);
        expect(await hasSignedDispute(h, newcomer.index)).to.equal(false);
        const hasAcceptedDispute = await h.execOnHost(
            h.getPeer(newcomer.index),
            // waits for the dispute mutex a refused attempt must release
            (sm) => sm.disputeManager.hasAcceptedDispute(sm.forkId)
        );
        expect(hasAcceptedDispute).to.equal(false);
        // After the live arrival window, recover the next ordinary authored block
        // through verified sync, whose timestamp policy accepts proven history.
        restoreDelivery = await h.rpcStub.dropNetworkConfirmations(
            newcomer.index
        );
        const author = await h.query.getNextPeerToWrite();
        const before = await readMathPeer(h, newcomer.index);
        await h.transition.increment(1, {
            waitForPeers: [author.index],
            waitForFinalization: false
        });
        const next = await h
            .control(author)
            .query.getLatestBlockBundle(h.activeForkId!)
            .request();
        if (!next) throw new Error("Expected a resumed author block");
        const synced = await h
            .control(newcomer)
            .spectate.sync(author.address, h.activeForkId!, next.height)
            .request({ timeoutMs: h.event.hostExecTimeoutMs() });
        expect(synced).to.equal(true);
        const after = await readMathPeer(h, newcomer.index);
        expect(after.height).to.equal(before.height + 1);
        expect(after.status).to.equal(Status.PARTICIPATING);
        expect(
            (
                await h
                    .control(newcomer)
                    .stub.getDisputeParticipationObservation()
                    .request()
            ).disposed
        ).to.equal(false);
    } finally {
        if (restoreDelivery) await restoreDelivery();
        await h
            .control(newcomer)
            .stub.restoreDisputeParticipationObservation()
            .request();
        for (const index of [0, 1])
            await h
                .control(h.getPeer(index))
                .stub.restoreDisputeInitiation()
                .request();
        await publication.release();
    }
}

/**
 * A participant inserted off chain, whose snapshot is not posted, holds the
 * fraud proof of a double sign: the chain takes proofs from any sender, so it
 * sends the proof alone, signs no dispute and goes on with the fork. The
 * other participants dispute nothing.
 */
export async function assertUnpublishedPromotionSendsProofAlone() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 1, { maxChannelParticipants: 4 });
    const { peer: newcomer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const publication = await h.rpcStub.holdSnapshotPostSend(newcomer.index);
    await h.dispute.suppressDisputeInitiation([0, 1, 2]);
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    try {
        await h.transition.insertParticipantOffChain(newcomer.address, 5n, {
            waitForPeers: [0, 1, 2, newcomer.index],
            waitForFinalization: true
        });
        const uploads = await h.rpcStub.recordDisputeSubmissions(
            newcomer.index,
            { forward: true }
        );
        const cheater = h.getPeer(0);
        await h.byzantine.submitDoubleSignBlock(cheater.index);
        await waitFor(
            async () =>
                (
                    await h
                        .control(newcomer)
                        .query.getOnChainSlashedParticipants()
                        .request()
                ).includes(cheater.address),
            h.event.protocolEventTimeoutMs()
        );

        expect(await uploads.submissions()).to.deep.equal([]);
        // the slash asks for a dispute again, and that attempt releases too
        await waitFor(
            async () =>
                !(await h.execOnHost(h.getPeer(newcomer.index), (sm) =>
                    sm.storage.disputes.didIDispute(sm.forkId)
                )),
            h.event.protocolEventTimeoutMs()
        );
        expect(await hasSignedDispute(h, newcomer.index)).to.equal(false);
        await uploads.restore();
    } finally {
        await publication.release();
    }
}

/**
 * A participant inserted off chain, whose snapshot is not posted, challenges
 * a reduced result that differs from its own computation: the chain does not
 * list it and refuses the real challenge, and the participant, still seated
 * by its local state, keeps its role. Every reduction is held, and one honest
 * participant does not dispute, so the window stays open.
 */
export async function assertRefusedReductionChallengeKeepsRole(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 1, { maxChannelParticipants: 4 });
    const { peer: newcomer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const publication = await h.rpcStub.holdSnapshotPostSend(newcomer.index);
    try {
        await h.transition.insertParticipantOffChain(newcomer.address, 5n, {
            waitForPeers: [0, 1, 2, newcomer.index],
            waitForFinalization: true
        });
        for (const { index } of h.peers)
            await h.rpcStub.holdReductionRace(index);
        await h.dispute.suppressDisputeInitiation([2, newcomer.index]);
        await h.byzantine.submitInvalidStateTransitionBlock(1);
        await h.assert.dispute.committedWait({
            peersIndices: [newcomer.index],
            expectedCount: 1
        });
        expect(
            await h.channelManager.canParticipateInDisputes(
                h.channelId,
                newcomer.address
            ),
            "premise - the chain does not list the participant"
        ).to.equal(false);

        const refusal = await h.execOnHost(
            h.getPeer(newcomer.index),
            async (sm, { reducedForkId }) => {
                const { disputeManager } = sm;
                const endIneligible = disputeManager.endIneligible;
                const refused = new Promise<string>((resolve) => {
                    disputeManager.endIneligible = async (ineligible) => {
                        disputeManager.endIneligible = endIneligible;
                        try {
                            await endIneligible.call(
                                disputeManager,
                                ineligible
                            );
                        } finally {
                            resolve(ineligible.message);
                        }
                    };
                });
                await sm.eventHandler["validateDisputeReductionAndChallenge"](
                    sm.forkId,
                    reducedForkId
                );
                return refused;
            },
            { reducedForkId: id("another reduced fork") as ForkId }
        );
        expect(refusal).to.include("ErrorCantParticipateInDispute");
        expect((await readMathPeer(h, newcomer.index)).status).to.equal(
            Status.PARTICIPATING
        );
        expect(newcomer.eventSpies.onLeftChannel?.called ?? false).to.equal(
            false
        );
        expect(newcomer.eventSpies.onAbort?.called ?? false).to.equal(false);
    } finally {
        await publication.release();
    }
}
