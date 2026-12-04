pragma solidity ^0.8.8;

import {StateProofStaging} from "../harness/StateProofStaging.sol";
import {RaceConditionAnchorSnapshotMoved} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/DisputeFraudProofTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// The conflicting-final-histories fraud proof, applied through `applyFraudProofs` with no dispute on chain: a history
/// H that walks from the chain's start to a final point, and a final-history kill that holds against H judged as a
/// dispute's state proof. Here the kill is `DisputeConflictsWithFinalState` (the regression form and the cost case are
/// in DisputeFinalPointRegression.t.sol). The proof slashes the kill's set S: the members of F's signer set that signed
/// H's conflicting block or a block linked after it. The chain anchor is 5 {A, B}; F = 7 is a hop signed by A and B.
// test naming: test_<plan case>_<scenario>
contract ConflictingFinalHistoriesTest is StateProofStaging {
    function setUp() public {
        _stageGenesisChannel();
    }

    function test_conflictingFinalHistories_twoFinalHopsAtOneHeightSlashTheSignersOfBoth() public {
        // H: the anchor run [5, 6], then a hop to another state at 7 signed by A and B
        ProofWalkInput memory history = _historyHoppingToSeven(_signers(ALICE_KEY, BOB_KEY), _signers(ALICE_KEY));
        assertEq(_diamond().verifyMilestones(history).finalizedSnapshot.blockHeight, 7, "premise: H is final at 7");

        _applyHistoryProofBy(carol, _conflictAtSevensHop(history, _set(alice, bob)));

        // H's hop to 7 is signed by A and B, F's hop by A and B: S = {A, B}; the sender C is not slashed
        _assertSlashedExactly(_set(alice, bob));
    }

    function test_conflictingFinalHistories_virtualVotesOnTheBlockAfterTheConflictingHopAreSlashed() public {
        // H's hop to 7 is signed by A alone; B signs only the linked block 8, whose vote makes 7 final
        ProofWalkInput memory history = _historyHoppingToSeven(_signers(ALICE_KEY), _signers(ALICE_KEY, BOB_KEY));
        assertEq(_diamond().verifyMilestones(history).finalizedSnapshot.blockHeight, 7, "premise: H is final at 7");

        _applyHistoryProofBy(carol, _conflictAtSevensHop(history, _set(alice, bob)));

        // A signed block 7; B supports it by its signature on block 8 alone: S = {A, B} ∩ F's {A, B} = {A, B}
        _assertSlashedExactly(_set(alice, bob));
    }

    function test_conflictingFinalHistories_signerOfOnlyTheHistoryBelowTheConflictIsNotSlashed() public {
        // H: the anchor run 5..8; B co-signs block 6 only, block 7 commits another state than F, signed by A
        (ProofWalkInput memory history, bytes memory kill) = _anchorRunConflictAtSeven();

        _applyHistoryProofBy(
            carol, _historyProof(history, DisputeFraudProofType.DisputeConflictsWithFinalState, kill, _set(alice))
        );

        // blocks 7 and 8 are signed by A alone: S = {A}. B signed F and block 6, below the conflict, and keeps its seat
        _assertSlashedExactly(_set(alice));
    }

    function test_conflictingFinalHistories_emptySlashSetIsRefusedAndCostsTheSender() public {
        // H: the anchor run 5..7, whose block 7 commits another state than F and is authored and signed by C alone
        ProofWalkInput memory history = _anchorRunForkedAtSeven(3, _signers(CAROL_KEY));
        assertTrue(_diamond().verifyMilestones(history).valid, "premise: H walks to the anchor");

        _applyHistoryProofBy(
            bob,
            _historyProof(
                history,
                DisputeFraudProofType.DisputeConflictsWithFinalState,
                _conflictProof(_finalAtSeven(forkId), 0, 2, _snapshot(5, genesisData.participants)),
                _none()
            )
        );

        // block 7 is signed by C alone, outside F's signer set {A, B}; B signed only block 6 below it: S is empty, which
        // proves nothing
        _assertSlashedExactly(_set(bob));
    }

    function test_conflictingFinalHistories_historyThatIsNotFinalIsRefused() public {
        // H's hop to 7 and block 8 are signed by A alone, below the threshold of {A, B}
        ProofWalkInput memory history = _historyHoppingToSeven(_signers(ALICE_KEY), _signers(ALICE_KEY));
        ProofWalkInput memory finalProof = _finalAtSeven(forkId);
        assertTrue(
            _conflicts(
                _dispute(history.stateProof.milestones),
                DisputeConflictsWithFinalState(finalProof, 1, 0, 0, _otherSeven())
            ),
            "premise: the kill alone holds against H as a dispute"
        );
        bytes memory kill = _conflictProof(finalProof, 1, 0, _otherSeven());

        _applyHistoryProofBy(
            bob, _historyProof(history, DisputeFraudProofType.DisputeConflictsWithFinalState, kill, _set(alice))
        );

        _assertSlashedExactly(_set(bob));
    }

    function test_conflictingFinalHistories_historyOfAnotherChannelIsRefused() public {
        ProofWalkInput memory history = _historyHoppingToSeven(_signers(ALICE_KEY, BOB_KEY), _signers(ALICE_KEY));
        history.channelId = keccak256("another channel");

        _applyHistoryProofBy(bob, _conflictAtSevensHop(history, _set(alice, bob)));

        // only the sender pays: A and B are not slashed by a history of another channel
        _assertSlashedExactly(_set(bob));
        assertFalse(harness.isSlashed(CHANNEL, alice), "A is not slashed");
    }

    function test_conflictingFinalHistories_historyOfAnotherForkIsRefused() public {
        ProofWalkInput memory history = _historyHoppingToSeven(_signers(ALICE_KEY, BOB_KEY), _signers(ALICE_KEY));
        history.forkId = keccak256("another fork");

        _applyHistoryProofBy(bob, _conflictAtSevensHop(history, _set(alice, bob)));

        _assertSlashedExactly(_set(bob));
        assertFalse(harness.isSlashed(CHANNEL, alice), "A is not slashed");
    }

    function test_conflictingFinalHistories_finalProofOfAnotherForkIsRefused() public {
        ProofWalkInput memory history = _historyHoppingToSeven(_signers(ALICE_KEY, BOB_KEY), _signers(ALICE_KEY));
        bytes memory kill = _conflictProof(_finalAtSeven(keccak256("another fork")), 1, 0, _otherSeven());

        _applyHistoryProofBy(
            bob, _historyProof(history, DisputeFraudProofType.DisputeConflictsWithFinalState, kill, _set(alice, bob))
        );

        _assertSlashedExactly(_set(bob));
        assertFalse(harness.isSlashed(CHANNEL, alice), "A is not slashed");
    }

    function test_conflictingFinalHistories_anchorAsTheFinalPointCannotConflictWithAHistoryWalkedFromIt() public {
        StateSnapshot memory anchor = _seedAnchor(5);
        // F is the anchor run alone: F = the anchor 5
        ProofWalkInput memory anchorProof =
            _finalProof(forkId, _one(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY))), _entries(anchor));
        // H's block 5 commits another state than the anchor, B co-signs block 6
        MilestoneProof memory run = _run(5, 3, keccak256("block 4"), _signers(ALICE_KEY));
        _commitAt(run, 0, keccak256("a forked state at 5"), _signers(ALICE_KEY));
        _coSign(run, 1, _signers(ALICE_KEY, BOB_KEY));
        ProofWalkInput memory history = _finalProof(forkId, _one(run), _entries(anchor));
        assertTrue(
            _conflicts(_dispute(_one(run)), DisputeConflictsWithFinalState(anchorProof, 0, 0, 0, anchor)),
            "premise: the kill alone holds against H as a dispute"
        );
        bytes memory kill = _conflictProof(anchorProof, 0, 0, anchor);
        assertFalse(_diamond().verifyMilestones(history).valid, "premise: the run holding the anchor must commit it");

        _applyHistoryProofBy(
            bob, _historyProof(history, DisputeFraudProofType.DisputeConflictsWithFinalState, kill, _set(alice, bob))
        );

        // a history that walks from the anchor holds the anchor at the anchor's height: it cannot conflict there.
        // Only the sender pays
        _assertSlashedExactly(_set(bob));
    }

    function test_conflictingFinalHistories_finalProofThatIsNotFinalIsRefused() public {
        ProofWalkInput memory history = _historyHoppingToSeven(_signers(ALICE_KEY, BOB_KEY), _signers(ALICE_KEY));
        // F's hop to 7 is signed by A alone, below the threshold of {A, B}
        StateSnapshot[] memory snapshots = _entries(_snapshot(7, genesisData.participants));
        ProofWalkInput memory notFinal =
            _finalProof(forkId, _one(_hopRun(snapshots[0], 1, _signers(ALICE_KEY))), snapshots);

        _applyHistoryProofBy(
            bob,
            _historyProof(
                history,
                DisputeFraudProofType.DisputeConflictsWithFinalState,
                _conflictProof(notFinal, 1, 0, _otherSeven()),
                _set(alice, bob)
            )
        );

        _assertSlashedExactly(_set(bob));
    }

    function test_conflictingFinalHistories_repeatIsSkippedAndSlashesNobodyMore() public {
        (ProofWalkInput memory history, bytes memory kill) = _anchorRunConflictAtSeven();
        FraudProof memory proof =
            _historyProof(history, DisputeFraudProofType.DisputeConflictsWithFinalState, kill, _set(alice));
        _applyHistoryProofBy(carol, proof);

        // B sends the same proof again
        _applyHistoryProofBy(bob, proof);

        _assertSlashedExactly(_set(alice));
    }

    function test_conflictingFinalHistories_repeatAfterTheChainSnapshotMovedIsSkippedNotRevertedAsARace() public {
        (ProofWalkInput memory history, bytes memory kill) = _anchorRunConflictAtSeven();
        FraudProof memory proof =
            _historyProof(history, DisputeFraudProofType.DisputeConflictsWithFinalState, kill, _set(alice));
        _applyHistoryProofBy(carol, proof);
        // the chain snapshot moves after C's proof landed
        _seedAnchor(6);

        // B's copy, built on the old snapshot, does not revert
        _applyHistoryProofBy(bob, proof);

        _assertSlashedExactly(_set(alice));
    }

    function test_conflictingFinalHistories_proofAndOurDisputeLandInOneMulticall() public {
        (ProofWalkInput memory history, bytes memory kill) = _anchorRunConflictAtSeven();
        FraudProof memory proof =
            _historyProof(history, DisputeFraudProofType.DisputeConflictsWithFinalState, kill, _set(alice));
        Dispute memory ours = _ourDispute();

        _proveAndUploadInOneMulticall(proof, ours);

        _assertSlashedExactly(_set(alice));
        assertEq(harness.commitmentCount(CHANNEL, forkId), 1, "our dispute is committed");
    }

    function test_conflictingFinalHistories_repeatInTheDisputeMulticallLetsOurUploadLand() public {
        (ProofWalkInput memory history, bytes memory kill) = _anchorRunConflictAtSeven();
        FraudProof memory proof =
            _historyProof(history, DisputeFraudProofType.DisputeConflictsWithFinalState, kill, _set(alice));
        // C already landed the proof
        _applyHistoryProofBy(carol, proof);
        Dispute memory ours = _ourDispute();

        _proveAndUploadInOneMulticall(proof, ours);

        _assertSlashedExactly(_set(alice));
        assertEq(harness.commitmentCount(CHANNEL, forkId), 1, "our dispute is committed after the repeated proof");
    }

    function test_conflictingFinalHistories_proofBuiltOnAnotherChainSnapshotRevertsAsARace() public {
        (ProofWalkInput memory history, bytes memory kill) = _anchorRunConflictAtSeven();
        bytes32 builtOn = harness.chainSnapshotHash(CHANNEL);
        FraudProof memory proof =
            _historyProof(history, DisputeFraudProofType.DisputeConflictsWithFinalState, kill, _set(alice));
        // the chain snapshot moves after the proof was built
        _seedAnchor(6);

        vm.expectRevert(
            abi.encodeWithSelector(
                RaceConditionAnchorSnapshotMoved.selector, CHANNEL, harness.chainSnapshotHash(CHANNEL), builtOn
            )
        );
        _applyHistoryProofBy(bob, proof);
    }

    // ---- histories ----

    /// the final proof of F = 7 {A, B}, its hop signed by A and B, naming `proofForkId`
    function _finalAtSeven(bytes32 proofForkId) internal view returns (ProofWalkInput memory) {
        StateSnapshot[] memory snapshots = _entries(_snapshot(7, genesisData.participants));
        return _finalProof(proofForkId, _one(_hopRun(snapshots[0], 1, _signers(ALICE_KEY, BOB_KEY))), snapshots);
    }

    /// H's state at 7: A and B's snapshot at 7 with another machine state than F's
    function _otherSeven() internal view returns (StateSnapshot memory seven) {
        seven = _snapshot(7, genesisData.participants);
        seven.snapshotData.stateMachineStateHash = keccak256("another state at 7");
    }

    /// H: the chain anchor 5 and its run [5, 6], then a hop to `_otherSeven` signed by `hopSigners` and the block 8
    /// after it signed by `nextBlockSigners` (its author A first)
    function _historyHoppingToSeven(uint256[] memory hopSigners, uint256[] memory nextBlockSigners)
        internal
        returns (ProofWalkInput memory)
    {
        StateSnapshot memory anchor = _seedAnchor(5);
        StateSnapshot memory seven = _otherSeven();
        MilestoneProof memory hop = _hopRun(seven, 2, hopSigners);
        _coSign(hop, 1, nextBlockSigners);
        return
            _finalProof(
                forkId, _two(_run(5, 2, keccak256("block 4"), _signers(ALICE_KEY)), hop), _entries(anchor, seven)
            );
    }

    /// the proof of `history` with the conflict of its hop to 7 against F = 7, listing `slashes`
    function _conflictAtSevensHop(ProofWalkInput memory history, address[] memory slashes)
        internal
        view
        returns (FraudProof memory)
    {
        return _historyProof(
            history,
            DisputeFraudProofType.DisputeConflictsWithFinalState,
            _conflictProof(_finalAtSeven(forkId), 1, 0, _otherSeven()),
            slashes
        );
    }

    /// H final at the chain anchor 5: the anchor run 5..8, B co-signs block 6, block 7 commits another state than F,
    /// signed by A. Returns H and the conflict of its block 7 against F = 7.
    function _anchorRunConflictAtSeven() internal returns (ProofWalkInput memory history, bytes memory kill) {
        history = _anchorRunForkedAtSeven(4, _signers(ALICE_KEY));
        kill = _conflictProof(_finalAtSeven(forkId), 0, 2, _snapshot(5, genesisData.participants));
    }

    /// H: the chain anchor 5, seeded here, and its run of `count` blocks from 5; B co-signs block 6, block 7 commits
    /// another state than F and is authored and signed by `sevenSigners` (the author first)
    function _anchorRunForkedAtSeven(uint256 count, uint256[] memory sevenSigners)
        internal
        returns (ProofWalkInput memory)
    {
        StateSnapshot memory anchor = _seedAnchor(5);
        MilestoneProof memory run = _run(5, count, keccak256("block 4"), _signers(ALICE_KEY));
        _coSign(run, 1, _signers(ALICE_KEY, BOB_KEY));
        _commitAt(run, 2, keccak256("a forked state at 7"), _signers(ALICE_KEY));
        _authorAt(run, 2, sevenSigners);
        return _finalProof(forkId, _one(run), _entries(anchor));
    }

    /// B's own dispute over its history 5..7; it lists no slash, which keeps it in the normal window
    function _ourDispute() internal view returns (Dispute memory ours) {
        ours = _disputeBy(bob, _one(_run(5, 3, keccak256("block 4"), _signers(ALICE_KEY))));
    }

    /// B sends `proof` and the upload of `ours` in one multicall, the proof first
    function _proveAndUploadInOneMulticall(FraudProof memory proof, Dispute memory ours) internal {
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeCall(harness.applyFraudProofs, (_oneProof(proof), FraudProofVerificationContext(CHANNEL)));
        calls[1] = abi.encodeCall(harness.uploadDispute, (_uploadConfirmation(ours)));
        vm.prank(bob);
        harness.multicall(calls);
    }
}
