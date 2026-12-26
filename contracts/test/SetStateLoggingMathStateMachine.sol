// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.8;

import {MathStateMachine} from "../V1/examples/MathStateMachine/MathStateMachine.sol";

/// A Math machine that shows when its state is set: it emits `StateSet`, so a test can tell those events
/// apart from the transition's (`add` emits `Addition` and `Roster`), and counts in `stateSets`. After
/// `refuseStateSets` setting the state fails.
contract SetStateLoggingMathStateMachine is MathStateMachine {
    event StateSet();

    uint256 public stateSets;
    bool private isRefusingStateSets;

    constructor(uint256 _gasLimit, uint256 _maxChannelParticipants)
        MathStateMachine(_gasLimit, _maxChannelParticipants)
    {}

    function refuseStateSets() external {
        isRefusingStateSets = true;
    }

    function _setState(bytes memory encodedState) internal override {
        require(!isRefusingStateSets, "SetStateLoggingMathStateMachine: state set refused");
        super._setState(encodedState);
        stateSets++;
        emit StateSet();
    }
}
