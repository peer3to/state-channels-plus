pragma solidity ^0.8.8;

import {StateProofStaging} from "../harness/StateProofStaging.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// Killing and slashing are independent outcomes (plan "Conflict proofs, slashing and reduction"): the kill marks the
/// commitment killed and slashes nobody by itself, the slashes come from the proof result, and a proof whose hinted
/// addresses are all slashed still runs while the dispute is alive. A's dispute holds block zero and one block whose
/// link to it is broken: an invalid structure.
// test naming: test_<behavior>
contract KillSlashIndependenceTest is StateProofStaging {
    /// the harness's evidence time
    uint256 internal constant EVIDENCE_TIME = 10;

    function setUp() public {
        _stageGenesisChannel();
    }

    // the kill step marks the commitment killed and keeps it, without slashing the disputer
    function test_killingADisputeDoesNotSlashItsDisputer() public {
        Dispute memory dispute = _brokenLinkDispute();
        _commit(dispute);

        harness.killDispute(dispute);

        assertEq(harness.survivingCount(CHANNEL, forkId), 0, "the dispute is killed");
        assertEq(harness.commitmentCount(CHANNEL, forkId), 1, "its commitment is kept");
        assertFalse(harness.isSlashed(CHANNEL, alice), "the kill alone slashes nobody");
    }

    // a live dispute whose hinted disputer is already slashed is still killed by a valid proof
    function test_aValidProofKillsALiveDisputeWhoseHintedDisputerIsAlreadySlashed() public {
        Dispute memory dispute = _brokenLinkDispute();
        _commit(dispute);
        harness.seedOnChainSlash(CHANNEL, alice);

        _apply(dispute, DisputeFraudProofType.DisputeInvalidBlockStructure, _structureProof(1));

        assertEq(harness.survivingCount(CHANNEL, forkId), 0, "the proof still runs and kills");
        assertFalse(harness.isSlashed(CHANNEL, bob), "the challenger keeps its seat");
    }

    // inside the kill period a valid proof against an already killed dispute records the slash the chain does
    // not hold yet; the kill and the commitment stay as they were
    function test_aLaterProofOnAKilledDisputeInsideTheKillPeriodRecordsItsMissingSlash() public {
        Dispute memory dispute = _brokenLinkDispute();
        _commit(dispute);
        harness.killDispute(dispute);
        assertFalse(harness.isSlashed(CHANNEL, alice), "premise: the kill slashed nobody");

        _apply(dispute, DisputeFraudProofType.DisputeInvalidBlockStructure, _structureProof(1));

        _assertKilled(dispute);
    }

    // a proof against a killed dispute that does not hold is an offense of its sender alone
    function test_aLaterProofOnAKilledDisputeThatDoesNotHoldSlashesOnlyItsSender() public {
        Dispute memory dispute = _brokenLinkDispute();
        _commit(dispute);
        harness.killDispute(dispute);

        _apply(dispute, DisputeFraudProofType.DisputeInvalidBlockStructure, _structureProof(0));

        assertFalse(harness.isSlashed(CHANNEL, alice), "no slash without a valid proof");
        assertTrue(harness.isSlashed(CHANNEL, bob), "the unsupported allegation costs the challenger");
    }

    // from the end of the kill period a valid proof against a killed dispute no longer records its missing slash
    function test_fromTheKillPeriodEndAValidProofOnAKilledDisputeSlashesNobody() public {
        _assertKilledDisputeProofInertFromTheKillPeriodEnd(_structureProof(1));
    }

    // and a proof that does not hold no longer costs its sender
    function test_fromTheKillPeriodEndAFailingProofOnAKilledDisputeSlashesNobody() public {
        _assertKilledDisputeProofInertFromTheKillPeriodEnd(_structureProof(0));
    }

    /// `encodedProof` still slashes somebody in the last second of the kill period, and nobody at its end and one second
    /// later
    function _assertKilledDisputeProofInertFromTheKillPeriodEnd(bytes memory encodedProof) private {
        Dispute memory dispute = _brokenLinkDispute();
        _commit(dispute);
        harness.killDispute(dispute);
        uint256 killPeriodEnd = vm.getBlockTimestamp() + EVIDENCE_TIME;

        vm.warp(killPeriodEnd - 1);
        uint256 lastSecond = vm.snapshotState();
        _apply(dispute, DisputeFraudProofType.DisputeInvalidBlockStructure, encodedProof);
        assertTrue(harness.isSlashed(CHANNEL, alice) || harness.isSlashed(CHANNEL, bob), "premise: effective before");
        vm.revertToState(lastSecond);

        for (uint256 late = 0; late < 2; late++) {
            vm.warp(killPeriodEnd + late);
            _apply(dispute, DisputeFraudProofType.DisputeInvalidBlockStructure, encodedProof);
            assertFalse(harness.isSlashed(CHANNEL, alice), "the disputer is not slashed");
            assertFalse(harness.isSlashed(CHANNEL, bob), "the sender is not slashed");
            assertEq(harness.survivingCount(CHANNEL, forkId), 0, "the dispute stays killed");
            assertEq(harness.commitmentCount(CHANNEL, forkId), 1, "its commitment is kept");
        }
    }
}
