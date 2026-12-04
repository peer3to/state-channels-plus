pragma solidity ^0.8.8;

import "../types/DataTypes.sol";
import "../StateChannelManagerInterface.sol";
import "./StateChannelManagerStorage.sol";

abstract contract AConsumerFacet is StateChannelManagerStorage {
    function openChannelGenesis(JoinChannel[] memory successfulJoinChannels, bytes memory optionalOpeningData)
        external
        pure
        virtual
        returns (bytes memory encodedGenesisState, address[] memory participants);

    function deposit(JoinChannel memory joinChannel) external virtual returns (bool);

    /// An exit to address(0) is a closing channel's residual (custody no participant owns); the consumer chooses
    /// where it goes
    function withdraw(ExitChannel memory exitChannel) external virtual returns (bool);
}
