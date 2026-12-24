pragma solidity ^0.8.8;

import {DisputeSizeStaging} from "../harness/DisputeSizeStaging.sol";
import {ErrorMilestoneTooLong} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// The bound of 32 blocks, inclusive, on every milestone of a dispute's state proof, the last included, counting its
/// first block, enforced at dispute upload: a milestone of exactly 32 blocks uploads, and 33 blocks in the last or an
/// earlier milestone are refused with `ErrorMilestoneTooLong` by both upload paths.
// test naming: test_<behavior>
contract DisputeMilestoneBoundTest is DisputeSizeStaging {
    uint256 internal constant BOUND = 32;

    function setUp() public {
        _stageSizeChannel();
    }

    // the chain reports the milestone block bound
    function test_theMilestoneBoundIsThirtyTwoBlocks() public view {
        assertEq(diamond.getMaxMilestoneBlocks(), BOUND, "the milestone block bound");
    }

    // a last milestone of exactly the bound uploads
    function test_aLastMilestoneOfExactlyTheBoundUploads() public {
        uint256[] memory blocks = new uint256[](1);
        blocks[0] = BOUND;
        DisputeConfirmation memory confirmation = _confirmationOf(_disputeWithMilestones(blocks), 0);

        vm.prank(vm.addr(B_KEY));
        diamond.uploadDispute(confirmation);

        assertTrue(diamond.isForkDisputed(MATH_CHANNEL, sizeGenesisBase.latestStateSnapshot.forkId), "uploaded");
    }

    // a last milestone one block above the bound is refused by both upload paths
    function test_aLastMilestoneOneBlockAboveTheBoundIsRefusedByBothUploads() public {
        uint256[] memory blocks = new uint256[](2);
        blocks[0] = 2;
        blocks[1] = BOUND + 1;
        DisputeConfirmation memory confirmation = _confirmationOf(_disputeWithMilestones(blocks), 0);

        vm.expectRevert(abi.encodeWithSelector(ErrorMilestoneTooLong.selector, 1, BOUND + 1, BOUND));
        vm.prank(vm.addr(B_KEY));
        diamond.uploadDispute(confirmation);

        DisputeAuditingData memory auditingData;
        vm.expectRevert(abi.encodeWithSelector(ErrorMilestoneTooLong.selector, 1, BOUND + 1, BOUND));
        vm.prank(vm.addr(B_KEY));
        diamond.uploadDisputeWithCalldata(confirmation, auditingData);
    }

    // an earlier milestone one block above the bound is refused, below a last milestone within it
    function test_anEarlierMilestoneOneBlockAboveTheBoundIsRefused() public {
        uint256[] memory blocks = new uint256[](2);
        blocks[0] = BOUND + 1;
        blocks[1] = 2;
        DisputeConfirmation memory confirmation = _confirmationOf(_disputeWithMilestones(blocks), 0);

        vm.expectRevert(abi.encodeWithSelector(ErrorMilestoneTooLong.selector, 0, BOUND + 1, BOUND));
        vm.prank(vm.addr(B_KEY));
        diamond.uploadDispute(confirmation);
    }
}
