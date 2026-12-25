pragma solidity ^0.8.8;

import "./types/DisputeTypes.sol";
import "./types/DataTypes.sol";

interface StateChannelManagerEvents {
    event ChannelOpened(bytes32 indexed channelId, StateSnapshot stateSnapshot, bytes openingData);

    event StateSnapshotUpdated(bytes32 indexed channelId, StateSnapshot stateSnapshot);

    event BlockCalldataPosted(
        bytes32 indexed channelId,
        bytes32 indexed commitmentHash,
        address sender,
        SignedBlock signedBlock,
        uint256 timestamp
    );

    event DisputeCommitted(
        bytes32 indexed channelId,
        DisputeConfirmation disputeConfirmation,
        uint256 disputeCreationTimestamp,
        bool isFinal,
        uint256 windowCreationTimestamp
    );

    event DisputeCommittedWithAuditingData(
        bytes32 indexed channelId,
        DisputeConfirmation disputeConfirmation,
        uint256 disputeCreationTimestamp,
        bool isFinal,
        uint256 windowCreationTimestamp,
        DisputeAuditingData disputeAuditingData
    );

    event ChainSlashed(bytes32 indexed channelId, address participant, uint256 timestamp);

    event DisputeReducedResultCommitted(
        bytes32 indexed channelId, bytes32 forkId, bytes32 reducedForkId, uint256 reductionTimestamp, address reducer
    );

    event WithdrawalsUpdated(bytes32 indexed channelId, Balance totalWithdrawals);

    event ChannelStorageCleared(bytes32 indexed channelId, bytes32 firstPrunedInboundMessageBlockHash);

    /// @dev A dispute window's evidence and kill period ends (0, 0 once its storage is cleared). The peer3
    /// parachain's free lane builds its deadline table from this event, so its fields are a chain-facing interface.
    event DisputeWindowUpdated(bytes32 indexed channelId, bytes32 indexed forkId, uint256 evidenceEnd, uint256 killEnd);

    event DisputeKilled(bytes32 indexed channelId, bytes32 forkId, address disputer, bytes32 disputeHash);

    /// The call `failedIndex` of a `multicallIndependent` failed with `failure` (its revert data)
    event MulticallCallFailed(uint256 failedIndex, bytes failure);

    event InboundMessagesProcessed(bytes32 indexed channelId, MessageBlock messageBlock);
}
