pragma solidity ^0.8.8;

import {StateProofStaging} from "../harness/StateProofStaging.sol";
import {
    DisputeInvalidFinalizedState,
    DisputeInvalidStateProof
} from "../../../contracts/V1/types/DisputeFraudProofTypes.sol";
import {StateProofFacet} from "../../../contracts/V1/StateChannelDiamondProxy/StateProofFacet.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// The invalid-finalized-state counter: A's posted dispute carries state-machine bytes that are not the state of its
/// proof's final block, the last milestone's first block. When the run also holds a later same-fork anchor, that
/// anchor's state is accepted too, and the first block's only when the run links it to the anchor block.
// test naming: test_finalizedState_<scenario>
contract DisputeInvalidFinalizedStateTest is StateProofStaging {
    bytes internal constant WRONG_STATE = "not the final block's state";
    /// the harness's evidence time; `_commit` opens the window at the current time
    uint256 internal constant KILL_PERIOD = 10;

    function setUp() public {
        _stageGenesisChannel();
    }

    /// the state-machine bytes of the default snapshot at `height`
    function _stateAt(uint256 height) private view returns (bytes memory) {
        return _state(height, genesisData.participants);
    }

    /// the threshold run over blocks 5..8, whose first block commits the default snapshot at 5
    function _runFromFive() private view returns (MilestoneProof memory) {
        return _run(5, 4, keccak256("block 4"), _signers(ALICE_KEY, BOB_KEY));
    }

    /// A's committed dispute of `milestone`, posting `entry` as its snapshot and `postedState` as its finalized state
    function _committed(MilestoneProof memory milestone, StateSnapshot memory entry, bytes memory postedState)
        private
        returns (Dispute memory dispute, DisputeAuditingData memory auditingData)
    {
        (dispute, auditingData) =
            _postedDispute(_one(milestone), _entries(entry), _snapshot(8, genesisData.participants));
        auditingData.latestFinalizedStateStateMachineState = postedState;
        dispute.input.disputeAuditingDataHash = keccak256(abi.encode(auditingData));
        _commit(dispute);
    }

    function _allege(Dispute memory dispute, DisputeAuditingData memory auditingData) private {
        _apply(
            dispute,
            DisputeFraudProofType.DisputeInvalidFinalizedState,
            abi.encode(DisputeInvalidFinalizedState({auditingData: auditingData}))
        );
    }

    /// the state-proof counter at milestone 0 applies to `dispute`
    function _isStateProofFault(Dispute memory dispute, DisputeAuditingData memory data) private view returns (bool) {
        DisputeInvalidStateProof memory proof;
        proof.auditingData = data;
        return StateProofFacet(address(harness)).isStateProofStepInvalid(dispute, proof);
    }

    /// the chain's snapshot is on another fork
    function _seedOtherFork() private {
        StateSnapshot memory other = _snapshot(9, genesisData.participants);
        other.forkId = keccak256("older fork");
        harness.seedSnapshot(CHANNEL, other);
    }

    /// A's dispute over the final blocks 3 and 5..8, posting `postedState`
    function _twoMilestones(bytes memory postedState)
        private
        view
        returns (Dispute memory dispute, DisputeAuditingData memory auditingData)
    {
        MilestoneProof[] memory milestones = new MilestoneProof[](2);
        milestones[0] = _run(3, 1, keccak256("block 2"), _signers(ALICE_KEY, BOB_KEY));
        milestones[1] = _runFromFive();
        (dispute, auditingData) = _postedDispute(
            milestones,
            _entries(_snapshot(3, genesisData.participants), _five()),
            _snapshot(8, genesisData.participants)
        );
        auditingData.latestFinalizedStateStateMachineState = postedState;
        dispute.input.disputeAuditingDataHash = keccak256(abi.encode(auditingData));
    }

    function _committedTwoMilestones(bytes memory postedState)
        private
        returns (Dispute memory dispute, DisputeAuditingData memory auditingData)
    {
        (dispute, auditingData) = _twoMilestones(postedState);
        _commit(dispute);
    }

    function _five() private view returns (StateSnapshot memory) {
        return _snapshot(5, genesisData.participants);
    }

    // ==================== wrong bytes: the dispute is killed ====================

    function test_finalizedState_wrongBytesKill() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), WRONG_STATE);
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    function test_finalizedState_emptyBytesKill() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), "");
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    function test_finalizedState_theLatestStateInsteadOfTheFinalOneKills() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), _stateAt(8));
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    function test_finalizedState_wrongBytesOnAGenesisRunKill() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_genesisRun(9), genesis, WRONG_STATE);
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    function test_finalizedState_wrongBytesWithTheAnchorInsideTheRunKill() public {
        _seedAnchor(6);
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), WRONG_STATE);
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    /// the walk reads no snapshot entry of the run holding the anchor: a forged entry must not hide the wrong bytes
    function test_finalizedState_forgedEntryOfTheAnchorsRunKills() public {
        _seedAnchor(6);
        StateSnapshot memory forged = _five();
        forged.snapshotData.stateMachineStateHash = keccak256(WRONG_STATE);
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), forged, WRONG_STATE);
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    /// a forged block below the anchor commits the wrong state, but the anchor's block does not link to it
    function test_finalizedState_forgedBlockBelowTheAnchorKills() public {
        _seedAnchor(6);
        StateSnapshot memory forged = _five();
        forged.snapshotData.stateMachineStateHash = keccak256(WRONG_STATE);
        MilestoneProof memory milestone = _runFromFive();
        Block memory first = _decode(milestone, 0);
        first.stateSnapshotHash = keccak256(abi.encode(forged));
        milestone.blockConfirmations[0] = _blockConfirmation(abi.encode(first), _signers(ALICE_KEY));
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(milestone, forged, WRONG_STATE);
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    /// the genesis run on a fork the chain has not adopted reads no snapshot entry: a forged entry must not hide the bytes
    function test_finalizedState_forgedEntryOfAGenesisRunOnAnUnadoptedForkKills() public {
        _seedOtherFork();
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_genesisRun(9), _five(), WRONG_STATE);
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    function test_finalizedState_wrongBytesOnAnUnadoptedForkKill() public {
        _seedOtherFork();
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), WRONG_STATE);
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    function test_finalizedState_wrongBytesWithTheAnchorAtTheLastBlockKill() public {
        _seedAnchor(8);
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), WRONG_STATE);
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    /// with several milestones only the last one's first block is the final block
    function test_finalizedState_theStateOfAnEarlierMilestoneKills() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committedTwoMilestones(_stateAt(3));
        _allege(dispute, data);
        _assertKilled(dispute);
    }

    // ==================== correct bytes: the allegation fails ====================

    function test_finalizedState_theFinalBlocksBytesAreValid() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), _stateAt(5));
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    function test_finalizedState_theGenesisBytesOnAGenesisRunAreValid() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_genesisRun(9), genesis, GENESIS_STATE);
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    function test_finalizedState_theAnchorLandsInsideTheRunAfterTheDisputeWasBuilt() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), _stateAt(5));
        _seedAnchor(6);
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    /// block zero is not signed: the link from block one is what ties it to the anchor's block
    function test_finalizedState_theAnchorLandsInsideAGenesisRunAfterTheDisputeWasBuilt() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_genesisRun(9), genesis, GENESIS_STATE);
        _seedAnchor(6);
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    function test_finalizedState_theAnchorsBytesAreValid() public {
        _seedAnchor(6);
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), _stateAt(6));
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    function test_finalizedState_theLastMilestonesBytesAreValid() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committedTwoMilestones(_stateAt(5));
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    function test_finalizedState_theGenesisBytesOnAnUnadoptedForkAreValid() public {
        _seedOtherFork();
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_genesisRun(9), genesis, GENESIS_STATE);
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    // ==================== no evidence: the allegation fails ====================

    function test_finalizedState_dataOtherThanTheCommittedDataIsNoEvidence() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), _stateAt(5));
        data.latestFinalizedStateStateMachineState = WRONG_STATE;
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    function test_finalizedState_omittedDataIsNoEvidence() public {
        Dispute memory dispute = _dispute(_one(_runFromFive()));
        DisputeAuditingData memory data;
        data.milestoneSnapshots = _entries(_five());
        data.latestFinalizedStateStateMachineState = WRONG_STATE;
        dispute.input.disputeAuditingDataHash = keccak256(abi.encode(data));
        _commit(dispute);
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    /// without an anchor in the run, a snapshot its block does not commit to is the state-proof counter's fault
    function test_finalizedState_aSnapshotTheFinalBlockDoesNotCommitToIsNoEvidence() public {
        (Dispute memory dispute, DisputeAuditingData memory data) =
            _committed(_runFromFive(), _snapshot(7, genesisData.participants), WRONG_STATE);
        assertTrue(_isStateProofFault(dispute, data));
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    /// data without one snapshot per milestone is the state-proof counter's fault
    function test_finalizedState_aSnapshotCountOtherThanTheMilestonesIsNoEvidence() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _twoMilestones(WRONG_STATE);
        data.milestoneSnapshots = _entries(_five());
        dispute.input.disputeAuditingDataHash = keccak256(abi.encode(data));
        _commit(dispute);
        assertTrue(_isStateProofFault(dispute, data));
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    /// on a fork the chain has not adopted, data of another genesis is the state-proof counter's fault
    function test_finalizedState_dataOfAnotherGenesisOnAnUnadoptedForkIsNoEvidence() public {
        _seedOtherFork();
        (Dispute memory dispute, DisputeAuditingData memory data) =
            _postedDispute(_one(_genesisRun(9)), _entries(genesis), _snapshot(8, genesisData.participants));
        data.genesisStateSnapshotData.stateMachineStateHash = keccak256(WRONG_STATE);
        data.latestFinalizedStateStateMachineState = WRONG_STATE;
        dispute.input.disputeAuditingDataHash = keccak256(abi.encode(data));
        _commit(dispute);
        assertTrue(_isStateProofFault(dispute, data));
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    /// a dispute that ends below the anchor has its own counter
    function test_finalizedState_anAnchorAboveTheRunIsNoEvidence() public {
        _seedAnchor(9);
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), WRONG_STATE);
        assertTrue(StateProofFacet(address(harness)).isStateProofBelowOnChainAnchor(dispute));
        _allege(dispute, data);
        _assertRejected(dispute);
    }

    // ==================== the kill period ====================

    function test_finalizedState_wrongBytesAreIgnoredOnceTheKillPeriodEnds() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), WRONG_STATE);
        vm.warp(block.timestamp + KILL_PERIOD);
        _allege(dispute, data);
        assertEq(harness.survivingCount(CHANNEL, forkId), 1, "the dispute stays");
        assertFalse(harness.isSlashed(CHANNEL, alice), "no slash after the kill period");
        assertFalse(harness.isSlashed(CHANNEL, bob), "the late challenger is not slashed either");
    }

    function test_finalizedState_wrongBytesKillInTheLastSecondOfTheKillPeriod() public {
        (Dispute memory dispute, DisputeAuditingData memory data) = _committed(_runFromFive(), _five(), WRONG_STATE);
        vm.warp(block.timestamp + KILL_PERIOD - 1);
        _allege(dispute, data);
        _assertKilled(dispute);
    }
}
