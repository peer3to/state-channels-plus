// @spec-test-coverage-ignore: staging of two histories above one final block exercised by an explicit E2E-HiddenPredecessorTimeout declaration
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { ForkId } from "@/types/types";
import {
    fireWriterTimeout,
    waitPastWriterDeadline
} from "@test/fixtures/AcceptedOwnDisputeStaging";
import { holdReductions } from "@test/fixtures/DisputeWindowWorkflowStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { latestBlockOf } from "@test/fixtures/HiddenPredecessorStaging";
import { deliverSideBlock } from "@test/fixtures/OldBranchTimeoutStaging";
import { readLocalFinalizedHeight } from "@test/fixtures/OlderDisputeStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * After the final block all three hold, Alice signs two blocks at one height:
 * one for Bob, who writes the next block on it, and one for Charlie alone.
 * Charlie's deadline for Bob's next block passes, and he times Bob out. Bob
 * answers with his real audit and dispute; every timeout timer, reduction,
 * calldata post and Alice's own disputes are held off.
 */
export async function stageSharedFinalTimeout(h: MathPeerTestHarness): Promise<{
    forkId: ForkId;
    alice: ReturnType<MathPeerTestHarness["getPeer"]>;
    bob: ReturnType<MathPeerTestHarness["getPeer"]>;
    charlie: ReturnType<MathPeerTestHarness["getPeer"]>;
    /** The height of Bob's block, which Charlie timed out. */
    bobHeight: number;
}> {
    await h.lifecycle.start(3, 3);
    const forkId = h.activeForkId!;
    const first = (await h.query.getNextPeerToWrite()).index;
    const [alice, bob, charlie] = [0, 1, 2].map((offset) =>
        h.getPeer((first + offset) % 3)
    );
    for (const { index } of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(index);
        await h.rpcStub.holdScheduledTasks(index, "maybePostBlockOnChain");
    }
    await holdReductions(h);
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: alice.index });
    await h.control(alice).stub.stubSuppressDisputeInitiation().request();
    const { block: shared } = await latestBlockOf(h, charlie, forkId);
    for (const { index } of h.peers)
        await waitFor(
            async () =>
                (await readLocalFinalizedHeight(h, index, forkId)) ===
                shared.height,
            h.event.protocolEventTimeoutMs()
        );

    await h.rpcStub.dropNetworkConfirmations(charlie.index);
    await h.byzantine.stubBroadcast(charlie.index);
    const waitForPeers = [alice.index, bob.index];
    await h.transition.peerWrite({ peer: alice.index, waitForPeers });
    const { block: honest } = await latestBlockOf(h, bob, forkId);
    // the two blocks differ in their timestamps
    await h.event.waitUntilTimestamp(honest.timestamp + 1);
    const side = await deliverSideBlock(h, { alice, charlie }, honest);
    expect(side.height).to.equal(honest.height);
    expect(side.hash).to.not.equal(honest.hash);
    expect(side.previousBlockHash).to.equal(shared.hash);
    await h.transition.peerWrite({ peer: bob.index, waitForPeers });

    const due = await waitPastWriterDeadline(h, charlie.index);
    expect(due).to.deep.equal({
        writer: bob.address,
        height: side.height + 1
    });
    await fireWriterTimeout(h, charlie.index, due);
    const { input } = await waitForCommittedDisputeOf(
        h,
        bob.index,
        charlie.address
    );
    expect(input.timeout.participant).to.equal(bob.address);
    return { forkId, alice, bob, charlie, bobHeight: due.height };
}
