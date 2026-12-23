import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status } from "@/types";
import {
    expectEveryoneTakesPart,
    openWithoutLateParticipant,
    restartLastWriter,
    stageLatePostForLateParticipant,
    waitForChainAtReducedGenesis
} from "@test/fixtures/InitialParticipantSyncStaging";
import { chainSnapshot } from "@test/fixtures/MilestoneSyncStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { postSnapshotFrom } from "@test/fixtures/ProofOwnerStaging";
import { answerStillSyncing } from "@test/fixtures/SpectatorPostDisputeSyncStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";
import { ZeroHash } from "ethers";

// A participant that holds nothing of the channel syncs from the others like
// any new connection, and takes part afterwards.
describe("E2E: initial sync of a participant", function () {
    it("a participant that missed the opening event connects for the first time → it syncs from the others, authors and signs, and its late opening event is ignored", async function () {
        const h = TestSession.getHarness();
        const { forkId, late, connect, deliverEvents } =
            await openWithoutLateParticipant(h);
        await connect();
        await h.event.waitUntilPeerStatus(late.index, Status.PARTICIPATING);
        await expectEveryoneTakesPart(h, forkId);
        expect((await chainSnapshot(h)).isGenesis).to.equal(true);

        expect(await deliverEvents()).to.deep.equal([]);
        const query = h.control(late).query;
        expect(await query.getForkId().request()).to.equal(forkId);
        expect(await query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
        await TestSession.settleDetached();
    });

    it("a participant restarts with no saved state while the chain is at the opening and the others author → it syncs from the others, authors and signs", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 3);
        await suppressTimeoutChecks(h, [0, 1, 2]);
        await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
        const forkId = h.activeForkId!;
        expect((await chainSnapshot(h)).isGenesis).to.equal(true);

        await restartLastWriter(h, [0, 1, 2]);
        await expectEveryoneTakesPart(h, forkId);
        await TestSession.settleDetached();
    });

    it("no other participant can sync it → it aborts once at the initial sync's deadline, nothing installed, no fatal failure and nobody blacklisted", async function () {
        const h = TestSession.getHarness();
        const { late, connect } = await openWithoutLateParticipant(h);
        const others = [h.getPeer(0), h.getPeer(1)];
        const restore = await answerStillSyncing(h, others);
        const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(late.index);
        try {
            await connect();
            await h.event.waitForPeers("onAbort", [late.index], 1);
            const query = h.control(late).query;
            expect(await query.getForkId().request()).to.equal(ZeroHash);
            for (const { address } of others)
                expect(await query.isBlacklisted(address).request()).to.equal(
                    false
                );
        } finally {
            await restore();
            await releaseDisposal();
        }
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("the others hold a block posted after its author's deadline when the participant connects → its syncs abstain, it neither takes nor signs that block and aborts once at the initial sync's deadline, nobody blacklisted", async function () {
        const h = TestSession.getHarness();
        const { late, connect, signers } =
            await stageLatePostForLateParticipant(h);
        const restoreRecorder = await h.rpcStub.recordSpectateSync(late.index, {
            forward: true
        });
        const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(late.index);
        try {
            await connect();
            await h.event.waitForPeers("onAbort", [late.index], 1);
            const verdicts = (
                await h.rpcStub.spectateSyncSettles(late.index)
            ).map(({ result }) => result.verdict);
            expect(verdicts).to.not.be.empty;
            expect(new Set(verdicts)).to.deep.equal(
                new Set([SyncVerdict.Abstained])
            );
            const query = h.control(late).query;
            expect(await query.getForkId().request()).to.equal(ZeroHash);
            expect(await signers()).to.not.include(late.address);
            for (const index of [0, 1])
                expect(
                    await query
                        .isBlacklisted(h.getPeer(index).address)
                        .request()
                ).to.equal(false);
        } finally {
            await restoreRecorder();
            await releaseDisposal();
        }
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("a participant restarts with no saved state while the chain is past the genesis and seats it → it syncs from the others, authors and signs", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        await suppressTimeoutChecks(h, [0, 1, 2]);
        await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
        const forkId = h.activeForkId!;
        expect(await postSnapshotFrom(h, 0)).to.equal("posted");
        expect((await chainSnapshot(h)).isGenesis).to.equal(false);

        await restartLastWriter(h, [0, 1, 2]);
        expect(
            await h.channelManager.getPendingParticipants(h.channelId),
            "it has its seat again without a new join"
        ).to.deep.equal([]);
        await expectEveryoneTakesPart(h, forkId);
        await TestSession.settleDetached();
    });

    it("a participant restarts with no saved state while the chain is at a reduced fork's genesis that seats it → it syncs from the others, authors and signs", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 2);
        const removedIndex = (await h.query.getNextPeerToWrite()).index;
        const remaining = [0, 1, 2, 3].filter((i) => i !== removedIndex);
        const { newForkId } = await h.scenario.disputeWithReduction({
            maliciousPeerIndex: removedIndex
        });
        await suppressTimeoutChecks(h, remaining);
        await waitForChainAtReducedGenesis(h, newForkId!);

        await restartLastWriter(h, remaining);
        await expectEveryoneTakesPart(h, newForkId!, remaining);
        await TestSession.settleDetached();
    });
});
