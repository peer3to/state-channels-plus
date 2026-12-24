pragma solidity ^0.8.8;

import {StateProofStaging} from "../harness/StateProofStaging.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// A dispute that conflicts with a final state of its fork is not killed for the conflict: both views stay
/// reduction candidates and the reduction ranks them. The chain anchor is
/// 5 {A, B}. A's dispute carries the run 5..8 from the anchor whose block 7 commits another snapshot; B's dispute hops
/// to the threshold-final F = 7 signed by A and B. F is the highest final block, A's run does not hold it, so the
/// reduction selects B's F although A's tip is higher.
// test naming: test_<plan case>_<scenario>
contract DisputeConflictsWithFinalStateTest is StateProofStaging {
    function setUp() public {
        _stageGenesisChannel();
    }

    function test_conflictWithFinalState_conflictingViewSurvivesAndLosesTheReductionToTheFinalState() public {
        _seedAnchor(5);
        MilestoneProof memory run = _run(5, 4, keccak256("block 4"), _signers(ALICE_KEY));
        _commitAt(run, 2, keccak256("a forked state at 7"), _signers(ALICE_KEY));
        Dispute memory conflicting = _dispute(_one(run));
        MilestoneProof memory hop = _hopRun(_snapshot(7, genesisData.participants), 1, _signers(ALICE_KEY, BOB_KEY));
        Dispute memory finalView = _disputeBy(bob, _one(hop));
        _commit(conflicting);
        _commit(finalView);
        assertEq(
            _walk(_one(hop), _entries(_snapshot(7, genesisData.participants))).finalizedSnapshot.blockHeight,
            7,
            "premise: F = 7 is threshold-final"
        );
        assertEq(harness.survivingCount(CHANNEL, forkId), 2, "premise: both views are committed");

        Dispute[] memory views = new Dispute[](2);
        views[0] = conflicting;
        views[1] = finalView;
        Block memory reduced = harness.reduce(views).latestBlock;
        assertEq(
            keccak256(abi.encode(reduced)), keccak256(hop.blockConfirmations[0].signedBlock.encodedBlock), "F wins"
        );
        views[0] = finalView;
        views[1] = conflicting;
        reduced = harness.reduce(views).latestBlock;
        assertEq(
            keccak256(abi.encode(reduced)),
            keccak256(hop.blockConfirmations[0].signedBlock.encodedBlock),
            "input order does not matter"
        );
    }
}
