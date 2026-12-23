pragma solidity ^0.8.8;

import "./StateChannelCommon.sol";
import "./Errors.sol";
import "../types/DisputeFraudProofTypes.sol";

contract StateProofFacet is StateChannelCommon {
    /// The dispute's latest state is the one its proof's latest block commits to (at the fork genesis, block zero's).
    /// An empty proof has no latest state.
    function isCorrectLatestState(Dispute memory dispute) public view virtual returns (bool) {
        (bool hasBlock, SignedBlock memory latestSignedBlock) = _getLatestSignedBlock(dispute.input.stateProof);
        if (!hasBlock) return false;
        (bool decoded, Block memory latestBlock) =
            _tryDecodeBlock(UtilityFacetInterface(utilityFacetAddress), latestSignedBlock.encodedBlock);
        return decoded && latestBlock.stateSnapshotHash == dispute.input.latestStateSnapshotHash;
    }

    /**
     * The invalid-state-proof counter, judged on one step: the proof's latest state is not the dispute's, or the
     * pointed step of the walk from the on-chain anchor fails. With posted data the committed auditing data is the
     * evidence: its hash is checked (linear in the posted data, as the dispute's own commitment hash is), then only
     * the step's entries are read; a committed snapshot its block does not commit to is the disputer's fault. With
     * omitted data the challenger supplies the genesis data and the step's snapshots; evidence that does not fit makes
     * the challenge invalid.
     */
    function isStateProofStepInvalid(Dispute memory dispute, DisputeInvalidStateProof memory proof)
        public
        view
        returns (bool)
    {
        DisputeAuditingData memory data = proof.auditingData;
        uint256 milestoneIndex = proof.milestoneIndex;
        StateSnapshot memory previousSnapshot = proof.previousStateSnapshot;
        StateSnapshot memory resultingSnapshot = proof.resultingStateSnapshot;
        if (dispute.postedAuditingData) {
            if (dispute.input.disputeAuditingDataHash != keccak256(abi.encode(data))) return false;
            if (dispute.input.latestStateSnapshotHash != keccak256(abi.encode(data.latestStateSnapshot))) return true;
            // the committed data holds one snapshot per milestone
            if (data.milestoneSnapshots.length != dispute.input.stateProof.milestones.length) return true;
            if (milestoneIndex < data.milestoneSnapshots.length) {
                resultingSnapshot = data.milestoneSnapshots[milestoneIndex];
                if (milestoneIndex != 0) previousSnapshot = data.milestoneSnapshots[milestoneIndex - 1];
            }
        } else if (!_isGenesisSnapshotDataLinkedToFork(dispute.input.forkId, data.genesisStateSnapshotData)) {
            // fraud prover supplies the genesis reference -> it must be linked to the fork
            return false;
        }
        if (!isCorrectLatestState(dispute)) return true;
        (bool isFault, bool snapshotMismatch) = _isStateProofStepFault(
            ProofWalkInput(
                dispute.input.channelId,
                dispute.input.forkId,
                dispute.input.stateProof,
                data.genesisStateSnapshotData,
                new StateSnapshot[](0)
            ),
            stateSnapshots[dispute.input.channelId],
            milestoneIndex,
            proof.hasBlockIndex,
            proof.blockIndex,
            previousSnapshot,
            resultingSnapshot
        );
        return isFault || (snapshotMismatch && dispute.postedAuditingData);
    }

    /// The committed posted auditing data's outbound run does not link the chain anchor's outbound head to the
    /// dispute's latest state (`_outboundRunAboveAnchor`): a block above the anchor is missing, forged or extra. Data
    /// that is not posted, not committed, or whose latest state is not the dispute's is no evidence here.
    function isDisputeOutboundRunInvalid(Dispute memory dispute, DisputeInvalidOutboundRun memory proof)
        public
        view
        returns (bool)
    {
        DisputeAuditingData memory data = proof.auditingData;
        if (!dispute.postedAuditingData || dispute.input.disputeAuditingDataHash != keccak256(abi.encode(data))) {
            return false;
        }
        if (dispute.input.latestStateSnapshotHash != keccak256(abi.encode(data.latestStateSnapshot))) return false;
        (bool isValid,) = _outboundRunAboveAnchor(
            data.outboundMessageBlocks,
            stateSnapshots[dispute.input.channelId].snapshotData,
            data.latestStateSnapshot.snapshotData
        );
        return !isValid;
    }

    /**
     * The committed posted auditing data's finalized state-machine bytes are not the state of the proof's final block:
     * the last milestone's first block, whose snapshot the data carries. When that run holds the walk's start (the
     * same-fork anchor, else the fork genesis), the start is the chain's final point: its state is accepted too, and
     * the first block's only when the run links it to the start's block. A disputer that built its proof before a later
     * snapshot landed is therefore not at fault. Data that is not posted or not committed is no evidence, and in a run
     * above the start a snapshot its first block does not commit to is the state-proof counter's fault.
     */
    function isDisputeFinalizedStateInvalid(Dispute memory dispute, DisputeInvalidFinalizedState memory proof)
        public
        view
        returns (bool)
    {
        DisputeAuditingData memory data = proof.auditingData;
        if (!dispute.postedAuditingData || dispute.input.disputeAuditingDataHash != keccak256(abi.encode(data))) {
            return false;
        }
        MilestoneProof[] memory milestones = dispute.input.stateProof.milestones;
        if (milestones.length == 0 || data.milestoneSnapshots.length != milestones.length) return false;
        MilestoneProof memory lastRun = milestones[milestones.length - 1];
        if (lastRun.blockConfirmations.length == 0) return false;
        (bool decoded, Block memory firstBlock) = _tryDecodeBlock(
            UtilityFacetInterface(utilityFacetAddress), lastRun.blockConfirmations[0].signedBlock.encodedBlock
        );
        if (!decoded) return false;

        bytes32 postedStateHash = keccak256(data.latestFinalizedStateStateMachineState);
        StateSnapshot memory firstSnapshot = data.milestoneSnapshots[milestones.length - 1];
        bool isCommitted = _isSnapshotLinkedToBlock(firstBlock, firstSnapshot);
        bool isFirstState = isCommitted && postedStateHash == firstSnapshot.snapshotData.stateMachineStateHash;

        (bool canUseOnChainSnapshot, StateSnapshot memory start) =
            _getAnchorSnapshot(dispute.input.channelId, dispute.input.forkId);
        if (!canUseOnChainSnapshot) {
            // data of another genesis is the state-proof counter's fault
            if (!_isGenesisSnapshotDataLinkedToFork(dispute.input.forkId, data.genesisStateSnapshotData)) return false;
            // block height zero
            delete start;
            start.snapshotData = data.genesisStateSnapshotData;
        }
        uint256 firstHeight = firstBlock.transaction.header.transactionCnt;
        if (firstHeight > start.blockHeight) return isCommitted && !isFirstState;
        uint256 startIndex = start.blockHeight - firstHeight;
        // the dispute ends below the anchor: that is its own counter
        if (startIndex >= lastRun.blockConfirmations.length) return false;
        if (postedStateHash == start.snapshotData.stateMachineStateHash) return false;
        return !isFirstState || !_isRunLinkedUpTo(lastRun, startIndex);
    }

    /// The blocks of `milestone` up to `lastIndex` link by hash and height, each signed by its author. The links pin
    /// the first block, which is not signed when it is block zero.
    function _isRunLinkedUpTo(MilestoneProof memory milestone, uint256 lastIndex) internal view returns (bool) {
        for (uint256 i = 1; i <= lastIndex; i++) {
            if (_isInvalidBlockStructureInStateProof(milestone, i)) return false;
        }
        return true;
    }

    /// The on-chain anchor of `forkId`; see `_getAnchorSnapshot`.
    function getAnchorSnapshot(bytes32 channelId, bytes32 forkId)
        public
        view
        returns (bool canUseOnChainSnapshot, StateSnapshot memory onChainSnapshot)
    {
        return _getAnchorSnapshot(channelId, forkId);
    }

    /// The state-proof walk with finality, from the anchor this contract's storage holds.
    function verifyMilestones(ProofWalkInput memory input) public view virtual returns (ProofWalkResult memory) {
        return _walkStateProof(input, stateSnapshots[input.channelId]);
    }

    /// The state-proof walk with finality, from a snapshot the caller already trusts instead of the stored anchor.
    function verifyMilestonesFromTrustedStart(ProofWalkInput memory input, StateSnapshot memory trustedSnapshot)
        public
        view
        returns (ProofWalkResult memory)
    {
        return _walkStateProof(input, trustedSnapshot);
    }

    /// The dispute's latest state is strictly below the same-fork on-chain anchor, which is already final.
    function isStateProofBelowOnChainAnchor(Dispute memory dispute) public view returns (bool) {
        (bool canUseOnChainSnapshot, StateSnapshot memory onChainSnapshot) =
            _getAnchorSnapshot(dispute.input.channelId, dispute.input.forkId);
        if (!canUseOnChainSnapshot) return false;
        (bool hasBlock, SignedBlock memory latestSignedBlock) = _getLatestSignedBlock(dispute.input.stateProof);
        if (!hasBlock) return false;
        (bool decoded, Block memory latestBlock) =
            _tryDecodeBlock(UtilityFacetInterface(utilityFacetAddress), latestSignedBlock.encodedBlock);
        return decoded && latestBlock.transaction.header.transactionCnt < onChainSnapshot.blockHeight;
    }

    /// The dispute's timeout targets progress that a threshold-final state on the same fork already reaches: the
    /// same-fork chain anchor, or the final point of `proof.finalProof` walked from the chain's start. The timeout's
    /// pair is `(latest block inboundHeight, timeout.blockHeight)`; a final state supersedes it when its
    /// `(latestInboundMessageBlockHeight, blockHeight)` is at or above that pair.
    function isTimeoutSupersededByFinalState(Dispute memory dispute, TimeoutSupersededByFinalState memory proof)
        public
        view
        returns (bool)
    {
        Timeout memory timeout = dispute.input.timeout;
        if (timeout.participant == address(0)) return false;
        (bool hasBlock, SignedBlock memory latestSignedBlock) = _getLatestSignedBlock(dispute.input.stateProof);
        if (!hasBlock) return false;
        (bool decoded, Block memory latestBlock) =
            _tryDecodeBlock(UtilityFacetInterface(utilityFacetAddress), latestSignedBlock.encodedBlock);
        if (!decoded) return false;
        uint256 timeoutInboundHeight = _getBlockInboundHeight(latestBlock);
        (bool canUseOnChainSnapshot, StateSnapshot memory anchor) =
            _getAnchorSnapshot(dispute.input.channelId, dispute.input.forkId);
        if (canUseOnChainSnapshot && _isAtOrAboveTimeout(anchor, timeoutInboundHeight, timeout)) return true;
        (bool isFinal, StateSnapshot memory finalPoint) = _finalPointOf(dispute, proof.finalProof);
        return isFinal && _isAtOrAboveTimeout(finalPoint, timeoutInboundHeight, timeout);
    }

    function _isAtOrAboveTimeout(StateSnapshot memory snapshot, uint256 timeoutInboundHeight, Timeout memory timeout)
        internal
        pure
        returns (bool)
    {
        return !_isPairAbove(
            timeoutInboundHeight,
            timeout.blockHeight,
            snapshot.snapshotData.latestInboundMessageBlockHeight,
            snapshot.blockHeight
        );
    }

    /// The final point of `finalProof` walked from the chain's start, when the proof is on the dispute's channel and
    /// fork and walks.
    function _finalPointOf(Dispute memory dispute, ProofWalkInput memory finalProof)
        internal
        view
        returns (bool isFinal, StateSnapshot memory finalPoint)
    {
        if (finalProof.channelId != dispute.input.channelId || finalProof.forkId != dispute.input.forkId) {
            return (false, finalPoint);
        }
        ProofWalkResult memory walk = _walkStateProof(finalProof, stateSnapshots[finalProof.channelId]);
        return (walk.valid, walk.finalizedSnapshot);
    }

    /**
     * A block-specific challenge can punish the dispute submitter only for a block after the protected boundary:
     * the last milestone's first block or the same-fork anchor, whichever is later. `blockIndex` counts from the
     * start of the last milestone. At the fork genesis the last milestone's first block (block zero there) is the
     * boundary like any other.
     */
    function isBlockChallengeEligible(Dispute memory dispute, uint256 blockIndex) public view returns (bool) {
        MilestoneProof[] memory milestones = dispute.input.stateProof.milestones;
        if (milestones.length == 0) return false;
        BlockConfirmation[] memory lastRun = milestones[milestones.length - 1].blockConfirmations;
        if (blockIndex >= lastRun.length) return false;
        (bool firstDecoded, Block memory firstBlock) =
            _tryDecodeBlock(UtilityFacetInterface(utilityFacetAddress), lastRun[0].signedBlock.encodedBlock);
        (bool decoded, Block memory challengedBlock) =
            _tryDecodeBlock(UtilityFacetInterface(utilityFacetAddress), lastRun[blockIndex].signedBlock.encodedBlock);
        if (!firstDecoded || !decoded) return false;

        (bool canUseOnChainSnapshot, StateSnapshot memory anchor) =
            _getAnchorSnapshot(dispute.input.channelId, dispute.input.forkId);
        uint256 firstHeight = firstBlock.transaction.header.transactionCnt;
        uint256 boundaryEnd = 1;
        if (canUseOnChainSnapshot && firstHeight <= anchor.blockHeight) {
            boundaryEnd = anchor.blockHeight - firstHeight + 1;
        }
        if (blockIndex < boundaryEnd) return false;
        return !canUseOnChainSnapshot || challengedBlock.transaction.header.transactionCnt > anchor.blockHeight;
    }

    /**
     * Input-only structure check of the last milestone's block at `blockIndex`: the block must be authentic and,
     * after the first, link to its predecessor in the same run by hash and height + 1. Out-of-range positions are no
     * offense.
     */
    function isInvalidBlockStructureInStateProof(StateProof memory stateProof, uint256 blockIndex)
        public
        view
        returns (bool)
    {
        if (stateProof.milestones.length == 0) return false;
        MilestoneProof memory lastMilestone = stateProof.milestones[stateProof.milestones.length - 1];
        if (blockIndex >= lastMilestone.blockConfirmations.length) return false;

        return _isInvalidBlockStructureInStateProof(lastMilestone, blockIndex);
    }

    function _isInvalidBlockStructureInStateProof(MilestoneProof memory milestone, uint256 blockIndex)
        internal
        view
        returns (bool)
    {
        SignedBlock memory currentSignedBlock = milestone.blockConfirmations[blockIndex].signedBlock;
        if (!_isBlockAuthentic(currentSignedBlock)) return true;
        if (blockIndex == 0) return false;

        (bool currentDecoded, Block memory currentBlock) =
            _tryDecodeBlock(UtilityFacetInterface(utilityFacetAddress), currentSignedBlock.encodedBlock);
        if (!currentDecoded) return true;

        SignedBlock memory previousSignedBlock = milestone.blockConfirmations[blockIndex - 1].signedBlock;

        (bool previousDecoded, Block memory previousBlock) =
            _tryDecodeBlock(UtilityFacetInterface(utilityFacetAddress), previousSignedBlock.encodedBlock);
        if (!previousDecoded) return true;

        return currentBlock.previousBlockHash != keccak256(previousSignedBlock.encodedBlock)
            || !_isNextHeight(previousBlock, currentBlock);
    }

    function isMilestoneFinal(
        bytes32 forkId,
        SnapshotData memory thresholdSnapshotData,
        MilestoneProof memory milestone
    ) public virtual returns (bool isFinal, bytes32 finalizedSnapshotHash) {
        if (milestone.blockConfirmations.length == 0) return (false, bytes32(0));
        (bool firstDecoded, Block memory firstBlock) = _decodeMilestoneBlock(milestone, 0);
        if (!firstDecoded) return (false, bytes32(0));
        (bool isLinked, uint256 thresholdCount, bytes32 fromBlockSnapshotHash,) = _walkMilestoneBlocks(
            bytes32(0), forkId, milestone, 0, firstBlock, false, thresholdSnapshotData.participants
        );
        if (!isLinked) return (false, bytes32(0));
        return (thresholdCount == thresholdSnapshotData.participants.length, fromBlockSnapshotHash);
    }
}
