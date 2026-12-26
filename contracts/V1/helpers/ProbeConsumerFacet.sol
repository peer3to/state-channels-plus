pragma solidity ^0.8.8;

import "../examples/MathStateMachine/MathConsumerFacet.sol";

/// Test support: the Math consumer plus one consumer-defined operation, so a test can show an
/// integrator's own selector still routes through the manager to the consumer facet.
contract ProbeConsumerFacet is MathConsumerFacet {
    function consumerProbe(JoinChannel memory joinChannel) external pure returns (bool) {
        return joinChannel.participant != address(0);
    }
}
