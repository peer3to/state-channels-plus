import { sleep } from "@/utils";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("StateManager timeout", function () {
    it("does not submit a timeout when the existing dispute window predates its deadline", async function () {
        const h = TestSession.getHarness();
        const evidenceTime = 8;
        await h.scenario.preDisputeSetup({
            timeConfig: { evidenceTime }
        });
        h.contextApi.markAfkPeer({ afkPeerIndex: 2 });

        // The opener needs its own reason before a dispute window exists. It
        // uploads through its SDK, so it holds its own dispute marker and does
        // not dispute again on its own commitment.
        // The request returns only after its dispute is confirmed, which can
        // outlast the request's budget; the wait below asserts the commitment,
        // so the request may time out.
        const opening = h
            .control(h.getPeer(0))
            .dispute.startSelfRemovalDispute(h.activeForkId!)
            .request()
            .catch(() => undefined);
        await h.assert.dispute.committedWait({
            peersIndices: [0],
            expectedCount: 1
        });

        await sleep((evidenceTime - 1) * 1000);
        const timeout = await h
            .control(h.getPeer(1))
            .query.getTimeout(h.activeForkId!)
            .request();

        expect(timeout).to.equal(null);
        // let the request settle before the session resets
        await opening;
    });
});
