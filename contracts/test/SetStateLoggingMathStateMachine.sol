// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.8;

import {MathStateMachine} from "../V1/examples/MathStateMachine/MathStateMachine.sol";

/// A Math machine that emits `StateSet` whenever its state is set, so a test can tell the events of
/// setting the state apart from those of the transition (`add` emits `Addition` and `Roster`).
contract SetStateLoggingMathStateMachine is MathStateMachine {
    event StateSet();

    constructor(uint256 _gasLimit, uint256 _maxChannelParticipants)
        MathStateMachine(_gasLimit, _maxChannelParticipants)
    {}

    function _setState(bytes memory encodedState) internal override {
        super._setState(encodedState);
        emit StateSet();
    }
}
