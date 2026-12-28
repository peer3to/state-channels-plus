// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import { Block } from "@/models";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import { DisputeFraudProofType } from "@/types/sol-enums";
import { Codec, Type } from "@/utils";
import { hexString } from "@test/factory";
import { MathTestSession } from "@test/harness";
import { expect } from "chai";

export async function assertHistoricalProofAfterSlash() {
    const h = MathTestSession.getHarness();
    await h.scenario.preDisputeSetupDisconnectedPeer({
        withoutCalldataPosts: true
    });
    const forkId = h.activeForkId!;
    for (const peer of h.peers)
        await h.control(peer).stub.stubHoldReductionTasks().request();
    try {
        await h.byzantine.submitDoubleSignBlock(1);
        // no finality while peer 2 is away: the last milestone is the run
        // from the genesis block zero, which may omit auditing data
        await h.assert.dispute.initiatedAndCommitedWait({
            peersIndices: [0, 3],
            expectedCount: 2,
            initiatedWithAuditingData: false
        });
        expect(await h.query.onChainSlashedParticipants()).to.include(
            h.getPeer(1).address
        );
        const { dispute, auditingData } =
            await h.dispute.fetchConstructedDispute(3, forkId);
        // no finality: one genesis-linked run from block 0, all of it the
        // unfinalized tail the audit replays
        const [run] = dispute.input.stateProof.milestones;
        expect(dispute.input.stateProof.milestones.length).to.equal(1);
        expect(
            Block.fromBlockConfirmation(run.blockConfirmations[0]).height
        ).to.equal(0);
        // peer 2, away since the genesis, holds none of the run: a peer that
        // retains a tail block with its state replays only above it
        const result = await h.execOnHost(
            h.getPeer(2),
            async (sm, args) => {
                const ingest = sm.blockIngestService;
                const original = ingest.onBlockConfirmation.bind(ingest);
                const entries: {
                    hash: string;
                    sources: number;
                    participants: string[];
                }[] = [];
                // Observe replay; calldata may reach the queue concurrently.
                ingest.onBlockConfirmation = async (run, options) => {
                    if (
                        options?.validationStrategy
                            ?.enforcesLiveForkAndOrderingGates === false
                    )
                        entries.push({
                            hash: String(run.entry.block.hash),
                            sources: run.entry.sourcesToSignatures.size,
                            // the replay's own proof: the live one holds no
                            // block until an audit has kept its result
                            participants: sm
                                .getStateProof(run)
                                .getParticipantsUnion(
                                    run.entry.block.coordinates,
                                    run.entry.block.stateSnapshotHash
                                )
                                .map(String)
                        });
                    return original(run, options);
                };
                const blacklistBefore = args.honest.map((address) =>
                    sm.p2pManager.isBlacklisted(address)
                );
                try {
                    const run =
                        await sm.p2pManager.localRpc.dispute.runDisputeValidation(
                            args.encodedDispute,
                            { encodedAuditingData: args.encodedAuditingData }
                        );
                    return {
                        run,
                        entries,
                        blacklistBefore,
                        blacklistAfter: args.honest.map((address) =>
                            sm.p2pManager.isBlacklisted(address)
                        ),
                        eligibility:
                            sm.membershipService.getCachedSourceEligibility(
                                args.slashed
                            )
                    };
                } finally {
                    ingest.onBlockConfirmation = original;
                }
            },
            {
                encodedDispute: String(Codec.encode(dispute, Type.Dispute)),
                encodedAuditingData: String(
                    Codec.encode(auditingData, Type.DisputeAuditingData)
                ),
                slashed: h.getPeer(1).address,
                honest: [h.getPeer(0).address, h.getPeer(3).address]
            }
        );
        expect(result.run.outcome).to.equal("returned");
        expect(result.run.storedProof).to.equal(undefined);
        // Concurrent audits may replay the same blocks during this observation.
        // Block zero is the replay base, every later block is replayed.
        expect([
            ...new Set(result.entries.map((entry) => entry.hash))
        ]).to.have.members(
            run.blockConfirmations
                .map((blockConfirmation) =>
                    Block.fromBlockConfirmation(blockConfirmation)
                )
                .filter((block) => block.height > 0)
                .map((block) => String(block.hash))
        );
        for (const entry of result.entries) {
            expect(entry.sources).to.equal(0);
            expect(entry.participants).to.have.members(
                h.peers.map((peer) => peer.address)
            );
        }
        expect(result.eligibility).to.equal(SourceEligibility.SLASHED);
        expect(result.blacklistAfter).to.deep.equal(result.blacklistBefore);
    } finally {
        for (const peer of h.peers)
            await h.control(peer).stub.restoreReductionTasks(true).request();
    }
    await h.dispute.resolveDisputeWait({ forkId });
}

export async function assertMalformedRequiredProofRejected() {
    const h = MathTestSession.getHarness();
    await h.scenario.preDisputeSetupCalldataPath();
    const forkId = h.activeForkId!;
    await h.tamper.stubConstructDispute(
        3,
        (dispute, _sm, args) => {
            dispute.input.stateProof.milestones
                .at(-1)!
                .blockConfirmations.at(-1)!.signedBlock.encodedBlock = String(
                args.encodedMalformedBlock
            );
        },
        { autoRestore: true, args: { encodedMalformedBlock: hexString(128) } }
    );
    await h.byzantine.submitDoubleSignBlock(1);
    await h.assert.dispute.initiatedWait({
        peersIndices: [3],
        initiatedWithAuditingData: true
    });
    await h.event.waitForPeers("onDisputeKilled", [0], 1, { mode: "atLeast" });
    await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
        disputeFraudProofType: DisputeFraudProofType.DisputeInvalidStateProof
    });
    await h.dispute.resolveDisputeWait({
        forkId,
        syntheticOnChainParticipants: 1
    });
}
