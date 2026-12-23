// @spec-test-coverage-ignore: shared staging for the mapped E2E-DepartedFalseTimeout declarations
import { killedDisputeLogs } from "./DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    computeWindowReduction,
    readExecutedReducedForkId
} from "./OlderDisputeStaging";
import type { Address, ForkId } from "@/types/types";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

/**
 * Holds every peer's reduction tasks. The window's audited states are
 * deleted at the chain-final cleanup, so a test that reads the window's
 * reduction holds the reductions from before the dispute until
 * {@link readHeldWindowReduction} has read it.
 */
export async function holdWindowReductions(
    h: MathPeerTestHarness
): Promise<void> {
    for (const peer of h.peers)
        await h.control(peer).stub.stubHoldReductionTasks().request();
}

/**
 * Waits until the kill period of `forkId` is over (every submission restarts
 * it), reads the window's reduction on `observerIndex` while the reductions
 * are held, then releases them: each peer runs its held reduction tasks.
 * `resolve` waits for the resolution; the result carries the reduced fork the
 * chain recorded for the window.
 */
export async function readHeldWindowReduction(
    h: MathPeerTestHarness,
    observerIndex: number,
    forkId: ForkId,
    resolve: () => Promise<unknown>
) {
    for (;;) {
        const killPeriod = await h.query.killPeriod(forkId, observerIndex);
        if (killPeriod.isExpired) break;
        await h.event.waitUntilTimestamp(killPeriod.killPeriodEnd + 2);
    }
    const reduction = await computeWindowReduction(h, observerIndex, forkId);
    for (const peer of h.peers)
        await h.control(peer).stub.restoreReductionTasks(true).request();
    await resolve();
    return {
        ...reduction,
        /** the reduced fork the chain recorded for the window */
        executedReducedForkId: await readExecutedReducedForkId(h, forkId)
    };
}

/**
 * Reads the held window of `forkId` on the last `seated` peer and checks its
 * outcome: the selected timeout, exactly the `slashed` addresses, no killed
 * dispute, and the `seated` peers alone on the reduced fork, which the chain
 * recorded and each of them installed.
 */
export async function assertHeldWindowOutcome(
    h: MathPeerTestHarness,
    forkId: ForkId,
    expected: {
        timedOut?: Address;
        slashed?: Address[];
        seated: ReturnType<MathPeerTestHarness["getPeer"]>[];
    }
) {
    const { timedOut = ZeroAddress, slashed = [], seated } = expected;
    const reduction = await readHeldWindowReduction(
        h,
        seated.at(-1)!.index,
        forkId,
        async () => undefined
    );
    expect(await killedDisputeLogs(h)).to.deep.equal([]);
    expect(reduction.timeoutParticipant).to.equal(timedOut);
    expect(reduction.slashedParticipants).to.deep.equal(slashed);
    expect(reduction.participants).to.have.members(
        seated.map(({ address }) => address)
    );
    expect(reduction.executedReducedForkId).to.equal(reduction.reducedForkId);
    for (const peer of seated)
        await waitFor(
            async () =>
                (await h.control(peer).query.getForkId().request()) ===
                reduction.reducedForkId,
            h.event.protocolEventTimeoutMs()
        );
    expect(await h.query.onChainSlashedParticipants()).to.deep.equal(slashed);
    return reduction;
}
