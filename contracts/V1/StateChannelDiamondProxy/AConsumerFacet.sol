pragma solidity ^0.8.8;

import "../types/DataTypes.sol";
import "../StateChannelManagerInterface.sol";
import "./StateChannelManagerStorage.sol";

abstract contract AConsumerFacet is StateChannelManagerStorage {
    /// @dev The genesis state for the opening joins; every signer and observer calls it off-chain, `open` never does.
    ///     The SDK runs it on a local copy of this facet's code, so it must call no other contract (no external library).
    ///     The chain records the participants of the signed terms, not the ones of this state: the returned state must
    ///     seat exactly the participants of `joinChannels`, in their order. No contract checks it.
    function openChannelGenesis(JoinChannel[] memory joinChannels, bytes memory optionalOpeningData)
        external
        pure
        virtual
        returns (bytes memory encodedGenesisState);

    function deposit(JoinChannel memory joinChannel) external virtual returns (bool);

    /// An exit to address(0) is a closing channel's residual (custody no participant owns); the consumer chooses
    /// where it goes
    function withdraw(ExitChannel memory exitChannel) external virtual returns (bool);
}
