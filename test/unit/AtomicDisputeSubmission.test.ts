import { Codec, Type } from "@/utils";
import {
    disputeOnHostObserved,
    stageTooEarlyTimeoutRefusal
} from "@test/fixtures/AtomicDisputeSubmissionStaging";
import { storeStandingDispute } from "@test/fixtures/OwnDisputeConstruction";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

/**
 * Every submission has a reason; a refused timeout goes back to its
 * own flow and the dispute is built again from current storage.
 */
describe("Unit: dispute submission reasons", function () {
    it("a dispute without a reason of its own and no known window is not sent, and cooperation resumes", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        const peer = h.getPeer(0);
        const forkId = h.activeForkId!;
        const uploads = await h.rpcStub.recordDisputeSubmissions(peer.index);

        const result = await disputeOnHostObserved(h, peer, forkId);

        expect(result).to.deep.equal({
            error: null,
            disputed: false,
            stopped: false
        });
        expect(await uploads.submissions()).to.deep.equal([]);
    });

    // plan "Counter-view admission into an existing window"
    it("a dispute without a reason of its own joins a window this node knows of: it is sent as a counter-view", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        const peer = h.getPeer(0);
        const forkId = h.activeForkId!;
        // this node learned that the fork is disputed
        await storeStandingDispute(h, peer, h.getPeer(1));
        const uploads = await h.rpcStub.recordDisputeSubmissions(peer.index);

        const result = await disputeOnHostObserved(h, peer, forkId);

        expect(result.error).to.equal(null);
        expect(result.disputed).to.equal(true);
        const submissions = await uploads.submissions();
        expect(submissions).to.have.length(1);
        const dispute = Codec.decode(
            submissions[0].encodedDispute,
            Type.Dispute
        );
        expect(dispute.input.requireExistingDisputeWindow).to.equal(true);
        expect(dispute.input.timeout.participant).to.equal(ZeroAddress);
    });

    // plan "Too-early timeout and dispute construction", "A submission
    // requires a dispute reason"
    it("a too-early timeout refusal drops the timeout and re-arms its check; the rebuilt dispute has no reason left and is not sent", async function () {
        const h = TestSession.getHarness();
        const { peer, forkId, nextWriter, uploads, tasks, rechecks } =
            await stageTooEarlyTimeoutRefusal(h, { selfRemoval: false });
        try {
            const result = await disputeOnHostObserved(h, peer, forkId);

            expect(result).to.deep.equal({
                error: null,
                disputed: false,
                stopped: false
            });
            const submissions = await uploads.submissions();
            expect(submissions).to.have.length(1);
            expect(
                Codec.decode(submissions[0].encodedDispute, Type.Dispute).input
                    .timeout.participant
            ).to.equal(nextWriter);
            expect(
                await h.control(peer).query.getTimeout(forkId).request()
            ).to.equal(null);
            expect(await rechecks()).to.have.length(1);
        } finally {
            await uploads.restore();
            await tasks.restore();
        }
    });

    // plan "Dispute retries read current storage", "Too-early timeout and
    // dispute construction"
    it("a too-early timeout refusal of a dispute with another reason → the dispute is rebuilt at once without the timeout and sent", async function () {
        const h = TestSession.getHarness();
        const { peer, forkId, nextWriter, uploads, tasks, rechecks } =
            await stageTooEarlyTimeoutRefusal(h, { selfRemoval: true });
        try {
            const result = await disputeOnHostObserved(h, peer, forkId);

            expect(result.error).to.equal(null);
            expect(result.disputed).to.equal(true);
            expect(result.stopped).to.equal(true);
            const [refused, retried, ...rest] = await uploads.submissions();
            expect(rest).to.deep.equal([]);
            const first = Codec.decode(refused.encodedDispute, Type.Dispute);
            const second = Codec.decode(retried.encodedDispute, Type.Dispute);
            expect(first.input.timeout.participant).to.equal(nextWriter);
            expect(second.input.timeout.participant).to.equal(ZeroAddress);
            expect(second.input.selfRemoval).to.equal(true);
            expect(retried.waited).to.equal(true);
            expect(await rechecks()).to.have.length(1);
        } finally {
            await uploads.restore();
            await tasks.restore();
        }
    });
});
