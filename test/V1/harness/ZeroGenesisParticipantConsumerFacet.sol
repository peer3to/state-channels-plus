// @spec-test-coverage-ignore: shared Foundry consumer-facet staging exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {AConsumerFacet} from "../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import "../../../contracts/V1/types/DataTypes.sol";

/// A consumer facet whose genesis adds the zero address to the admitted
/// participants. Etched over the deployed consumer facet by the open suite.
contract ZeroGenesisParticipantConsumerFacet is AConsumerFacet {
    function openChannelGenesis(JoinChannel[] memory joins, bytes memory)
        external
        pure
        override
        returns (bytes memory encodedGenesisState, address[] memory participants)
    {
        participants = new address[](joins.length + 1);
        for (uint256 i = 0; i < joins.length; i++) {
            participants[i] = joins[i].participant;
        }
        return (encodedGenesisState, participants);
    }

    function deposit(JoinChannel memory) external pure override returns (bool) {
        return true;
    }

    function withdraw(ExitChannel memory) external pure override returns (bool) {
        return true;
    }
}
