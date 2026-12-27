// @spec-test-coverage-ignore: shared Foundry consumer-facet staging exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {AConsumerFacet} from "../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import {StateChannelManagerInterface} from "../../../contracts/V1/StateChannelManagerInterface.sol";
import "../../../contracts/V1/types/DataTypes.sol";

/// A consumer facet that accepts a closing channel's payments only when the manager holds nothing of `channelId`
/// any more, as the code of a recipient would see it. Etched over the deployed consumer facet.
contract ClosedChannelResidualConsumerFacet is AConsumerFacet {
    bytes32 private immutable channelId;

    constructor(bytes32 channelId_) {
        channelId = channelId_;
    }

    function openChannelGenesis(JoinChannel[] memory, bytes memory)
        external
        pure
        override
        returns (bytes memory encodedGenesisState)
    {}

    function deposit(JoinChannel memory) external pure override returns (bool) {
        return true;
    }

    function withdraw(ExitChannel memory) external view override returns (bool) {
        StateChannelManagerInterface manager = StateChannelManagerInterface(address(this));
        return manager.getStateSnapshot(channelId).forkId == bytes32(0)
            && manager.getChannelBalance(channelId).totalDeposits.amount == 0 && manager.getOpenChannelCount() == 0;
    }
}
