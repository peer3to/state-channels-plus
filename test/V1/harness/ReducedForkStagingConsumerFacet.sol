pragma solidity ^0.8.8;

import {MathConsumerFacet} from "../../../contracts/V1/examples/MathStateMachine/MathConsumerFacet.sol";
import {StateChannelCommon} from "../../../contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol";

/// The Math consumer facet plus what a finished dispute game leaves on the channel's window: a slash record and a
/// committed reduced result, both written by the production writers. Etched over the diamond's consumer facet, so its
/// staging call reaches the diamond's storage through the proxy fallback.
contract ReducedForkStagingConsumerFacet is MathConsumerFacet, StateChannelCommon {
    function stageReducedFork(
        bytes32 channelId,
        bytes32 fromForkId,
        bytes32 toForkId,
        uint256 reductionTimestamp,
        address slashed
    ) external {
        addOnChainSlashedParticipant(channelId, slashed);
        _commitToDisputeReducedResult(
            channelId, disputeData[channelId].disputeWindowMap[fromForkId], toForkId, reductionTimestamp
        );
    }
}
