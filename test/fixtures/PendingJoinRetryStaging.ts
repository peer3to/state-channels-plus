// @spec-test-coverage-ignore: a refused timeout next to a pending JOIN, exercised by the DisputeManager declarations
import { postRestampedBlock } from "./LatePostStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { Codec, Type } from "@/utils";
import {
    fireWriterTimeout,
    waitPastWriterDeadline
} from "@test/fixtures/AcceptedOwnDisputeStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { stageHiddenPredecessor } from "@test/fixtures/HiddenPredecessorStaging";

/**
 * Charlie's JOIN is on chain and Bob's history does not consume it. Bob's
 * plain timeout of Alice is held at its send while she posts her block with a
 * timestamp after her turn, then really sent. Returns once a dispute of Bob
 * is on chain: his uploads in order and the accepted one.
 */
export async function runTimeoutRefusedWithPendingJoin(h: MathPeerTestHarness) {
    const { alice, bob, forkId, hidden, encodedHiddenBlock, restoreBobIntake } =
        await stageHiddenPredecessor(h, { isSameTimestamp: false });
    const due = await waitPastWriterDeadline(h, bob.index);
    const recorder = await h.rpcStub.recordDisputeSubmissions(bob.index, {
        hold: true,
        forward: true
    });
    await fireWriterTimeout(h, bob.index, due);
    await recorder.waitUntilHeld();
    await restoreBobIntake();
    h.event.resetEventSpies();
    await postRestampedBlock(h, alice, encodedHiddenBlock);
    await h.event.waitUntilEventOccurs("onBlockCalldataPosted", undefined, [
        bob.index
    ]);
    await recorder.release();
    const own = await waitForCommittedDisputeOf(h, alice.index, bob.address);
    await h.rpcStub.waitUntilDisputeMutexIdle(bob.index);
    const uploads = (await recorder.submissions()).map(
        ({ encodedDispute, revert }) => ({
            revert,
            timeout: Codec.decode(encodedDispute, Type.Dispute).input.timeout
        })
    );
    return { bob, forkId, hidden, own, uploads };
}
