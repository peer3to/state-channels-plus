// @spec-test-coverage-ignore: shared Foundry consumer-facet staging exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {AConsumerFacet} from "../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import "../../../contracts/V1/types/DataTypes.sol";

interface DepositObserver {
    function onDeposit() external;
}

/// A consumer facet that hands control to `observer` during each deposit, as
/// an asset with a transfer hook does.
contract ReentrantDepositConsumerFacet is AConsumerFacet {
    // in the code, so it survives an etch over the deployed consumer facet
    DepositObserver private immutable observer;

    constructor(DepositObserver depositObserver) {
        observer = depositObserver;
    }

    function openChannelGenesis(JoinChannel[] memory, bytes memory) external pure override returns (bytes memory) {
        return "";
    }

    function deposit(JoinChannel memory) external override returns (bool) {
        observer.onDeposit();
        return true;
    }

    function withdraw(ExitChannel memory) external pure override returns (bool) {
        return true;
    }
}
