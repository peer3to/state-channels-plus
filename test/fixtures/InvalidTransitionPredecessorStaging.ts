// @spec-test-coverage-ignore: shared invalid-transition proof staging exercised by mapped E2E declarations

import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import type { Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import { withGasHeadroom } from "@/utils/gas";
import { connectStateChannelManager } from "@/utils/stateChannelManager";
import { hash, hexString } from "@test/factory";
import type { MathPeerTestHarness } from "@test/harness";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import type { StateChannelManagerInterface } from "@typechain-types";
import type { FraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { expect } from "chai";

/** A block as peer 0 held it while it was the tip, with its snapshot and that snapshot's state. */
type TipRecord = {
    author: string;
    encodedSignedBlock: string;
    encodedSnapshot: string;
    state: string;
};

/**
 * Peer 0's tips by height. Pruning keeps blocks, snapshots and states only
 * from the final point on, so each tip is recorded while it is the tip: a
 * proof against block N needs block N - 1 and its state as well.
 */
type TipRecords = Map<number, TipRecord>;

async function recordTip(h: MathPeerTestHarness, records: TipRecords) {
    const forkId = h.activeForkId!;
    const observer = h.control(h.getPeer(0));
    const bundle = await observer.query.getLatestBlockBundle(forkId).request();
    expect(bundle, "a tip stored").to.not.equal(null);
    const stored = await observer.query
        .getStateSnapshotStructByHash(bundle!.stateSnapshotHash as Hash)
        .request();
    expect(stored, `snapshot of block ${bundle!.height} stored`).to.not.equal(
        null
    );
    const state = await observer.query
        .getStateMachineState(
            Codec.decode(stored!.encodedSnapshot, Type.StateSnapshot)
                .snapshotData.stateMachineStateHash as Hash
        )
        .request();
    expect(state, `state of block ${bundle!.height} stored`).to.not.equal(null);
    records.set(bundle!.height, {
        author: bundle!.author,
        encodedSignedBlock: bundle!.encodedSignedBlock,
        encodedSnapshot: stored!.encodedSnapshot,
        state: state!
    });
}

/** Authors `count` blocks one by one, recording each tip. */
async function advanceRecording(
    h: MathPeerTestHarness,
    records: TipRecords,
    count: number
) {
    for (let i = 0; i < count; i++) {
        await h.transition.advanceState();
        await recordTip(h, records);
    }
}

/** Peers 0..2 author blocks 1 and 2 after the genesis block zero; every tip is recorded. */
async function startChannelWithTwoBlocks(
    h: MathPeerTestHarness
): Promise<TipRecords> {
    await h.lifecycle.start(3, 0);
    const records: TipRecords = new Map();
    await recordTip(h, records);
    await advanceRecording(h, records, 2);
    return records;
}

/**
 * Invalid-transition proof against the honest signed block at `height`
 * (>= 1), built from peer 0's recorded tips: the real predecessor block (block
 * zero for block one), the snapshot it commits to and that snapshot's state.
 * `forged` moves the snapshot to another fork and swaps in a made-up state, so
 * nothing links it to the block.
 */
function invalidTransitionProof(
    records: TipRecords,
    height: number,
    forged: boolean
) {
    const block = records.get(height);
    const previous = records.get(height - 1);
    expect(block, `block ${height} recorded`).to.not.equal(undefined);
    expect(previous, `predecessor of block ${height} recorded`).to.not.equal(
        undefined
    );
    const previousSnapshot = Codec.decode(
        previous!.encodedSnapshot,
        Type.StateSnapshot
    );
    if (forged) previousSnapshot.forkId = hash();

    return {
        author: block!.author,
        fraudProof: {
            proofType: toSolidityFraudProofType(
                FraudProofType.BlockInvalidStateTransition
            ),
            slashes: [block!.author],
            encodedProof: Codec.encode(
                {
                    invalidBlock: Codec.decode(
                        block!.encodedSignedBlock,
                        Type.SignedBlock
                    ),
                    previousBlock: Codec.decode(
                        previous!.encodedSignedBlock,
                        Type.SignedBlock
                    ),
                    previousBlockStateSnapshot: previousSnapshot,
                    previousStateStateMachineState: forged
                        ? hexString(64)
                        : previous!.state
                },
                FraudProofType.BlockInvalidStateTransition
            )
        }
    };
}

/** Sends the proof with the SDK signers' gas headroom: a leave's snapshot can land first and raise the cost. */
export async function applyFraudProof(
    h: MathPeerTestHarness,
    submitter: StateChannelManagerInterface,
    fraudProof: FraudProofStruct
) {
    const context = { channelId: h.channelId };
    const tx = await submitter.applyFraudProofs([fraudProof], context, {
        gasLimit: withGasHeadroom(
            await submitter.applyFraudProofs.estimateGas([fraudProof], context)
        )
    });
    await tx.wait();
}

async function outsiderManager(h: MathPeerTestHarness) {
    return connectStateChannelManager(
        await h.getPeer(0).p2pInstance.stateChannelManagerContract.getAddress(),
        h.signerFor(slotAccountIndex(h.peers.length))
    );
}

/** A participant that did not author `author`'s block submits the proof; only it is slashed. */
async function assertParticipantSubmitterSlashed(
    h: MathPeerTestHarness,
    author: string,
    fraudProof: FraudProofStruct
) {
    const submitter = h.peers.find((peer) => peer.address !== author)!;
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: submitter.index });
    await applyFraudProof(
        h,
        submitter.p2pInstance.stateChannelManagerContract,
        fraudProof
    );
    await h.assert.dispute.slashedOnChainExactly([submitter.address]);
}

/** An outsider forges both blocks' predecessors; nobody is slashed. */
export async function assertOutsiderUnlinkedSnapshotSlashesNobody(
    h: MathPeerTestHarness
): Promise<void> {
    const records = await startChannelWithTwoBlocks(h);
    const outsider = await outsiderManager(h);
    for (const height of [1, 2]) {
        const { fraudProof } = invalidTransitionProof(records, height, true);
        await applyFraudProof(h, outsider, fraudProof);
    }
    await h.assert.dispute.slashedOnChainExactly([]);
}

/** A participant forges a later block's predecessor; only the submitter is slashed. */
export async function assertParticipantUnlinkedSnapshotSlashesSubmitter(
    h: MathPeerTestHarness
): Promise<void> {
    const records = await startChannelWithTwoBlocks(h);
    const { author, fraudProof } = invalidTransitionProof(records, 2, true);
    await assertParticipantSubmitterSlashed(h, author, fraudProof);
}

/**
 * Proofs from the genuine stored predecessors of both honest blocks: an
 * outsider's slash nobody, a participant's slash only the submitter.
 */
export async function assertGenuinePredecessorProofsKeepHonestSigners(
    h: MathPeerTestHarness
): Promise<void> {
    const records = await startChannelWithTwoBlocks(h);
    const outsider = await outsiderManager(h);
    for (const height of [1, 2]) {
        const { fraudProof } = invalidTransitionProof(records, height, false);
        await applyFraudProof(h, outsider, fraudProof);
    }
    await h.assert.dispute.slashedOnChainExactly([]);

    const { author, fraudProof } = invalidTransitionProof(records, 2, false);
    await assertParticipantSubmitterSlashed(h, author, fraudProof);
}

/** Heights of recorded blocks that consume an inbound block, and that emit an outbound block. */
function messageBlockHeights(records: TipRecords) {
    const inbound: number[] = [];
    const outbound: number[] = [];
    let previousOutboundHeight = -1n;
    for (const height of [...records.keys()].sort((a, b) => a - b)) {
        const record = records.get(height)!;
        const block = Codec.decode(
            Codec.decode(record.encodedSignedBlock, Type.SignedBlock)
                .encodedBlock as string,
            Type.Block
        );
        if (block.messageBlocks.length > 0) inbound.push(height);
        const outboundHeight = BigInt(
            Codec.decode(record.encodedSnapshot, Type.StateSnapshot)
                .snapshotData.latestOutboundMessageBlockHeight
        );
        if (
            previousOutboundHeight >= 0n &&
            outboundHeight > previousOutboundHeight
        )
            outbound.push(height);
        previousOutboundHeight = outboundHeight;
    }
    return { inbound, outbound };
}

/**
 * Genuine predecessor proofs against client-built blocks that carry messages:
 * one consuming a real top-up deposit, one emitting a leave's exit message.
 * The inbound block's author stays slashable, so an outsider's proof must slash
 * nobody. The leaver is no longer slashable, so a participant submits the
 * exit-block proof and only that submitter may be slashed.
 */
export async function assertGenuinePredecessorProofsOverMessageBlocksKeepSigners(
    h: MathPeerTestHarness
): Promise<void> {
    const records = await startChannelWithTwoBlocks(h);
    await h.join.forceInboundJoinWait({ participant: h.getPeer(0).address });
    await advanceRecording(h, records, 3);
    const leaverIndex = await h.transition.participantLeaveStateTransition();
    await recordTip(h, records);
    const { inbound, outbound } = messageBlockHeights(records);
    expect(inbound, "a block consumed the deposit").to.not.be.empty;
    expect(outbound, "a block emitted the exit").to.not.be.empty;

    const outsider = await outsiderManager(h);
    for (const height of inbound) {
        const { fraudProof } = invalidTransitionProof(records, height, false);
        await applyFraudProof(h, outsider, fraudProof);
    }
    await h.assert.dispute.slashedOnChainExactly([]);

    const { author, fraudProof } = invalidTransitionProof(
        records,
        outbound[0],
        false
    );
    expect(author).to.equal(h.getPeer(leaverIndex).address);
    await assertParticipantSubmitterSlashed(h, author, fraudProof);
}
