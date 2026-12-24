// @spec-test-coverage-ignore: delayed calldata task staging exercised by explicit CalldataPostingService declarations
import type { ForkId, Hash } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import type {
    HeldScheduledTasks,
    ReductionAttemptHold
} from "@test/harness/actions/rpcStubActions";
import { waitFor } from "@test/utils/waitFor";

/** The delayed check of an authored block's calldata post. */
const POST_TASK = "maybePostBlockOnChain -";

/** Three participants at genesis whose delayed post tasks are held. `runHeld` runs all of them. */
export async function stageHeldPostTasks(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 0);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const holds: HeldScheduledTasks[] = [];
    for (const { index } of h.peers)
        holds.push(await h.rpcStub.holdScheduledTasks(index, POST_TASK));
    return {
        runHeld: async () => {
            const total = { ran: 0, errors: [] as string[] };
            for (const hold of holds) {
                const { ran, errors } = await hold.runHeld();
                total.ran += ran;
                total.errors.push(...errors);
            }
            return total;
        }
    };
}

/** Runs the peer's post check of the block `blockHash`; the error it threw, or null. */
async function runPostCheck(
    h: MathPeerTestHarness,
    peerIndex: number,
    blockHash: string
): Promise<string | null> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            try {
                sm.calldataPostingService.maybePostBlockOnChain(
                    args.blockHash as Hash
                );
                return null;
            } catch (error) {
                return String(error);
            }
        },
        { blockHash }
    );
}

/** {@link runPostCheck} of the block the peer retains at `height`. */
export async function runPostCheckAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    height: number
): Promise<string | null> {
    const hash = await h
        .control(h.getPeer(peerIndex))
        .query.getBlockHashAt(forkId, height)
        .request();
    if (hash === null) throw new Error(`No block retained at ${height}`);
    return runPostCheck(h, peerIndex, hash);
}

/**
 * Four participants. The leader's next block stays off the wire, so it is
 * never final; the others time the leader out, dispute the fork and reduce
 * it. No reduction reaches the chain at first, so the leader installs the
 * successor and still holds the fork it left. Its post check of that block
 * runs then, and again once the reduction is final and the fork deleted.
 * Returns the errors, whether the block was held at each check, and the posts
 * the leader started.
 */
export async function runPostTaskAcrossForkCleanup(h: MathPeerTestHarness) {
    await h.lifecycle.start(4, 2);
    const forkId = h.activeForkId!;
    const { leader, authored } =
        await h.transition.authorNextBlockOffWireWait();
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: leader.index });
    const holds: ReductionAttemptHold[] = [];
    for (const { index } of h.peers)
        holds.push(await h.rpcStub.holdReductionAttempt(index, "submit"));
    await h.dispute.resolveDisputeWait({
        forkId,
        maliciousPeerIndices: [leader.index],
        honestPeerIndices: h.peers
            .map(({ index }) => index)
            .filter((index) => index !== leader.index)
    });
    const { query, stub } = h.control(leader);
    await waitFor(
        async () => (await query.getForkId().request()) !== forkId,
        h.event.protocolEventTimeoutMs()
    );
    await stub.restoreSuppressMaybePostBlockOnChain().request();
    const isHeld = async () =>
        (await query.getBlockByHash(authored.hash).request()) !== null;
    const postsBefore = h.event.getEventCallCount(
        leader.index,
        "onPostingCalldata"
    );
    const isHeldAfterLeaving = await isHeld();
    const afterLeaving = await runPostCheck(h, leader.index, authored.hash);
    for (const hold of holds) await hold.release();
    await waitFor(
        () =>
            h.execOnHost(
                leader,
                (sm, args) =>
                    sm.reductionManager.isDeletedReducedFork(args.forkId),
                { forkId }
            ),
        h.event.protocolEventTimeoutMs()
    );
    const isHeldAfterCleanup = await isHeld();
    const afterCleanup = await runPostCheck(h, leader.index, authored.hash);
    return {
        isHeldAfterLeaving,
        afterLeaving,
        isHeldAfterCleanup,
        afterCleanup,
        startedPosts:
            h.event.getEventCallCount(leader.index, "onPostingCalldata") -
            postsBefore
    };
}
