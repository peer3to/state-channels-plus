pragma solidity ^0.8.8;

import {Test} from "forge-std/Test.sol";
import {DisputeFraudProofFacet} from "../../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol";
import {RaceConditionOnChainSlashes} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import {StateSnapshotFacet} from "../../../contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol";
import {UtilityFacet} from "../../../contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol";
import {MathStateMachine} from "../../../contracts/V1/examples/MathStateMachine/MathStateMachine.sol";
import "../../../contracts/V1/types/DataTypes.sol";

contract SlashRetentionHarness is DisputeFraudProofFacet, StateSnapshotFacet {
    constructor() {
        utilityFacetAddress = address(new UtilityFacet());
        stateMachineImplementation = new MathStateMachine(3_000_000, 32);
    }

    function slash(bytes32 channelId, address participant) external {
        addOnChainSlashedParticipant(channelId, participant);
    }

    /// the real update on an undisputed fork: it stores the new snapshot, then clears
    function landSnapshotAndClear(bytes32 channelId, address[] memory participants) external {
        StateSnapshot memory current = stateSnapshots[channelId];
        StateSnapshot memory next = stateSnapshots[channelId];
        next.snapshotData.participants = participants;
        _updateStateSnapshot(channelId, current, next, new MessageBlock[](0), true);
    }

    function slashes(bytes32 channelId) external view returns (OnChainSlash[] memory) {
        return disputeData[channelId].onChainSlashes;
    }

    function slashesUpTo(bytes32 channelId, uint256 timestamp) external view returns (address[] memory) {
        return _getOnChainSlashedParticipantsUpToTimestamp(channelId, timestamp);
    }

    function proveSlashesNotSubset(Dispute memory dispute) external view returns (address) {
        return _handleDisputeOnChainSlashesNotSubset("", dispute);
    }
}

/// A storage clear keeps the slashes of the players in the new snapshot: an honest dispute sent before the snapshot
/// landed may list them.
contract SlashRetentionTest is Test {
    bytes32 internal constant CHANNEL_ID = keccak256("slash-retention");
    uint256 internal constant START = 1_000_000;

    address internal a = address(0xA11CE);
    address internal b = address(0xB0B);
    address internal c = address(0xC0FFEE);
    address internal d = address(0xD00D);

    SlashRetentionHarness internal harness;

    function setUp() public {
        vm.warp(START);
        harness = new SlashRetentionHarness();
    }

    function test_clearStorage_keepsTheSlashesOfTheNewSnapshotInTimeOrder() public {
        _slashAllOneSecondApart();

        harness.landSnapshotAndClear(CHANNEL_ID, _addresses(d, b));

        OnChainSlash[] memory kept = harness.slashes(CHANNEL_ID);
        assertEq(kept.length, 2);
        assertEq(kept[0].participant, b);
        assertEq(kept[0].timestamp, START + 1);
        assertEq(kept[1].participant, d);
        assertEq(kept[1].timestamp, START + 3);
        // a reduction stops at the first slash after its window -> needs the time order
        address[] memory early = harness.slashesUpTo(CHANNEL_ID, START + 2);
        assertEq(early.length, 1);
        assertEq(early[0], b);
    }

    function test_clearStorage_everySlashedPlayerStays_keepsAll() public {
        _slashAllOneSecondApart();
        address[] memory everyone = new address[](4);
        (everyone[0], everyone[1], everyone[2], everyone[3]) = (a, b, c, d);

        harness.landSnapshotAndClear(CHANNEL_ID, everyone);

        assertEq(harness.slashes(CHANNEL_ID).length, 4);
    }

    function test_clearStorage_slashedPlayerLeft_dropsItsSlash() public {
        harness.slash(CHANNEL_ID, a);

        harness.landSnapshotAndClear(CHANNEL_ID, _addresses(b, c));

        assertEq(harness.slashes(CHANNEL_ID).length, 0);
    }

    function test_clearStorage_closedChannel_dropsEverySlash() public {
        _slashAllOneSecondApart();

        harness.landSnapshotAndClear(CHANNEL_ID, new address[](0));

        assertEq(harness.slashes(CHANNEL_ID).length, 0);
    }

    function test_clearStorage_withoutSlashes_keepsNone() public {
        harness.landSnapshotAndClear(CHANNEL_ID, _addresses(a, b));

        assertEq(harness.slashes(CHANNEL_ID).length, 0);
    }

    /// `c` joined after the previous snapshot and is first listed by the one that clears, which `a` left.
    function test_clearStorage_playerFirstListedByTheNewSnapshot_keepsItsSlash() public {
        harness.landSnapshotAndClear(CHANNEL_ID, _addresses(a, b));
        harness.slash(CHANNEL_ID, a);
        vm.warp(START + 1);
        harness.slash(CHANNEL_ID, c);

        harness.landSnapshotAndClear(CHANNEL_ID, _addresses(b, c));

        OnChainSlash[] memory kept = harness.slashes(CHANNEL_ID);
        assertEq(kept.length, 1);
        assertEq(kept[0].participant, c);
        assertEq(kept[0].timestamp, START + 1);
    }

    function test_slashesNotSubset_slashKeptByTheClear_provesNothingAgainstTheDisputer() public {
        harness.slash(CHANNEL_ID, a);
        Dispute memory dispute = _disputeListing(a);

        harness.landSnapshotAndClear(CHANNEL_ID, _addresses(a, b));

        address[] memory listed = new address[](1);
        listed[0] = a;
        vm.expectRevert(abi.encodeWithSelector(RaceConditionOnChainSlashes.selector, CHANNEL_ID, listed, listed));
        harness.proveSlashesNotSubset(dispute);
    }

    function test_slashesNotSubset_neverSlashedPlayer_stillProvesTheDisputerInvalid() public {
        harness.slash(CHANNEL_ID, a);
        harness.landSnapshotAndClear(CHANNEL_ID, _addresses(a, b));

        assertEq(harness.proveSlashesNotSubset(_disputeListing(b)), c);
    }

    function _slashAllOneSecondApart() internal {
        harness.slash(CHANNEL_ID, a);
        vm.warp(START + 1);
        harness.slash(CHANNEL_ID, b);
        vm.warp(START + 2);
        harness.slash(CHANNEL_ID, c);
        vm.warp(START + 3);
        harness.slash(CHANNEL_ID, d);
    }

    function _disputeListing(address slashed) internal view returns (Dispute memory dispute) {
        dispute.input.channelId = CHANNEL_ID;
        dispute.input.disputer = c;
        dispute.input.onChainSlashes = new address[](1);
        dispute.input.onChainSlashes[0] = slashed;
    }

    function _addresses(address first, address second) internal pure returns (address[] memory list) {
        list = new address[](2);
        list[0] = first;
        list[1] = second;
    }
}
