// @spec-test-coverage-ignore: staging of a final history over an exit and a join exercised by an explicit E2E-OlderDisputeNewerState declaration
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { chainSnapshot, latestHeight } from "./MilestoneSyncStaging";
import {
    addFreshSpectator,
    joinAsPendingParticipant,
    readLocalFinalizedHeight,
    stageDepartedEligibleLeaver,
    suppressTimeoutChecks
} from "./OlderDisputeStaging";
import { Status } from "@/types";
import { holdWindowReductions } from "@test/fixtures/HeldWindowReduction";
import { expect } from "chai";

/**
 * `stageDepartedEligibleLeaver`, then a spectator syncs past the exit, joins,
 * and a block of the remaining participants seats it. Two final blocks of the
 * new participant set follow. No snapshot is posted: the chain's anchor is
 * the genesis, so a proof of the tip goes through the exit and the join.
 * Reductions are held. Only the joined participant (`joiner`) may dispute;
 * the departed one's older view ends at `departureHeight`.
 */
export async function stageHistoryOverExitAndJoin(h: MathPeerTestHarness) {
    const departed = await stageDepartedEligibleLeaver(h);
    const { forkId, alice, remaining, departureHeight } = departed;
    const joiner = h.getPeer(
        await addFreshSpectator(h, {
            authoringPeerIndices: remaining,
            isolateFromIndices: [alice.index]
        })
    );
    await suppressTimeoutChecks(h, [joiner.index]);
    // parked before the join can make the exit post's preflight refuse
    await departed.confirmExitParked();
    await joinAsPendingParticipant(h, joiner.index, remaining);
    const seated = [...remaining, joiner.index];
    await h.transition.advanceState({
        count: 1,
        waitForPeers: seated,
        waitForFinalization: true
    });
    await h.event.waitUntilPeerStatus(joiner.index, Status.PARTICIPATING);
    const joinHeight = await latestHeight(h, joiner, forkId);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: seated,
        waitForFinalization: true
    });

    // premises: the exit and the join are both below the joiner's final point
    // and above the chain's anchor; the departed view ends at the exit
    expect((await chainSnapshot(h)).isGenesis).to.equal(true);
    expect(await latestHeight(h, h.getPeer(alice.index), forkId)).to.equal(
        departureHeight
    );
    expect(joinHeight).to.be.greaterThan(departureHeight);
    expect(
        await readLocalFinalizedHeight(h, joiner.index, forkId)
    ).to.be.greaterThan(joinHeight);

    await holdWindowReductions(h);
    await h.dispute.suppressDisputeInitiation(remaining);
    return {
        forkId,
        alice,
        joiner,
        seated: seated.map((index) => h.getPeer(index)),
        releaseExitPost: departed.releaseExitPost
    };
}
