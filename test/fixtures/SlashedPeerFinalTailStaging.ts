// @spec-test-coverage-ignore: staging for the slashed peer that lacks a threshold-final dispute's latest state
import { latestProofBlock } from "./DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { FraudProofType } from "@/types/sol-enums";
import type { ForkId } from "@/types/types";
import type { SubmittedFinalDispute } from "@test/harness/actions/DisputeOrchestrator";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * Four participants, no writer-timeout checks. The latest block's author
 * double-signs its block (it authored one and is not the next writer); the
 * honest peers store the double-sign proof, their own disputes held. The
 * double signer is then isolated, the honest peers author one more block
 * it never receives, and an honest peer submits the stored proof alone: the
 * double signer is slashed and leaves the threshold set. The final author's
 * dispute, co-signed by the honest threshold, then ends at that block.
 * `beforeFinal` runs right before it. Returns once the final dispute is on
 * chain; the event counts start right before it.
 */
export async function stageFinalDisputeOverTailTheSlashedPeerLacks(
    h: MathPeerTestHarness,
    beforeFinal?: (slashed: Peer) => Promise<unknown>
) {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    const forkId = h.activeForkId!;
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const latest = await h
        .control(h.getPeer(0))
        .query.getLatestBlockBundle(forkId)
        .request();
    const slashed = h.peers.find((peer) => peer.address === latest!.author)!;
    const honest = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== slashed.index);
    await h.dispute.suppressDisputeInitiation(honest);

    await h.byzantine.submitDoubleSignBlock(slashed.index, { forkId });
    await h.eventCountsBarrier.waitFor(
        async () => {
            try {
                await h.assert.storage.honestPeersStoredFraudProof({
                    fraudProofType: FraudProofType.BlockDoubleSign,
                    maliciousPeerIndex: slashed.index,
                    peerIndices: honest,
                    atLeastOneHonestPeer: false
                });
                return true;
            } catch {
                return false;
            }
        },
        {
            timeoutMs: h.event.protocolEventTimeoutMs(),
            timeoutMessage: "The honest peers did not store the double sign",
            label: "slashedPeerDoubleSign"
        }
    );
    await h.network.blacklistAndDisconnectPeer(slashed.index);
    // the tail lacks the slashed peer's signature, so its author posts it on
    // chain on a slow run: the slashed peer does not read the post
    await h.byzantine.stubCalldataHandler(slashed.index);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: honest,
        waitForFinalization: false
    });
    const tailHeight = Number(
        await h
            .control(h.getPeer(honest[0]!))
            .query.getLatestBlockHeight(forkId)
            .request()
    );
    expect(
        await h
            .control(slashed)
            .query.getBlockHashAt(forkId, tailHeight)
            .request(),
        "the double signer never received the tail"
    ).to.equal(null);

    // the stored proof lands alone: the slash precedes the final dispute
    await h.execOnHost(
        h.getPeer(honest[0]!),
        async (sm, args) => {
            const proof = sm.storage.fraudProofs
                .getFraudProofsForParticipant(args.slashed)
                .at(-1);
            if (!proof) throw new Error("The double-sign proof is missing");
            const tx = await sm.stateChannelManagerContract.applyFraudProofs(
                [proof],
                { channelId: sm.channelId }
            );
            await tx.wait();
            return true;
        },
        { slashed: slashed.address }
    );
    await h.assert.dispute.slashedOnChainExactly([slashed.address]);

    await beforeFinal?.(slashed);
    const finalAuthor = honest[0]!;
    // before the dispute: its events can arrive before the submission returns
    h.event.resetEventSpies();
    const submitted = await h.dispute.submitFinalDisputeFromStoredEvidence({
        forkId,
        finalAuthorPeerIndex: finalAuthor
    });
    expect(
        latestProofBlock(submitted.dispute).height,
        "premise - the final dispute's latest state is the tail"
    ).to.equal(tailHeight);
    return { forkId: forkId as ForkId, slashed, honest, submitted };
}

/** The honest peers install the successor of the `submitted` final dispute and author on it. */
export async function resolveFinalDisputeOnHonest(
    h: MathPeerTestHarness,
    forkId: ForkId,
    honest: number[],
    submitted: SubmittedFinalDispute
): Promise<void> {
    await h.dispute.resolveFinalDispute(submitted, {
        honestPeerIndices: honest
    });
    await h.assert.dispute.reductionCompletedWait({
        sourceForkId: forkId,
        reducedForkId: submitted.finalResolution.forkId,
        peerIndices: honest
    });
    await h.transition.advanceState({
        count: 1,
        waitForPeers: honest,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: honest });
}
