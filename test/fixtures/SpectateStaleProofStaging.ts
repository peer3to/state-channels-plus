// @spec-test-coverage-ignore: stale-proof and failed-spectator staging exercised by explicit E2E-SpectateStaleProofGuard declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { chainSnapshot } from "./MilestoneSyncStaging";
import { runtimeIsClosed } from "./RuntimeRootObservation";
import { Status } from "@/types";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * Two participants, two final blocks, then peer 0 answers every sync with
 * its proof of height 2 while two more final blocks follow and a snapshot
 * above height 2 is posted: peer 0's answer ends below the chain's anchor.
 */
export async function stageStaleResponder(h: MathPeerTestHarness) {
    await h.lifecycle.start(2, 0, {
        timeConfig: {
            p2pTime: 5,
            agreementTime: 3,
            chainFallbackTime: 2,
            evidenceTime: 10
        }
    });
    await h.transition.advanceState({
        count: 2,
        waitForFinalization: true
    });
    const requester = h.getPeer(1);
    const responder = h.getPeer(0);
    const forkId = h.activeForkId!;
    // the head: a node keeps no proof of a height below its final point
    const staleHeight = 2;
    await h.rpcStub.stubSpectateStaleProof([responder.index], staleHeight);
    await h.transition.advanceState({
        count: 2,
        waitForFinalization: true
    });
    await h.transition.postSnapshotWait();
    const anchor = await chainSnapshot(h);
    expect(
        anchor.blockHeight,
        "premise: the anchor is above the served proof"
    ).to.be.greaterThan(staleHeight);
    expect(await h.control(requester).query.getStatus().request()).to.equal(
        Status.PARTICIPATING
    );
    return { requester, responder, forkId, staleHeight };
}

/**
 * Adds a spectator whose every sync source is stubbed to fail, and waits
 * until it aborted and its runtime closed: it never reached SYNCED, its
 * failed connect is the only detached error, and it holds no transport to
 * the participants `participantIndices`.
 */
export async function spectatorAbortsWithoutSyncWait(
    h: MathPeerTestHarness,
    participantIndices: number[]
): Promise<void> {
    // no transition is scheduled while the sync fails, so the idle fork is by design
    const spectator = await h.join.addSpectator();
    await h.event.waitForPeers("onAbort", [spectator.index], 1);
    await waitFor(
        () => runtimeIsClosed(spectator.p2pInstance),
        h.event.protocolEventTimeoutMs()
    );
    const statuses = (
        spectator.eventSpies.onStatusChanged?.getCalls() ?? []
    ).map((call) => call.args[1] as Status);
    expect(statuses, "the spectator never reached SYNCED").to.not.include(
        Status.SYNCED
    );
    await TestSession.settleDetached({
        expectedErrorIncludes: "connectToChannel failed"
    });
    await h.assert.sync.spectatorNoTransportToPeersWait({
        spectatorPeerIndex: spectator.index,
        peerIndices: participantIndices
    });
}
