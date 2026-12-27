pragma solidity ^0.8.8;

import "../types/DataTypes.sol";
import "../StateChannelManagerInterface.sol";
import "./StateChannelManagerStorage.sol";

abstract contract AConsumerFacet is StateChannelManagerStorage {
    /// @dev The genesis state for the opening joins; every signer and observer calls it off-chain, `open` never does.
    ///     The SDK runs it on a local copy of this facet's code, so it must call no other contract (no external library).
    ///     The chain records the participants of the signed terms, not the ones of this state: the returned state must
    ///     seat exactly the participants of `joinChannels`, in their order. No contract checks it.
    ///     `optionalOpeningData` is sent on chain with the open. It MUST NOT carry the state; pass only what neither the
    ///     joins nor this facet's code can give. The copied code holds the constants and the immutables, but not the
    ///     storage: a storage read gives zero there. The result must be the same on every peer, so it must not use the
    ///     block, the caller or the gas left.
    function openChannelGenesis(JoinChannel[] memory joinChannels, bytes memory optionalOpeningData)
        external
        view
        virtual
        returns (bytes memory encodedGenesisState);

    function deposit(JoinChannel memory joinChannel) external virtual returns (bool);

    /// An exit to address(0) is a closing channel's residual (custody no participant owns); the consumer chooses
    /// where it goes
    function withdraw(ExitChannel memory exitChannel) external virtual returns (bool);
}
