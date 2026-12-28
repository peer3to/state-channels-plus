// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.8;

import "../V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import "../V1/examples/MathStateMachine/MathStateMachine.sol";

/// Test-only Math consumer whose genesis number is an immutable plus a stored value. Both are nonzero on the
/// deployed facet, so a genesis shows which of them the code that derived it holds.
contract DeployedValueMathConsumerFacet is AConsumerFacet {
    uint256 public immutable fixedNumber;
    uint256 public storedNumber;

    constructor() {
        fixedNumber = 1_000_003;
        storedNumber = 17;
    }

    function openChannelGenesis(JoinChannel[] memory joinChannels, bytes memory)
        external
        view
        override
        returns (bytes memory encodedGenesisState)
    {
        MathState memory genesisState;
        genesisState.number = fixedNumber + storedNumber;
        genesisState.participants = new address[](joinChannels.length);
        genesisState.balances = new uint256[](joinChannels.length);
        for (uint256 i = 0; i < joinChannels.length; i++) {
            genesisState.participants[i] = joinChannels[i].participant;
            genesisState.balances[i] = joinChannels[i].balance.amount;
        }
        return abi.encode(genesisState);
    }

    function deposit(JoinChannel memory) external pure override returns (bool) {
        return true;
    }

    function withdraw(ExitChannel memory) external pure override returns (bool) {
        return true;
    }
}
