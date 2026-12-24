// @spec-test-coverage-ignore: shared Foundry consumer-facet staging exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {MathConsumerFacet} from "../../../contracts/V1/examples/MathStateMachine/MathConsumerFacet.sol";
import {StateChannelCommon} from "../../../contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol";

/// The Math consumer facet with one more entry: a reduced result committed with a full challenge period, which no
/// production entry point leaves (each commits an already final result). The proxy routes the entry here as an unknown
/// selector. Etched over the deployed consumer facet.
contract ChallengePeriodConsumerFacet is MathConsumerFacet, StateChannelCommon {
    /// the caller commits `reducedForkId`, right or wrong, as `forkId`'s reduced result now
    function commitChallengeableResult(bytes32 channelId, bytes32 forkId, bytes32 reducedForkId) external {
        _commitToDisputeReducedResult(
            channelId, disputeData[channelId].disputeWindowMap[forkId], reducedForkId, block.timestamp
        );
    }
}
