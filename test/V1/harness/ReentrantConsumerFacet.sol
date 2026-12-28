// @spec-test-coverage-ignore: shared Foundry consumer-facet staging exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {AConsumerFacet} from "../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import "../../../contracts/V1/types/DataTypes.sol";

interface TransferObserver {
    function onDeposit() external;
    function onWithdraw(ExitChannel memory exitChannel) external;
}

/// A consumer facet that hands control to `observer` during each deposit
/// and withdrawal, as an asset with a transfer hook does.
contract ReentrantConsumerFacet is AConsumerFacet {
    // in the code, so it survives an etch over the deployed consumer facet
    TransferObserver private immutable observer;

    constructor(TransferObserver transferObserver) {
        observer = transferObserver;
    }

    function openChannelGenesis(JoinChannel[] memory, bytes memory) external pure override returns (bytes memory) {
        return "";
    }

    function deposit(JoinChannel memory) external override returns (bool) {
        observer.onDeposit();
        return true;
    }

    function withdraw(ExitChannel memory exitChannel) external override returns (bool) {
        observer.onWithdraw(exitChannel);
        return true;
    }
}
