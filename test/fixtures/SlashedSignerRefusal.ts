// @spec-test-coverage-ignore: shared expectation of the mapped dispute-validation declarations
import type { ForkId } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * A staging that re-signs a forged block with a participant's key makes that
 * participant a double signer: the conflicting-histories proof slashes it,
 * also when its own node sends the proof. The chain then refuses the dispute
 * in the same bundle, which is fatal for that node. Waits for the first such
 * failure; any other detached error still fails the test.
 */
export async function expectSlashedSignerRefused(
    h: MathPeerTestHarness
): Promise<void> {
    await waitFor(
        () => TestSession.getFirstDetachedError() !== undefined,
        h.event.protocolEventTimeoutMs()
    );
    await TestSession.settleDetached({
        expectedErrorIncludes: "ErrorCantParticipateInDispute"
    });
}

/**
 * A participant that holds a final head above the reduced one, and whose own
 * dispute a staging suppressed, cannot reproduce the reduced head: its
 * reduction is fatal. Waits for the first such failure; any other detached
 * error still fails the test.
 */
export async function expectReducedHeadMissing(
    h: MathPeerTestHarness
): Promise<void> {
    await waitFor(
        () => TestSession.getFirstDetachedError() !== undefined,
        h.event.protocolEventTimeoutMs()
    );
    await TestSession.settleDetached({
        expectedErrorIncludes:
            "the reduced head's state or inbound run is missing"
    });
}

/**
 * The end state when every signer of both heads is slashed and the pending
 * auditor signed neither: exactly `slashedIndices` are slashed on chain and
 * the auditor leaves `forkId` for a successor fork that seats it alone. A
 * slash that lands after the auditor built its dispute is not in that
 * dispute's output: the auditor's next dispute, of the successor, removes
 * that signer, so the end state can take two reductions.
 */
export async function assertAuditorAloneGoesOn(
    h: MathPeerTestHarness,
    options: { forkId: ForkId; auditorIndex: number; slashedIndices: number[] }
): Promise<void> {
    const auditor = h.getPeer(options.auditorIndex);
    const query = h.control(auditor).query;
    const slashed = options.slashedIndices.map(
        (index) => h.getPeer(index).address
    );
    await waitFor(
        async () =>
            (await h.query.onChainSlashedParticipants()).length ===
            slashed.length,
        h.event.protocolEventTimeoutMs()
    );
    await h.assert.dispute.slashedOnChainExactly(slashed);
    await waitFor(
        async () =>
            (await query.getForkId().request()) !== options.forkId &&
            (await query.getParticipants().request()).length === 1,
        h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
    );
    expect(
        await query.getParticipants().request(),
        "the successor fork seats the auditor alone"
    ).to.deep.equal([auditor.address]);
    await h.assert.dispute.slashedOnChainExactly(slashed);
}
