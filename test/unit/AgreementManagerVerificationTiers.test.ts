import { CHAIN_READ_FAILED_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import {
    buildProofView,
    walkAcrossAnchorAdvance,
    craftConflictingAnchorRun,
    localFinalizedView,
    stageFinalBlocks,
    stageUnfinalizedFromGenesis,
    storedConfirmations,
    verifyProofView,
    walkAllTiersView
} from "@test/fixtures/ProofOwnerStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("Unit: AgreementManager verification tiers", function () {
    it("RR1: a chain anchor advance during verification returns the checked start and skips malformed old history in persistence", async function () {
        const { anchorHeight, ...walk } = await walkAcrossAnchorAdvance(
            TestSession.getHarness()
        );
        // the held post moves the chain anchor to the next final block
        expect(walk).to.deep.equal({
            valid: true,
            start: anchorHeight + 1,
            final: anchorHeight + 1,
            persisted: true
        });
    });

    it("U26: the latest local finalized state verifies the proof → accepted there, the chain walk never runs", async function () {
        const h = TestSession.getHarness();
        await stageFinalBlocks(h, { postAnchor: true, finalBlocks: 2 });
        const localFinalized = await localFinalizedView(h, 0);
        const view = await buildProofView(h, 0);
        const observed = await h.chainReads.observe(0, "verifyMilestones");

        const verified = await verifyProofView(h, 0, view.stateProof);
        const observation = await observed.observation();
        await observed.restore();

        expect(verified.thrown).to.equal(null);
        expect(verified.walk!.tier).to.equal("localFinalized");
        expect(verified.walk!.valid).to.equal(true);
        expect(verified.walk!.start!.hash).to.equal(localFinalized!.hash);
        expect(observation.local.reads).to.equal(0);
        expect(observation.chain.reads).to.equal(0);
    });

    it("U27: no local finalized state above the genesis anchor → the chain's walk alone accepts the proof, the local diamond is never read", async function () {
        const h = TestSession.getHarness();
        // a posted anchor is itself a local final point: only the genesis
        // leaves the local tier without a start
        const { observerIndex } = await stageUnfinalizedFromGenesis(h);
        const view = await buildProofView(h, observerIndex);
        expect(
            await localFinalizedView(h, observerIndex),
            "nothing above the genesis is provably final"
        ).to.equal(null);
        const tiers = await walkAllTiersView(h, observerIndex, view.stateProof);
        const observed = await h.chainReads.observe(
            observerIndex,
            "verifyMilestones"
        );

        const verified = await verifyProofView(
            h,
            observerIndex,
            view.stateProof
        );
        const observation = await observed.observation();
        await observed.restore();

        expect(tiers.map((walk) => walk.tier)).to.deep.equal(["chain"]);
        expect(verified.walk!.tier).to.equal("chain");
        expect(verified.walk!.valid).to.equal(true);
        expect(verified.walk!.start!.hash).to.equal(view.genesisHash);
        expect(observation.local.reads).to.equal(0);
        expect(observation.chain.reads).to.equal(1);
    });

    it("U27: the local finalized walk returns false (a conflicting block at its height) → the chain's walk accepts the proof", async function () {
        const h = TestSession.getHarness();
        const { anchor } = await stageFinalBlocks(h, {
            postAnchor: true,
            finalBlocks: 0
        });
        // the anchor block, before the next final point prunes it
        const [anchorConfirmation] = await storedConfirmations(h, 0, [
            anchor!.height
        ]);
        await h.transition.advanceState({
            count: 1,
            waitForFinalization: true
        });
        await h.assert.sync.peersInSyncWait();
        const localFinalized = await localFinalizedView(h, 0);
        expect(localFinalized!.height).to.equal(anchor!.height + 1);
        // the author of anchor + 1 also signed a different, linked block there
        const stateProof = await craftConflictingAnchorRun(h, {
            observerIndex: 0,
            anchorHeight: anchor!.height,
            anchorConfirmation,
            linked: true
        });

        const tiers = await walkAllTiersView(h, 0, stateProof);
        const verified = await verifyProofView(h, 0, stateProof);

        expect(tiers.map((walk) => [walk.tier, walk.valid])).to.deep.equal([
            ["localFinalized", false],
            ["chain", true]
        ]);
        expect(verified.walk!.tier).to.equal("chain");
        expect(verified.walk!.valid).to.equal(true);
        expect(verified.walk!.start!.hash).to.equal(anchor!.hash);
    });

    it("U29: a proof every tier rejects (an unlinked block after the anchor) → verification returns the chain's invalid walk", async function () {
        const h = TestSession.getHarness();
        const { anchor } = await stageFinalBlocks(h, {
            postAnchor: true,
            finalBlocks: 0
        });
        // the anchor block, before the next final point prunes it
        const [anchorConfirmation] = await storedConfirmations(h, 0, [
            anchor!.height
        ]);
        await h.transition.advanceState({
            count: 1,
            waitForFinalization: true
        });
        await h.assert.sync.peersInSyncWait();
        const stateProof = await craftConflictingAnchorRun(h, {
            observerIndex: 0,
            anchorHeight: anchor!.height,
            anchorConfirmation,
            linked: false
        });

        const tiers = await walkAllTiersView(h, 0, stateProof);
        const verified = await verifyProofView(h, 0, stateProof);

        expect(tiers.map((walk) => [walk.tier, walk.valid])).to.deep.equal([
            ["localFinalized", false],
            ["chain", false]
        ]);
        expect(verified.thrown).to.equal(null);
        expect(verified.walk!.tier).to.equal("chain");
        expect(verified.walk!.valid).to.equal(false);
    });

    it("U30: the local finalized tier's walk fails on the node RPC connection → verification throws, no later tier runs", async function () {
        const h = TestSession.getHarness();
        await stageFinalBlocks(h, { postAnchor: true, finalBlocks: 1 });
        const view = await buildProofView(h, 0);
        expect(
            await localFinalizedView(h, 0),
            "the local tier has a start"
        ).to.not.equal(null);
        const localTier = await h.chainReads.observe(
            0,
            "verifyMilestonesFromTrustedStart"
        );
        const chainTier = await h.chainReads.observe(0, "verifyMilestones");
        await h.chainReads.failNextChainRead(
            0,
            "verifyMilestonesFromTrustedStart",
            "transport"
        );

        const verified = await verifyProofView(h, 0, view.stateProof);
        const local = await localTier.observation();
        const chain = await chainTier.observation();
        await localTier.restore();
        await chainTier.restore();

        expect(verified.walk).to.equal(null);
        expect(verified.thrown).to.contain(CHAIN_READ_FAILED_MESSAGE);
        expect(local.chain.failures).to.have.length(1);
        expect(chain.chain.reads).to.equal(0);
        expect(chain.local.reads).to.equal(0);
        await TestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
    });

    it("U30: the chain walk fails on the node RPC connection → verification throws instead of returning an invalid verdict", async function () {
        const h = TestSession.getHarness();
        // only the genesis leaves the local tier without a start
        const { observerIndex } = await stageUnfinalizedFromGenesis(h);
        const view = await buildProofView(h, observerIndex);
        expect(
            await localFinalizedView(h, observerIndex),
            "nothing above the genesis is provably final"
        ).to.equal(null);
        const observed = await h.chainReads.observe(
            observerIndex,
            "verifyMilestones"
        );
        await h.chainReads.failNextChainRead(
            observerIndex,
            "verifyMilestones",
            "transport"
        );

        const verified = await verifyProofView(
            h,
            observerIndex,
            view.stateProof
        );
        const observation = await observed.observation();
        await observed.restore();

        expect(verified.walk).to.equal(null);
        expect(verified.thrown).to.contain(CHAIN_READ_FAILED_MESSAGE);
        expect(observation.local.reads).to.equal(0);
        expect(observation.chain.failures).to.have.length(1);
        await TestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
    });
});
