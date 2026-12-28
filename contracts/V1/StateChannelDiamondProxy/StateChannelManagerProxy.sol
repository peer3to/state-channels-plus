pragma solidity ^0.8.8;

import "./StateChannelCommon.sol";
import "../StateChannelManagerInterface.sol";
import "./AConsumerFacet.sol";

import "./DisputeManagerFacet.sol";
import "./DisputeVerificationFacet.sol";
import "./FraudProofFacet.sol";
import "./DisputeFraudProofFacet.sol";
import "./StateSnapshotFacet.sol";
import "./JoinChannelFacet.sol";
import "./StateProofFacet.sol";
import "../types/DisputeTypes.sol";
import "../types/MessageTypeHashes.sol";
import "./utils/GeneralUtils.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import "./UtilityFacet.sol";

/// @dev The proxy implements only the functions that need its own storage and
/// composition (channel opening, calldata posting, the deposit/withdraw
/// composables, multicall). Everything else is routed to a facet by selector in
/// `_facetForSelector` and delegatecalled from the fallback. The full external
/// surface is declared on `StateChannelManagerInterface` for callers to bind.
contract StateChannelManagerProxy is StateChannelCommon {
    // Default time values
    uint256 private constant DEFAULT_P2P_TIME = 15;
    uint256 private constant DEFAULT_AGREEMENT_TIME = 5;
    uint256 private constant DEFAULT_CHAIN_FALLBACK_TIME = 30;
    uint256 private constant DEFAULT_EVIDENCE_TIME = 30;
    uint256 private constant DEFAULT_MAX_CHANNEL_PARTICIPANTS = 32;

    // config words the proxy's own code reads, kept in code -> no cold SLOAD per call. The storage words stay: facets
    // run under delegatecall and read the state machine, utility facet and participant maximum from storage
    AStateMachine private immutable codeStateMachine;
    address private immutable codeUtilityFacet;
    address private immutable codeConsumerFacet;
    uint256 private immutable codeMaxChannelParticipants;

    constructor(
        address _stateMachineImplementation,
        address _disputeManagerFacet,
        address _disputeVerificationFacet,
        address _fraudProofFacet,
        address _disputeFraudProofFacet,
        address _stateSnapshotFacet,
        address _joinChannelFacet,
        address _stateProofFacet,
        address _utilityFacet,
        address _consumerFacet,
        uint256 _p2pTime,
        uint256 _agreementTime,
        uint256 _chainFallbackTime,
        uint256 _evidenceTime,
        uint256 _disputeExecutionGasLimit,
        uint256 _maxChannelParticipants
    ) {
        stateMachineImplementation = AStateMachine(_stateMachineImplementation);
        disputeManagerFacetAddress = _disputeManagerFacet;
        disputeVerificationFacetAddress = _disputeVerificationFacet;
        fraudProofFacetAddress = _fraudProofFacet;
        disputeFraudProofFacetAddress = _disputeFraudProofFacet;
        stateSnapshotFacetAddress = _stateSnapshotFacet;
        joinChannelFacetAddress = _joinChannelFacet;
        stateProofFacetAddress = _stateProofFacet;
        utilityFacetAddress = _utilityFacet;

        _registerRoute(DisputeManagerFacet.uploadDispute.selector, _disputeManagerFacet);
        _registerRoute(DisputeManagerFacet.uploadDisputeWithCalldata.selector, _disputeManagerFacet);
        _registerRoute(DisputeVerificationFacet.challengeDisputeReduction.selector, _disputeVerificationFacet);
        _registerRoute(DisputeVerificationFacet.reduce.selector, _disputeVerificationFacet);
        _registerRoute(DisputeVerificationFacet.reduceOutputToSnapshotData.selector, _disputeVerificationFacet);
        _registerRoute(DisputeVerificationFacet.reduceAndFinalize.selector, _disputeVerificationFacet);
        _registerRoute(DisputeVerificationFacet.verifyBalanceInvariantCheckSnapshot.selector, _disputeVerificationFacet);
        _registerRoute(DisputeVerificationFacet.isBalanceInvariantBroken.selector, _disputeVerificationFacet);
        _registerRoute(FraudProofFacet.applyFraudProofs.selector, _fraudProofFacet);
        _registerRoute(FraudProofFacet.hasInvalidTimestamp.selector, _fraudProofFacet);
        _registerRoute(FraudProofFacet.getConflictingHistoriesSigners.selector, _fraudProofFacet);
        _registerRoute(DisputeFraudProofFacet.applyDisputeFraudProofs.selector, _disputeFraudProofFacet);
        _registerRoute(DisputeFraudProofFacet.validateTimeoutCalldataPostedProof.selector, _disputeFraudProofFacet);
        _registerRoute(DisputeFraudProofFacet.isAuditingDataOmissionAllowed.selector, _disputeFraudProofFacet);
        _registerRoute(DisputeFraudProofFacet.hasStateProofHeaderMismatch.selector, _disputeFraudProofFacet);
        _registerRoute(DisputeFraudProofFacet.isDisputeInboundHashValid.selector, _disputeFraudProofFacet);
        _registerRoute(StateSnapshotFacet.updateStateSnapshotFork.selector, _stateSnapshotFacet);
        _registerRoute(StateSnapshotFacet.updateStateSnapshotSameFork.selector, _stateSnapshotFacet);
        _registerRoute(JoinChannelFacet.joinChannel.selector, _joinChannelFacet);
        _registerRoute(JoinChannelFacet.topUpBalance.selector, _joinChannelFacet);
        _registerRoute(StateProofFacet.isCorrectLatestState.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.getAnchorSnapshot.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.isBlockChallengeEligible.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.isStateProofBelowOnChainAnchor.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.isTimeoutSupersededByFinalState.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.isStateProofStepInvalid.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.isDisputeOutboundRunInvalid.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.isDisputeFinalizedStateInvalid.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.isInvalidBlockStructureInStateProof.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.verifyMilestones.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.verifyMilestonesFromTrustedStart.selector, _stateProofFacet);
        _registerRoute(StateProofFacet.isMilestoneFinal.selector, _stateProofFacet);
        _registerRoute(UtilityFacet.getParticipants.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getSnapshotParticipants.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getPendingParticipants.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getOnChainSlashedParticipants.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getOnChainSlashedParticipantsUpToTimestamp.selector, _utilityFacet);
        _registerRoute(UtilityFacet.isParticipantSlashedOnChain.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getOnChainThresholdSet.selector, _utilityFacet);
        _registerRoute(UtilityFacet.canParticipateInDisputes.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getStateSnapshot.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getOpenChannelCount.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getOpenChannelIds.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getChannelBalance.selector, _utilityFacet);
        _registerRoute(UtilityFacet.isChannelOpen.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getBlockTimestamp.selector, _utilityFacet);
        _registerRoute(UtilityFacet.isForkDisputed.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getStateSnapshotAndForkDispute.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getP2pTime.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getAgreementTime.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getChainFallbackTime.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getEvidenceTime.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getGasLimit.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getStateTransitionReplayGas.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getMaxChannelParticipants.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getMaxEncodedDisputeBytes.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getMaxMilestoneBlocks.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getAllTimes.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getBlockCallDataCommitment.selector, _utilityFacet);
        _registerRoute(UtilityFacet.hasInboundMessageBlock.selector, _utilityFacet);
        _registerRoute(UtilityFacet.isUncommittedInboundMessageBlock.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getWindowCommitments.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getDisputeWindowCreationTimestamp.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getReducedResult.selector, _utilityFacet);
        _registerRoute(UtilityFacet.isKillPeriodExpired.selector, _utilityFacet);
        _registerRoute(UtilityFacet.isReduceChallengePeriodExpired.selector, _utilityFacet);
        _registerRoute(UtilityFacet.getDisputeWindows.selector, _utilityFacet);
        _registerRoute(UtilityFacet.verifyOutboundMessageBlocks.selector, _utilityFacet);
        _registerRoute(UtilityFacet.verifyOutboundRunAboveAnchor.selector, _utilityFacet);
        _registerRoute(UtilityFacet.pruneOutboundMessageBlocks.selector, _utilityFacet);
        _registerRoute(UtilityFacet.isGenesisSnapshotWithoutTimeCheck.selector, _utilityFacet);
        _registerRoute(UtilityFacet.isSnapshotNewer.selector, _utilityFacet);

        p2pTime = _p2pTime == 0 ? DEFAULT_P2P_TIME : _p2pTime;
        agreementTime = _agreementTime == 0 ? DEFAULT_AGREEMENT_TIME : _agreementTime;
        chainFallbackTime = _chainFallbackTime == 0 ? DEFAULT_CHAIN_FALLBACK_TIME : _chainFallbackTime;
        evidenceTime = _evidenceTime == 0 ? DEFAULT_EVIDENCE_TIME : _evidenceTime;
        gasLimit = _disputeExecutionGasLimitOrDefault(_disputeExecutionGasLimit);
        maxChannelParticipants =
            _maxChannelParticipants == 0 ? DEFAULT_MAX_CHANNEL_PARTICIPANTS : _maxChannelParticipants;

        codeStateMachine = AStateMachine(_stateMachineImplementation);
        codeUtilityFacet = _utilityFacet;
        codeConsumerFacet = _consumerFacet;
        codeMaxChannelParticipants = maxChannelParticipants;
    }

    /// @dev The custody hooks (deposit, withdraw) are for the manager, which delegatecalls
    ///     them directly. An outside call that would fall through to one of them is refused
    ///     like any `onlySelf` op. The genesis hook only reads, so it stays callable.
    fallback() external {
        bytes4 sig = msg.sig;
        if (sig == AConsumerFacet.deposit.selector || sig == AConsumerFacet.withdraw.selector) _requireSelf();
        bytes memory result = _delegatecall(_facetForSelector(sig), msg.data);
        assembly ("memory-safe") {
            return(add(result, 0x20), mload(result))
        }
    }

    // ********** public/external functions **********

    /// @notice Facet a call with `sig` is delegated to by the fallback.
    /// @dev Selectors the proxy declares itself never reach the fallback, so they
    ///     are not part of the routing table. Unknown selectors resolve to the
    ///     consumer facet, which is the fallback of last resort.
    function facetAddressForSelector(bytes4 sig) public view returns (address) {
        return _facetForSelector(sig);
    }

    /**
     * Posting calldata is lightweight, since it persists a single hash/commitment.
     *     It's enough to check just the maxTimestamp safety guard that protects against race conditions, since everything else is committed in the block.
     *     We also don't allow overwriting the blockCalldataCommitment if it already exists.
     *     We don't even have to check the signature of the signedBlock, since the msg.sender takes the responsibility of providing correct data.
     *     If the msg.sender provides junk(an invalid SignedBlock), a fraud proof can slash the msg.sender, by verifying the junk data against the commitment.
     *     If msg.sender is not part of the channel, other peers will ignore emitted events and commitments. The sender will still pay tx fees on-chain.
     */
    function postBlockCalldata(SignedBlock memory signedBlock) public {
        bytes32 commitment = keccak256(abi.encode(signedBlock, block.timestamp));
        Block memory _block = UtilityFacet(codeUtilityFacet).decodeBlock(signedBlock.encodedBlock);

        // Time is the only race condition we need to take into account. The limit runs from the block's own timestamp, so
        // it never ends after the next writer's deadline; a sum that overflows is no limit
        (bool isBounded, uint256 maxTimestamp) =
            Math.tryAdd(_block.transaction.header.timestamp, _getAgreementTime() + _getChainFallbackTime());
        require(
            !isBounded || block.timestamp <= maxTimestamp,
            RaceConditionBlockCalldataTimestampTooLate(maxTimestamp, block.timestamp)
        );

        // Extract values for better readability
        bytes32 channelId = _block.transaction.header.channelId;
        bytes32 forkId = _block.transaction.header.forkId;
        uint256 transactionCnt = _block.transaction.header.transactionCnt;

        //Don't allow overwriting the blockCalldataCommitment if it already exists
        bytes32 existingCommitment = blockCalldataCommitments[channelId][msg.sender][forkId][transactionCnt];
        require(
            existingCommitment == bytes32(0),
            ErrorBlockCalldataAlreadyPosted(forkId, transactionCnt, msg.sender, existingCommitment)
        );
        require(
            msg.sender == _block.transaction.header.participant,
            ErrorBlockCalldataMsgSenderNotBlockAuthor(_block.transaction.header.participant, msg.sender)
        );

        blockCalldataCommitments[channelId][msg.sender][forkId][transactionCnt] = commitment;

        emit BlockCalldataPosted(
            _block.transaction.header.channelId, commitment, msg.sender, signedBlock, block.timestamp
        );
    }

    // ********** Consumer Facet Delegation Functions **********

    function open(OpenChannelConfirmation calldata openChannelConfirmation) public virtual {
        OpenChannel memory openChannelData = abi.decode(openChannelConfirmation.encodedOpenChannel, (OpenChannel));
        require(openChannelData.channelId != bytes32(0), ErrorInvalidJoinChannel());
        require(!_isChannelOpen(openChannelData.channelId), RaceConditionChannelAlreadyOpen(openChannelData.channelId));
        // Opening terms are valid up to and including their deadline, the same boundary as joinChannel
        require(
            openChannelData.deadlineTimestamp >= block.timestamp,
            RaceConditionOpenChannelExpired(openChannelData.deadlineTimestamp, block.timestamp)
        );

        require(
            openChannelData.participants.length <= codeMaxChannelParticipants,
            ErrorTooManyParticipants(openChannelData.participants.length, codeMaxChannelParticipants)
        );
        require(
            openChannelData.participants.length >= 2,
            ErrorAtLeastTwoParticipantsRequired(openChannelData.participants.length)
        );

        // a negotiated ID belongs to its participants: no other set can open it first
        if (UtilityFacet(codeUtilityFacet).isNegotiatedChannelId(openChannelData.channelId)) {
            bytes32 expectedChannelId = UtilityFacet(codeUtilityFacet)
                .computeNegotiatedChannelId(openChannelData.participants, openChannelData.salt);
            require(
                openChannelData.channelId == expectedChannelId,
                ErrorNegotiatedChannelIdMismatch(expectedChannelId, openChannelData.channelId)
            );
        }

        // reject zero-address and duplicate participants
        bool isSubmitterParticipant = false;
        for (uint256 i = 0; i < openChannelData.participants.length; i++) {
            require(openChannelData.participants[i] != address(0), ErrorZeroAddressParticipant());
            if (openChannelData.participants[i] == msg.sender) isSubmitterParticipant = true;
            for (uint256 j = i + 1; j < openChannelData.participants.length; j++) {
                require(
                    openChannelData.participants[i] != openChannelData.participants[j],
                    ErrorDuplicateParticipant(openChannelData.participants[i])
                );
            }
        }
        // an outsider that copies a public confirmation cannot open with it
        require(isSubmitterParticipant, ErrorOpenChannelInvalidSubmitter(msg.sender));

        // set zero balance for on-chain deposits/withdrawals
        Balance memory zeroBalance = codeStateMachine.getZeroBalance();
        {
            StoredChannelBalance storage channelBalance = channelBalances[openChannelData.channelId];
            channelBalance.totalDeposits = zeroBalance;
            channelBalance.totalWithdrawals = zeroBalance;
            channelBalance.latestInboundMessageBlockHash = bytes32(0);
            channelBalance.latestInboundMessageBlockHeight = 0;
            channelBalance.latestOutboundMessageBlockHeight = 0;
        }
        // verify threshold signature - must be from all participants - this is deterministic - no race condition on-chain
        (bool isValid, string memory reason) = UtilityFacet(codeUtilityFacet)
            .verifyThresholdSigned(
                openChannelData.participants,
                openChannelConfirmation.encodedOpenChannel,
                openChannelConfirmation.signatures
            );
        require(isValid, reason);

        JoinChannel[] memory joinChannels = new JoinChannel[](openChannelData.participants.length);
        for (uint256 i = 0; i < openChannelData.participants.length; i++) {
            joinChannels[i] = JoinChannel({
                channelId: openChannelData.channelId,
                participant: openChannelData.participants[i],
                deadlineTimestamp: openChannelData.deadlineTimestamp,
                balance: openChannelData.balances[i]
            });
        }

        (MessageBlock memory inboundBlock, Balance memory newTotalDeposits) = _creditJoins(joinChannels);

        // the participants agreed the genesis off-chain; the chain records its signed hash
        SnapshotData memory genesisSnapshotData = SnapshotData({
            originForkId: bytes32(0),
            stateMachineStateHash: openChannelData.genesisStateHash,
            participants: openChannelData.participants,
            latestInboundMessageBlockHash: keccak256(abi.encode(inboundBlock)),
            latestInboundMessageBlockHeight: inboundBlock.blockHeight,
            latestOutboundMessageBlockHash: bytes32(0),
            latestOutboundMessageBlockHeight: 0,
            totalDeposits: newTotalDeposits,
            totalWithdrawals: zeroBalance
        });

        bytes32 forkId = keccak256(abi.encode(genesisSnapshotData));
        StateSnapshot memory genesisStateSnapshot = StateSnapshot({
            snapshotData: genesisSnapshotData, forkId: forkId, blockHeight: 0, timestamp: block.timestamp
        });

        stateSnapshots[openChannelData.channelId] = genesisStateSnapshot;

        _appendOpenChannel(openChannelData.channelId);

        emit ChannelOpened(openChannelData.channelId, genesisStateSnapshot, openChannelData.data);
        // last: a depositor's code may call the manager, which must already hold the open channel
        StateChannelManagerProxy(address(this)).takeDepositsComposable(joinChannels);
    }

    // ********** public/external DIAMOND functions **********

    // @dev Callable only by diamond facets - deposits every `joinChannel` atomically - returns the inbound JOIN block and the new deposit totals
    function depositAssetsComposable(JoinChannel[] memory joinChannels)
        public
        virtual
        onlySelf
        returns (MessageBlock memory messageBlock, Balance memory newTotalDeposits)
    {
        require(joinChannels.length > 0, ErrorNoJoinChannelProvided());
        (messageBlock, newTotalDeposits) = _creditJoins(joinChannels);
        takeDepositsComposable(joinChannels);
    }

    /// @dev Callable only by the manager itself, so the consumer's hook sees the manager as its caller. Takes the
    /// deposit of every credited join; one that fails reverts the whole batch and its credit, and names its
    /// participant. A hook that ran out of gas names nobody.
    function takeDepositsComposable(JoinChannel[] memory joinChannels) public onlySelf {
        for (uint256 i = 0; i < joinChannels.length; i++) {
            (bool success, bytes memory result) =
                codeConsumerFacet.delegatecall(abi.encodeCall(AConsumerFacet.deposit, (joinChannels[i])));
            if (!success) {
                if (result.length == 0) revert(DELEGATECALL_FAILED);
                _requireFundedCall(result);
                revert ErrorJoinChannelAtomicFailure(i, joinChannels[i].participant, result);
            }
            if (!abi.decode(result, (bool))) revert ErrorJoinChannelAtomicFailure(i, joinChannels[i].participant, "");
        }
    }

    /// @dev Callable only by diamond facets - performs the withdrawal of the specific assets by interpreting `exitChannel` - returns bool success
    function withdrawAssetsComposable(ExitChannel memory exitChannel) public virtual onlySelf returns (bool) {
        bytes memory result = _delegatecall(codeConsumerFacet, abi.encodeCall(AConsumerFacet.withdraw, (exitChannel)));
        return abi.decode(result, (bool));
    }

    function executeStateTransition(bytes32 channelId, bytes memory encodedState, Transaction memory _tx)
        public
        onlySelf
        returns (bool, bytes memory encodedModifiedState, Message[] memory outboundMessages)
    {
        //channelId not used currently since all channels have the same SM - later they can be mapped to different ones
        bool success;
        codeStateMachine.setState(encodedState);
        (success, outboundMessages) = _runStateTransition(codeStateMachine, _tx);
        return (success, codeStateMachine.getState(), outboundMessages);
    }

    function multicall(bytes[] calldata calls) external returns (bytes[] memory results) {
        results = new bytes[](calls.length);
        for (uint256 i = 0; i < calls.length; i++) {
            (bool success, bytes memory result) = address(this).delegatecall(calls[i]);
            if (!success) {
                // Bubble up the revert reason
                assembly ("memory-safe") {
                    revert(add(result, 32), mload(result))
                }
            }
            results[i] = result;
        }
    }

    /// Runs every call of `calls` in order and keeps the effects of each call that succeeded: a failed call undoes
    /// only its own effects, and the calls after it still run. `MulticallCallFailed` records each failed call with
    /// its revert data, so a successful transaction alone does not show that every call succeeded. A failure for
    /// lack of gas is no answer of the call: it reverts the whole transaction, as `multicall` does, so the sender
    /// retries with enough gas.
    function multicallIndependent(bytes[] calldata calls) external {
        for (uint256 i = 0; i < calls.length; i++) {
            (bool success, bytes memory result) = address(this).delegatecall(calls[i]);
            if (success) continue;
            _requireFundedCall(result);
            emit MulticallCallFailed(i, result);
        }
    }

    // ********** private/internal functions **********

    /// @dev Bubbles up a call failure caused by too little gas: the call ran out of gas (empty returndata, or the
    /// reasonless revert `_delegatecall` turns it into), or a state-transition replay or an outbound balance sum
    /// refused to run without its full budget.
    function _requireFundedCall(bytes memory result) internal pure {
        bytes4 selector;
        if (result.length >= 4) {
            assembly ("memory-safe") {
                selector := mload(add(result, 32))
            }
        }
        if (
            result.length == 0
                || keccak256(result) == keccak256(abi.encodeWithSignature("Error(string)", DELEGATECALL_FAILED))
                || selector == ErrorStateTransitionFrameOutOfGas.selector
                || selector == ErrorInsufficientGasForStateTransition.selector
                || selector == ErrorOutboundBalanceSumOutOfGas.selector
        ) {
            assembly ("memory-safe") {
                revert(add(result, 32), mload(result))
            }
        }
    }

    /// Appends the inbound JOIN block of `joinChannels` and counts its balances; the caller takes the deposits
    /// after it stored every other effect.
    function _creditJoins(JoinChannel[] memory joinChannels)
        internal
        returns (MessageBlock memory messageBlock, Balance memory newTotalDeposits)
    {
        Message[] memory messages = new Message[](joinChannels.length);
        for (uint256 i = 0; i < joinChannels.length; i++) {
            messages[i] = Message({
                messageType: MESSAGE_TYPE_JOIN,
                participant: joinChannels[i].participant,
                balance: joinChannels[i].balance,
                data: abi.encode(joinChannels[i])
            });
        }
        return _appendInboundMessages(joinChannels[0].channelId, messages);
    }

    function _appendInboundMessages(bytes32 channelId, Message[] memory messages)
        internal
        returns (MessageBlock memory messageBlock, Balance memory newTotalDeposits)
    {
        StoredChannelBalance storage channelBalance = channelBalances[channelId];
        messageBlock.previousBlockHash = channelBalance.latestInboundMessageBlockHash;
        uint256 nextBlockHeight = channelBalance.latestInboundMessageBlockHeight + 1;
        messageBlock.blockHeight = nextBlockHeight;
        messageBlock.messages = messages;

        newTotalDeposits = channelBalance.totalDeposits;
        for (uint256 i = 0; i < messages.length; i++) {
            newTotalDeposits = codeStateMachine.addBalance(newTotalDeposits, messages[i].balance);
        }

        messageBlock.totalBalance = newTotalDeposits;
        messageBlock.timestamp = block.timestamp;

        bytes32 blockHash = keccak256(abi.encode(messageBlock));

        _persistInboundMessageBlock(channelId, blockHash, messageBlock);
        channelBalance.latestInboundMessageBlockHash = blockHash;
        channelBalance.latestInboundMessageBlockHeight = uint128(nextBlockHeight);
        channelBalance.totalDeposits = newTotalDeposits;
        emit InboundMessagesProcessed(channelId, messageBlock);
    }

    /// @dev Registers a compiler-derived selector once during construction.
    function _registerRoute(bytes4 selector, address facet) internal {
        if (selectorRoutes[selector].configured) revert ErrorDuplicateSelectorRegistration(selector);
        if (facet.code.length == 0) revert ErrorRouteTargetHasNoCode(selector, facet);
        selectorRoutes[selector] = SelectorRoute({facet: facet, configured: true});
    }

    /// @dev Constant-time selector lookup. Unknown selectors keep the historical
    ///     behaviour of falling through to the consumer facet.
    function _facetForSelector(bytes4 sig) internal view returns (address) {
        SelectorRoute memory route = selectorRoutes[sig];
        return route.configured ? route.facet : codeConsumerFacet;
    }
}
