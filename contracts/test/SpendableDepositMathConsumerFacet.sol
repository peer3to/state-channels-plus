// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.8;

import "../V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import "../V1/examples/MathStateMachine/MathStateMachine.sol";

/// Test-only Math consumer whose deposit fails while its participant has spent the funds, as a token transfer
/// does after a double spend. A participant reaches `setDepositSpent` through the manager's fallback.
contract SpendableDepositMathConsumerFacet is AConsumerFacet {
    error ErrorDepositSpent(address participant);

    /// Consumer-owned storage, away from the manager's slots
    struct SpentDeposits {
        mapping(address => bool) spent;
    }

    function setDepositSpent(bool spent) external {
        _spentDeposits().spent[msg.sender] = spent;
    }

    function openChannelGenesis(JoinChannel[] memory joinChannels, bytes memory)
        external
        pure
        override
        returns (bytes memory encodedGenesisState)
    {
        MathState memory genesisState;
        genesisState.participants = new address[](joinChannels.length);
        genesisState.balances = new uint256[](joinChannels.length);
        for (uint256 i = 0; i < joinChannels.length; i++) {
            genesisState.participants[i] = joinChannels[i].participant;
            genesisState.balances[i] = joinChannels[i].balance.amount;
            genesisState.number += joinChannels[i].balance.amount;
        }
        return abi.encode(genesisState);
    }

    function deposit(JoinChannel memory joinChannel) external view override returns (bool) {
        if (_spentDeposits().spent[joinChannel.participant]) revert ErrorDepositSpent(joinChannel.participant);
        return true;
    }

    function withdraw(ExitChannel memory) external pure override returns (bool) {
        return true;
    }

    function _spentDeposits() private pure returns (SpentDeposits storage deposits) {
        bytes32 slot = keccak256("SpendableDepositMathConsumerFacet.spentDeposits");
        assembly ("memory-safe") {
            deposits.slot := slot
        }
    }
}
