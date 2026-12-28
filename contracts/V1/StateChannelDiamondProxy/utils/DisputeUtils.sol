pragma solidity ^0.8.8;

import "../../types/DisputeTypes.sol";
import "./BlockUtils.sol";
import "./GeneralUtils.sol";

function _getDisputeChannel(Dispute memory dispute) pure returns (bytes32) {
    return dispute.input.channelId;
}

function _getDisputeFork(Dispute memory dispute) pure returns (bytes32) {
    return dispute.input.forkId;
}

function _areDisputeAndBlockSameFork(Dispute memory dispute, Block memory _block) pure returns (bool) {
    return _getBlockFork(_block) == _getDisputeFork(dispute);
}

function _areDisputeAndBlockSameChannel(Dispute memory dispute, Block memory _block) pure returns (bool) {
    return _getBlockChannel(_block) == _getDisputeChannel(dispute);
}

function _getLatestBlock(StateProof memory stateProof) pure returns (bool hasBlock, Block memory) {
    Block memory _block;
    (bool _hasBlock, SignedBlock memory latestSignedBlock) = _getLatestSignedBlock(stateProof);
    if (_hasBlock) _block = abi.decode(latestSignedBlock.encodedBlock, (Block));
    return (_hasBlock, _block);
}

/// The last block of the last milestone; none for an empty proof, which is invalid (a proof holds at least block zero).
function _getLatestSignedBlock(StateProof memory stateProof) pure returns (bool hasBlock, SignedBlock memory) {
    SignedBlock memory signedBlock;
    MilestoneProof[] memory milestones = stateProof.milestones;
    if (milestones.length == 0) {
        return (false, signedBlock);
    }
    BlockConfirmation[] memory blockConfirmations = milestones[milestones.length - 1].blockConfirmations;
    if (blockConfirmations.length == 0) {
        return (false, signedBlock); // an honest milestone should always have at least one block
    }
    signedBlock = blockConfirmations[blockConfirmations.length - 1].signedBlock;
    return (true, signedBlock);
}

/// The part of the last milestone the state-proof walk authenticates: from the block at `anchorHeight` when the run
/// holds the same-fork anchor (`useAnchor`), else from its first block (at the fork genesis, block zero). Blocks before
/// `fromIndex` are history below the anchor the walk never checks. `hasBlock` is false for an empty proof or a run
/// that does not reach the anchor.
function _getCheckedLastRun(StateProof memory stateProof, bool useAnchor, uint256 anchorHeight)
    pure
    returns (bool hasBlock, BlockConfirmation[] memory run, uint256 fromIndex)
{
    MilestoneProof[] memory milestones = stateProof.milestones;
    if (milestones.length == 0) return (false, run, 0);
    run = milestones[milestones.length - 1].blockConfirmations;
    if (run.length == 0) return (false, run, 0);
    if (useAnchor) {
        uint256 firstHeight = abi.decode(run[0].signedBlock.encodedBlock, (Block)).transaction.header.transactionCnt;
        if (firstHeight <= anchorHeight) fromIndex = anchorHeight - firstHeight;
    }
    return (fromIndex < run.length, run, fromIndex);
}

/// Some block of `run` from `fromIndex` hashes (`keccak256(encodedBlock)`) to `encodedBlockHash`.
function _hasRunBlock(BlockConfirmation[] memory run, uint256 fromIndex, bytes32 encodedBlockHash) pure returns (bool) {
    for (uint256 j = fromIndex; j < run.length; j++) {
        if (keccak256(run[j].signedBlock.encodedBlock) == encodedBlockHash) return true;
    }
    return false;
}

function _isEvidencePeriodExpired(DisputeWindow storage disputeWindow, uint256 evidenceTime)
    view
    returns (bool, uint256 periodEnd)
{
    uint256 evidencePeriodEnd = disputeWindow.evidence.creationTimestamp + evidenceTime;
    bool isExpired = block.timestamp >= evidencePeriodEnd && _isDisputeWidnowCreated(disputeWindow);
    return (isExpired, evidencePeriodEnd);
}

/// The kill period is expired at its end second: a kill must land strictly before `killPeriodEnd`, and the
/// reduction may run at it.
function _isKillPeriodExpired(DisputeWindow storage disputeWindow, uint256 evidenceTime) view returns (bool, uint256) {
    uint256 killPeriodEnd = disputeWindow.evidence.lastEvidenceSubmissionTimestamp + evidenceTime;
    bool isExpired = block.timestamp >= killPeriodEnd && _isDisputeWidnowCreated(disputeWindow);
    return (isExpired, killPeriodEnd);
}

function _isReduceChallengePeriodExpired(DisputeWindow storage disputeWindow, uint256 evidenceTime)
    view
    returns (bool, uint256 periodEnd)
{
    uint256 challengePeriodEnd = disputeWindow.reducedResult.timestamp + evidenceTime;
    bool isExpired = block.timestamp >= challengePeriodEnd && disputeWindow.reducedResult.timestamp != 0
        && _isDisputeWidnowCreated(disputeWindow);
    return (isExpired, challengePeriodEnd);
}

function _isDisputeWidnowCreated(DisputeWindow storage disputeWindow) view returns (bool) {
    return disputeWindow.evidence.creationTimestamp != 0;
}

/// The single owner of the dispute-commitment preimage. Everything that
/// commits, looks up, or reports a dispute commitment hashes it through here,
/// so the window contents and an error payload can never drift apart.
function _disputeCommitmentHash(Dispute memory dispute) pure returns (bytes32) {
    return keccak256(abi.encode(dispute));
}

function _disputeCommitmentHashes(Dispute[] memory disputes) pure returns (bytes32[] memory commitments) {
    commitments = new bytes32[](disputes.length);
    for (uint256 i = 0; i < disputes.length; i++) {
        commitments[i] = _disputeCommitmentHash(disputes[i]);
    }
}

/// Where `commitment` was submitted in the window, killed or not.
function _findDisputeCommitment(DisputeWindow storage disputeWindow, bytes32 commitment)
    view
    returns (bool isFound, uint256 index)
{
    bytes32[] storage commitments = disputeWindow.evidence.disputeCommitments;
    for (uint256 i = 0; i < commitments.length; i++) {
        if (commitments[i] == commitment) return (true, i);
    }
    return (false, 0);
}

/// The window's commitments not marked killed, in submission order.
function _getSurvivingDisputeCommitments(DisputeWindow storage disputeWindow)
    view
    returns (bytes32[] memory surviving)
{
    bytes32[] memory commitments = disputeWindow.evidence.disputeCommitments;
    bool[] memory isKilled = disputeWindow.evidence.isKilled;
    surviving = new bytes32[](commitments.length);
    uint256 count = 0;
    for (uint256 i = 0; i < commitments.length; i++) {
        if (!isKilled[i]) surviving[count++] = commitments[i];
    }
    assembly ("memory-safe") {
        mstore(surviving, count)
    }
}

/// `disputes` are exactly the window's surviving commitments, in order; killed disputes need no data.
function areDisputesCommitted(DisputeWindow storage disputeWindow, Dispute[] memory disputes) view returns (bool) {
    bytes32[] memory surviving = _getSurvivingDisputeCommitments(disputeWindow);
    if (disputes.length != surviving.length) {
        return false;
    }
    for (uint256 i = 0; i < disputes.length; i++) {
        // off-chain client puts the disputes in correct order - save on gas
        if (surviving[i] != _disputeCommitmentHash(disputes[i])) {
            return false;
        }
    }
    return true;
}

function _hadParticipantPostedEvidence(DisputeWindow storage disputeWindow, address participant) view returns (bool) {
    address[] memory hasPosted = disputeWindow.evidence.hasPosted;
    for (uint256 i = 0; i < hasPosted.length; i++) {
        if (hasPosted[i] == participant) return true;
    }
    return false;
}

// A listed on-chain slash is valid only for a participant of the dispute's latest state, the disputed fork's
// participant state. A slash of anyone else, e.g. a participant an ancestor fork already removed, invalidates the
// dispute whatever its other reasons.
function _hasDisputeReason(DisputeInput memory input, StateSnapshot memory latestStateSnapshot) pure returns (bool) {
    for (uint256 i = 0; i < input.onChainSlashes.length; i++) {
        if (!_isAddressInArray(latestStateSnapshot.snapshotData.participants, input.onChainSlashes[i])) return false;
    }
    bool isForcedInboundMessage =
        input.lastInboundMessageBlockHeight > latestStateSnapshot.snapshotData.latestInboundMessageBlockHeight;
    return input.timeout.participant != address(0) || input.onChainSlashes.length > 0 || input.selfRemovals.length > 0
        || isForcedInboundMessage || input.requireExistingDisputeWindow;
}

function _isSnapshotLinkedToLatestBlock(Dispute memory dispute, StateSnapshot memory latestStateSnapshot)
    pure
    returns (bool)
{
    bytes32 snapshotHash = keccak256(abi.encode(latestStateSnapshot));

    (bool hasBlock, Block memory latestBlock) = _getLatestBlock(dispute.input.stateProof);
    return hasBlock && latestBlock.stateSnapshotHash == snapshotHash;
}

function _isDisputeInboundAnchorBehindLatestState(Dispute memory dispute, StateSnapshot memory latestStateSnapshot)
    pure
    returns (bool)
{
    // pin latestStateSnapshot to dispute.input.latestStateSnapshotHash -> both
    // heights come from the signed dispute, so a supplied latestStateSnapshot
    // can't frame an honest disputer
    if (keccak256(abi.encode(latestStateSnapshot)) != dispute.input.latestStateSnapshotHash) return false;
    if (!_isSnapshotLinkedToLatestBlock(dispute, latestStateSnapshot)) return false;

    uint256 snapshotHeight = latestStateSnapshot.snapshotData.latestInboundMessageBlockHeight;
    bytes32 snapshotInboundHash = latestStateSnapshot.snapshotData.latestInboundMessageBlockHash;
    if (dispute.input.lastInboundMessageBlockHeight < snapshotHeight) return true;
    // equal heights but a different latestInboundMessageBlockHash -> a block the
    // walk from snapshotData.latestInboundMessageBlockHash never reaches
    return dispute.input.lastInboundMessageBlockHeight == snapshotHeight
        && dispute.input.latestInboundMessageBlockHash != snapshotInboundHash;
}
