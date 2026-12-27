import { DisputeFraudProofType } from "@/types/sol-enums";
import { ForkId } from "@/types/types";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// Randomly inject blocks with incorrect channelId and/or forkId
// into the stateProof.

describe("E2E: dispute validation / stateProof / block injection with incorrect channelId/forkId", function () {
    // preDisputeSetupDisconnectedPeer: peer 2 never signs, so the proof is one
    // unfinalized genesis block-0 milestone; every block of it is eligible.
    // Genesis is implicitly final, so that milestone omits auditing data.
    describe("genesis block-0 milestone (unfinalized)", function () {
        it("stateProof.milestones[0].blockConfirmations[-1].header.channelId = random → DisputeStateProofHeaderMismatch", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const forkId = h.activeForkId!;

            await h.tamper.stubConstructDispute(3, async (dispute, sm) => {
                const d = sm.p2pManager.localRpc.dispute;
                await d.expectUnfinalizedStateProof(
                    dispute.input.forkId as ForkId,
                    dispute.input.stateProof
                );
                await d.rewriteLastMilestoneSignedBlockInDispute(
                    dispute,
                    (bs) =>
                        d.blockStructWithTransactionHeader(bs, {
                            channelId: d.randomHash()
                        })
                );
            });

            await h.byzantine.submitDoubleSignBlock(1);

            await h.assert.dispute.initiatedWait({
                peersIndices: [3],
                initiatedWithAuditingData: false
            });

            await h.event.waitForPeers("onDisputeKilled", [0], 1, {
                mode: "atLeast"
            });
            await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
                disputeFraudProofType:
                    DisputeFraudProofType.DisputeStateProofHeaderMismatch
            });
            await h.dispute.resolveDisputeWait({ forkId });
        });

        it("stateProof.milestones[0].blockConfirmations[-1].header.forkId = random → DisputeStateProofHeaderMismatch", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const forkId = h.activeForkId!;

            await h.tamper.stubConstructDispute(3, async (dispute, sm) => {
                const d = sm.p2pManager.localRpc.dispute;
                await d.expectUnfinalizedStateProof(
                    dispute.input.forkId as ForkId,
                    dispute.input.stateProof
                );
                await d.rewriteLastMilestoneSignedBlockInDispute(
                    dispute,
                    (bs) =>
                        d.blockStructWithTransactionHeader(bs, {
                            forkId: d.randomHash()
                        })
                );
            });

            await h.byzantine.submitDoubleSignBlock(1);

            await h.assert.dispute.initiatedWait({
                peersIndices: [3],
                initiatedWithAuditingData: false
            });

            await h.event.waitForPeers("onDisputeKilled", [0], 1, {
                mode: "atLeast"
            });
            await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
                disputeFraudProofType:
                    DisputeFraudProofType.DisputeStateProofHeaderMismatch
            });
            await h.dispute.resolveDisputeWait({ forkId });
        });

        it("stateProof.milestones[0].blockConfirmations[1].header.forkId = random (block one) → DisputeStateProofHeaderMismatch", async function () {
            // Block one, the first peer-produced block after the genesis
            // block zero, on a wrong fork must be caught by the Solidity
            // header-mismatch check and kill the dispute BEFORE the pipeline
            // runs - so the dispute-strategy wrong-genesis path is only ever
            // reached for a block one that is genuinely on the disputed fork.
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const forkId = h.activeForkId!;

            await h.tamper.stubConstructDispute(3, async (dispute, sm) => {
                const d = sm.p2pManager.localRpc.dispute;
                await d.expectUnfinalizedStateProof(
                    dispute.input.forkId as ForkId,
                    dispute.input.stateProof
                );
                await d.rewriteMilestoneSignedBlockAtIndex(
                    dispute,
                    0,
                    1,
                    (bs) =>
                        d.blockStructWithTransactionHeader(bs, {
                            forkId: d.randomHash()
                        })
                );
            });

            await h.byzantine.submitDoubleSignBlock(1);

            await h.assert.dispute.initiatedWait({
                peersIndices: [3],
                initiatedWithAuditingData: false
            });

            await h.event.waitForPeers("onDisputeKilled", [0], 1, {
                mode: "atLeast"
            });
            await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
                disputeFraudProofType:
                    DisputeFraudProofType.DisputeStateProofHeaderMismatch
            });
            await h.dispute.resolveDisputeWait({ forkId });
        });
    });

    // preDisputeSetupCalldataPath: the last milestone starts at its
    // threshold-final block, which is also its last block. That first block
    // is the protected boundary, so the header check does not judge it; the
    // state-proof walk rejects the foreign block instead.
    describe("milestone blockConfirmations", function () {
        it("stateProof.milestones[-1].blockConfirmations[-1].header.channelId = random (protected first block) → DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const forkId = h.activeForkId!;

            await h.tamper.stubConstructDispute(3, async (dispute, sm) => {
                const d = sm.p2pManager.localRpc.dispute;
                if (
                    dispute.input.stateProof.milestones.at(-1)
                        ?.blockConfirmations.length !== 1
                ) {
                    throw new Error(
                        "expected the last milestone to hold only its first block"
                    );
                }
                await d.rewriteLastMilestoneSignedBlockInDispute(
                    dispute,
                    (bs) =>
                        d.blockStructWithTransactionHeader(bs, {
                            channelId: d.randomHash()
                        })
                );
            });

            await h.byzantine.submitDoubleSignBlock(1);

            await h.assert.dispute.initiatedWait({
                peersIndices: [3],
                initiatedWithAuditingData: true
            });

            await h.event.waitForPeers("onDisputeKilled", [0], 1, {
                mode: "atLeast"
            });
            await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
                disputeFraudProofType:
                    DisputeFraudProofType.DisputeInvalidStateProof
            });
            await h.dispute.resolveDisputeWait({
                forkId,
                syntheticOnChainParticipants: 1
            });
        });

        it("stateProof.milestones[-1].blockConfirmations[-1].header.forkId = random (protected first block) → DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const forkId = h.activeForkId!;

            await h.tamper.stubConstructDispute(3, async (dispute, sm) => {
                const d = sm.p2pManager.localRpc.dispute;
                if (
                    dispute.input.stateProof.milestones.at(-1)
                        ?.blockConfirmations.length !== 1
                ) {
                    throw new Error(
                        "expected the last milestone to hold only its first block"
                    );
                }
                await d.rewriteLastMilestoneSignedBlockInDispute(
                    dispute,
                    (bs) =>
                        d.blockStructWithTransactionHeader(bs, {
                            forkId: d.randomHash()
                        })
                );
            });

            await h.byzantine.submitDoubleSignBlock(1);

            await h.assert.dispute.initiatedWait({
                peersIndices: [3],
                initiatedWithAuditingData: true
            });

            await h.event.waitForPeers("onDisputeKilled", [0], 1, {
                mode: "atLeast"
            });
            await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
                disputeFraudProofType:
                    DisputeFraudProofType.DisputeInvalidStateProof
            });
            await h.dispute.resolveDisputeWait({
                forkId,
                syntheticOnChainParticipants: 1
            });
        });
    });

    describe("dispute.input fields (channelId, forkId)", function () {
        it.skip("dispute.input.channelId = random → upload fails → ErrorCantParticipateInDispute", function () {
            // Covered in test/e2e/disputeValidation/uploadRevert/channelId.test.ts
            // (reverts at upload; does not reach stateProof header checks).
        });

        it.skip("dispute.input.forkId = random (stateProof still on real fork) → junk fork ignored", function () {
            // Covered in test/e2e/disputeValidation/disputeInputFields/forkId.test.ts
            // (input-only tamper; stateProof headers still on the real fork).
        });

        describe("uniform junk forkId (dispute.input + entire stateProof)", function () {
            it("genesis block-0 milestone: uniform junk forkId → committed, no kill, honest peers stay on current fork", async function () {
                const h = TestSession.getHarness();
                await h.scenario.preDisputeSetupDisconnectedPeer();
                const originalForkId = h.context.originalForkId!;

                await h.tamper.stubConstructDispute(3, async (dispute, sm) => {
                    const d = sm.p2pManager.localRpc.dispute;
                    await d.expectUnfinalizedStateProof(
                        dispute.input.forkId as ForkId,
                        dispute.input.stateProof
                    );
                    await d.rewriteUniformForkIdInDispute(
                        dispute,
                        d.randomHash()
                    );
                });

                await h.byzantine.submitDoubleSignBlock(1);

                await h.assert.dispute.initiatedWait({
                    peersIndices: [3],
                    initiatedWithAuditingData: false
                });

                await h.assert.dispute.committedWait({
                    peersIndices: h.getHonestPeers().map((p) => p.index),
                    expectedCount: 1
                });

                await h.event.waitWhileEventCountsStayAtMost(
                    "onDisputeKilled",
                    h.getHonestPeers().map((p) => p.index),
                    { durationMs: 6000, maxCount: 0 }
                );

                for (const p of h.getHonestPeers()) {
                    const forkId = await h
                        .control(p)
                        .query.getForkId()
                        .request();
                    expect(forkId, `peer ${p.index} forkId changed`).to.equal(
                        originalForkId
                    );
                }
            });

            it("milestones: uniform junk forkId → committed, no kill, honest peers stay on current fork", async function () {
                const h = TestSession.getHarness();
                await h.scenario.preDisputeSetupCalldataPath();
                const originalForkId = h.context.originalForkId!;

                await h.tamper.stubConstructDispute(3, async (dispute, sm) => {
                    const d = sm.p2pManager.localRpc.dispute;
                    await d.rewriteUniformForkIdInDispute(
                        dispute,
                        d.randomHash()
                    );
                });

                await h.byzantine.submitDoubleSignBlock(1);

                await h.assert.dispute.initiatedWait({
                    peersIndices: [3],
                    initiatedWithAuditingData: true
                });

                await h.assert.dispute.committedWait({
                    peersIndices: h.getHonestPeers().map((p) => p.index),
                    expectedCount: 1
                });

                await h.event.waitWhileEventCountsStayAtMost(
                    "onDisputeKilled",
                    h.getHonestPeers().map((p) => p.index),
                    { durationMs: 6000, maxCount: 0 }
                );

                for (const p of h.getHonestPeers()) {
                    const forkId = await h
                        .control(p)
                        .query.getForkId()
                        .request();
                    expect(forkId, `peer ${p.index} forkId changed`).to.equal(
                        originalForkId
                    );
                }
            });
        });
    });
});
