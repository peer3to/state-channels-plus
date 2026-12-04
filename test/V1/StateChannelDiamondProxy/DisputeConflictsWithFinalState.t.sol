pragma solidity ^0.8.8;

import {StateProofStaging} from "../harness/StateProofStaging.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/DisputeFraudProofTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// The conflict counter (plan "Dispute that conflicts with a final state"): a dispute whose proof holds a block at the
/// height of a threshold-final state F of the same fork that commits another snapshot is killed. The kill slashes S,
/// the members of F's signer set (the union of F's last hop, or the anchor's participants when F is the anchor) whose
/// signature counts for that block X. When X is the threshold hop of the dispute's last milestone and the agreed block
/// is that hop, they are the union members the dispute's own walk counts to prove X final. Otherwise, and when that walk
/// does not reach the threshold, they are the signers of X and of the blocks linked after it in its run (virtual
/// voting). The agreed block B of the dispute's last milestone, whose snapshot the proof carries, bounds the inbound
/// check.
/// The chain anchor is 5 {A, B}; the challenger's final proof hops to F = 7 signed by A and B. A's dispute carries the
/// run 5..8 from the anchor. Controls that do not kill: the same snapshot at F's height, a block above F, a final proof
/// on another fork, an invalid final proof, the fork genesis as the final point, and a block the dispute's walk does
/// not check.
// test naming: test_<plan case>_<scenario>
contract DisputeConflictsWithFinalStateTest is StateProofStaging {
    function setUp() public {
        _stageGenesisChannel();
    }

    /// the challenger's final proof to F = 7, its hop signed by `signers`, naming `proofForkId`
    function _finalAtSeven(bytes32 proofForkId, uint256[] memory signers)
        internal
        view
        returns (ProofWalkInput memory)
    {
        StateSnapshot[] memory snapshots = _entries(_snapshot(7, genesisData.participants));
        return _finalProof(proofForkId, _one(_hopRun(snapshots[0], 1, signers)), snapshots);
    }

    /// A's dispute: the run 5..8 from the anchor 5; with `forked` its block 7 commits another snapshot (and 8 follows)
    function _anchorRunDispute(bool forked) internal returns (Dispute memory dispute) {
        _seedAnchor(5);
        MilestoneProof memory run = _run(5, 4, keccak256("block 4"), _signers(ALICE_KEY));
        if (forked) _commitAt(run, 2, keccak256("a forked state at 7"), _signers(ALICE_KEY));
        dispute = _dispute(_one(run));
        _commit(dispute);
    }

    function test_conflictWithFinalState_blockAtTheFinalHeightCommittingAnotherSnapshotKillsTheDispute() public {
        Dispute memory dispute = _anchorRunDispute(true);
        ProofWalkInput memory finalProof = _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY));
        assertEq(_diamond().verifyMilestones(finalProof).finalizedSnapshot.blockHeight, 7, "F is block 7");

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(finalProof, 0, 2, _snapshot(5, genesisData.participants))
        );

        // F's signers are its hop's union {A, B}. Block 7 is a tail block of the anchor run: it and block 8 are signed by
        // A alone, so S = {A} ∩ {A, B} = {A}
        _assertConflictKilled(dispute, _set(alice));
    }

    function test_conflictWithFinalState_sameSnapshotAtTheFinalHeightDoesNotKill() public {
        Dispute memory dispute = _anchorRunDispute(false);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 0, 2, _snapshot(5, genesisData.participants)
            )
        );

        _assertRejected(dispute);
    }

    function test_conflictWithFinalState_blockAboveTheFinalHeightDoesNotKill() public {
        Dispute memory dispute = _anchorRunDispute(true);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 0, 3, _snapshot(5, genesisData.participants)
            )
        );

        _assertRejected(dispute);
    }

    function test_conflictWithFinalState_finalProofOnAnotherForkDoesNotKill() public {
        Dispute memory dispute = _anchorRunDispute(true);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(
                _finalAtSeven(keccak256("another fork"), _signers(ALICE_KEY, BOB_KEY)),
                0,
                2,
                _snapshot(5, genesisData.participants)
            )
        );

        _assertRejected(dispute);
    }

    function test_conflictWithFinalState_invalidFinalProofDoesNotKill() public {
        Dispute memory dispute = _anchorRunDispute(true);
        // the hop to 7 needs A and B; only A signed
        ProofWalkInput memory finalProof = _finalAtSeven(forkId, _signers(ALICE_KEY));
        assertFalse(_diamond().verifyMilestones(finalProof).valid, "the final proof does not walk");

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(finalProof, 0, 2, _snapshot(5, genesisData.participants))
        );

        _assertRejected(dispute);
    }

    function test_conflictWithFinalState_forkGenesisAsTheFinalPointDoesNotKill() public {
        // no anchor: the dispute's block 0 commits a snapshot, never the genesis itself
        Dispute memory dispute = _dispute(_one(_genesisRun(2, genesisData.participants, _signers(ALICE_KEY, BOB_KEY))));
        _commit(dispute);
        ProofWalkInput memory finalProof = _finalProof(forkId, new MilestoneProof[](0), new StateSnapshot[](0));
        assertTrue(_diamond().verifyMilestones(finalProof).valid, "the empty proof walks to the genesis");

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(finalProof, 0, 0, _snapshot(0, genesisData.participants))
        );

        _assertRejected(dispute);
    }

    function test_conflictWithFinalState_blockOfHistoryBelowTheAnchorDoesNotKill() public {
        _seedAnchor(5);
        // a milestone wholly below the anchor (judged by its last block, 4) whose first block claims height 7
        MilestoneProof memory below = _run(3, 2, keccak256("block 2"), _signers(ALICE_KEY));
        Block memory b = _decode(below, 0);
        b.transaction.header.transactionCnt = 7;
        b.stateSnapshotHash = keccak256("a forked state at 7");
        below.blockConfirmations[0] = _blockConfirmation(abi.encode(b), _signers(ALICE_KEY));
        MilestoneProof memory run = _run(5, 2, keccak256("block 4"), _signers(ALICE_KEY));
        Dispute memory dispute = _dispute(_two(below, run));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 0, 0, _snapshot(5, genesisData.participants)
            )
        );

        _assertRejected(dispute);
    }

    // ==================== boundaries ====================

    function test_conflictWithFinalState_realFinalStateOnAnotherForkDoesNotKill() public {
        ProofWalkInput memory finalProof = _otherForkFinalAtSeven(keccak256("another fork"));
        // this fork's dispute walks from its genesis; its block 7 commits this fork's snapshot
        Dispute memory dispute = _dispute(_one(_genesisRun(8, genesisData.participants, _signers(ALICE_KEY, BOB_KEY))));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(finalProof, 0, 7, _snapshot(0, genesisData.participants))
        );

        _assertRejected(dispute);
    }

    function test_conflictWithFinalState_conflictingBlockNamingAnotherForkDoesNotKill() public {
        _seedAnchor(5);
        MilestoneProof memory run = _run(5, 4, keccak256("block 4"), _signers(ALICE_KEY));
        // block 7 names another fork and commits another snapshot
        _otherForkAt(run, 2);
        _commitAt(run, 2, keccak256("a forked state at 7"), _signers(ALICE_KEY));
        Dispute memory dispute = _dispute(_one(run));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 0, 2, _snapshot(5, genesisData.participants)
            )
        );

        _assertRejected(dispute);
    }

    function test_conflictWithFinalState_blockBeforeTheAnchorBlockInTheRunIsNoConflict() public {
        _seedAnchor(5);
        // the run 3..8 holds the anchor at position 2; position 1, history the walk does not check, claims height 7
        MilestoneProof memory run = _run(3, 6, keccak256("block 2"), _signers(ALICE_KEY));
        Block memory b = _decode(run, 1);
        b.transaction.header.transactionCnt = 7;
        b.stateSnapshotHash = keccak256("a forked state at 7");
        _replaceBlock(run, 1, b, _signers(ALICE_KEY));
        Dispute memory dispute = _dispute(_one(run));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 0, 1, _snapshot(5, genesisData.participants)
            )
        );

        _assertRejected(dispute);
    }

    function test_conflictWithFinalState_anchorRunAsTheFinalProofProvesTheAnchor() public {
        StateSnapshot memory anchor = _seedAnchor(5);
        // the final proof is the anchor run alone: F is the anchor
        ProofWalkInput memory finalProof =
            _finalProof(forkId, _one(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY))), _entries(anchor));
        assertEq(_diamond().verifyMilestones(finalProof).finalizedSnapshot.blockHeight, 5, "premise: F = anchor");
        // the dispute's block 5 commits another snapshot than the anchor; B co-signs the linked block 6
        MilestoneProof memory run = _run(5, 3, keccak256("block 4"), _signers(ALICE_KEY));
        _commitAt(run, 0, keccak256("a forked state at 5"), _signers(ALICE_KEY));
        _coSign(run, 1, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _dispute(_one(run));
        _commit(dispute);

        _apply(dispute, DisputeFraudProofType.DisputeConflictsWithFinalState, _conflictProof(finalProof, 0, 0, anchor));

        // F is the anchor, so F's signers are the anchor's participants {A, B}. Block 5 is a tail block of the anchor
        // run: A signed it, A and B signed the linked block 6, A block 7, so S = {A, B}
        _assertConflictKilled(dispute, _set(alice, bob));
    }

    function test_conflictWithFinalState_anchorAsTheFinalPointDoesNotSlashAPendingJoinerThatSignedTheRun() public {
        StateSnapshot memory anchor = _seedAnchor(5);
        // C's JOIN is stored after the anchor's inbound head: C is a pending joiner, outside the anchor's participants
        _seedJoin(bytes32(0), 1, carol);
        ProofWalkInput memory finalProof =
            _finalProof(forkId, _one(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY))), _entries(anchor));
        // the dispute's block 5 commits another snapshot than the anchor, signed by A and C; B co-signs block 6
        MilestoneProof memory run = _run(5, 2, keccak256("block 4"), _signers(ALICE_KEY));
        _commitAt(run, 0, keccak256("a forked state at 5"), _signers(ALICE_KEY, CAROL_KEY));
        _coSign(run, 1, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _dispute(_one(run));
        _commit(dispute);

        _apply(dispute, DisputeFraudProofType.DisputeConflictsWithFinalState, _conflictProof(finalProof, 0, 0, anchor));

        // F's signers are the anchor's participants {A, B}. Blocks 5 and 6 are signed by A, C and B, so
        // S = {A, C, B} ∩ {A, B} = {A, B}
        _assertConflictKilled(dispute, _set(alice, bob));
        assertFalse(harness.isSlashed(CHANNEL, carol), "the pending joiner is outside F's signer set");
    }

    function test_conflictWithFinalState_conflictingFirstBlockOfASecondHopMilestoneKills() public {
        _seedAnchor(5);
        // the anchor run [5, 6], then a hop to 7 committing another snapshot than F
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(alice)), 1, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _dispute(_two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(_finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, _snapshot(7, _set(alice)))
        );

        // F's signers are its hop's union {A, B}. The dispute's last hop to 7 has the union anchor {A, B} ∪ {A} = {A, B}
        // and both signed it, so the walk counts {A, B}: S = {A, B} ∩ {A, B}, the challenger B with A
        _assertConflictKilled(dispute, _set(alice, bob));
    }

    function test_conflictWithFinalState_signersOfOnlyTheBlockAfterTheConflictingHopAreSlashed() public {
        _seedAnchor(5);
        // the dispute's hop to 7 is authored and signed by C alone; A and B sign only the linked block 8
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(alice)), 2, _signers(ALICE_KEY));
        _authorAt(hop, 0, _signers(CAROL_KEY));
        _coSign(hop, 1, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _dispute(_two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(_finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, _snapshot(7, _set(alice)))
        );

        // the hop's union is {A, B}; C is not in it. The walk reaches the threshold only with block 8, signed by A and
        // B: S = {A, B} ∩ F's {A, B}. No signer of block 7 itself is in F's signer set
        _assertConflictKilled(dispute, _set(alice, bob));
    }

    function test_conflictWithFinalState_tailBlockAfterABrokenLinkDoesNotCount() public {
        _seedAnchor(5);
        // the anchor run 5..8: block 7 commits another snapshot, signed by A; block 8 does not link to it and is
        // co-signed by B
        MilestoneProof memory run = _run(5, 4, keccak256("block 4"), _signers(ALICE_KEY));
        _commitAt(run, 2, keccak256("a forked state at 7"), _signers(ALICE_KEY));
        _breakLinkAt(run, 3);
        _coSign(run, 3, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _dispute(_one(run));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 0, 2, _snapshot(5, genesisData.participants)
            )
        );

        // block 7 is a tail block signed by A; block 8 breaks the link, so B's signature on it does not count:
        // S = {A} ∩ F's {A, B} = {A}
        _assertConflictKilled(dispute, _set(alice));
    }

    function test_CN3_finalProofWhoseHopSnapshotNamesAnotherHeightDoesNotKill() public {
        // A's honest run 5..8: its block 7 commits the snapshot at 7
        Dispute memory dispute = _anchorRunDispute(false);
        // the challenger's "F = 7" is block 6 committing a snapshot that names height 7, signed by A and B
        StateSnapshot memory misHeighted = _snapshot(7, _set(alice));
        MilestoneProof memory hop = _thresholdRun(6, 1, genesisData.participants, _signers(ALICE_KEY, BOB_KEY));
        _commitAt(hop, 0, keccak256(abi.encode(misHeighted)), _signers(ALICE_KEY, BOB_KEY));
        ProofWalkInput memory finalProof = _finalProof(forkId, _one(hop), _entries(misHeighted));
        bytes memory proof = _conflictProof(finalProof, 0, 2, _snapshot(5, genesisData.participants));
        assertFalse(_diamond().verifyMilestones(finalProof).valid, "F's hop proves no state at another height");

        _apply(dispute, DisputeFraudProofType.DisputeConflictsWithFinalState, proof);

        _assertRejected(dispute);
    }

    function test_conflictWithFinalState_staleFinalProofBelowAnAdvancedAnchorProvesTheAnchor() public {
        ProofWalkInput memory finalProof = _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY));
        // the chain anchor moves past F = 7: the proof's milestone is skipped, its final point is the anchor 8
        _seedAnchor(8);
        assertEq(_diamond().verifyMilestones(finalProof).finalizedSnapshot.blockHeight, 8, "F is the chain anchor");
        MilestoneProof memory run = _run(8, 2, keccak256("block 7"), _signers(ALICE_KEY));
        _commitAt(run, 0, keccak256("a forked state at 8"), _signers(ALICE_KEY));
        Dispute memory dispute = _dispute(_one(run));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(finalProof, 0, 0, _snapshot(8, genesisData.participants))
        );

        // F is the anchor 8, so F's signers are its participants {A, B}. Block 8 is a tail block of the anchor run:
        // it and block 9 are signed by A alone, so S = {A}
        _assertConflictKilled(dispute, _set(alice));
    }

    // ==================== the slash set S ====================

    function test_case1_honestJoinersDisputeKilledByASideFinalPointSlashesOnlyTheDoubleSigners() public {
        _seedAnchor(5);
        // X: the anchor run [5, 6], the hop to 7 signed by A and B, then the tail 8 and 9, which C (the pending joiner
        // L) co-signs
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(alice)), 3, _signers(ALICE_KEY, BOB_KEY));
        _coSign(hop, 1, _signers(ALICE_KEY, CAROL_KEY));
        _coSign(hop, 2, _signers(ALICE_KEY, CAROL_KEY));
        Dispute memory dispute = _disputeBy(carol, _two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop));
        _commit(dispute);

        // A proves the side chain's F' = 7, also signed by A and B
        _applyBy(
            alice,
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(_finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, _snapshot(7, _set(alice)))
        );

        // X's hop to 7 has the union anchor {A, B} ∪ {A} = {A, B}; C's signatures on the tail are outside it. The walk
        // counts {A, B}, and F's signers are {A, B}: S = {A, B}
        _assertConflictKilledBy(dispute, alice, _set(alice, bob));
        assertFalse(harness.isSlashed(CHANNEL, carol), "the joiner who signed only the tail is not slashed");
    }

    function test_case2_victimsSideChainDisputeKilledAtATailBlockSlashesItsSignersButNotTheVictim() public {
        // D (the victim M) synced only the side chain: its anchor run 5..8 forks at the tail block 7
        _seedAnchor(5);
        MilestoneProof memory run = _run(5, 4, keccak256("block 4"), _signers(ALICE_KEY));
        _commitAt(run, 2, keccak256("a forked state at 7"), _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _disputeBy(dave, _one(run));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 0, 2, _snapshot(5, genesisData.participants)
            )
        );

        // block 7 is a tail block signed by A and B, block 8 by A: S = {A, B} ∩ F's {A, B} = {A, B}. The victim D
        // signed nothing
        _assertConflictKilled(dispute, _set(alice, bob));
        assertFalse(harness.isSlashed(CHANNEL, dave), "the victim is not slashed");
    }

    function test_CN5_replacementUploadedInTheKillsMulticallIsCommittedInTheEmptiedWindow() public {
        Dispute memory killed = _caseTwoDispute();
        Dispute memory replacement = _replacement(true);

        _killAndUploadInOneMulticall(killed, replacement);

        _assertTheReplacementAloneIsCommitted(killed, replacement);
    }

    function test_CN5_replacementUploadedInASecondTransactionIsCommittedInTheEmptiedWindow() public {
        Dispute memory killed = _caseTwoDispute();
        Dispute memory replacement = _replacement(true);
        vm.prank(bob);
        harness.applyDisputeFraudProofs(_conflictKill(killed));
        // the next block, inside the evidence period
        vm.warp(block.timestamp + 1);

        vm.prank(bob);
        harness.uploadDispute(_uploadConfirmation(replacement));

        _assertTheReplacementAloneIsCommitted(killed, replacement);
    }

    function test_slashSet_disputeHopBelowItsThresholdSlashesItsSignersInFinalsSet() public {
        _seedAnchor(5);
        // A, after a sync to the other history, signs its hop to 7 once, with C (outside the hop's union)
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(alice)), 1, _signers(ALICE_KEY, CAROL_KEY));
        Dispute memory dispute = _disputeBy(carol, _two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(_finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, _snapshot(7, _set(alice)))
        );

        // the hop's union is {A, B} and only A signed it: the dispute's walk does not prove the hop final, so the tail
        // rule counts the hop's signers {A, C}: S = {A, C} ∩ F's {A, B} = {A}
        _assertConflictKilled(dispute, _set(alice));
    }

    function test_slashSet_hopSignedOnlyByNewMembersGivesAnEmptySetAndDoesNotKill() public {
        Dispute memory dispute = _newMembersHopDispute();

        _apply(dispute, DisputeFraudProofType.DisputeConflictsWithFinalState, _newMembersHopCounter());

        // the hop's union anchor {A, B} ∪ {C, D} also needs A and B: the walk does not reach the threshold, and the tail
        // rule counts {C, D}, none of F's signers: S is empty, which is no kill, so the sender B pays
        _assertRejected(dispute);
    }

    function test_slashSet_killThatSlashesAfterARefusedEmptySetKillLands() public {
        Dispute memory dispute = _newMembersHopDispute();
        // A sends the empty-set counter first: it is refused and costs A its seat
        _applyBy(alice, dispute, DisputeFraudProofType.DisputeConflictsWithFinalState, _newMembersHopCounter());
        assertTrue(harness.isCommitted(dispute), "premise: the empty-set counter does not kill");

        // B's final proof to F = 7 {B, C} is signed by A, B and C, so C, who also signed the dispute's hop, is in S
        StateSnapshot[] memory snapshots = _entries(_snapshot(7, _set(bob, carol)));
        ProofWalkInput memory finalProof =
            _finalProof(forkId, _one(_hopRun(snapshots[0], 1, _signers(ALICE_KEY, BOB_KEY, CAROL_KEY))), snapshots);
        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(finalProof, 1, 0, _snapshot(7, _set(carol, dave)))
        );

        // F's hop union is {A, B} ∪ {B, C} = {A, B, C}; the dispute's hop is signed by C and D: S = {C}, and A's seat
        // was already lost to its refused counter
        assertFalse(harness.isCommitted(dispute), "the later kill removes the dispute");
        _assertSlashedExactly(_set(alice, carol));
    }

    function test_slashSet_conflictingHopOfAnEarlierMilestoneSlashesItsSignersInFinalsSet() public {
        _seedAnchor(5);
        // the anchor run [5, 6], the hop to 7 committing another snapshot than F, then the last hop to 9; A and B sign
        // both hops
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(alice)), 1, _signers(ALICE_KEY, BOB_KEY));
        MilestoneProof memory lastHop = _thresholdRun(9, 1, genesisData.participants, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _dispute(_three(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop, lastHop));
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, _snapshot(9, genesisData.participants)
            )
        );

        // the dispute carries no snapshot to walk the earlier hop, so the tail rule counts its signers {A, B}:
        // S = {A, B} ∩ F's {A, B}
        _assertConflictKilled(dispute, _set(alice, bob));
    }

    // ==================== the agreed block B ====================

    function test_agreed_agreedBlockAboveTheHopStandsInForTheHopsSnapshot() public {
        _seedAnchor(5);
        // the anchor run [5, 6], then the last milestone: the hop to 7 committing another snapshot than F (signed by A
        // and B) and block 8 (signed by A)
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(alice)), 2, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _dispute(_two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop));
        _commit(dispute);

        // the challenger holds block 8's snapshot only
        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProofAgreedAt(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, 1, _snapshot(8, genesisData.participants)
            )
        );

        // the hop's walk needs the hop's own snapshot, so the tail rule counts the hop's {A, B} and block 8's A:
        // S = {A, B} ∩ F's {A, B}
        _assertConflictKilled(dispute, _set(alice, bob));
    }

    function test_agreed_snapshotTheAgreedBlockDoesNotCommitDoesNotKill() public {
        _seedAnchor(5);
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(alice)), 2, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _dispute(_two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop));
        _commit(dispute);

        // the hop's snapshot named as block 8's
        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProofAgreedAt(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, 1, _snapshot(7, _set(alice))
            )
        );

        _assertRejected(dispute);
    }

    function test_agreed_agreedBlockPastTheLastMilestoneDoesNotKill() public {
        _seedAnchor(5);
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(alice)), 2, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _dispute(_two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop));
        _commit(dispute);

        // the last milestone holds blocks 7 and 8 only
        _apply(
            dispute,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProofAgreedAt(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, 2, _snapshot(9, genesisData.participants)
            )
        );

        _assertRejected(dispute);
    }

    function test_slashSet_firstAcceptedCounterSlashesItsSetAndALargerSecondIsANoOp() public {
        _seedAnchor(5);
        // the dispute's hop to 7 (signed by A and B) and its tail block 8, which commits another state than F = 8
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(alice)), 2, _signers(ALICE_KEY, BOB_KEY));
        _commitAt(hop, 1, keccak256("a forked state at 8"), _signers(ALICE_KEY));
        Dispute memory dispute = _dispute(_two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop));
        _commit(dispute);
        // two accepted counters: F = 8 against the tail block 8, signed by A alone (S = {A}), and F = 7 against the hop,
        // signed by A and B (S = {A, B})
        bytes memory tailCounter =
            _conflictProof(_finalAt(8, _signers(ALICE_KEY, BOB_KEY)), 1, 1, _snapshot(7, _set(alice)));
        bytes memory hopCounter =
            _conflictProof(_finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, _snapshot(7, _set(alice)));
        (bool tailKills, address[] memory tailSlashes) = _diamond()
            .isDisputeConflictingWithFinalState(dispute, abi.decode(tailCounter, (DisputeConflictsWithFinalState)));
        (bool hopKills, address[] memory hopSlashes) = _diamond()
            .isDisputeConflictingWithFinalState(dispute, abi.decode(hopCounter, (DisputeConflictsWithFinalState)));
        assertTrue(tailKills && hopKills, "premise: both counters are accepted");
        assertEq(tailSlashes.length, 1, "premise: the tail counter slashes one signer");
        assertEq(tailSlashes[0], alice, "premise: the tail counter slashes A");
        assertEq(hopSlashes.length, 2, "premise: the hop counter slashes A and B");

        DisputeFraudProof[] memory proofs = new DisputeFraudProof[](2);
        proofs[0] = DisputeFraudProof(
            DisputeFraudProofType.DisputeConflictsWithFinalState, dispute.input.disputer, dispute, tailCounter
        );
        proofs[1] = DisputeFraudProof(
            DisputeFraudProofType.DisputeConflictsWithFinalState, dispute.input.disputer, dispute, hopCounter
        );
        vm.prank(bob);
        harness.applyDisputeFraudProofs(proofs);

        // the first kill removes the dispute and slashes A; the second counter is a no-op, B is not slashed
        _assertConflictKilled(dispute, _set(alice));
    }

    /// C's committed dispute: the anchor run [5, 6], then the hop to 7 {C, D} authored by C and co-signed by D, none of the
    /// signers A and B of F = 7
    function _newMembersHopDispute() internal returns (Dispute memory dispute) {
        _seedAnchor(5);
        MilestoneProof memory hop = _hopRun(_snapshot(7, _set(carol, dave)), 1, _signers(CAROL_KEY, DAVE_KEY));
        _authorAt(hop, 0, _signers(CAROL_KEY, DAVE_KEY));
        dispute = _disputeBy(carol, _two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop));
        _commit(dispute);
    }

    /// the counter against `_newMembersHopDispute` at its hop to 7 with F = 7 signed by A and B: S is empty
    function _newMembersHopCounter() internal view returns (bytes memory) {
        return
            _conflictProof(_finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 1, 0, _snapshot(7, _set(carol, dave)));
    }

    /// the challenger's final proof to F at `height`: one hop from the anchor 5, signed by `signers`
    function _finalAt(uint256 height, uint256[] memory signers) internal view returns (ProofWalkInput memory) {
        StateSnapshot[] memory snapshots = _entries(_snapshot(height, genesisData.participants));
        return _finalProof(forkId, _one(_hopRun(snapshots[0], 1, signers)), snapshots);
    }

    /// D's committed dispute: the anchor run 5..7 whose last block 7, authored by D and co-signed by A, commits another
    /// snapshot than F = 7
    function _caseTwoDispute() internal returns (Dispute memory dispute) {
        _seedAnchor(5);
        MilestoneProof memory run = _run(5, 3, keccak256("block 4"), _signers(ALICE_KEY));
        _commitAt(run, 2, keccak256("a forked state at 7"), _signers(ALICE_KEY));
        _authorAt(run, 2, _signers(DAVE_KEY, ALICE_KEY));
        dispute = _disputeBy(dave, _one(run));
        _commit(dispute);
    }

    /// the kill of `dispute` at its tail block 7: of its signers D and A only A is in F's signer set {A, B}, and no
    /// block follows it, so it slashes A
    function _conflictKill(Dispute memory dispute) internal view returns (DisputeFraudProof[] memory proofs) {
        proofs = new DisputeFraudProof[](1);
        proofs[0] = DisputeFraudProof({
            proofType: DisputeFraudProofType.DisputeConflictsWithFinalState,
            participant: dispute.input.disputer,
            dispute: dispute,
            encodedProof: _conflictProof(
                _finalAtSeven(forkId, _signers(ALICE_KEY, BOB_KEY)), 0, 2, _snapshot(5, genesisData.participants)
            )
        });
    }

    /// B's own dispute over the final history 5..7, listing no slash; it needs the existing window when
    /// `requireExistingDisputeWindow`
    function _replacement(bool requireExistingDisputeWindow) internal view returns (Dispute memory replacement) {
        replacement = _disputeBy(bob, _one(_run(5, 3, keccak256("block 4"), _signers(ALICE_KEY))));
        replacement.input.requireExistingDisputeWindow = requireExistingDisputeWindow;
    }

    /// B sends case 2's kill of `killed` and the upload of `replacement` in one multicall, the kill first
    function _killAndUploadInOneMulticall(Dispute memory killed, Dispute memory replacement) internal {
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeCall(harness.applyDisputeFraudProofs, (_conflictKill(killed)));
        calls[1] = abi.encodeCall(harness.uploadDispute, (_uploadConfirmation(replacement)));
        vm.prank(bob);
        harness.multicall(calls);
    }

    /// the kill removed `killed` and slashed A alone; the window, still open, holds `replacement` as its one commitment
    function _assertTheReplacementAloneIsCommitted(Dispute memory killed, Dispute memory replacement) internal view {
        assertEq(harness.commitmentCount(CHANNEL, forkId), 1, "the window holds one commitment");
        assertTrue(harness.isCommitted(replacement), "the replacement is committed");
        assertFalse(harness.isCommitted(killed), "the killed dispute is gone");
        _assertSlashedExactly(_set(alice));
    }
}
