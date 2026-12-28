pragma solidity ^0.8.8;

import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "./StateChannelManagerStorage.sol";
import "../StateChannelManagerEvents.sol";
import "../StateChannelManagerInterface.sol";
import "../types/MessageTypeHashes.sol";
import "./Errors.sol";
import "./utils/DisputeUtils.sol";
import "./utils/BlockUtils.sol";
import "./UtilityFacetInterface.sol";

contract StateChannelCommon is StateChannelManagerStorage, StateChannelManagerEvents {
    uint256 internal constant DEFAULT_DISPUTE_EXECUTION_GAS_LIMIT = 3_000_000;
    /// Cap on `signedDispute.encodedDispute` alone. Provisional: measurement follow-up on Trello card 469.
    uint256 internal constant MAX_ENCODED_DISPUTE_BYTES = 50_016;
    /// Blocks per state-proof milestone, its first block included, inclusive; enforced at dispute upload.
    uint256 internal constant MAX_MILESTONE_BLOCKS = 32;

    /// The walk state before a milestone.
    struct WalkCursor {
        /// the walk's start: the same-fork anchor, else the fork genesis (block zero's snapshot, at height 0)
        StateSnapshot start;
        bool hasKeptMilestone;
        /// the first height of the last kept milestone
        uint256 previousFirstHeight;
    }

    /// The distinct `expected` participants among a run's signers.
    struct ThresholdTally {
        address[] expected;
        address[] set;
        uint256 count;
    }

    /// The slash records up to `timestamp`, inclusive.
    function _getOnChainSlashedParticipantsUpToTimestamp(bytes32 channelId, uint256 timestamp)
        internal
        view
        virtual
        returns (address[] memory)
    {
        return _getOnChainSlashedParticipantsInTime(channelId, timestamp, true);
    }

    /// The slash records strictly before `timestamp`: the reduction's cutoff at the kill-period end.
    function _getOnChainSlashedParticipantsBeforeTimestamp(bytes32 channelId, uint256 timestamp)
        internal
        view
        virtual
        returns (address[] memory)
    {
        return _getOnChainSlashedParticipantsInTime(channelId, timestamp, false);
    }

    /// The slash records before `timestamp`, and at it when `isInclusive`. Records are kept in time order.
    function _getOnChainSlashedParticipantsInTime(bytes32 channelId, uint256 timestamp, bool isInclusive)
        internal
        view
        returns (address[] memory)
    {
        OnChainSlash[] storage onChainSlashes = disputeData[channelId].onChainSlashes;
        address[] memory slashedParticipants = new address[](onChainSlashes.length);
        uint256 actualCount = 0;
        for (uint256 i = 0; i < onChainSlashes.length; i++) {
            uint256 slashTimestamp = onChainSlashes[i].timestamp;
            if (slashTimestamp > timestamp || (!isInclusive && slashTimestamp == timestamp)) break;
            slashedParticipants[actualCount++] = onChainSlashes[i].participant;
        }
        return _shrinkAddressArray(slashedParticipants, actualCount);
    }

    function _getOnChainSlashedParticipants(bytes32 channelId) internal view virtual returns (address[] memory) {
        address[] memory slashedParticipants = new address[](disputeData[channelId].onChainSlashes.length);
        for (uint256 i = 0; i < disputeData[channelId].onChainSlashes.length; i++) {
            slashedParticipants[i] = disputeData[channelId].onChainSlashes[i].participant;
        }
        return slashedParticipants;
    }

    /// Whether every address of `participants` is slashed on chain: a proof that adds no slash is skipped.
    function _areAllSlashedOnChain(bytes32 channelId, address[] memory participants) internal view returns (bool) {
        for (uint256 i = 0; i < participants.length; i++) {
            if (!_isParticipantSlashedOnChain(channelId, participants[i])) return false;
        }
        return true;
    }

    function _isParticipantSlashedOnChain(bytes32 channelId, address participant) internal view virtual returns (bool) {
        address[] memory slashedParticipants = _getOnChainSlashedParticipants(channelId);
        for (uint256 i = 0; i < slashedParticipants.length; i++) {
            if (slashedParticipants[i] == participant) {
                return true;
            }
        }
        return false;
    }

    function addOnChainSlashedParticipant(bytes32 channelId, address slashedParticipant) internal virtual {
        if (_isParticipantSlashedOnChain(channelId, slashedParticipant)) {
            return; //already slashed
        }
        disputeData[channelId].onChainSlashes.push(OnChainSlash(slashedParticipant, block.timestamp));
        emit ChainSlashed(channelId, slashedParticipant, block.timestamp);
    }

    function _getOnChainThresholdSet(bytes32 channelId) internal view virtual returns (address[] memory) {
        return UtilityFacetInterface(utilityFacetAddress)
            .subtractAddressArrays(
                UtilityFacetInterface(utilityFacetAddress)
                    .concatAddressArraysNoDuplicates(
                        _getSnapshotParticipants(channelId), _getPendingParticipants(channelId)
                    ),
                _getOnChainSlashedParticipants(channelId)
            );
    }

    function _getGenesisTimestamp(bytes32 channelId, bytes32 originForkId, bytes32 forkId)
        internal
        view
        virtual
        returns (bool isAvailable, uint256 timestamp)
    {
        DisputeData storage _disputeData = disputeData[channelId];
        DisputeWindow storage disputeWindow = _disputeData.disputeWindowMap[originForkId];
        if (disputeWindow.evidence.creationTimestamp == 0) {
            StateSnapshot memory currentOnChainSnapshot = stateSnapshots[channelId];
            if (
                currentOnChainSnapshot.forkId == forkId
                    && StateChannelManagerInterface(address(this))
                        .isGenesisSnapshotWithoutTimeCheck(currentOnChainSnapshot)
            ) {
                return (true, currentOnChainSnapshot.timestamp);
            }
            return (false, 0);
        }
        (bool isExpired, uint256 killPeriodEnd) = _isKillPeriodExpired(disputeWindow, _getEvidenceTime());
        uint256 genesisTimestap = killPeriodEnd;
        if (!isExpired) {
            return (false, genesisTimestap);
        }
        if (killPeriodEnd == 0) {
            // Dispute window doesn't exist
            StateSnapshot memory currentOnChainSnapshot = stateSnapshots[channelId];
            // check if current on-chain snapshot.fork == forkId
            if (
                currentOnChainSnapshot.forkId == forkId
                    && UtilityFacetInterface(utilityFacetAddress)
                        .isGenesisSnapshotWithoutTimeCheck(currentOnChainSnapshot)
            ) {
                return (true, currentOnChainSnapshot.timestamp);
            }
            return (false, 0);
        }
        return (true, genesisTimestap);
    }

    function _getSnapshotParticipants(bytes32 channelId) internal view virtual returns (address[] memory) {
        return stateSnapshots[channelId].snapshotData.participants;
    }

    /// Joiners whose JOIN the current snapshot has not consumed yet: the walk
    /// from the channel's inbound head stops at the snapshot's own inbound
    /// hash. An unbounded walk counted every JOIN ever recorded, including
    /// the original participants' open joins, so a leaver stayed "pending"
    /// forever and a slashed joiner stayed eligible.
    function _getPendingParticipants(bytes32 channelId) internal view virtual returns (address[] memory) {
        address[] memory pendingParticipants = _derivePendingParticipantsFromInboundHash(
            channelId,
            channelBalances[channelId].latestInboundMessageBlockHash,
            stateSnapshots[channelId].snapshotData.latestInboundMessageBlockHash
        );
        return pendingParticipants;
    }

    function _derivePendingParticipantsFromInboundHash(
        bytes32 channelId,
        bytes32 upperInboundHash,
        bytes32 lowerInboundHash
    ) internal view returns (address[] memory pendingParticipants) {
        pendingParticipants = new address[](0);
        bytes32 inboundHash = upperInboundHash;

        while (inboundHash != bytes32(0) && inboundHash != lowerInboundHash) {
            StoredInboundBlock storage inboundBlock = inboundMessageBlockMap[channelId][inboundHash];
            for (uint256 i = 0; i < inboundBlock.joiners.length; i++) {
                pendingParticipants = UtilityFacetInterface(utilityFacetAddress)
                    .insertIntoAddressArrayNoDuplicates(pendingParticipants, inboundBlock.joiners[i]);
            }

            inboundHash = inboundBlock.previousBlockHash;
        }

        return pendingParticipants;
    }

    function _deriveEligibleParticipantsFromInboundHashAndSnapshotParticipants(
        bytes32 channelId,
        bytes32 latestInboundMessageBlockHash,
        address[] memory snapshotParticipants,
        bytes32 lowerInboundHash
    ) internal view returns (address[] memory eligibleParticipants) {
        address[] memory pendingParticipants = _derivePendingParticipantsFromInboundHash(
            channelId, latestInboundMessageBlockHash, lowerInboundHash
        );

        address[] memory participants = UtilityFacetInterface(utilityFacetAddress)
            .concatAddressArraysNoDuplicates(snapshotParticipants, pendingParticipants);
        eligibleParticipants = UtilityFacetInterface(utilityFacetAddress)
            .subtractAddressArrays(participants, _getOnChainSlashedParticipants(channelId));
        return eligibleParticipants;
    }

    function _getStateSnapshot(bytes32 channelId) internal view virtual returns (StateSnapshot memory) {
        return stateSnapshots[channelId];
    }

    function _appendOpenChannel(bytes32 channelId) internal {
        uint256 count = openChannelCount;
        openChannelIds[count] = channelId;
        openChannelCount = count + 1;
        channelBalances[channelId].openChannelPositionPlusOne = uint128(count + 1);
    }

    /// the caller then deletes the channel's balance tracker, which holds its position
    function _removeOpenChannel(bytes32 channelId) internal {
        uint256 positionPlusOne = channelBalances[channelId].openChannelPositionPlusOne;
        if (positionPlusOne == 0) return;

        uint256 position = positionPlusOne - 1;
        uint256 last = openChannelCount - 1;
        if (position != last) {
            bytes32 lastChannelId = openChannelIds[last];
            openChannelIds[position] = lastChannelId;
            channelBalances[lastChannelId].openChannelPositionPlusOne = uint128(positionPlusOne);
        }
        // the slot at `last` keeps its value -> the next open overwrites it instead of creating a slot
        openChannelCount = last;
    }

    function _getChannelBalance(bytes32 channelId) internal view virtual returns (ChannelBalance memory) {
        StoredChannelBalance storage stored = channelBalances[channelId];
        return ChannelBalance({
            latestInboundMessageBlockHash: stored.latestInboundMessageBlockHash,
            latestInboundMessageBlockHeight: stored.latestInboundMessageBlockHeight,
            latestOutboundMessageBlockHeight: stored.latestOutboundMessageBlockHeight,
            totalDeposits: stored.totalDeposits,
            totalWithdrawals: stored.totalWithdrawals
        });
    }

    function _isChannelOpen(bytes32 channelId) internal view virtual returns (bool) {
        return stateSnapshots[channelId].snapshotData.participants.length > 0;
    }

    function _isForkDisputed(bytes32 channelId, bytes32 forkId) internal view virtual returns (bool) {
        DisputeData storage disputeData = disputeData[channelId];
        DisputeWindow storage disputeWindow = disputeData.disputeWindowMap[forkId];
        return disputeWindow.evidence.creationTimestamp != 0;
    }

    function _getP2pTime() internal view virtual returns (uint256) {
        return p2pTime;
    }

    function _getAgreementTime() internal view virtual returns (uint256) {
        return agreementTime;
    }

    function _getChainFallbackTime() internal view virtual returns (uint256) {
        return chainFallbackTime;
    }

    function _getEvidenceTime() internal view virtual returns (uint256) {
        return evidenceTime;
    }

    function _getMaxChannelParticipants() internal view virtual returns (uint256) {
        return maxChannelParticipants;
    }

    /// The dispute execution gas limit a constructor stores: 0 means the default.
    function _disputeExecutionGasLimitOrDefault(uint256 limit) internal pure returns (uint256) {
        return limit == 0 ? DEFAULT_DISPUTE_EXECUTION_GAS_LIMIT : limit;
    }

    /// @dev Runs `_tx` on `stateMachine`'s current state. A failure of the transition inside the
    /// machine is `success == false`; a replay that is no verdict reverts.
    function _runStateTransition(AStateMachine stateMachine, Transaction memory _tx)
        internal
        returns (bool success, Message[] memory outboundMessages)
    {
        bytes memory response;
        (success, response) = address(stateMachine).call(abi.encodeCall(stateMachine.stateTransition, _tx));
        if (!success) _requireFundedReplay(response);
        if (success && response.length > 0) {
            (, outboundMessages) = abi.decode(response, (bool, Message[]));
        }
    }

    /// @dev A transition the machine rejected is an invalid transition and stays a verdict for
    /// the caller. A machine frame that refused to run without its full stipend, or that ran out
    /// of gas outright (empty returndata), is no verdict at all: the sender under-funded the
    /// transaction, and adjudicating on it would let the gas attached decide a fraud proof.
    /// Fail the whole call instead so the sender retries with enough gas.
    function _requireFundedReplay(bytes memory response) internal pure {
        if (response.length == 0) revert ErrorStateTransitionFrameOutOfGas();
        bytes4 selector;
        assembly ("memory-safe") {
            selector := mload(add(response, 32))
        }
        if (selector == ErrorInsufficientGasForStateTransition.selector) {
            assembly ("memory-safe") {
                revert(add(response, 32), mload(response))
            }
        }
    }

    function _getGasLimit() internal view virtual returns (uint256) {
        return gasLimit;
    }

    function _getAllTimes() internal view virtual returns (uint256, uint256, uint256, uint256) {
        return (p2pTime, agreementTime, chainFallbackTime, evidenceTime);
    }

    function _persistInboundMessageBlock(bytes32 channelId, bytes32 blockHash, MessageBlock memory messageBlock)
        internal
    {
        StoredInboundBlock storage storedBlock = inboundMessageBlockMap[channelId][blockHash];
        if (storedBlock.timestamp != 0) revert ErrorInboundMessageBlockAlreadyPersisted(channelId, blockHash);
        storedBlock.previousBlockHash = messageBlock.previousBlockHash;
        storedBlock.blockHeight = uint128(messageBlock.blockHeight); // chain counter + 1
        storedBlock.timestamp = uint128(messageBlock.timestamp); // block.timestamp
        storedBlock.totalBalance = messageBlock.totalBalance;

        for (uint256 i = 0; i < messageBlock.messages.length; i++) {
            if (messageBlock.messages[i].messageType == MESSAGE_TYPE_JOIN) {
                storedBlock.joiners.push(messageBlock.messages[i].participant);
            }
        }
    }

    function _resolveTotalDeposits(bytes32 channelId, bytes32 blockHash) internal view returns (Balance memory) {
        Balance memory zeroBalance = stateMachineImplementation.getZeroBalance();
        if (blockHash == bytes32(0)) {
            return zeroBalance;
        }
        if (!_hasInboundMessageBlock(channelId, blockHash)) {
            StateSnapshot storage snapshot = stateSnapshots[channelId];
            if (snapshot.snapshotData.latestInboundMessageBlockHash == blockHash) {
                return snapshot.snapshotData.totalDeposits;
            }
            return zeroBalance;
        }
        return inboundMessageBlockMap[channelId][blockHash].totalBalance;
    }

    function _hasInboundMessageBlock(bytes32 channelId, bytes32 messageBlockHash) internal view virtual returns (bool) {
        return inboundMessageBlockMap[channelId][messageBlockHash].timestamp != 0;
    }

    function _clearOldInboundMessageBlocks(bytes32 channelId, bytes32 firstPrunedInboundMessageBlockHash) internal {
        // start from the first pruned block and walk backwards
        bytes32 keyToDelete = firstPrunedInboundMessageBlockHash;
        bytes32 prev;
        while (keyToDelete != bytes32(0)) {
            prev = inboundMessageBlockMap[channelId][keyToDelete].previousBlockHash;
            delete inboundMessageBlockMap[channelId][keyToDelete];
            keyToDelete = prev;
        }
    }

    /// Deletes the dispute windows and the slash records of addresses not in `participants`, the installed snapshot's
    /// set. Kept records stay in time order: the cutoff query stops at the first later record.
    function _clearDisputeData(bytes32 channelId, address[] memory participants) internal {
        DisputeData storage disputeData = disputeData[channelId];
        OnChainSlash[] storage onChainSlashes = disputeData.onChainSlashes;
        uint256 keptCount = 0;
        for (uint256 i = 0; i < onChainSlashes.length; i++) {
            if (!_isAddressInArray(participants, onChainSlashes[i].participant)) continue;
            if (keptCount != i) onChainSlashes[keptCount] = onChainSlashes[i];
            keptCount++;
        }
        while (onChainSlashes.length > keptCount) {
            onChainSlashes.pop();
        }
        mapping(bytes32 => DisputeWindow) storage disputeWindowMap = disputeData.disputeWindowMap;
        for (uint256 i = 0; i < disputeData.disputedForks.length; i++) {
            // every throttled uploader is in some window's hasPosted -> its throttle ends with the windows
            address[] storage hasPosted = disputeWindowMap[disputeData.disputedForks[i]].evidence.hasPosted;
            for (uint256 j = 0; j < hasPosted.length; j++) {
                delete disputerThrottle[channelId][hasPosted[j]];
            }
            delete disputeWindowMap[disputeData.disputedForks[i]];
            emit DisputeWindowUpdated(channelId, disputeData.disputedForks[i], 0, 0);
        }
        delete disputeData.disputedForks;
    }

    // snapshot adoption prunes the canonical inbound chain below its head -> absent above it means never committed.
    // A closed channel keeps neither: there an absent block proves nothing
    function _isUncommittedInboundMessageBlock(bytes32 channelId, MessageBlock memory messageBlock)
        internal
        view
        virtual
        returns (bool)
    {
        return stateSnapshots[channelId].forkId != bytes32(0)
            && messageBlock.blockHeight > stateSnapshots[channelId].snapshotData.latestInboundMessageBlockHeight
            && !_hasInboundMessageBlock(channelId, keccak256(abi.encode(messageBlock)));
    }

    function _getBlockCallDataCommitment(bytes32 channelId, bytes32 forkId, uint256 blockHeight, address participant)
        internal
        view
        virtual
        returns (bool found, bytes32 blockCalldataCommitment)
    {
        // fetch the blockCallDataCommitment from storage
        bytes32 commitment = blockCalldataCommitments[channelId][participant][forkId][blockHeight];
        if (commitment == bytes32(0)) {
            return (false, bytes32(0));
        }
        return (true, commitment);
    }

    function _isBlockAuthentic(SignedBlock memory _block) internal view virtual returns (bool) {
        (bool decoded, Block memory decodedBlock) =
            UtilityFacetInterface(utilityFacetAddress).tryDecodeBlock(_block.encodedBlock);
        if (!decoded) return false;
        (address signer, bool isValid) =
            UtilityFacetInterface(utilityFacetAddress).retrieveSignerAddress(_block.encodedBlock, _block.signature);
        if (signer != decodedBlock.transaction.header.participant || !isValid) {
            return false;
        }
        return true;
    }

    function _pruneOutboundMessageBlocks(MessageBlock[] memory outboundMessageBlocks, bytes32 lowerHash)
        internal
        pure
        returns (MessageBlock[] memory)
    {
        if (lowerHash == bytes32(0)) {
            return outboundMessageBlocks;
        }

        uint256 n = outboundMessageBlocks.length;
        uint256 startIndex = n;
        for (uint256 i = 0; i < n; i++) {
            if (outboundMessageBlocks[i].previousBlockHash == lowerHash) {
                startIndex = i;
                break;
            }
        }

        if (startIndex == 0) return outboundMessageBlocks;
        if (startIndex == n) return new MessageBlock[](0);

        MessageBlock[] memory pruned = new MessageBlock[](n - startIndex);
        for (uint256 j = 0; j < pruned.length; j++) {
            pruned[j] = outboundMessageBlocks[startIndex + j];
        }
        return pruned;
    }

    /// The run links `lowerSnapshot`'s outbound head to `upperSnapshot`'s and its balances sum to the upper total. The
    /// links, heights and endpoint are checked first, so balances reach the state machine's arithmetic only when the
    /// upper head authenticates them. The upper head can still be forged (a snapshot signed only by its author), so a
    /// forged or unaddable balance gives false, never a revert. An out-of-gas in `addBalance` is not a verdict: EIP-150
    /// leaves the caller at most 1/64 of the gas it had, and that case reverts with `ErrorOutboundBalanceSumOutOfGas`,
    /// so an under-funded call cannot judge an honest run invalid. This assumes `addBalance` fails fast (a bounded-gas
    /// revert) on an unaddable balance.
    function _verifyOutboundMessageBlocks(
        MessageBlock[] memory outboundMessageBlocks,
        SnapshotData memory lowerSnapshot,
        SnapshotData memory upperSnapshot
    ) internal view virtual returns (bool) {
        if (!_isOutboundRunLinked(outboundMessageBlocks, lowerSnapshot, upperSnapshot)) return false;

        Balance memory totalOutbound = lowerSnapshot.totalWithdrawals;
        for (uint256 i = 0; i < outboundMessageBlocks.length; i++) {
            for (uint256 j = 0; j < outboundMessageBlocks[i].messages.length; j++) {
                uint256 gasBefore = gasleft();
                try stateMachineImplementation.addBalance(
                    totalOutbound, outboundMessageBlocks[i].messages[j].balance
                ) returns (
                    Balance memory sum
                ) {
                    totalOutbound = sum;
                } catch {
                    if (gasleft() <= gasBefore / 64) revert ErrorOutboundBalanceSumOutOfGas();
                    return false;
                }
            }
        }
        return keccak256(abi.encode(totalOutbound)) == keccak256(abi.encode(upperSnapshot.totalWithdrawals));
    }

    /// The run links `lowerSnapshot`'s outbound head to exactly `upperSnapshot`'s, by hash and height + 1.
    function _isOutboundRunLinked(
        MessageBlock[] memory outboundMessageBlocks,
        SnapshotData memory lowerSnapshot,
        SnapshotData memory upperSnapshot
    ) internal pure returns (bool) {
        bytes32 previousBlockHash = lowerSnapshot.latestOutboundMessageBlockHash;
        uint256 expectedHeight = lowerSnapshot.latestOutboundMessageBlockHeight;

        for (uint256 i = 0; i < outboundMessageBlocks.length; i++) {
            if (previousBlockHash != outboundMessageBlocks[i].previousBlockHash) {
                return false;
            }
            expectedHeight += 1;
            if (outboundMessageBlocks[i].blockHeight != expectedHeight) {
                return false;
            }
            previousBlockHash = keccak256(abi.encode(outboundMessageBlocks[i]));
        }
        return expectedHeight == upperSnapshot.latestOutboundMessageBlockHeight
            && previousBlockHash == upperSnapshot.latestOutboundMessageBlockHash;
    }

    /// The part of `run` above the anchor's outbound head, and whether it links that head to the latest state's. The
    /// outbound chain continues across forks, so an anchor on an older fork is a start too. An anchor whose outbound
    /// head is above the latest state's leaves no part to verify (empty, valid). The anchor only moves forward, so a
    /// run that links one anchor to the latest state also links every later anchor on its chain.
    function _outboundRunAboveAnchor(
        MessageBlock[] memory run,
        SnapshotData memory anchorData,
        SnapshotData memory latestData
    ) internal view virtual returns (bool isValid, MessageBlock[] memory aboveAnchor) {
        if (anchorData.latestOutboundMessageBlockHeight > latestData.latestOutboundMessageBlockHeight) {
            return (true, aboveAnchor);
        }
        aboveAnchor = _pruneOutboundMessageBlocks(run, anchorData.latestOutboundMessageBlockHash);
        isValid = _verifyOutboundMessageBlocks(aboveAnchor, anchorData, latestData);
    }

    function _isSnapshotLinkedToBlock(Block memory blockData, StateSnapshot memory stateSnapshot)
        internal
        pure
        returns (bool)
    {
        return blockData.stateSnapshotHash == keccak256(abi.encode(stateSnapshot));
    }

    function _isGenesisSnapshotDataLinkedToFork(bytes32 forkId, SnapshotData memory genesisStateSnapshotData)
        internal
        pure
        returns (bool)
    {
        return forkId == keccak256(abi.encode(genesisStateSnapshotData));
    }

    function _isLatestStateLinkedToLatestBlock(
        Dispute memory dispute,
        StateSnapshot memory latestStateSnapshot,
        bytes memory latestStateMachineState
    ) internal pure returns (bool) {
        bytes32 snapshotHash = keccak256(abi.encode(latestStateSnapshot));
        if (snapshotHash != dispute.input.latestStateSnapshotHash) return false;

        if (latestStateSnapshot.snapshotData.stateMachineStateHash != keccak256(latestStateMachineState)) {
            return false;
        }

        return _isSnapshotLinkedToLatestBlock(dispute, latestStateSnapshot);
    }

    /// The on-chain anchor of `forkId`: the on-chain snapshot, and whether a state proof can start from it.
    function _getAnchorSnapshot(bytes32 channelId, bytes32 forkId)
        internal
        view
        returns (bool canUseOnChainSnapshot, StateSnapshot memory onChainSnapshot)
    {
        onChainSnapshot = stateSnapshots[channelId];
        canUseOnChainSnapshot = _canStartFromOnChainSnapshot(onChainSnapshot, forkId);
    }

    /// `snapshot` is on `forkId`, so a block of the fork commits to it: a posted anchor, or the fork genesis that block
    /// zero commits to.
    function _canStartFromOnChainSnapshot(StateSnapshot memory snapshot, bytes32 forkId) internal pure returns (bool) {
        return snapshot.forkId == forkId;
    }

    function _isDataLinkedToDisputeInput(
        Dispute memory dispute,
        StateSnapshot memory latestStateSnapshot,
        bytes memory latestStateMachineState,
        MessageBlock[] memory inboundMessageBlocks
    ) internal pure returns (bool) {
        if (!_isLatestStateLinkedToLatestBlock(dispute, latestStateSnapshot, latestStateMachineState)) {
            return false;
        }

        (bool isValid,,,) = _verifyInboundMessageBlocks(
            latestStateSnapshot.snapshotData.latestInboundMessageBlockHash,
            dispute.input.latestInboundMessageBlockHash,
            inboundMessageBlocks
        );
        return isValid;
    }

    /// Walks the inbound chain and reports where and why it stopped, so a
    /// caller that reverts can say what was compared instead of only that it
    /// failed. `runningInboundMessageBlockHash` is the head the walk had
    /// reached; `breakIndex` is the block that failed, or
    /// `inboundMessageBlocks.length` for a final-target mismatch;
    /// `failureReason` is one of the INBOUND_FAILURE_* constants and is only
    /// meaningful when `isValid` is false.
    function _verifyInboundMessageBlocks(
        bytes32 previousInboundMessageBlockHash,
        bytes32 latestInboundMessageBlockHash,
        MessageBlock[] memory inboundMessageBlocks
    )
        internal
        pure
        returns (bool isValid, bytes32 runningInboundMessageBlockHash, uint256 breakIndex, uint8 failureReason)
    {
        uint256 lastHeight;
        bool hasLastHeight;
        for (uint256 i = 0; i < inboundMessageBlocks.length; i++) {
            if (previousInboundMessageBlockHash != inboundMessageBlocks[i].previousBlockHash) {
                return (false, previousInboundMessageBlockHash, i, INBOUND_FAILURE_HASH_LINK);
            }
            if (hasLastHeight && inboundMessageBlocks[i].blockHeight != lastHeight + 1) {
                return (false, previousInboundMessageBlockHash, i, INBOUND_FAILURE_HEIGHT_SEQUENCE);
            }
            previousInboundMessageBlockHash = keccak256(abi.encode(inboundMessageBlocks[i]));
            lastHeight = inboundMessageBlocks[i].blockHeight;
            hasLastHeight = true;
        }
        return (
            previousInboundMessageBlockHash == latestInboundMessageBlockHash,
            previousInboundMessageBlockHash,
            inboundMessageBlocks.length,
            INBOUND_FAILURE_FINAL_TARGET
        );
    }

    /// Applies the inbound messages to the state already loaded in the state machine
    /// (`encodedStateMachineState`, named only in the failure error).
    function _applyInboundMessages(
        bytes memory encodedStateMachineState,
        MessageBlock[] memory inboundMessageBlocks,
        Balance memory currentInboundTotalDeposits
    ) internal returns (Balance memory newTotalDeposits) {
        newTotalDeposits = currentInboundTotalDeposits;
        for (uint256 i = 0; i < inboundMessageBlocks.length; i++) {
            for (uint256 j = 0; j < inboundMessageBlocks[i].messages.length; j++) {
                bool success = stateMachineImplementation.processInboundMessage(inboundMessageBlocks[i].messages[j]);
                // `if (!success) revert` so the seed-state hash is only hashed
                // on the failure path - `require` would compute it every message.
                if (!success) {
                    revert ErrorDisputeStateMachineInboundProcessingFailed(
                        i,
                        j,
                        inboundMessageBlocks[i].messages[j].participant,
                        inboundMessageBlocks[i].messages[j].messageType,
                        keccak256(encodedStateMachineState)
                    );
                }
                newTotalDeposits = stateMachineImplementation.addBalance(
                    newTotalDeposits, inboundMessageBlocks[i].messages[j].balance
                );
            }
        }
    }

    function _processOutboundMessage(Message memory message) internal virtual returns (bool) {
        if (message.messageType == MESSAGE_TYPE_EXIT) {
            ExitChannel memory exitChannel = abi.decode(message.data, (ExitChannel));
            require(
                stateMachineImplementation.areBalancesEqual(message.balance, exitChannel.balance),
                ErrorOutboundMessageBalanceMismatch(
                    message.participant, exitChannel.balance.amount, message.balance.amount
                )
            );
            bool success = StateChannelManagerInterface(address(this)).withdrawAssetsComposable(exitChannel);
            return success;
        }
        return _processCustomOutboundMessage(message);
    }

    function _processCustomOutboundMessage(Message memory message) internal virtual returns (bool) {
        revert ErrorOutboundMessageTypeUnsupported(message.messageType);
    }

    function _canParticipateInDisputesNow(bytes32 channelId, address participant) internal view virtual returns (bool) {
        address[] memory eligibleParticipants = _deriveEligibleParticipantsFromInboundHashAndSnapshotParticipants(
            channelId,
            channelBalances[channelId].latestInboundMessageBlockHash,
            _getSnapshotParticipants(channelId),
            stateSnapshots[channelId].snapshotData.latestInboundMessageBlockHash
        );
        return UtilityFacetInterface(utilityFacetAddress).isAddressInArray(eligibleParticipants, participant);
    }

    function _isDisputeInboundHashValid(Dispute memory dispute) internal view returns (bool) {
        bytes32 disputeInboundHash = dispute.input.latestInboundMessageBlockHash;
        uint256 disputeInboundHeight = dispute.input.lastInboundMessageBlockHeight;

        if (disputeInboundHash == bytes32(0)) {
            return disputeInboundHeight == 0;
        }

        bytes32 channelId = dispute.input.channelId;
        StoredChannelBalance storage channelBalance = channelBalances[channelId];
        bytes32 walkHash = channelBalance.latestInboundMessageBlockHash;

        // Follow inbound blocks from latest toward genesis until we find the dispute's hash.
        while (walkHash != bytes32(0)) {
            if (walkHash == disputeInboundHash) {
                uint256 onChainHeight;
                if (walkHash == channelBalance.latestInboundMessageBlockHash) {
                    onChainHeight = channelBalance.latestInboundMessageBlockHeight;
                } else {
                    onChainHeight = inboundMessageBlockMap[channelId][walkHash].blockHeight;
                }
                return disputeInboundHeight == onChainHeight;
            }
            walkHash = inboundMessageBlockMap[channelId][walkHash].previousBlockHash;
        }

        return false;
    }

    function _commitToDisputeReducedResult(
        bytes32 channelId,
        DisputeWindow storage disputeWindow,
        bytes32 reducedForkId,
        uint256 reductionTimestamp
    ) internal {
        // A window that was never created has a zero kill-period deadline; report the
        // missing window rather than a deadline that reads as long past.
        // `if (!...) revert` because `disputeWindow.forkId` is a storage read the
        // condition itself does not perform (P4).
        if (!_isDisputeWidnowCreated(disputeWindow)) {
            revert RaceConditionDisputeWindowNotOpen(channelId, disputeWindow.forkId);
        }
        (bool isExpired, uint256 killPeriodEnd) = _isKillPeriodExpired(disputeWindow, _getEvidenceTime());
        require(isExpired, RaceConditionDisputeKillPeriodNotExpired(killPeriodEnd, block.timestamp));
        require(
            disputeWindow.reducedResult.forkId == bytes32(0),
            RaceConditionDisputeAlreadyReduced(disputeWindow.forkId, disputeWindow.reducedResult.forkId, reducedForkId)
        );
        disputeWindow.reducedResult.forkId = reducedForkId;
        disputeWindow.reducedResult.timestamp = reductionTimestamp;
        disputeWindow.reducedResult.reducer = msg.sender; //calling function should check that msg.sender is part of channel 'can participate'

        emit DisputeReducedResultCommitted(
            channelId, disputeWindow.forkId, reducedForkId, reductionTimestamp, msg.sender
        );
    }

    /**
     * The one state-proof walk from `start`: the same-fork anchor, else the fork genesis. A proof is never empty: at
     * the genesis it holds at least block zero. Milestones wholly below the start are dropped. The run holding the
     * start commits it at the start height and needs no threshold: at the genesis that block is block zero, exactly as
     * derived from the genesis. Every other kept milestone proves its first block by the union threshold of the last
     * final point and its resulting snapshot. Every other kept block decodes, stays on the channel and fork, links by
     * hash and height + 1 and carries its author's signature. Supplied evidence that does not fit the proof (a
     * snapshot count other than one per milestone, or a snapshot its block does not commit to) is reported as
     * `snapshotMismatch`. Each milestone is one step (`_walkMilestone`); a failed walk names the failing step.
     */
    function _walkStateProof(ProofWalkInput memory input, StateSnapshot memory start)
        internal
        view
        returns (ProofWalkResult memory result)
    {
        MilestoneProof[] memory milestones = input.stateProof.milestones;
        if (milestones.length != input.milestoneSnapshots.length) {
            result.snapshotMismatch = true;
            return result;
        }
        WalkCursor memory cursor;
        if (!_openWalk(input, start, cursor)) return result;
        result.startSnapshot = cursor.start;
        result.finalizedSnapshot = cursor.start;
        for (uint256 i = 0; i < milestones.length; i++) {
            result.failedMilestoneIndex = i;
            if (!_walkMilestone(input, i, input.milestoneSnapshots[i], cursor, result)) return result;
        }
        result.failedMilestoneIndex = 0;
        result.valid = true;
    }

    /**
     * One step of the walk alone: milestone `milestoneIndex` from the state the walk reaches before it, with the
     * walk's rules. The step starts from the start when no earlier milestone is kept or after the run holding it,
     * else from `previousSnapshot`, which must be the one milestone i-1's first block commits to (else this is not the
     * failing step). `resultingSnapshot` is milestone i's, read when it proves a threshold hop. With `hasBlockIndex`
     * only block `blockIndex` and its predecessor are judged by the per-block rules (decoding, fork and channel,
     * link, signatures). A step can fail only when the full walk fails.
     */
    function _isStateProofStepFault(
        ProofWalkInput memory input,
        StateSnapshot memory start,
        uint256 milestoneIndex,
        bool hasBlockIndex,
        uint256 blockIndex,
        StateSnapshot memory previousSnapshot,
        StateSnapshot memory resultingSnapshot
    ) internal view returns (bool isFault, bool snapshotMismatch) {
        if (milestoneIndex >= input.stateProof.milestones.length) {
            return (false, false);
        }
        WalkCursor memory cursor;
        ProofWalkResult memory result;
        // the walk's start belongs to its first step
        if (!_openWalk(input, start, cursor)) return (milestoneIndex == 0, false);
        result.finalizedSnapshot = cursor.start;
        if (milestoneIndex != 0 && !_resumeWalk(input, milestoneIndex, previousSnapshot, cursor, result)) {
            return (false, false);
        }
        if (hasBlockIndex) return (_isPointedBlockFault(input, milestoneIndex, blockIndex, cursor), false);
        bool isStepValid = _walkMilestone(input, milestoneIndex, resultingSnapshot, cursor, result);
        return (!isStepValid && !result.snapshotMismatch, result.snapshotMismatch);
    }

    /// The walk's start: `start` when it is on the walk's fork (the anchor, or the genesis block zero commits to),
    /// else the fork genesis from the input data, dated through its origin fork. An empty proof has no start: every
    /// proof holds at least the block of its start or a hop above it.
    function _openWalk(ProofWalkInput memory input, StateSnapshot memory start, WalkCursor memory cursor)
        internal
        view
        returns (bool)
    {
        if (input.stateProof.milestones.length == 0) return false;
        if (_canStartFromOnChainSnapshot(start, input.forkId)) {
            cursor.start = start;
            return true;
        }
        bool isDated;
        (isDated, cursor.start) = _getGenesisSnapshot(input);
        return isDated;
    }

    /// The walk state before milestone `milestoneIndex`, from milestone i-1 alone. False when milestone i-1 cannot
    /// lead to it: its step fails there, or `previousSnapshot` is not the one its first block commits to.
    function _resumeWalk(
        ProofWalkInput memory input,
        uint256 milestoneIndex,
        StateSnapshot memory previousSnapshot,
        WalkCursor memory cursor,
        ProofWalkResult memory result
    ) internal view returns (bool) {
        MilestoneProof memory previous = input.stateProof.milestones[milestoneIndex - 1];
        if (previous.blockConfirmations.length == 0) return false;
        // only a prefix lies below the start: a skipped predecessor keeps the walk at its start
        if (_isMilestoneBelow(previous, cursor.start.blockHeight)) return true;
        cursor.hasKeptMilestone = true;
        (bool decoded, Block memory previousFirstBlock) = UtilityFacetInterface(utilityFacetAddress)
            .tryDecodeBlock(previous.blockConfirmations[0].signedBlock.encodedBlock);
        if (!decoded) return false;
        cursor.previousFirstHeight = previousFirstBlock.transaction.header.transactionCnt;
        // the run holding the start keeps the walk at the start
        if (cursor.previousFirstHeight <= cursor.start.blockHeight) return true;
        if (keccak256(abi.encode(previousSnapshot)) != previousFirstBlock.stateSnapshotHash) return false;
        result.finalizedSnapshot = previousSnapshot;
        return true;
    }

    /// One step of the walk: milestone `milestoneIndex` from `cursor`, with `resultingSnapshot` as its hop evidence.
    function _walkMilestone(
        ProofWalkInput memory input,
        uint256 milestoneIndex,
        StateSnapshot memory resultingSnapshot,
        WalkCursor memory cursor,
        ProofWalkResult memory result
    ) internal view returns (bool) {
        MilestoneProof memory milestone = input.stateProof.milestones[milestoneIndex];
        uint256 length = milestone.blockConfirmations.length;
        if (length == 0) return false;
        result.replayBlockIndex = length;
        // wholly below the start: history before the anchor is not checked, malformed or not. Only a prefix
        // of the proof can lie below it: the last milestone is the proof's latest state.
        if (_isMilestoneBelow(milestone, cursor.start.blockHeight)) {
            return !cursor.hasKeptMilestone;
        }
        // only its height is read here: a block before the start block is history below the anchor
        (bool firstDecoded, Block memory firstBlock) = UtilityFacetInterface(utilityFacetAddress)
            .tryDecodeBlock(milestone.blockConfirmations[0].signedBlock.encodedBlock);
        if (!firstDecoded) return _blockFault(result, 0);

        uint256 firstHeight = firstBlock.transaction.header.transactionCnt;
        // every milestone after a kept one starts strictly higher: no block heads two milestones
        if (cursor.hasKeptMilestone && firstHeight <= cursor.previousFirstHeight) return false;
        cursor.hasKeptMilestone = true;
        cursor.previousFirstHeight = firstHeight;

        if (firstHeight <= cursor.start.blockHeight) {
            return _walkStartRun(input, milestone, firstHeight, cursor.start, result);
        }
        // a threshold hop is checked from its first block: it must be on the channel and fork
        (bool isOnFork,) = _tryDecodeRequiredBlock(input, milestone, 0);
        if (!isOnFork) return _blockFault(result, 0);
        // the supplied snapshot is judged first: forged evidence never reads as an invalid proof
        if (keccak256(abi.encode(resultingSnapshot)) != firstBlock.stateSnapshotHash) {
            result.snapshotMismatch = true;
            return false;
        }
        (bool isLinked, bool isThresholdReached) =
            _walkThresholdHop(input, milestone, _getBlockInboundHeight(firstBlock), resultingSnapshot, result);
        if (!isLinked || !isThresholdReached) return false;
        result.finalizedSnapshot = resultingSnapshot;
        result.replayBlockIndex = 1;
        return true;
    }

    /// Block `blockIndex` of milestone `milestoneIndex` breaks a per-block rule of the walk from `cursor`. A block
    /// the walk does not check by them (a skipped milestone, history before the start block, block zero) is no fault.
    function _isPointedBlockFault(
        ProofWalkInput memory input,
        uint256 milestoneIndex,
        uint256 blockIndex,
        WalkCursor memory cursor
    ) internal view returns (bool) {
        MilestoneProof memory milestone = input.stateProof.milestones[milestoneIndex];
        if (blockIndex >= milestone.blockConfirmations.length) return false;
        (bool isKept, bool hasHeight, uint256 fromIndex) = _checkedRunStart(milestone, cursor);
        if (!isKept) return false;
        // the walk reads the first block's height before any other block
        if (!hasHeight) return blockIndex == 0;
        if (blockIndex < fromIndex) return false;
        // block zero is judged whole against its derivation by the start run, not by the per-block rules
        if (blockIndex == fromIndex && _isGenesisStartRun(milestone, cursor)) return false;
        BlockConfirmation memory confirmation = milestone.blockConfirmations[blockIndex];
        (bool decoded, Block memory current) =
            UtilityFacetInterface(utilityFacetAddress).tryDecodeBlock(confirmation.signedBlock.encodedBlock);
        Block memory previousBlock;
        bytes memory previousEncodedBlock;
        if (blockIndex != fromIndex) {
            previousEncodedBlock = milestone.blockConfirmations[blockIndex - 1].signedBlock.encodedBlock;
            bool previousDecoded;
            (previousDecoded, previousBlock) =
                UtilityFacetInterface(utilityFacetAddress).tryDecodeBlock(previousEncodedBlock);
            // an undecodable predecessor is its own step's fault
            if (!previousDecoded) return false;
        }
        ThresholdTally memory noTally;
        return !_walkBlock(
            input.channelId,
            input.forkId,
            confirmation,
            decoded,
            current,
            blockIndex != fromIndex,
            previousEncodedBlock,
            previousBlock,
            noTally
        );
    }

    /// Where the walk from `cursor` checks `milestone`'s blocks: none when it lies wholly below the start (`isKept`
    /// false); from the start block in the run holding the start, else from its first block. Without `hasHeight` the
    /// first block does not decode, so only it is judged.
    function _checkedRunStart(MilestoneProof memory milestone, WalkCursor memory cursor)
        internal
        view
        returns (bool isKept, bool hasHeight, uint256 fromIndex)
    {
        if (_isMilestoneBelow(milestone, cursor.start.blockHeight)) return (false, false, 0);
        (bool firstDecoded, Block memory firstBlock) = UtilityFacetInterface(utilityFacetAddress)
            .tryDecodeBlock(milestone.blockConfirmations[0].signedBlock.encodedBlock);
        if (!firstDecoded) return (true, false, 0);
        uint256 firstHeight = firstBlock.transaction.header.transactionCnt;
        if (firstHeight <= cursor.start.blockHeight) fromIndex = cursor.start.blockHeight - firstHeight;
        return (true, true, fromIndex);
    }

    /// `milestone` is the run holding the fork genesis: the walk starts at the genesis and the run starts at block
    /// zero's height.
    function _isGenesisStartRun(MilestoneProof memory milestone, WalkCursor memory cursor)
        internal
        view
        returns (bool)
    {
        if (cursor.start.blockHeight != 0) return false;
        (, Block memory firstBlock) = UtilityFacetInterface(utilityFacetAddress)
            .tryDecodeBlock(milestone.blockConfirmations[0].signedBlock.encodedBlock);
        return firstBlock.transaction.header.transactionCnt == 0;
    }

    function _blockFault(ProofWalkResult memory result, uint256 blockIndex) internal pure returns (bool) {
        result.isBlockFault = true;
        result.failedBlockIndex = blockIndex;
        return false;
    }

    /// The run holding the start: its block at the start height, `start.blockHeight - firstHeight` positions into the
    /// run (the same offset block-specific eligibility uses), is final without a threshold. At the fork genesis (height
    /// 0) it is block zero, exactly as derived from the genesis; else it is the anchor block, which commits the anchor.
    /// The blocks from there link. Blocks before it are history below the anchor and are not checked.
    function _walkStartRun(
        ProofWalkInput memory input,
        MilestoneProof memory milestone,
        uint256 firstHeight,
        StateSnapshot memory start,
        ProofWalkResult memory result
    ) internal view returns (bool) {
        uint256 offset = start.blockHeight - firstHeight;
        if (offset >= milestone.blockConfirmations.length) return false;
        bool isGenesis = start.blockHeight == 0;
        if (isGenesis) {
            if (!_isGenesisBlockConfirmation(input.channelId, milestone.blockConfirmations[0], start)) return false;
        } else {
            (bool decoded, Block memory anchorBlock) = _tryDecodeRequiredBlock(input, milestone, offset);
            if (!decoded) return _blockFault(result, offset);
            if (
                anchorBlock.transaction.header.transactionCnt != start.blockHeight
                    || _getBlockInboundHeight(anchorBlock) != start.snapshotData.latestInboundMessageBlockHeight
                    || anchorBlock.stateSnapshotHash != keccak256(abi.encode(start))
            ) return false;
        }
        (bool isLinked,,, uint256 failedIndex) =
            _walkMilestoneBlocks(input.channelId, input.forkId, milestone, offset, isGenesis, new address[](0));
        if (!isLinked) return _blockFault(result, failedIndex);
        result.replayBlockIndex = offset + 1;
        return true;
    }

    /// A milestone proving its first block by the union threshold of the last final point and `resultingSnapshot`,
    /// which matches its first block (with inbound height `firstInboundHeight`). False `isLinked` when the hop cannot
    /// be proven.
    function _walkThresholdHop(
        ProofWalkInput memory input,
        MilestoneProof memory milestone,
        uint256 firstInboundHeight,
        StateSnapshot memory resultingSnapshot,
        ProofWalkResult memory result
    ) internal view returns (bool isLinked, bool isThresholdReached) {
        SnapshotData memory previousData = result.finalizedSnapshot.snapshotData;
        bytes32 resultingInboundHash = resultingSnapshot.snapshotData.latestInboundMessageBlockHash;
        // a hop's consumed joiners are read from stored inbound blocks: a run this storage does not hold (a lagging
        // mirror) cannot prove the hop, so the caller's next tier decides
        if (!_isInboundRunStored(input.channelId, resultingInboundHash, previousData.latestInboundMessageBlockHash)) {
            return (false, false);
        }
        // the claimed inbound heights must be the verified on-chain height of the resulting inbound hash
        uint256 inboundHeight = resultingInboundHash == previousData.latestInboundMessageBlockHash
            ? previousData.latestInboundMessageBlockHeight
            : inboundMessageBlockMap[input.channelId][resultingInboundHash].blockHeight;
        if (
            firstInboundHeight != inboundHeight
                || resultingSnapshot.snapshotData.latestInboundMessageBlockHeight != inboundHeight
        ) return (false, false);
        address[] memory expectedParticipants = _deriveMilestoneUnionParticipants(
            input.channelId, result.finalizedSnapshot.snapshotData, resultingSnapshot.snapshotData
        );
        uint256 thresholdCount;
        uint256 failedIndex;
        (isLinked, thresholdCount,, failedIndex) =
            _walkMilestoneBlocks(input.channelId, input.forkId, milestone, 0, false, expectedParticipants);
        if (!isLinked) return (_blockFault(result, failedIndex), false);
        return (true, thresholdCount == expectedParticipants.length);
    }

    /// The milestone's last block decodes to a height below `height`.
    function _isMilestoneBelow(MilestoneProof memory milestone, uint256 height) internal view returns (bool) {
        if (height == 0) return false;
        (bool decoded, Block memory lastBlock) = UtilityFacetInterface(utilityFacetAddress)
            .tryDecodeBlock(
                milestone.blockConfirmations[milestone.blockConfirmations.length - 1].signedBlock.encodedBlock
            );
        return decoded && lastBlock.transaction.header.transactionCnt < height;
    }

    /// Decodes the block at `blockIndex` and checks its channel and fork.
    function _tryDecodeRequiredBlock(ProofWalkInput memory input, MilestoneProof memory milestone, uint256 blockIndex)
        internal
        view
        returns (bool, Block memory decodedBlock)
    {
        bool decoded;
        (decoded, decodedBlock) = UtilityFacetInterface(utilityFacetAddress)
            .tryDecodeBlock(milestone.blockConfirmations[blockIndex].signedBlock.encodedBlock);
        return (
            decoded && decodedBlock.transaction.header.channelId == input.channelId
                && decodedBlock.transaction.header.forkId == input.forkId,
            decodedBlock
        );
    }

    /// The fork genesis as a snapshot from the input genesis data (it must hash to the fork ID), dated through its
    /// origin fork (also for a reduced fork not adopted on chain). False `isDated` when the data is not the fork's or
    /// the chain cannot date it: block zero carries the genesis timestamp.
    function _getGenesisSnapshot(ProofWalkInput memory input)
        internal
        view
        returns (bool isDated, StateSnapshot memory genesisSnapshot)
    {
        if (!_isGenesisSnapshotDataLinkedToFork(input.forkId, input.genesisStateSnapshotData)) {
            return (false, genesisSnapshot);
        }
        genesisSnapshot.snapshotData = input.genesisStateSnapshotData;
        genesisSnapshot.forkId = input.forkId;
        (isDated, genesisSnapshot.timestamp) =
            _getGenesisTimestamp(input.channelId, input.genesisStateSnapshotData.originForkId, input.forkId);
    }

    /// The required signers of a hop: the previous and resulting participants, plus every joiner whose JOIN the hop
    /// consumes (on-chain inbound blocks between the two snapshots' inbound hashes).
    function _deriveMilestoneUnionParticipants(
        bytes32 channelId,
        SnapshotData memory previousSnapshotData,
        SnapshotData memory resultingSnapshotData
    ) internal view returns (address[] memory expectedParticipants) {
        expectedParticipants = UtilityFacetInterface(utilityFacetAddress)
            .concatAddressArraysNoDuplicates(previousSnapshotData.participants, resultingSnapshotData.participants);
        address[] memory pendingParticipants = _derivePendingParticipantsFromInboundHash(
            channelId,
            resultingSnapshotData.latestInboundMessageBlockHash,
            previousSnapshotData.latestInboundMessageBlockHash
        );
        return UtilityFacetInterface(utilityFacetAddress)
            .concatAddressArraysNoDuplicates(expectedParticipants, pendingParticipants);
    }

    /**
     * Walks `milestone` from `fromIndex`: every block decodes, stays on `forkId` and the run's channel, links to its
     * predecessor by hash and height + 1, and carries its author's signature. Counts the distinct
     * `expectedParticipants` among the authors and confirmation signers. With `isFromBlockVerified` the block at
     * `fromIndex` (block zero, already judged whole) is only the predecessor of the next. `failedIndex` is the first
     * block that breaks a rule.
     */
    function _walkMilestoneBlocks(
        bytes32 channelId,
        bytes32 forkId,
        MilestoneProof memory milestone,
        uint256 fromIndex,
        bool isFromBlockVerified,
        address[] memory expectedParticipants
    )
        internal
        view
        returns (bool isLinked, uint256 thresholdCount, bytes32 fromBlockSnapshotHash, uint256 failedIndex)
    {
        // TODO - need a gas limit on verifyMilestone and on the state-proof walk, so large proofs that can't be verified won't be spammed
        if (fromIndex >= milestone.blockConfirmations.length) {
            return (false, 0, bytes32(0), fromIndex);
        }
        ThresholdTally memory tally =
            ThresholdTally(expectedParticipants, new address[](expectedParticipants.length), 0);
        bytes memory previousEncodedBlock;
        Block memory previousBlock;
        for (uint256 i = fromIndex; i < milestone.blockConfirmations.length; i++) {
            BlockConfirmation memory currentBlockConfirmation = milestone.blockConfirmations[i];
            (bool decoded, Block memory currentBlock) = UtilityFacetInterface(utilityFacetAddress)
                .tryDecodeBlock(currentBlockConfirmation.signedBlock.encodedBlock);
            if (
                !(i == fromIndex && isFromBlockVerified)
                    && !_walkBlock(
                        channelId,
                        forkId,
                        currentBlockConfirmation,
                        decoded,
                        currentBlock,
                        i != fromIndex,
                        previousEncodedBlock,
                        previousBlock,
                        tally
                    )
            ) return (false, 0, bytes32(0), i);
            if (i == fromIndex) fromBlockSnapshotHash = currentBlock.stateSnapshotHash;
            previousEncodedBlock = currentBlockConfirmation.signedBlock.encodedBlock;
            previousBlock = currentBlock;
        }
        return (true, tally.count, fromBlockSnapshotHash, 0);
    }

    /**
     * The per-block rules of a walked run, for one block: it decoded and is on `forkId`; the run's first checked
     * block names `channelId`, a later one links to `previousBlock` by channel, hash and height + 1; it carries its
     * author's signature and every confirmation signature recovers. Counts its signers into `tally`.
     */
    function _walkBlock(
        bytes32 channelId,
        bytes32 forkId,
        BlockConfirmation memory confirmation,
        bool decoded,
        Block memory currentBlock,
        bool hasPrevious,
        bytes memory previousEncodedBlock,
        Block memory previousBlock,
        ThresholdTally memory tally
    ) internal view returns (bool) {
        if (!decoded || currentBlock.transaction.header.forkId != forkId) return false;
        if (hasPrevious) {
            if (
                currentBlock.transaction.header.channelId != previousBlock.transaction.header.channelId
                    || currentBlock.previousBlockHash != keccak256(previousEncodedBlock)
                    || !_isNextHeight(previousBlock, currentBlock)
            ) return false;
        } else if (channelId != bytes32(0) && currentBlock.transaction.header.channelId != channelId) {
            return false;
        }
        bytes memory encodedBlock = confirmation.signedBlock.encodedBlock;
        (address adr, bool isValid) = UtilityFacetInterface(utilityFacetAddress)
            .retrieveSignerAddress(encodedBlock, confirmation.signedBlock.signature);
        if (!isValid || adr != currentBlock.transaction.header.participant) return false;
        // This doesn't check if the signer is a participant -> if it's a dishonest block it will fail on the STF and the dispute will be slashed
        _tally(tally, adr);
        for (uint256 j = 0; j < confirmation.signatures.length; j++) {
            (adr, isValid) = UtilityFacetInterface(utilityFacetAddress)
                .retrieveSignerAddress(encodedBlock, confirmation.signatures[j]);
            if (!isValid) return false;
            _tally(tally, adr);
        }
        return true;
    }

    function _tally(ThresholdTally memory tally, address adr) internal pure {
        tally.count = _tryInsertAddressInThresholdSet(adr, tally.set, tally.count, tally.expected);
    }

    /// Every inbound block from `upperInboundHash` down to `lowerInboundHash` is stored.
    function _isInboundRunStored(bytes32 channelId, bytes32 upperInboundHash, bytes32 lowerInboundHash)
        internal
        view
        returns (bool)
    {
        bytes32 inboundHash = upperInboundHash;
        while (inboundHash != lowerInboundHash) {
            if (inboundHash == bytes32(0) || !_hasInboundMessageBlock(channelId, inboundHash)) return false;
            inboundHash = inboundMessageBlockMap[channelId][inboundHash].previousBlockHash;
        }
        return true;
    }

    /// `current` is the height right after `previous`, without overflowing at the maximum height.
    function _isNextHeight(Block memory previous, Block memory current) internal pure returns (bool) {
        uint256 currentHeight = current.transaction.header.transactionCnt;
        return currentHeight != 0 && currentHeight - 1 == previous.transaction.header.transactionCnt;
    }

    function _tryInsertAddressInThresholdSet(
        address adr,
        address[] memory thresholdSet,
        uint256 currentThresholdCount,
        address[] memory expectedParticipants
    ) internal pure returns (uint256) {
        for (uint256 i = 0; i < expectedParticipants.length; i++) {
            if (expectedParticipants[i] == adr && thresholdSet[i] != adr) {
                thresholdSet[i] = adr;
                return currentThresholdCount + 1;
            }
        }

        return currentThresholdCount;
    }
}
