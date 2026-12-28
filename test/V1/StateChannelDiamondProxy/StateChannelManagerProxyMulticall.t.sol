pragma solidity ^0.8.8;

import {Vm} from "forge-std/Vm.sol";
import {DiamondHarness} from "../harness/DiamondHarness.sol";
import {StateChannelManagerInterface} from "../../../contracts/V1/StateChannelManagerInterface.sol";
import {StateChannelManagerEvents} from "../../../contracts/V1/StateChannelManagerEvents.sol";
import {RaceConditionChannelAlreadyOpen} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import "../../../contracts/V1/types/DataTypes.sol";

/// `multicall` is atomic: a revert of any call, the last one included, reverts every earlier effect with the failing
/// call's revert data. `multicallIndependent` keeps each call that succeeded (the fraud proofs and the dispute upload
/// go in one such call) and reverts as a whole only for lack of gas.
// test naming: test_<targetFunction>_<property>
contract StateChannelManagerProxyMulticallTest is DiamondHarness {
    StateChannelManagerInterface internal diamond;

    uint256 internal constant SIGNER_PK = 0xA11CE;
    uint256 internal constant SECOND_SIGNER_PK = 0xB0B;
    bytes32 internal constant CHANNEL_ID = keccak256("atomic-multicall");
    bytes32 internal constant SECOND_CHANNEL_ID = keccak256("atomic-multicall-second");
    // fine enough to stop inside every stage of an `open`
    uint256 internal constant GAS_SWEEP_STEP = 5_000;

    function setUp() public {
        diamond = deployDiamond();
        // every bundle opens channels, which only a participant can do
        vm.startPrank(vm.addr(SIGNER_PK));
    }

    function test_multicall_lastCallReverts_revertsWholeWithItsRevertData() public {
        bytes[] memory calls = new bytes[](2);
        calls[0] = _openCall(SECOND_CHANNEL_ID);
        calls[1] = _openCall(SECOND_CHANNEL_ID);

        vm.expectRevert(abi.encodeWithSelector(RaceConditionChannelAlreadyOpen.selector, SECOND_CHANNEL_ID));
        diamond.multicall(calls);

        assertEq(diamond.getParticipants(SECOND_CHANNEL_ID).length, 0, "the earlier open is rolled back");
    }

    function test_multicall_earlierCallReverts_revertsWhole() public {
        bytes[] memory calls = new bytes[](3);
        calls[0] = _openCall(CHANNEL_ID);
        calls[1] = _openCall(CHANNEL_ID);
        calls[2] = _openCall(SECOND_CHANNEL_ID);

        vm.expectRevert(abi.encodeWithSelector(RaceConditionChannelAlreadyOpen.selector, CHANNEL_ID));
        diamond.multicall(calls);

        assertEq(diamond.getParticipants(CHANNEL_ID).length, 0);
        assertEq(diamond.getParticipants(SECOND_CHANNEL_ID).length, 0);
    }

    function test_multicall_allCallsSucceed_returnsEachResult() public {
        bytes[] memory calls = new bytes[](2);
        calls[0] = _openCall(CHANNEL_ID);
        calls[1] = abi.encodeCall(StateChannelManagerInterface.getParticipants, (CHANNEL_ID));

        bytes[] memory results = diamond.multicall(calls);

        assertEq(results.length, 2);
        assertEq(results[0].length, 0, "open returns nothing");
        assertEq(abi.decode(results[1], (address[])).length, 2, "the later call sees the earlier effect");
    }

    function test_multicall_emptyList_returnsNoResults() public {
        assertEq(diamond.multicall(new bytes[](0)).length, 0);
    }

    function test_multicall_soleCallReverts_revertsWithItsRevertData() public {
        bytes[] memory calls = new bytes[](1);
        calls[0] = _openCall(CHANNEL_ID);
        diamond.multicall(calls);

        vm.expectRevert(abi.encodeWithSelector(RaceConditionChannelAlreadyOpen.selector, CHANNEL_ID));
        diamond.multicall(calls);

        assertEq(diamond.getParticipants(CHANNEL_ID).length, 2, "the first open stands");
    }

    // ---- multicallIndependent -------------------------------------------------------------

    function test_multicallIndependent_middleCallFails_keepsEarlierAndLaterCalls() public {
        bytes[] memory calls = new bytes[](3);
        calls[0] = _openCall(CHANNEL_ID);
        calls[1] = _openCall(CHANNEL_ID);
        calls[2] = _openCall(SECOND_CHANNEL_ID);

        vm.expectEmit(address(diamond));
        emit StateChannelManagerEvents.MulticallCallFailed(1, _alreadyOpen(CHANNEL_ID));
        diamond.multicallIndependent(calls);

        assertEq(diamond.getParticipants(CHANNEL_ID).length, 2, "the earlier call stands");
        assertEq(diamond.getParticipants(SECOND_CHANNEL_ID).length, 2, "the later call ran");
    }

    function test_multicallIndependent_failedCallUndoesItsOwnEffects() public {
        // the failing call opens its channel before it reverts
        bytes[] memory innerCalls = new bytes[](2);
        innerCalls[0] = _openCall(CHANNEL_ID);
        innerCalls[1] = _openCall(CHANNEL_ID);
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeCall(StateChannelManagerInterface.multicall, (innerCalls));
        calls[1] = _openCall(SECOND_CHANNEL_ID);

        diamond.multicallIndependent(calls);

        assertEq(diamond.getParticipants(CHANNEL_ID).length, 0, "the failed call leaves nothing behind");
        assertEq(diamond.getParticipants(SECOND_CHANNEL_ID).length, 2, "the later call ran");
    }

    function test_multicallIndependent_severalFailures_reportsEachWithItsIndexAndRevertData() public {
        diamond.open(_openConfirmation(CHANNEL_ID));
        diamond.open(_openConfirmation(SECOND_CHANNEL_ID));
        bytes[] memory calls = new bytes[](3);
        calls[0] = _openCall(SECOND_CHANNEL_ID);
        calls[1] = abi.encodeCall(StateChannelManagerInterface.getParticipants, (CHANNEL_ID));
        calls[2] = _openCall(CHANNEL_ID);

        vm.recordLogs();
        diamond.multicallIndependent(calls);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2, "one report per failed call, none for the successful one");
        _assertFailureReport(logs[0], 0, _alreadyOpen(SECOND_CHANNEL_ID));
        _assertFailureReport(logs[1], 2, _alreadyOpen(CHANNEL_ID));
    }

    function test_multicallIndependent_soleCallFails_transactionSucceedsWithItsReport() public {
        diamond.open(_openConfirmation(CHANNEL_ID));
        bytes[] memory calls = new bytes[](1);
        calls[0] = _openCall(CHANNEL_ID);

        vm.recordLogs();
        diamond.multicallIndependent(calls);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        _assertFailureReport(logs[0], 0, _alreadyOpen(CHANNEL_ID));
    }

    function test_multicallIndependent_emptyList_succeedsAndEmitsNothing() public {
        vm.recordLogs();
        diamond.multicallIndependent(new bytes[](0));

        assertEq(vm.getRecordedLogs().length, 0, "no call, no report");
    }

    /// Whatever gas the sender attaches, a call it cannot fund is never reported as failed: the transaction opens
    /// both channels or reverts with neither open.
    function test_multicallIndependent_lackOfGas_revertsEveryCall() public {
        bytes[] memory calls = new bytes[](2);
        calls[0] = _openCall(CHANNEL_ID);
        calls[1] = _openCall(SECOND_CHANNEL_ID);
        bytes memory bundle = abi.encodeCall(StateChannelManagerInterface.multicallIndependent, (calls));

        uint256 refusals;
        bool isFunded;
        vm.recordLogs();
        for (uint256 gasLimit = GAS_SWEEP_STEP; !isFunded; gasLimit += GAS_SWEEP_STEP) {
            (isFunded,) = address(diamond).call{gas: gasLimit}(bundle);
            if (isFunded) break;
            refusals++;
            assertEq(diamond.getParticipants(CHANNEL_ID).length, 0, "an unfunded bundle keeps no call");
        }

        assertGt(refusals, 0, "the sweep starts below the bundle's cost");
        assertEq(diamond.getParticipants(CHANNEL_ID).length, 2);
        assertEq(diamond.getParticipants(SECOND_CHANNEL_ID).length, 2);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            assertTrue(
                logs[i].topics[0] != StateChannelManagerEvents.MulticallCallFailed.selector,
                "lack of gas is no answer of a call"
            );
        }
    }

    /// Read in one `multicall`, the block time dates the channel status of the same block.
    function test_multicall_blockTimestampDatesTheChannelStatus() public {
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeCall(StateChannelManagerInterface.isChannelOpen, (CHANNEL_ID));
        calls[1] = abi.encodeCall(StateChannelManagerInterface.getBlockTimestamp, ());

        vm.warp(1_000);
        bytes[] memory beforeOpening = diamond.multicall(calls);
        diamond.open(_openConfirmation(CHANNEL_ID));
        vm.warp(1_001);
        bytes[] memory afterOpening = diamond.multicall(calls);

        (bool wasOpen,) = abi.decode(beforeOpening[0], (bool, StateSnapshot));
        (bool isOpen,) = abi.decode(afterOpening[0], (bool, StateSnapshot));
        assertFalse(wasOpen);
        assertEq(abi.decode(beforeOpening[1], (uint256)), 1_000);
        assertTrue(isOpen);
        assertEq(abi.decode(afterOpening[1], (uint256)), 1_001);
    }

    function _alreadyOpen(bytes32 channelId) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(RaceConditionChannelAlreadyOpen.selector, channelId);
    }

    function _assertFailureReport(Vm.Log memory log, uint256 failedIndex, bytes memory failure) internal view {
        assertEq(log.emitter, address(diamond));
        assertEq(log.topics[0], StateChannelManagerEvents.MulticallCallFailed.selector);
        assertEq(log.data, abi.encode(failedIndex, failure), "index and revert data of the failed call");
    }

    function _openCall(bytes32 channelId) internal view returns (bytes memory) {
        return abi.encodeCall(StateChannelManagerInterface.open, (_openConfirmation(channelId)));
    }

    function _openConfirmation(bytes32 channelId) internal view returns (OpenChannelConfirmation memory) {
        uint256[] memory pks = new uint256[](2);
        pks[0] = SIGNER_PK;
        pks[1] = SECOND_SIGNER_PK;
        return _openChannelConfirmation(channelId, pks, new uint256[](2));
    }
}
