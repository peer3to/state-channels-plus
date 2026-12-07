// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.8;

import {MathStateMachine} from "../V1/examples/MathStateMachine/MathStateMachine.sol";

/// A Math machine whose `addIfCheap` result depends on gas: it adds 1 only when reading the state's
/// number fits in `readGas`, and otherwise only advances the turn. Whether the read fits depends on
/// whether the number's slot was already accessed in the transaction.
contract GasCatchingMathStateMachine is MathStateMachine {
    constructor(uint256 _gasLimit, uint256 _maxChannelParticipants)
        MathStateMachine(_gasLimit, _maxChannelParticipants)
    {}

    function addIfCheap(uint256 readGas) public _onlyTransition {
        require(_tx.header.participant == getNextToWrite(), "GasCatchingMathStateMachine: only next player");
        try this.readNumber{gas: readGas}() {
            add(1);
        } catch {
            state.currentTurnIndex++;
        }
    }

    function readNumber() external view returns (uint256) {
        return state.number;
    }
}
