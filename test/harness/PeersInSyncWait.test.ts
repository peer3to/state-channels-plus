// @spec-test-coverage-ignore: harness sync-barrier contract test; the wait is test infrastructure with no specification or implementation IDs

import { MathTestSession as TestSession } from "@test/harness";
import { errorRejectionOf } from "@test/utils/rejectionOf";
import { expect } from "chai";

describe("peersInSyncWait", function () {
    it("a wait for finalization over named peers does not pass while one of them holds a head without all signatures; without it the same peers are in sync", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        const peerIndices = [0, 1];
        const forkId = h.activeForkId!;
        const control = h.control(h.getPeer(0));
        await control.stub
            .stubKeepOnlyAuthorSignatures(
                forkId,
                await control.query.getNextBlockHeight(forkId).request()
            )
            .request();
        await h.transition.advanceState({
            count: 1,
            waitForPeers: peerIndices,
            waitForFinalization: false
        });

        await h.assert.sync.peersInSyncWait({ peerIndices });
        const refused = await errorRejectionOf(
            h.assert.sync.peersInSyncWait({
                peerIndices,
                waitForFinalization: true,
                timeout: 1_000
            })
        );
        expect(refused.message).to.include("failed to synchronize");
        expect(refused.message).to.include("allPeers=false");
    });
});
