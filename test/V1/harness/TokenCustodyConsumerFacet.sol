// @spec-test-coverage-ignore: shared Foundry consumer-facet staging exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {AConsumerFacet} from "../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import {MathState} from "../../../contracts/V1/examples/MathStateMachine/MathStateMachine.sol";
import "../../../contracts/V1/types/DataTypes.sol";

contract CustodyToken is ERC20 {
    constructor() ERC20("Custody", "CUS") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// A consumer facet that keeps real custody: `deposit` pulls the joiner's
/// tokens into the diamond and `withdraw` pays the exiting participant, as an
/// integrator's facet does. The genesis is the Math example's, so the channel
/// runs on the reference machine. `custodyToken` is a consumer-defined public
/// selector that has to keep routing through the proxy fallback, and
/// `withdrawThroughSelf` is one that reaches the `withdraw` hook by the diamond
/// calling itself, the one caller the proxy lets through.
contract TokenCustodyConsumerFacet is AConsumerFacet {
    CustodyToken public immutable custodyToken;

    constructor(CustodyToken token) {
        custodyToken = token;
    }

    function openChannelGenesis(JoinChannel[] memory successfulJoinChannels, bytes memory)
        external
        pure
        override
        returns (bytes memory encodedGenesisState, address[] memory participants)
    {
        MathState memory genesisState;
        genesisState.participants = new address[](successfulJoinChannels.length);
        genesisState.balances = new uint256[](successfulJoinChannels.length);
        for (uint256 i = 0; i < successfulJoinChannels.length; i++) {
            genesisState.participants[i] = successfulJoinChannels[i].participant;
            genesisState.balances[i] = successfulJoinChannels[i].balance.amount;
            genesisState.number += successfulJoinChannels[i].balance.amount;
        }
        return (abi.encode(genesisState), genesisState.participants);
    }

    function deposit(JoinChannel memory joinChannel) external override returns (bool) {
        return custodyToken.transferFrom(joinChannel.participant, address(this), joinChannel.balance.amount);
    }

    function withdraw(ExitChannel memory exitChannel) external override returns (bool) {
        return custodyToken.transfer(exitChannel.participant, exitChannel.balance.amount);
    }

    function withdrawThroughSelf(ExitChannel memory exitChannel) external returns (bool) {
        return AConsumerFacet(address(this)).withdraw(exitChannel);
    }
}
