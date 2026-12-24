import { StateSnapshot } from "@/models";
import type { Bytes } from "@/types/types";
import {
    LOST_POINT,
    loseFinalSnapshot
} from "@test/fixtures/LostProofDataStaging";
import { chainSnapshot } from "@test/fixtures/MilestoneSyncStaging";
import { postSnapshotFrom } from "@test/fixtures/ProofOwnerStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { readTipEntry } from "@test/fixtures/StateProofModuleStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// A normal prune never removes what the proof refers to, so a store that
// lost it is an internal failure: nothing is built from the rest.
describe("Unit: a proof store that lost its final point's snapshot", function () {
    it("our own dispute → fatal, nothing uploaded", async function () {
        const h = TestSession.getHarness();
        const { forkId, damaged } = await loseFinalSnapshot(h);
        const uploads = await h.rpcStub.recordDisputeSubmissions(
            damaged.index,
            { forward: true }
        );
        await h.control(damaged).dispute.setForceExit(true).request();

        const failure = await disputeOnHost(h, damaged.index, forkId).then(
            () => null,
            (error: unknown) => String(error)
        );

        expect(failure).to.include(LOST_POINT);
        await TestSession.settleDetached({ expectedErrorIncludes: LOST_POINT });
        expect(await uploads.submissions()).to.deep.equal([]);
    });

    it("a sync answer → the generation throws, no shorter proof is served", async function () {
        const h = TestSession.getHarness();
        const { forkId, damaged } = await loseFinalSnapshot(h);

        const failure = await h
            .control(damaged)
            .spectate.generateSyncPayload(h.channelId, forkId, 0)
            .request()
            .then(
                () => null,
                (error: unknown) => String(error)
            );

        expect(failure).to.include(LOST_POINT);
    });

    it("a snapshot post → the complete proof in memory is still posted and the chain's snapshot is the final point; this node's handling of its own post's event then fails on the lost snapshot", async function () {
        const h = TestSession.getHarness();
        const { forkId, damaged } = await loseFinalSnapshot(h);
        // the final point as an intact peer holds it
        const finalPoint = StateSnapshot.decode(
            (await readTipEntry(h, 1)).encodedSnapshot as Bytes
        );
        expect(finalPoint.isGenesis).to.equal(false);
        expect((await chainSnapshot(h)).isGenesis).to.equal(true);

        expect(await postSnapshotFrom(h, damaged.index)).to.equal("posted");

        const onChain = await chainSnapshot(h);
        expect(onChain.forkID).to.equal(forkId);
        expect(onChain.hash).to.equal(finalPoint.hash);
        await h.event.waitForSnapshotLogHandled([1, 2]);
        // the anchor's adoption reads the lost snapshot: an internal failure
        await TestSession.settleDetached({
            expectedErrorIncludes: `snapshot ${finalPoint.hash} is not held`
        });
    });
});
