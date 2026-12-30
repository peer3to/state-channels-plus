// @spec-test-coverage-ignore: far-ahead turn staging exercised by the mapped E2E-FraudProofsBlockConfirmation declaration
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { BlockValidationResult } from "@/types";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import { Codec } from "@/utils";
import { latestBlockOf } from "@test/fixtures/HiddenPredecessorStaging";
import { applyFraudProof } from "@test/fixtures/InvalidTransitionPredecessorStaging";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * `attacker` signs its blocks with the latest timestamp the protocol allows.
 * It accepts and signs answers dated ahead of its clock, so the honest peer
 * never posts them.
 */
async function runAheadOfTime(
    h: MathPeerTestHarness,
    attacker: Peer
): Promise<void> {
    await h.execOnHost(
        attacker,
        (sm, args) => {
            const production = sm.blockProductionService;
            const adjust =
                production["adjustTimestampIfNeeded"].bind(production);
            production["adjustTimestampIfNeeded"] = (tx, previousBlock) => {
                tx.header.timestamp = BigInt(Number.MAX_SAFE_INTEGER);
                adjust(tx, previousBlock);
            };
            sm.blockValidationStrategy.subjectiveInvalidTimestampDetected =
                async () => args.accept;
            return true;
        },
        { accept: BlockValidationResult.SUCCESS }
    );
}

/**
 * The next writer of two, the attacker, signs its turns as far ahead as
 * allowed and posts each at once, until one is signed more than `p2pTime`
 * after its own post. The honest peer answers with its unmodified SDK, which
 * does not sign a posted turn. The attacker then accuses the last answer. Only the accuser is slashed.
 */
export async function assertAnswerToFarAheadPostsIsNotSlashed(
    h: MathPeerTestHarness
): Promise<void> {
    const forkId = h.activeForkId!;
    const { index } = await h.query.getNextPeerToWrite();
    const [attacker, honest] = [h.getPeer(index), h.getPeer(1 - index)];
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: attacker.index });
    await runAheadOfTime(h, attacker);
    // it posts each turn itself, at once
    await h
        .control(attacker)
        .stub.stubSuppressMaybePostBlockOnChain()
        .request();

    const waitForHeight = (peer: Peer, minHeight: number) =>
        h.syncCoordinator.waitForPeersToSync([peer], forkId, {
            minHeight,
            waitForFinalization: false
        });
    const playPostedTurn = async () => {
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
        await waitForHeight(honest, turn.block.height);
        await h.transition.peerWrite({
            peer: honest.index,
            waitForPeers: [honest.index]
        });
        const answer = await latestBlockOf(h, honest, forkId);
        expect(answer.block.author).to.equal(honest.address);
        expect(answer.block.previousBlockHash).to.equal(turn.block.hash);
        return { turn, onChainTimestamp, answer };
    };
    const { p2pTime } = await h.execOnHost(honest, (sm) => sm.timeConfig);
    let round = await playPostedTurn();
    while (round.turn.block.timestamp <= round.onChainTimestamp + p2pTime) {
        await waitForHeight(attacker, round.answer.block.height);
        round = await playPostedTurn();
    }
    const { turn, onChainTimestamp, answer } = round;
    await applyFraudProof(h, attacker.p2pInstance.stateChannelManagerContract, {
        proofType: toSolidityFraudProofType(FraudProofType.InvalidTimestamp),
        slashes: [honest.address],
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
