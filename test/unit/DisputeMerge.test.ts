import { byAddress } from "@test/fixtures/CosignedDisputeStaging";
import {
    mergeOn,
    reducedOutcome,
    viewOf
} from "@test/fixtures/DisputeRoundStaging";
import { commitmentOf } from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    addFreshSpectator,
    joinAsPendingParticipant
} from "@test/fixtures/OlderDisputeStaging";
import { MathTestSession as TestSession } from "@test/harness";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

/** Four members at one block, in address order, and the view of each. */
async function stageViews() {
    const h = TestSession.getHarness();
    await h.lifecycle.start(4, 2, { isCosigned: true });
    await h.assert.sync.peersInSyncWait();
    const members = byAddress(h.peers);
    const views: DisputeStruct[] = [];
    for (const member of members) views.push((await viewOf(h, member)).dispute);
    return { h, members, views };
}

/** Two members' views at blocks two and three, and the two next writers after block two. */
async function stageTwoTips() {
    const h = TestSession.getHarness();
    await h.lifecycle.start(4, 2, { isCosigned: true });
    await h.assert.sync.peersInSyncWait();
    const [member, other, ...rest] = byAddress(h.peers);
    const nextWriter = () => h.control(member).query.getNextToWrite().request();
    const writers = [await nextWriter()];
    const older = (await viewOf(h, member)).dispute;
    // one signature stays missing: the newer block is not final, so the older view still counts
    const silent = rest.find(({ address }) => address !== writers[0])!;
    await h.rpcStub.dropNetworkConfirmations(silent.index);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: h.peers
            .filter((peer) => peer !== silent)
            .map(({ index }) => index),
        waitForFinalization: false
    });
    writers.push(await nextWriter());
    const newer = (await viewOf(h, other)).dispute;
    return { h, member, cheater: rest[0].address, older, newer, writers };
}

/** `view` with a timeout of `participant` at `blockHeight`. */
function withTimeout(
    view: DisputeStruct,
    participant: string,
    blockHeight: number
): void {
    view.input.timeout = {
        ...view.input.timeout,
        participant,
        blockHeight
    };
}

describe("Unit: merged dispute", function () {
    it("two members that hold the same views in another order build identical bytes, on the lowest address's view", async function () {
        const { h, members, views } = await stageViews();

        const first = await mergeOn(h, members[0], views);
        const second = await mergeOn(h, members[3], [...views].reverse());

        expect(commitmentOf(first!)).to.equal(commitmentOf(second!));
        expect(first!.input.disputer).to.equal(members[0].address);
        expect(first!.postedAuditingData).to.equal(false);
    });

    it("a view of a higher address proves a newer block → it is the base and its author is the disputer", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2, { isCosigned: true });
        const [low, ...higher] = byAddress(h.peers);
        const older = (await viewOf(h, low)).dispute;
        await h.transition.advanceState({ count: 1 });
        const newer = (await viewOf(h, higher[1])).dispute;

        const merged = await mergeOn(h, low, [older, newer]);

        expect(merged!.input.disputer).to.equal(higher[1].address);
        expect(merged!.input.latestStateSnapshotHash).to.equal(
            newer.input.latestStateSnapshotHash
        );
    });

    it("a joiner's view names a newer inbound head than the base → the merged dispute carries that head", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2, { isCosigned: true });
        const joiner = h.getPeer(
            await addFreshSpectator(h, { authoringPeerIndices: [0, 1, 2] })
        );
        for (const { index } of h.peers) {
            await h.byzantine.stubPendingInboundInclusion(index);
            await h.rpcStub.suppressTimeoutCheck(index);
        }
        const member = h.getPeer(0);
        const older = (await viewOf(h, member)).dispute;
        await joinAsPendingParticipant(h, joiner.index, [0, 1, 2]);
        const newer = (await viewOf(h, joiner)).dispute;

        const merged = await mergeOn(h, member, [older, newer]);

        const { latestInboundMessageBlockHash: chainHead } =
            await h.channelManager.getChannelBalance(h.channelId);
        expect(older.input.latestInboundMessageBlockHash).to.not.equal(
            chainHead
        );
        expect(merged!.input.latestInboundMessageBlockHash).to.equal(chainHead);
        expect(merged!.input.lastInboundMessageBlockHeight).to.equal(
            newer.input.lastInboundMessageBlockHeight
        );
    });

    it("the leaves of all views are listed once each in address order", async function () {
        const { h, members, views } = await stageViews();
        views[3].input.selfRemovals = [members[3].address];
        views[1].input.selfRemovals = [members[1].address];

        const merged = await mergeOn(h, members[0], views);

        expect(merged!.input.selfRemovals).to.deep.equal([
            members[1].address,
            members[3].address
        ]);
        expect(merged!.input.requireExistingDisputeWindow).to.equal(false);
    });

    it("a slashed member's view gives no base, timeout or leave, and its leave is not listed", async function () {
        const { h, members, views } = await stageViews();
        const [cheater, next, accuser] = members;
        views[0].input.selfRemovals = [cheater.address];
        withTimeout(views[0], next.address, 3);
        views[2].input.onChainSlashes = [cheater.address];
        expect(accuser.address).to.equal(views[2].input.disputer);

        const merged = await mergeOn(h, accuser, views);

        expect(merged!.input.disputer).to.equal(next.address);
        expect(merged!.input.onChainSlashes).to.deep.equal([cheater.address]);
        expect(merged!.input.selfRemovals).to.deep.equal([]);
        expect(merged!.input.timeout.participant).to.equal(ZeroAddress);
    });

    it("a slashed member's dispute that stands in the window still counts for the base", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2, { isCosigned: true });
        const [cheater, ...others] = h.peers;
        const older = [];
        for (const peer of others) older.push((await viewOf(h, peer)).dispute);
        older[0].input.onChainSlashes = [cheater.address];
        await h.transition.advanceState({ count: 1 });
        const committed = (await viewOf(h, cheater)).dispute;

        const merged = await mergeOn(h, others[0], older, [committed]);

        expect(merged!.input.latestStateSnapshotHash).to.equal(
            committed.input.latestStateSnapshotHash
        );
        expect(merged!.input.onChainSlashes).to.deep.equal([cheater.address]);
    });

    it("a slash of an address that is no participant of the base state is left out", async function () {
        const { h, members, views } = await stageViews();
        const departed = `0x${"11".repeat(20)}`;
        views[0].input.onChainSlashes = [departed];

        const merged = await mergeOn(h, members[0], views);

        expect(merged!.input.onChainSlashes).to.deep.equal([]);
    });

    it("the plain timeout of another view at the height after the base → kept, and forced", async function () {
        const { h, members, views } = await stageViews();
        withTimeout(views[2], members[1].address, 3);

        const merged = await mergeOn(h, members[0], views);

        expect(merged!.input.timeout.participant).to.equal(members[1].address);
        expect(merged!.input.timeout.isForced).to.equal(true);
    });

    it("a view a block behind times out the writer of that block → that timeout wins the reduction and no dispute can state it: nothing is merged", async function () {
        const { h, member, older, newer, writers } = await stageTwoTips();
        withTimeout(older, writers[0], 3);
        withTimeout(newer, writers[1], 4);

        const merged = await mergeOn(h, member, [older, newer]);

        expect(merged).to.equal(undefined);
    });

    it("a view a block behind has a timeout and another lists a slash → the slash cancels the timeout, and the merged outcome is the reduction's", async function () {
        const { h, member, cheater, older, newer, writers } =
            await stageTwoTips();
        withTimeout(older, writers[0], 3);
        newer.input.onChainSlashes = [cheater];

        const merged = await mergeOn(h, member, [older, newer]);

        expect(merged!.input.timeout.participant).to.equal(ZeroAddress);
        expect(merged!.outputSnapshotDataHash).to.equal(
            await reducedOutcome(h, member, [older, newer])
        );
    });

    it("a timeout of the next writer next to a slash → the merged dispute states no timeout, and its outcome is the reduction's", async function () {
        const { h, members, views } = await stageViews();
        withTimeout(views[1], members[3].address, 3);
        views[2].input.onChainSlashes = [members[0].address];

        const merged = await mergeOn(h, members[1], views);

        expect(merged!.input.onChainSlashes).to.deep.equal([
            members[0].address
        ]);
        expect(merged!.input.timeout.participant).to.equal(ZeroAddress);
        expect(merged!.outputSnapshotDataHash).to.equal(
            await reducedOutcome(h, members[1], views)
        );
    });

    it("two leaves in views at different blocks → the merged outcome is the reduction's", async function () {
        const { h, member, older, newer } = await stageTwoTips();
        for (const { input } of [older, newer])
            input.selfRemovals = [input.disputer];

        const merged = await mergeOn(h, member, [older, newer]);

        expect(merged!.input.selfRemovals).to.have.length(2);
        expect(merged!.outputSnapshotDataHash).to.equal(
            await reducedOutcome(h, member, [older, newer])
        );
    });

    it("two views time out the next writer → the merged outcome is the reduction's", async function () {
        const { h, members, views } = await stageViews();
        withTimeout(views[1], members[3].address, 3);
        withTimeout(views[2], members[3].address, 3);
        views[2].input.timeout.minTimeStamp = 1;

        const merged = await mergeOn(h, members[0], views);

        expect(merged!.input.timeout.participant).to.equal(members[3].address);
        expect(merged!.outputSnapshotDataHash).to.equal(
            await reducedOutcome(h, members[0], views)
        );
    });

    it("a base whose author has no reason → the merged dispute needs no open window", async function () {
        const { h, members, views } = await stageViews();
        views[3].input.selfRemovals = [members[3].address];

        const merged = await mergeOn(h, members[0], views);

        expect(merged!.input.disputer).to.equal(members[0].address);
        expect(views[0].input.requireExistingDisputeWindow).to.equal(true);
        expect(merged!.input.requireExistingDisputeWindow).to.equal(false);
    });
});
