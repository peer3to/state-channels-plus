// @spec-test-coverage-ignore: kill events delivered without their slash event, exercised by an explicit DisputeKillAndDispute declaration
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import type { Address } from "@/types/types";
import { stageReasonlessInitialDispute } from "@test/fixtures/DisputeAuditStaging";
import { holdReductions } from "@test/fixtures/DisputeWindowWorkflowStaging";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * Five peers; peer 1 uploads a reasonless dispute and peer 0 kills it on
 * chain, which slashes peer 1. `live` (peer 2) loses the slash event only,
 * `caughtUp` (peer 3) both events; `control` (peer 4) gets both. `catchUp`
 * delivers the kill log `caughtUp` missed, as its event stream does after a
 * reconnect, and returns once it handled it.
 */
export async function stageKillWithoutItsSlashEvent(
    h: MathPeerTestHarness
): Promise<{
    spammer: Peer;
    live: Peer;
    caughtUp: Peer;
    control: Peer;
    catchUp: () => Promise<void>;
}> {
    const { spammer, submissions, waitUntilSettled } =
        await stageReasonlessInitialDispute(h, { hold: true, peerCount: 5 });
    await holdReductions(h);
    await submissions.waitUntilHeld();
    const [live, caughtUp, control] = [2, 3, 4].map((index) =>
        h.getPeer(index)
    );
    const liveDrops = await h.rpcStub.dropEventLogs(live.index, [
        "ChainSlashed"
    ]);
    const caughtUpDrops = await h.rpcStub.dropEventLogs(caughtUp.index, [
        "ChainSlashed",
        "DisputeKilled"
    ]);
    await submissions.release();
    await waitUntilSettled();
    await liveDrops.waitUntilDropped(1);
    await caughtUpDrops.waitUntilDropped(2);
    return {
        spammer,
        live,
        caughtUp,
        control,
        catchUp: async () => {
            await h.execOnHost(caughtUp, async (sm) => {
                const manager = sm.stateChannelManagerContract;
                const kills = await manager.queryFilter(
                    manager.filters.DisputeKilled(sm.channelId)
                );
                for (const log of kills)
                    await sm.eventSyncService.scheduleStreamedLog(log);
                return true;
            });
            await h.event.settleContractEvents(caughtUp.index);
        }
    };
}

/** How `peer` treats `offender`: blacklist, connection and its local slash mark. */
export async function readPeerPenalty(
    h: MathPeerTestHarness,
    peer: Peer,
    offender: Peer
): Promise<{
    isBlacklisted: boolean;
    isConnected: boolean;
    isMarkedSlashed: boolean;
}> {
    const { query } = h.control(peer);
    const address = offender.address as Address;
    return {
        isBlacklisted: await query.isBlacklisted(address).request(),
        isConnected: await query.isConnectedTo(address).request(),
        isMarkedSlashed:
            (await query.getSourceEligibility(address).request()) ===
            SourceEligibility.SLASHED
    };
}
