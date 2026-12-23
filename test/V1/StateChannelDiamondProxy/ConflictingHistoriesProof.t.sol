pragma solidity ^0.8.8;

import {ConflictingHistoriesStaging} from "../harness/ConflictingHistoriesStaging.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/FraudProofTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// The standalone conflicting-histories fraud proof: applied through `applyFraudProofs` with no dispute on chain, it slashes exactly the signers that support both
/// histories, linked later signatures included. Its `slashes` must name exactly that set: a different set, an empty
/// set or a proof of another channel slashes the sender instead. A proof whose named addresses are all slashed is
/// skipped. The staged histories (see the staging) prove A and B; C supports one history, D signed only the block
/// before the divergence.
// test naming: test_<behavior>
contract ConflictingHistoriesProofTest is ConflictingHistoriesStaging {
    function setUp() public {
        _stageChannels();
    }

    // the signers of both histories, including signers of linked later blocks only
    function test_theProofsSignersAreTheSupportersOfBothHistoriesIncludingLinkedLaterSigners() public view {
        _assertSameSet(
            diamond.getConflictingHistoriesSigners(_conflictingHistories(HISTORY_CHANNEL)),
            _addresses(a, b),
            "A signed both blocks at 11; B signed only the later blocks 13 and 12'"
        );
    }

    // with no dispute on chain the proof slashes A and B; the one-history signer C, the
    // prefix-only signer D and the submitter keep their seats
    function test_aValidProofWithoutAnyDisputeSlashesExactlyTheSignersOfBothHistories() public {
        bytes32 forkId = diamond.getStateSnapshot(HISTORY_CHANNEL).forkId;
        assertFalse(diamond.isForkDisputed(HISTORY_CHANNEL, forkId), "premise: no dispute on chain");

        _applyIn(
            HISTORY_CHANNEL, d, _conflictingHistoriesProof(_conflictingHistories(HISTORY_CHANNEL), _addresses(a, b))
        );

        assertTrue(_isSlashedIn(HISTORY_CHANNEL, a), "A signed both histories");
        assertTrue(_isSlashedIn(HISTORY_CHANNEL, b), "B supports both histories through linked later blocks");
        assertFalse(_isSlashedIn(HISTORY_CHANNEL, c), "C supports one history only");
        assertFalse(_isSlashedIn(HISTORY_CHANNEL, d), "the prefix-only signer and submitter keeps its seat");
        assertFalse(diamond.isForkDisputed(HISTORY_CHANNEL, forkId), "the proof opens no dispute");
    }

    // both histories extended back to the common block P start with the same block, so they prove nothing and
    // P's signers cannot be framed: only the sender is slashed
    function test_historiesExtendedToTheCommonBlockAreInvalidAndSlashOnlyTheSender() public {
        ConflictingHistoriesProof memory proof =
            _fromTheCommonBlock(_conflictingHistories(HISTORY_CHANNEL), HISTORY_CHANNEL);
        assertEq(diamond.getConflictingHistoriesSigners(proof).length, 0, "premise: no conflict from the common block");

        _applyIn(HISTORY_CHANNEL, c, _conflictingHistoriesProof(proof, _addresses(a, b, d)));

        assertTrue(_isSlashedIn(HISTORY_CHANNEL, c), "the sender of the invalid proof is slashed");
        assertFalse(_isSlashedIn(HISTORY_CHANNEL, a), "nobody named is slashed");
        assertFalse(_isSlashedIn(HISTORY_CHANNEL, b), "nobody named is slashed");
        assertFalse(_isSlashedIn(HISTORY_CHANNEL, d), "the prefix signer is not slashed");
    }

    // a `slashes` list that names fewer addresses than the result slashes the sender
    function test_aSlashesListMissingASignerSlashesTheSender() public {
        _applyIn(HISTORY_CHANNEL, d, _conflictingHistoriesProof(_conflictingHistories(HISTORY_CHANNEL), _address(a)));

        _assertOnlyTheSenderSlashed();
    }

    // a `slashes` list that names more addresses than the result slashes the sender
    function test_aSlashesListNamingAnExtraAddressSlashesTheSender() public {
        _applyIn(
            HISTORY_CHANNEL, d, _conflictingHistoriesProof(_conflictingHistories(HISTORY_CHANNEL), _addresses(a, b, c))
        );

        _assertOnlyTheSenderSlashed();
    }

    // an empty `slashes` list is an invalid proof and slashes the sender
    function test_anEmptySlashesListSlashesTheSender() public {
        _applyIn(
            HISTORY_CHANNEL, d, _conflictingHistoriesProof(_conflictingHistories(HISTORY_CHANNEL), new address[](0))
        );

        _assertOnlyTheSenderSlashed();
    }

    // histories of another channel prove nothing in this channel: the sender is slashed here, and nobody in the
    // other channel
    function test_aProofOfAnotherChannelSlashesTheSender() public {
        _applyIn(HISTORY_CHANNEL, d, _conflictingHistoriesProof(_conflictingHistories(OTHER_CHANNEL), _addresses(a, b)));

        _assertOnlyTheSenderSlashed();
        assertFalse(_isSlashedIn(OTHER_CHANNEL, a), "the other channel is untouched");
        assertFalse(_isSlashedIn(OTHER_CHANNEL, b), "the other channel is untouched");
    }

    // once every named address is slashed the proof is skipped, so even an invalid one costs its sender
    // nothing
    function test_aProofWhoseNamedAddressesAreAllSlashedIsSkipped() public {
        ConflictingHistoriesProof memory proof = _conflictingHistories(HISTORY_CHANNEL);
        _applyIn(HISTORY_CHANNEL, d, _conflictingHistoriesProof(proof, _addresses(a, b)));
        uint256 recordCount = diamond.getOnChainSlashedParticipants(HISTORY_CHANNEL).length;
        // the same histories on one side make the proof invalid
        proof.historyB = proof.historyA;

        _applyIn(HISTORY_CHANNEL, c, _conflictingHistoriesProof(proof, _addresses(a, b)));

        assertFalse(_isSlashedIn(HISTORY_CHANNEL, c), "the skipped proof costs its sender nothing");
        assertEq(diamond.getOnChainSlashedParticipants(HISTORY_CHANNEL).length, recordCount, "no new slash record");
    }
}
