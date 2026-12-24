// @spec-test-coverage-ignore: intake sync failure staging exercised by explicit BlockQueueManager declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    INJECTED_SYNC_APPLICATION_CHAIN_READ_FAILURE,
    INJECTED_SYNC_APPLICATION_FAILURE
} from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * A synced spectator, absent from participant 0's membership, sends it a
 * block it does not hold; participant 0's intake syncs from the sender, and
 * applying the answer throws on participant 0's own side: an internal
 * failure, or a chain read no RPC provider answers. Both are fatal,
 * and neither is a verdict on the sender.
 */
export async function assertIntakeSyncFailure(
    h: MathPeerTestHarness,
    failure: "internal" | "chainRead"
): Promise<void> {
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const { peer: outsider } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({
        waitForFinalization: true
    });

    const observer = h.getPeer(0);
    // a block the observer does not hold (only those need a
    // proof): the outsider's own block at the observer's tip height
    const tip = await h
        .control(observer)
        .query.getLatestBlockHeight(h.activeForkId!)
        .request();
    const stored = await h.byzantine.craftUnbackedFutureBlockConfirmation(
        outsider.index,
        h.activeForkId!,
        tip!
    );
    const storedHash = stored.hash;
    expect(
        await h.control(observer).query.getBlockByHash(storedHash).request(),
        "premise - the observer does not hold the block"
    ).to.equal(null);

    await h.control(observer).stub.recordIngestOutcomes().request();
    await h.control(observer).stub.stubThrowSyncApplication(failure).request();
    await h
        .control(observer)
        .stub.observeAdmission({ source: outsider.address })
        .request();
    try {
        // The outsider is absent from the observer's membership, so
        // intake syncs from it — and applying that payload now
        // throws on the observer's own side.
        await h
            .control(outsider)
            .byzantine.sendBlockConfirmation(
                stored.encodedBlockConfirmation,
                observer.address
            )
            .request();

        let judged: { outcome: string } | undefined;
        await waitFor(async () => {
            const records = await h
                .control(observer)
                .stub.getIngestOutcomeRecords()
                .request();
            judged = records.find(
                (record) =>
                    record.senderAddress === outsider.address &&
                    record.blockHash === storedHash
            );
            return judged !== undefined;
        }, h.event.protocolEventTimeoutMs());
        expect(judged, "delivered frame was never judged").to.not.be.undefined;
        expect(judged!.outcome).to.equal("rejected");
        // the failure reached the fatal funnel
        await TestSession.settleDetached({
            expectedErrorIncludes:
                failure === "chainRead"
                    ? INJECTED_SYNC_APPLICATION_CHAIN_READ_FAILURE
                    : INJECTED_SYNC_APPLICATION_FAILURE
        });
        expect(
            (
                await h
                    .control(observer)
                    .stub.getSyncApplicationObservation()
                    .request()
            ).thrown
        ).to.be.greaterThan(0);
        expect(
            (await h.control(observer).stub.getAdmissionObservation().request())
                .networkEntries
        ).to.equal(0);
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(outsider.address)
                .request()
        ).to.equal(false);
    } finally {
        await h.control(observer).stub.restoreSyncApplicationStub().request();
        await h.control(observer).stub.restoreAdmissionObservation().request();
        await h
            .control(observer)
            .stub.restoreIngestOutcomeRecording()
            .request();
    }
}
