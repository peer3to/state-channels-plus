pragma solidity ^0.8.8;

import {console} from "../../../lib/forge-std/src/console.sol";
import {DisputeSizeStaging} from "../harness/DisputeSizeStaging.sol";
import {
    ErrorDisputeTooLarge,
    ErrorNonCanonicalEncoding
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// The provisional cap of 50,016 bytes, inclusive, on `signedDispute.encodedDispute` alone (plan "Revised
/// encoded-dispute cap"), enforced at dispute upload: a canonical dispute of exactly the cap uploads, the next
/// canonical size (50,048) is refused with `ErrorDisputeTooLarge` by both upload paths, and trailing bytes are never
/// admitted. The complete upload calldata size is logged for the sizing follow-up (card 469); nothing asserts that it
/// fits a transaction limit.
// test naming: test_<behavior>
contract DisputeSizeCapTest is DisputeSizeStaging {
    uint256 internal constant CAP = 50_016;
    /// a canonical encoded dispute is whole 32-byte words: the cap is 1563 words
    uint256 internal constant WORD = 32;

    function setUp() public {
        _stageSizeChannel();
    }

    // the chain reports the provisional cap
    function test_theCapIsFiftyThousandSixteenBytes() public view {
        assertEq(diamond.getMaxEncodedDisputeBytes(), CAP, "the provisional cap");
    }

    // a canonical dispute of exactly the cap uploads
    function test_aCanonicalDisputeOfExactlyTheCapUploads() public {
        DisputeConfirmation memory confirmation = _confirmationOf(_disputeOfSize(CAP), 0);
        assertEq(confirmation.signedDispute.encodedDispute.length, CAP, "premise: exactly the cap");
        console.log("encoded dispute bytes", confirmation.signedDispute.encodedDispute.length);
        console.log("uploadDispute calldata bytes", abi.encodeCall(diamond.uploadDispute, (confirmation)).length);

        vm.prank(vm.addr(B_KEY));
        diamond.uploadDispute(confirmation);

        assertTrue(diamond.isForkDisputed(MATH_CHANNEL, sizeGenesisBase.latestStateSnapshot.forkId), "uploaded");
    }

    // the posted auditing data is not counted: alone above the cap, it uploads with a dispute below it
    function test_postedAuditingDataAboveTheCapIsNotCounted() public {
        DisputeAuditingData memory auditingData;
        auditingData.latestFinalizedStateStateMachineState = new bytes(2 * CAP);
        Dispute memory dispute = _disputeOfSize(CAP - WORD);
        dispute.postedAuditingData = true;
        dispute.input.disputeAuditingDataHash = keccak256(abi.encode(auditingData));
        DisputeConfirmation memory confirmation = _confirmationOf(dispute, 0);
        assertEq(confirmation.signedDispute.encodedDispute.length, CAP - WORD, "premise: the dispute is below the cap");

        vm.prank(vm.addr(B_KEY));
        diamond.uploadDisputeWithCalldata(confirmation, auditingData);

        assertTrue(_isDisputeSurviving(diamond, dispute), "uploaded");
    }

    // trailing bytes are not admitted: a dispute one word under the cap padded to exactly the cap passes the
    // size check and is refused as non-canonical
    function test_trailingBytesUpToTheCapAreRefusedAsNonCanonical() public {
        DisputeConfirmation memory confirmation = _confirmationOf(_disputeOfSize(CAP - WORD), WORD);
        assertEq(confirmation.signedDispute.encodedDispute.length, CAP, "premise: exactly the cap");

        vm.expectRevert(ErrorNonCanonicalEncoding.selector);
        vm.prank(vm.addr(B_KEY));
        diamond.uploadDispute(confirmation);
    }

    // one byte above the cap is refused by the size check
    function test_anEncodedDisputeOneByteAboveTheCapIsRefused() public {
        DisputeConfirmation memory confirmation = _confirmationOf(_disputeOfSize(CAP), 1);

        vm.expectRevert(abi.encodeWithSelector(ErrorDisputeTooLarge.selector, CAP + 1, CAP));
        vm.prank(vm.addr(B_KEY));
        diamond.uploadDispute(confirmation);
    }

    // the next canonical size above the cap (50,048) is refused by both upload paths
    function test_theNextCanonicalSizeAboveTheCapIsRefusedByBothUploads() public {
        uint256 size = CAP + WORD;
        DisputeConfirmation memory confirmation = _confirmationOf(_disputeOfSize(size), 0);

        vm.expectRevert(abi.encodeWithSelector(ErrorDisputeTooLarge.selector, size, CAP));
        vm.prank(vm.addr(B_KEY));
        diamond.uploadDispute(confirmation);

        DisputeAuditingData memory auditingData;
        vm.expectRevert(abi.encodeWithSelector(ErrorDisputeTooLarge.selector, size, CAP));
        vm.prank(vm.addr(B_KEY));
        diamond.uploadDisputeWithCalldata(confirmation, auditingData);
    }
}
