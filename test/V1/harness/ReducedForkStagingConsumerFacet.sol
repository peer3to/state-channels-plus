// @spec-test-coverage-ignore: shared Foundry staging of a finished dispute game exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {MathConsumerFacet} from "../../../contracts/V1/examples/MathStateMachine/MathConsumerFacet.sol";
import {DisputeVerificationFacet} from "../../../contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol";
import {StateChannelCommon} from "../../../contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol";
import {_delegatecall} from "../../../contracts/V1/StateChannelDiamondProxy/utils/GeneralUtils.sol";
import {Dispute} from "../../../contracts/V1/types/DisputeTypes.sol";

/// The Math consumer facet plus what a dispute game leaves on the channel's window: a killed dispute, a slash record
/// and a committed reduced result, all written by the production writers. Etched over the diamond's consumer facet, so its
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

    /// runs the production kill step of `verificationFacet` on the diamond's storage
    function stageKill(address verificationFacet, Dispute memory dispute) external {
        _delegatecall(verificationFacet, abi.encodeCall(DisputeVerificationFacet.killDispute, (dispute)));
    }
}
