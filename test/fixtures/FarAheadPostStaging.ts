// @spec-test-coverage-ignore: far-ahead turn staging exercised by the mapped E2E-FraudProofsBlockConfirmation declaration
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import { Codec } from "@/utils";
import { latestBlockOf } from "@test/fixtures/HiddenPredecessorStaging";
import { applyFraudProof } from "@test/fixtures/InvalidTransitionPredecessorStaging";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** `author` signs its blocks with the latest timestamp the protocol allows. */
async function stampLatestAllowedTime(
    h: MathPeerTestHarness,
    author: Peer
): Promise<void> {
    await h.execOnHost(author, (sm) => {
        const production = sm.blockProductionService;
        const adjust = production["adjustTimestampIfNeeded"].bind(production);
        production["adjustTimestampIfNeeded"] = (tx, previousBlock) => {
            tx.header.timestamp = BigInt(Number.MAX_SAFE_INTEGER);
            adjust(tx, previousBlock);
        };
        return true;
    });
}

/**
 * Three peers at genesis. The attacker signs block one as far ahead as the
 * first-block grace allows and posts it at once, more than `p2pTime` before
 * its signed time. The next writer answers with its unmodified SDK and the
 * third peer validates the answer. The attacker then accuses the answer.
 */
export async function assertAnswerToFarAheadPostIsNotSlashed(
    h: MathPeerTestHarness
): Promise<void> {
    const forkId = h.activeForkId!;
    const attacker = h.getPeer((await h.query.getNextPeerToWrite()).index);
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: attacker.index });
    await stampLatestAllowedTime(h, attacker);
    // it posts the turn itself, at once
    await h
        .control(attacker)
        .stub.stubSuppressMaybePostBlockOnChain()
        .request();
    await h.transition.peerWrite({
        peer: attacker.index,
        waitForPeers: [attacker.index]
    });
    const turn = await latestBlockOf(h, attacker, forkId);
    const { onChainTimestamp } =
        await h.transition.postBlockCalldataOnChainWait(
            attacker,
            turn.encodedSignedBlock
        );
    const { p2pTime } = await h.execOnHost(attacker, (sm) => sm.timeConfig);
    expect(
        turn.block.timestamp,
        "premise - the turn is signed more than p2pTime after its own post"
    ).to.be.greaterThan(onChainTimestamp + p2pTime);

    const honest = h.peers.filter(({ index }) => index !== attacker.index);
    const waitForHonest = (minHeight: number) =>
        h.syncCoordinator.waitForPeersToSync(honest, forkId, {
            minHeight,
            waitForFinalization: false
        });
    await waitForHonest(turn.block.height);
    const { index } = await h.query.getNextPeerToWrite();
    await h.transition.peerWrite({ peer: index, waitForPeers: [index] });
    const answer = await latestBlockOf(h, h.getPeer(index), forkId);
    expect(answer.block.previousBlockHash).to.equal(turn.block.hash);
    await waitForHonest(answer.block.height);
    await h.assert.dispute.didNotInitiate({
        peers: honest.map((peer) => peer.index)
    });

    await applyFraudProof(h, attacker.p2pInstance.stateChannelManagerContract, {
        proofType: toSolidityFraudProofType(FraudProofType.InvalidTimestamp),
        slashes: [answer.block.author],
        encodedProof: Codec.encode(
            {
                invalidBlock: answer.block.signedBlock,
                previousBlock: turn.block.signedBlock,
                participantSignatureOnPreviousBlock: "0x",
                previousBlockOnChainTimestamp: onChainTimestamp
            },
            FraudProofType.InvalidTimestamp
        )
    });
    await h.assert.dispute.slashedOnChainExactly([attacker.address]);
}
