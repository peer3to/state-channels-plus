// @spec-test-coverage-ignore: shared Foundry consumer-facet staging exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {AConsumerFacet} from "../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import "../../../contracts/V1/types/DataTypes.sol";

/// A consumer facet that accepts every deposit and participant exit but refuses a closing channel's residual, the
/// exit to address(0): it returns false, or reverts when deployed with `reverts`. Etched over the deployed consumer
/// facet (copy the deployed code: `reverts` is immutable).
contract ResidualRefusingConsumerFacet is AConsumerFacet {
    bool private immutable reverts;

    constructor(bool reverts_) {
        reverts = reverts_;
    }

    function openChannelGenesis(JoinChannel[] memory, bytes memory)
        external
        pure
        override
        returns (bytes memory encodedGenesisState, address[] memory participants)
    {
        participants = new address[](0);
        return (encodedGenesisState, participants);
    }

    function deposit(JoinChannel memory) external pure override returns (bool) {
        return true;
    }

    function withdraw(ExitChannel memory exitChannel) external view override returns (bool) {
        if (exitChannel.participant != address(0)) return true;
        require(!reverts, "residual refused");
        return false;
    }
}
