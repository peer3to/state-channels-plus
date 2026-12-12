// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.8;

import "../V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol";
import "../V1/StateChannelDiamondProxy/StateProofFacet.sol";

/**
 * @title OversizedFacetUnion
 * @dev Two real facets in one contract, so its runtime bytecode is above the
 * EIP-170 limit. The deployment size tests use it as a production artifact that
 * must be rejected before submission; it is never deployed.
 */
contract OversizedFacetUnion is DisputeFraudProofFacet, StateProofFacet {}
