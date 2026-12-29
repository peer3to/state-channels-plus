import { Codec, Type } from "@/utils";
import {
    disputeOnHostObserved,
    stageTooEarlyTimeoutRefusal
} from "@test/fixtures/AtomicDisputeSubmissionStaging";
import { postOwnDispute } from "@test/fixtures/CosignedDisputeStaging";
import { storeStandingDispute } from "@test/fixtures/OwnDisputeConstruction";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

/**
 * Every submission has a reason; a dispute with a too-early timeout waits,
 * frozen, for the time the chain takes it.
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
    it("a too-early timeout refusal keeps the timeout and the freeze; the same dispute waits for the time the chain names", async function () {
        const h = TestSession.getHarness();
        const { peer, forkId, nextWriter, uploads, tasks, delayedUploads } =
            await stageTooEarlyTimeoutRefusal(h, { selfRemoval: false });
        try {
            const result = await disputeOnHostObserved(h, peer, forkId);

            expect(result).to.deep.equal({
                error: null,
                disputed: true,
                stopped: true
            });
            const submissions = await uploads.submissions();
            expect(submissions).to.have.length(1);
            expect(
                Codec.decode(submissions[0].encodedDispute, Type.Dispute).input
                    .timeout.participant
            ).to.equal(nextWriter);
            expect(
                await h.control(peer).query.getTimeout(forkId).request()
            ).to.deep.equal({ isForced: false, participant: nextWriter });
            expect(await delayedUploads()).to.have.length(1);
        } finally {
            await uploads.restore();
            await tasks.restore();
        }
    });

    // plan "Dispute retries read current storage", "Too-early timeout and
    // dispute construction"
    it("a too-early timeout refusal of a dispute with another reason → the whole dispute waits, its timeout included", async function () {
        const h = TestSession.getHarness();
        const { peer, forkId, nextWriter, uploads, tasks, delayedUploads } =
            await stageTooEarlyTimeoutRefusal(h, { selfRemoval: true });
        try {
            const result = await disputeOnHostObserved(h, peer, forkId);

            expect(result.error).to.equal(null);
            expect(result.disputed).to.equal(true);
            expect(result.stopped).to.equal(true);
            const submissions = await uploads.submissions();
            expect(submissions).to.have.length(1);
            const { input } = Codec.decode(
                submissions[0].encodedDispute,
                Type.Dispute
            );
            expect(input.timeout.participant).to.equal(nextWriter);
            expect(input.selfRemovals).to.deep.equal([peer.address]);
            expect(
                await h.control(peer).query.getTimeout(forkId).request()
            ).to.deep.equal({ isForced: false, participant: nextWriter });
            expect(await delayedUploads()).to.have.length(1);
        } finally {
            await uploads.restore();
            await tasks.restore();
        }
    });

    it("a window opens while a dispute with a too-early timeout waits → the dispute goes out at once", async function () {
        const h = TestSession.getHarness();
        const { peer, forkId, nextWriter, uploads, tasks, delayedUploads } =
            await stageTooEarlyTimeoutRefusal(h, { selfRemoval: true });
        const opener = h.peers.find(
            ({ address }) => address !== peer.address && address !== nextWriter
        )!;
        try {
            await disputeOnHostObserved(h, peer, forkId);
            expect(await delayedUploads()).to.have.length(1);
            expect(await uploads.submissions()).to.have.length(1);

            await h.control(opener).dispute.setForceExit(true).request();
            await postOwnDispute(h, opener, forkId);

            // the recorded delayed upload never runs
            await waitFor(
                async () => (await uploads.submissions()).length === 2,
                h.event.protocolEventTimeoutMs()
            );
        } finally {
            await uploads.restore();
            await tasks.restore();
        }
    });
});
