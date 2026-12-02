pragma solidity ^0.8.8;

import "./StateChannelCommon.sol";
import "./Errors.sol";
import "./utils/DisputeUtils.sol";
import "./UtilityFacet.sol";

contract DisputeManagerFacet is StateChannelCommon {
    /// A dispute that omits its auditing data still posts `milestoneSnapshots`, the snapshot each milestone's first block
    /// commits to, in milestone order. They are outside the signed dispute and only emitted.
    function uploadDispute(DisputeConfirmation memory disputeConfirmation, StateSnapshot[] memory milestoneSnapshots)
        public
    {
        Dispute memory dispute = abi.decode(disputeConfirmation.signedDispute.encodedDispute, (Dispute));
        require(!dispute.postedAuditingData, ErrorDisputePostedAuditingDataMismatch(false, dispute.postedAuditingData));
        _requireMilestoneSnapshotSizes(milestoneSnapshots);
        (bool isFinal, uint256 creationTimestamp) = _uploadDispute(disputeConfirmation);
        // after the upload's race checks: it never writes the anchor this check reads
        _requireMilestoneSnapshots(dispute, milestoneSnapshots);

        emit DisputeCommitted(
            dispute.input.channelId,
            disputeConfirmation,
            block.timestamp,
            isFinal,
            creationTimestamp,
            milestoneSnapshots
        );
    }

    function uploadDisputeWithCalldata(
        DisputeConfirmation memory disputeConfirmation,
        DisputeAuditingData memory disputeAuditingData
    ) public {
        Dispute memory dispute = abi.decode(disputeConfirmation.signedDispute.encodedDispute, (Dispute));
        require(dispute.postedAuditingData, ErrorDisputePostedAuditingDataMismatch(true, dispute.postedAuditingData));
        bytes32 disputeAuditingDataHash = keccak256(abi.encode(disputeAuditingData));
        require(
            dispute.input.disputeAuditingDataHash == disputeAuditingDataHash,
            ErrorAuditingDataHashMismatch(dispute.input.disputeAuditingDataHash, disputeAuditingDataHash)
        );
        _requireMilestoneSnapshotSizes(disputeAuditingData.milestoneSnapshots);
        (bool isFinal, uint256 creationTimestamp) = _uploadDispute(disputeConfirmation);

        emit DisputeCommittedWithAuditingData(
            dispute.input.channelId,
            disputeConfirmation,
            block.timestamp,
            isFinal,
            creationTimestamp,
            disputeAuditingData
        );
    }

    // ********************** Internal/private functions

    /// A kill carries a posted snapshot next to the dispute and a final proof: the bound keeps room for them in one
    /// transaction. Every entry counts: a moved anchor or fork can make any of them the one a kill needs.
    function _requireMilestoneSnapshotSizes(StateSnapshot[] memory milestoneSnapshots) internal view {
        uint256 maxSnapshotBytes = _getMaxMilestoneSnapshotBytes();
        for (uint256 i = 0; i < milestoneSnapshots.length; i++) {
            uint256 encodedSnapshotBytes = abi.encode(milestoneSnapshots[i]).length;
            require(
                encodedSnapshotBytes <= maxSnapshotBytes,
                ErrorMilestoneSnapshotTooLarge(i, encodedSnapshotBytes, maxSnapshotBytes)
            );
        }
    }

    /// One snapshot per milestone, each the one its milestone's first block commits to. A first block at or below the
    /// same-fork anchor, or one that does not decode, binds none: the walk reads no snapshot for it.
    function _requireMilestoneSnapshots(Dispute memory dispute, StateSnapshot[] memory milestoneSnapshots)
        internal
        view
    {
        MilestoneProof[] memory milestones = dispute.input.stateProof.milestones;
        require(
            milestones.length == milestoneSnapshots.length,
            ErrorMilestoneSnapshotsMismatch(milestones.length, milestoneSnapshots.length, milestones.length)
        );
        if (milestones.length == 0) return;
        (bool canUseOnChainSnapshot, StateSnapshot memory anchor) =
            _getAnchorSnapshot(dispute.input.channelId, dispute.input.forkId);
        for (uint256 i = 0; i < milestones.length; i++) {
            BlockConfirmation[] memory blockConfirmations = milestones[i].blockConfirmations;
            if (blockConfirmations.length == 0) continue;
            (bool decoded, Block memory firstBlock) =
                UtilityFacet(utilityFacetAddress).tryDecodeBlock(blockConfirmations[0].signedBlock.encodedBlock);
            if (!decoded) continue;
            if (canUseOnChainSnapshot && firstBlock.transaction.header.transactionCnt <= anchor.blockHeight) continue;
            require(
                keccak256(abi.encode(milestoneSnapshots[i])) == firstBlock.stateSnapshotHash,
                ErrorMilestoneSnapshotsMismatch(milestones.length, milestoneSnapshots.length, i)
            );
        }
    }

    function _uploadDispute(DisputeConfirmation memory disputeConfirmation)
        internal
        returns (bool isFinal, uint256 disputeWindowCreationTimestamp)
    {
        // a kill carries the dispute next to a final proof: the bound keeps room for that proof in one transaction
        uint256 encodedDisputeBytes = disputeConfirmation.signedDispute.encodedDispute.length;
        if (encodedDisputeBytes > _getMaxDisputeUploadBytes()) {
            revert ErrorDisputeUploadTooLarge(encodedDisputeBytes, _getMaxDisputeUploadBytes());
        }
        Dispute memory dispute = abi.decode(disputeConfirmation.signedDispute.encodedDispute, (Dispute));
        require(msg.sender == dispute.input.disputer, ErrorDisputerNotMsgSender(dispute.input.disputer, msg.sender));
        require(
            _canParticipateInDisputesNow(dispute.input.channelId, msg.sender),
            ErrorCantParticipateInDispute(dispute.input.channelId, msg.sender)
        );
        ChannelBalance storage inboundHead = channelBalances[dispute.input.channelId];
        require(
            dispute.input.latestInboundMessageBlockHash == inboundHead.latestInboundMessageBlockHash
                && dispute.input.lastInboundMessageBlockHeight == inboundHead.latestInboundMessageBlockHeight,
            RaceConditionDisputeInboundNotLatest(
                inboundHead.latestInboundMessageBlockHash, dispute.input.latestInboundMessageBlockHash
            )
        );

        if (dispute.input.requireExistingDisputeWindow) {
            DisputeWindow storage existingWindow =
                disputeData[dispute.input.channelId].disputeWindowMap[dispute.input.forkId];
            (bool existingWindowEvidenceExpired,) = _isEvidencePeriodExpired(existingWindow, _getEvidenceTime());
            require(
                // The reduced-fork check is defense in depth: a finalized window has already expired.
                _isDisputeWidnowCreated(existingWindow) && existingWindow.reducedResult.forkId == bytes32(0)
                    && !existingWindowEvidenceExpired,
                RaceConditionDisputeWindowNotOpen(dispute.input.channelId, dispute.input.forkId)
            );
        }

        // race condition checks
        _disputeRaceConditionCheck(dispute);

        DisputeData storage disputeData = disputeData[dispute.input.channelId];
        mapping(bytes32 forkId => DisputeWindow) storage disputeWindowMap = disputeData.disputeWindowMap;
        bytes32 forkId = _getDisputeFork(dispute);
        DisputeWindow storage disputeWindow = disputeWindowMap[forkId];
        bool isThresholdFinal = _isDisputeThresholdFinal(disputeConfirmation);

        uint256 throttleExpiry = disputerThrottle[dispute.input.channelId][msg.sender];
        require(
            throttleExpiry == 0 || block.timestamp >= throttleExpiry,
            ErrorDisputeThrottled(msg.sender, throttleExpiry, block.timestamp)
        );
        disputerThrottle[dispute.input.channelId][msg.sender] = block.timestamp + _getEvidenceTime();

        //check if dispute window is created/opened for the disputed fork, otherwise create/open it
        if (disputeWindow.evidence.creationTimestamp == 0) {
            //create the dispute window
            disputeWindow.forkId = forkId;
            disputeWindow.evidence.creationTimestamp = block.timestamp; // evidence period started
            disputeWindow.evidence.lastEvidenceSubmissionTimestamp = block.timestamp; // kill period recalculated from here
            disputeData.disputedForks.push(forkId); // add the disputed fork to the list
        } else {
            bool hasNoCommitments = disputeWindow.evidence.disputeCommitments.length == 0;

            (bool evidencePeriodExpired, uint256 evidencePeriodEnd) =
                _isEvidencePeriodExpired(disputeWindow, _getEvidenceTime());
            require(
                !evidencePeriodExpired || hasNoCommitments,
                RaceConditionDisputeEvidencePeriodExpired(evidencePeriodEnd, block.timestamp)
            );

            require(
                !_hadParticipantPostedEvidence(disputeWindow, dispute.input.disputer),
                ErrorDisputeAlreadyPosted(forkId, dispute.input.disputer)
            );

            disputeWindow.evidence.lastEvidenceSubmissionTimestamp = block.timestamp; // kill period recalculated from here
        }

        // after the race checks, before the commitment is recorded: a
        // non-canonical dispute encoding is refused, and the refusal
        // reverts every write this upload already made in this call
        bytes32 commitment = _disputeCommitmentHash(dispute);
        require(commitment == keccak256(disputeConfirmation.signedDispute.encodedDispute), ErrorNonCanonicalEncoding());
        if (isThresholdFinal) {
            //finalize the dispute window by making the evidence and kill period expire -> which sets the genesisTimestamp to the current block.timestamp
            disputeWindow.evidence.creationTimestamp = block.timestamp - _getEvidenceTime();
            disputeWindow.evidence.lastEvidenceSubmissionTimestamp = block.timestamp - _getEvidenceTime(); // this implicitly sets the genesisTimestamp
            //delete all previous commitments - free up storage (gas refund)
            delete disputeWindow.evidence.disputeCommitments;
            //The reduced result is this dispute output. Finalize it by making it expired.
            _commitToDisputeReducedResult(
                dispute.input.channelId,
                disputeWindow,
                dispute.outputSnapshotDataHash,
                block.timestamp - _getEvidenceTime()
            );
        }
        disputeWindow.evidence.disputeCommitments.push(commitment);
        disputeWindow.evidence.hasPosted.push(dispute.input.disputer); //disputer has posted the dispute

        return (isThresholdFinal, disputeWindow.evidence.creationTimestamp);
    }

    function _disputeRaceConditionCheck(Dispute memory dispute) internal view {
        // *********** 1. Timeout *************
        if (dispute.input.timeout.participant != address(0) && !dispute.input.timeout.isForced) {
            bytes32 forkId = _getDisputeFork(dispute);
            //check if participant posted calldata commitment
            (bool found, bytes32 blockCalldataCommitment) = _getBlockCallDataCommitment(
                dispute.input.channelId, forkId, dispute.input.timeout.blockHeight, dispute.input.timeout.participant
            );
            if (found) {
                revert RaceConditionDisputeTimeoutCalldataPosted(
                    forkId,
                    dispute.input.timeout.blockHeight,
                    dispute.input.timeout.participant,
                    blockCalldataCommitment
                );
            }

            //check if previous block producer posted blockCalldata and if the expectation matches
            if (dispute.input.timeout.previousBlockProducer != address(0)) {
                (found, blockCalldataCommitment) = _getBlockCallDataCommitment(
                    dispute.input.channelId,
                    forkId,
                    dispute.input.timeout.blockHeight - 1,
                    dispute.input.timeout.previousBlockProducer
                );
                if (found != dispute.input.timeout.previousBlockProducerPostedCalldata) {
                    revert RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch(
                        dispute.input.timeout.previousBlockProducer,
                        dispute.input.timeout.blockHeight - 1,
                        dispute.input.timeout.previousBlockProducerPostedCalldata,
                        found
                    );
                }
            }
            if (block.timestamp < dispute.input.timeout.minTimeStamp) {
                revert RaceConditionDisputeTimeoutNotMinTimestamp(dispute.input.timeout.minTimeStamp, block.timestamp);
            }

            uint256 windowCreationTimestamp =
                disputeData[dispute.input.channelId].disputeWindowMap[forkId].evidence.creationTimestamp;
            if (windowCreationTimestamp != 0 && windowCreationTimestamp < dispute.input.timeout.minTimeStamp) {
                revert RaceConditionDisputeTimeoutWindowCreatedTooEarly(
                    windowCreationTimestamp, dispute.input.timeout.minTimeStamp
                );
            }
        }
    }

    function _isDisputeThresholdFinal(DisputeConfirmation memory disputeConfirmation)
        internal
        view
        returns (bool isFinal)
    {
        Dispute memory dispute = abi.decode(disputeConfirmation.signedDispute.encodedDispute, (Dispute));
        address[] memory thresholdSet = _getOnChainThresholdSet(dispute.input.channelId);
        if (thresholdSet.length == 0) {
            return false;
        }
        if (disputeConfirmation.signatures.length + 1 < thresholdSet.length) {
            return false;
        }
        // the shortcut commits this dispute's output and skips `reduce`, which folds the chain slashes: a slashed
        // member the dispute does not list would stay seated, so that dispute takes the normal window instead
        if (!_listsEverySlashedMember(dispute.input)) {
            return false;
        }
        bytes[] memory signatures = UtilityFacet(utilityFacetAddress)
            .insertBytesInByteArray(disputeConfirmation.signedDispute.signature, disputeConfirmation.signatures);
        (bool isThresholdFinal,) = UtilityFacet(utilityFacetAddress)
            .verifyThresholdSigned(thresholdSet, disputeConfirmation.signedDispute.encodedDispute, signatures);
        return isThresholdFinal;
    }

    /// Whether the dispute lists every chain-slashed address that is still a member: a current snapshot participant
    /// or a pending joiner. A slashed address that is no longer a member needs no listing.
    function _listsEverySlashedMember(DisputeInput memory input) internal view returns (bool) {
        address[] memory slashed = _getOnChainSlashedParticipants(input.channelId);
        if (slashed.length == 0) {
            return true;
        }
        address[] memory members = UtilityFacetInterface(utilityFacetAddress)
            .concatAddressArraysNoDuplicates(
                _getSnapshotParticipants(input.channelId), _getPendingParticipants(input.channelId)
            );
        for (uint256 i = 0; i < slashed.length; i++) {
            if (_isAddressInArray(members, slashed[i]) && !_isAddressInArray(input.onChainSlashes, slashed[i])) {
                return false;
            }
        }
        return true;
    }
}
