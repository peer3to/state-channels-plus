pragma solidity ^0.8.8;

import "./StateChannelCommon.sol";
import "./Errors.sol";
import "./utils/DisputeUtils.sol";
import "./UtilityFacet.sol";

contract DisputeManagerFacet is StateChannelCommon {
    function uploadDispute(DisputeConfirmation memory disputeConfirmation) public {
        Dispute memory dispute = _decodeBoundedDispute(disputeConfirmation);
        require(!dispute.postedAuditingData, ErrorDisputePostedAuditingDataMismatch(false, dispute.postedAuditingData));
        _uploadDispute(disputeConfirmation);
    }

    function uploadDisputeWithCalldata(
        DisputeConfirmation memory disputeConfirmation,
        DisputeAuditingData memory disputeAuditingData
    ) public {
        Dispute memory dispute = _decodeBoundedDispute(disputeConfirmation);
        require(dispute.postedAuditingData, ErrorDisputePostedAuditingDataMismatch(true, dispute.postedAuditingData));
        bytes32 disputeAuditingDataHash = keccak256(abi.encode(disputeAuditingData));
        require(
            dispute.input.disputeAuditingDataHash == disputeAuditingDataHash,
            ErrorAuditingDataHashMismatch(dispute.input.disputeAuditingDataHash, disputeAuditingDataHash)
        );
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

    /// Upload admission: the encoded-dispute byte cap, then every milestone, the last included, within the block bound.
    function _decodeBoundedDispute(DisputeConfirmation memory disputeConfirmation)
        internal
        pure
        returns (Dispute memory dispute)
    {
        uint256 size = disputeConfirmation.signedDispute.encodedDispute.length;
        require(size <= MAX_ENCODED_DISPUTE_BYTES, ErrorDisputeTooLarge(size, MAX_ENCODED_DISPUTE_BYTES));
        dispute = abi.decode(disputeConfirmation.signedDispute.encodedDispute, (Dispute));
        MilestoneProof[] memory milestones = dispute.input.stateProof.milestones;
        for (uint256 i = 0; i < milestones.length; i++) {
            uint256 blocks = milestones[i].blockConfirmations.length;
            require(blocks <= MAX_MILESTONE_BLOCKS, ErrorMilestoneTooLong(i, blocks, MAX_MILESTONE_BLOCKS));
        }
    }

    function _uploadDispute(DisputeConfirmation memory disputeConfirmation)
        internal
        returns (bool isFinal, uint256 disputeWindowCreationTimestamp)
    {
        Dispute memory dispute = abi.decode(disputeConfirmation.signedDispute.encodedDispute, (Dispute));
        // any member may upload a dispute the whole threshold signed; an ordinary one only its disputer
        bool isThresholdFinal = _isDisputeThresholdFinal(disputeConfirmation);
        require(
            isThresholdFinal || msg.sender == dispute.input.disputer,
            ErrorDisputerNotMsgSender(dispute.input.disputer, msg.sender)
        );
        require(
            _canParticipateInDisputesNow(dispute.input.channelId, msg.sender),
            ErrorCantParticipateInDispute(dispute.input.channelId, msg.sender)
        );
        StoredChannelBalance storage inboundHead = channelBalances[dispute.input.channelId];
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

        // A threshold-final upload neither checks nor consumes the throttle: the threshold agreed to it.
        if (!isThresholdFinal) {
            // each leaver signs a final dispute; an ordinary one can remove only its disputer
            address[] memory selfRemovals = dispute.input.selfRemovals;
            require(
                selfRemovals.length == 0 || (selfRemovals.length == 1 && selfRemovals[0] == dispute.input.disputer),
                ErrorSelfRemovalNotDisputer(dispute.input.disputer)
            );
            uint256 throttleExpiry = disputerThrottle[dispute.input.channelId][msg.sender];
            require(
                throttleExpiry == 0 || block.timestamp >= throttleExpiry,
                ErrorDisputeThrottled(msg.sender, throttleExpiry, block.timestamp)
            );
            disputerThrottle[dispute.input.channelId][msg.sender] = block.timestamp + _getEvidenceTime();
        }

        //check if dispute window is created/opened for the disputed fork, otherwise create/open it
        if (disputeWindow.evidence.creationTimestamp == 0) {
            //create the dispute window
            disputeWindow.forkId = forkId;
            disputeWindow.evidence.creationTimestamp = block.timestamp; // evidence period started
            disputeWindow.evidence.lastEvidenceSubmissionTimestamp = block.timestamp; // kill period recalculated from here
            disputeData.disputedForks.push(forkId); // add the disputed fork to the list
        } else {
            bool hasNoCommitments = _getSurvivingDisputeCommitments(disputeWindow).length == 0;

            (bool evidencePeriodExpired, uint256 evidencePeriodEnd) =
                _isEvidencePeriodExpired(disputeWindow, _getEvidenceTime());
            require(
                !evidencePeriodExpired || hasNoCommitments,
                RaceConditionDisputeEvidencePeriodExpired(evidencePeriodEnd, block.timestamp)
            );

            // a final dispute can follow its members' own uploads in the window
            require(
                isThresholdFinal || !_hadParticipantPostedEvidence(disputeWindow, dispute.input.disputer),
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
            // Direct settlement: earlier commitments and their markers stay unchanged until the final cleanup.
            //The reduced result is this dispute output. Finalize it by making it expired.
            _commitToDisputeReducedResult(
                dispute.input.channelId,
                disputeWindow,
                dispute.outputSnapshotDataHash,
                block.timestamp - _getEvidenceTime()
            );
        }
        disputeWindow.evidence.disputeCommitments.push(commitment);
        disputeWindow.evidence.isKilled.push(false);
        disputeWindow.evidence.hasPosted.push(dispute.input.disputer); //disputer has posted the dispute
        (, uint256 evidenceEnd) = _isEvidencePeriodExpired(disputeWindow, _getEvidenceTime());
        (, uint256 killEnd) = _isKillPeriodExpired(disputeWindow, _getEvidenceTime());
        emit DisputeWindowUpdated(dispute.input.channelId, forkId, evidenceEnd, killEnd);

        if (!dispute.postedAuditingData) {
            emit DisputeCommitted(
                dispute.input.channelId,
                disputeConfirmation,
                block.timestamp,
                isThresholdFinal,
                disputeWindow.evidence.creationTimestamp
            );
        }
        return (isThresholdFinal, disputeWindow.evidence.creationTimestamp);
    }

    function _disputeRaceConditionCheck(Dispute memory dispute) internal view {
        // *********** 1. Timeout *************
        if (dispute.input.timeout.participant != address(0)) {
            bytes32 forkId = _getDisputeFork(dispute);
            //check if participant posted calldata commitment
            (bool found, bytes32 blockCalldataCommitment) = _getBlockCallDataCommitment(
                dispute.input.channelId, forkId, dispute.input.timeout.blockHeight, dispute.input.timeout.participant
            );
            if (found && !dispute.input.timeout.isForced) {
                revert RaceConditionDisputeTimeoutCalldataPosted(
                    forkId,
                    dispute.input.timeout.blockHeight,
                    dispute.input.timeout.participant,
                    blockCalldataCommitment
                );
            }

            //check if previous block producer posted blockCalldata and if the expectation matches; the verified status
            //fixes the timeout deadline, so a forced timeout is checked too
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
            // a forced timeout is exempt only from the check of the writer's post: both time checks apply to it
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

        // *********** 2. Slashes *************
        // every listed slash must be on chain when the dispute is committed; the chain may hold more
        if (!_areAllSlashedOnChain(dispute.input.channelId, dispute.input.onChainSlashes)) {
            revert RaceConditionOnChainSlashes(
                dispute.input.channelId,
                dispute.input.onChainSlashes,
                _getOnChainSlashedParticipants(dispute.input.channelId)
            );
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
        bytes[] memory signatures = UtilityFacet(utilityFacetAddress)
            .insertBytesInByteArray(disputeConfirmation.signedDispute.signature, disputeConfirmation.signatures);
        (bool isThresholdFinal,) = UtilityFacet(utilityFacetAddress)
            .verifyThresholdSigned(thresholdSet, disputeConfirmation.signedDispute.encodedDispute, signatures);
        return isThresholdFinal;
    }
}
