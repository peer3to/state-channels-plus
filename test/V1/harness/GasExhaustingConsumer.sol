// @spec-test-coverage-ignore: shared Foundry consumer-facet staging exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {_delegatecall} from "../../../contracts/V1/StateChannelDiamondProxy/utils/GeneralUtils.sol";
import "../../../contracts/V1/types/DataTypes.sol";

/// Uses all the gas of every call.
contract GasBurner {
    fallback() external {
        while (true) {}
    }
}

/// A deposit hook that runs the integrator's own module through the manager's delegatecall helper; the module runs
/// out of gas.
contract GasExhaustingConsumerFacet {
    address internal immutable module;

    constructor(GasBurner burner) {
        module = address(burner);
    }

    function deposit(JoinChannel memory joinChannel) external returns (bool) {
        return abi.decode(_delegatecall(module, abi.encode(joinChannel)), (bool));
    }
}
