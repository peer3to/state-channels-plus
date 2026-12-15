// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.8;

import {DiamondHarness} from "./harness/DiamondHarness.sol";
import {StateChannelManagerInterface} from "../../contracts/V1/StateChannelManagerInterface.sol";
import {MathStateMachine, MathState} from "../../contracts/V1/examples/MathStateMachine/MathStateMachine.sol";
import {ErrorOnlyStateChannelManager, ErrorStateChannelManagerAlreadyBound} from "../../contracts/V1/AStateMachine.sol";
import "../../contracts/V1/types/DataTypes.sol";
import "../../contracts/V1/types/MessageTypeHashes.sol";

// The gas a replay is priced depends on what the manager's machine stored before it, so only the
// manager may write that machine's state. A machine no manager bound (a peer's local replica)
// takes writes from any caller.
// test naming: test_<targetFunction>_<property>
contract AStateMachineManagerOnlyTest is DiamondHarness {
    StateChannelManagerInterface internal diamond;
    address internal constant OUTSIDER = address(0xBEEF);
    bytes32 internal constant CHANNEL_ID = keccak256("channel");

    function setUp() public {
        diamond = deployDiamond();
    }

    function _participants() internal pure returns (address[] memory participants) {
        participants = new address[](2);
        participants[0] = address(0xA11CE);
        participants[1] = address(0xB0B);
    }

    function _encodedState() internal pure returns (bytes memory) {
        MathState memory state;
        state.participants = _participants();
        state.balances = new uint256[](2);
        return abi.encode(state);
    }

    function _addOne() internal pure returns (Transaction memory transaction) {
        transaction.header.channelId = CHANNEL_ID;
        transaction.header.participant = address(0xA11CE);
        transaction.header.timestamp = 1;
        transaction.body.data = abi.encodeCall(MathStateMachine.add, (1));
    }

    function _expectOutsiderRejected() internal {
        vm.expectRevert(abi.encodeWithSelector(ErrorOnlyStateChannelManager.selector, OUTSIDER));
        vm.prank(OUTSIDER);
    }

    function test_constructor_bindsTheMachineToTheManager() public {
        vm.expectRevert(abi.encodeWithSelector(ErrorStateChannelManagerAlreadyBound.selector, address(diamond)));
        vm.prank(OUTSIDER);
        stateMachine.bindStateChannelManager();
    }

    function test_setState_rejectsAnOutsider() public {
        bytes memory encodedState = _encodedState();
        _expectOutsiderRejected();
        stateMachine.setState(encodedState);
    }

    function test_getNextToWriteOf_rejectsAnOutsider() public {
        bytes memory encodedState = _encodedState();
        _expectOutsiderRejected();
        stateMachine.getNextToWriteOf(encodedState);
    }

    function test_stateTransition_rejectsAnOutsider() public {
        Transaction memory transaction = _addOne();
        _expectOutsiderRejected();
        stateMachine.stateTransition(transaction);
    }

    function test_processInboundMessage_rejectsAnOutsider() public {
        Message memory message;
        message.messageType = MESSAGE_TYPE_JOIN;
        _expectOutsiderRejected();
        stateMachine.processInboundMessage(message);
    }

    function test_joinChannel_rejectsAnOutsider() public {
        JoinChannel memory joinChannel;
        joinChannel.participant = OUTSIDER;
        _expectOutsiderRejected();
        stateMachine.joinChannel(joinChannel);
    }

    function test_slashParticipant_rejectsAnOutsider() public {
        _expectOutsiderRejected();
        stateMachine.slashParticipant(address(0xA11CE));
    }

    function test_removeParticipant_rejectsAnOutsider() public {
        _expectOutsiderRejected();
        stateMachine.removeParticipant(address(0xA11CE));
    }

    function test_add_rejectsAnOutsider() public {
        vm.prank(address(diamond));
        stateMachine.setState(_encodedState());
        _expectOutsiderRejected();
        stateMachine.add(1);
    }

    // With no participants `getNextToWrite` names the transaction's own author, so the turn check
    // alone would let anyone write.
    function test_add_rejectsAnOutsiderWhenTheStateHasNoParticipants() public {
        MathState memory empty;
        vm.prank(address(diamond));
        stateMachine.setState(abi.encode(empty));
        _expectOutsiderRejected();
        stateMachine.add(1);
    }

    function test_executeStateTransition_managerStillWritesTheMachine() public {
        vm.prank(address(diamond));
        (bool success, bytes memory encodedModifiedState,) =
            diamond.executeStateTransition(CHANNEL_ID, _encodedState(), _addOne());
        assertTrue(success, "the manager's replay runs");
        MathState memory modified = abi.decode(encodedModifiedState, (MathState));
        assertEq(modified.number, 1);
        assertEq(abi.decode(stateMachine.getState(), (MathState)).number, 1);
    }

    function test_setState_unboundMachineAcceptsAnyCaller() public {
        MathStateMachine replica = new MathStateMachine(SM_GAS_LIMIT, MAX_CHANNEL_PARTICIPANTS);
        vm.prank(OUTSIDER);
        replica.setState(_encodedState());
        assertEq(abi.decode(replica.getState(), (MathState)).participants.length, 2);
    }
}
