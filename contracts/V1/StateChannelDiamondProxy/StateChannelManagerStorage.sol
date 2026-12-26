pragma solidity ^0.8.8;

import "../types/DisputeTypes.sol";
import "../types/DataTypes.sol";
import "../AStateMachine.sol";

/// what the chain reads back of an inbound block; the full block is in InboundMessagesProcessed
struct StoredInboundBlock {
    bytes32 previousBlockHash;
    uint128 blockHeight;
    uint128 timestamp;
    Balance totalBalance;
    address[] joiners; // participants of the block's JOIN messages, in message order
}

/// what the chain keeps of a channel's balance tracker; `getChannelBalance` returns it as `ChannelBalance`
struct StoredChannelBalance {
    bytes32 latestInboundMessageBlockHash;
    uint128 latestInboundMessageBlockHeight;
    /// position + 1 in `openChannelIds` (0 = not listed); shares the slot the open's first inbound block writes anyway
    uint128 openChannelPositionPlusOne;
    uint256 latestOutboundMessageBlockHeight;
    Balance totalDeposits;
    Balance totalWithdrawals;
}

contract StateChannelManagerStorage {
    struct SelectorRoute {
        address facet;
        bool configured;
    }

    //Config shared across all instances of the state machine
    uint256 internal p2pTime;
    uint256 internal agreementTime;
    uint256 internal chainFallbackTime;
    // Time within more dispute can be submitted during the challenge period
    uint256 internal evidenceTime;
    uint256 internal gasLimit;
    // Upper bound on a channel's participant union, counterpart to the
    // two-participant minimum. Off-chain agreement needs a signature from every
    // participant, so the union size bounds how many confirmation signatures a
    // valid block carries and therefore what a client must retain. The
    // duplicate-participant scan at open is quadratic in the union, so the
    // bound also keeps that loop's gas finite.
    uint256 internal maxChannelParticipants;

    AStateMachine stateMachineImplementation;

    // Facets
    address disputeManagerFacetAddress;
    address disputeVerificationFacetAddress;
    address fraudProofFacetAddress;
    address disputeFraudProofFacetAddress;
    address stateSnapshotFacetAddress;
    address joinChannelFacetAddress;
    address stateProofFacetAddress;
    address utilityFacetAddress;

    // =================== State on chain storage ==================
    /// @dev Channel balance tracker
    mapping(bytes32 channelId => StoredChannelBalance) channelBalances;

    /// @dev Inbound message blockchain per channel (hash -> StoredInboundBlock)
    mapping(bytes32 channelId => mapping(bytes32 blockHash => StoredInboundBlock)) inboundMessageBlockMap;

    /// @dev stateSnapshot Data
    mapping(bytes32 channelId => StateSnapshot) stateSnapshots;

    /// @dev Open channels at positions 0 .. openChannelCount - 1. A close moves the last entry into the freed
    /// position and leaves the old value above the count, so the next open overwrites a used slot.
    mapping(uint256 position => bytes32 channelId) openChannelIds;
    uint256 openChannelCount;

    // =================== Block on chain storage ==================

    /// @notice BlockCalldata Commitment
    /// @dev blockCalldataCommitments[channelId][signerAddress][forkId][blockHeight] => hash(off-chain block, on-chain block.timestamp)
    mapping(
        bytes32 channelId
            => mapping(
            address signerAddress
                => mapping(bytes32 forkId => mapping(uint256 blockHeight => bytes32 blockCallDataCommitment))
        )
    ) blockCalldataCommitments;

    // ================== Dispute on chain storage ==================

    /// @dev disputeData[channelId] => DisputeData
    mapping(bytes32 channelId => DisputeData) disputeData;

    /// @dev Per-channel per-address throttle: address may not open a new dispute window until block.timestamp >= this value (0 = never submitted)
    mapping(bytes32 channelId => mapping(address disputer => uint256 throttleExpiry)) disputerThrottle;

    /// @dev Immutable-at-runtime selector routes installed by the proxy constructor.
    mapping(bytes4 selector => SelectorRoute route) selectorRoutes;

    // ================== Modifiers ==================

    modifier onlySelf() {
        _requireSelf();
        _;
    }

    function _requireSelf() internal view {
        require(address(this) == msg.sender, "Only self (facet) can call this (diamond) function");
    }
}
