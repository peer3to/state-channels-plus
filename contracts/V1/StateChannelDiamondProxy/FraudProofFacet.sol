pragma solidity ^0.8.8;

import "./StateChannelCommon.sol";
import "./Errors.sol";
import "../types/FraudProofTypes.sol";
import "./UtilityFacet.sol";
import "./StateProofFacet.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

contract FraudProofFacet is StateChannelCommon {
    //This is a bit inefficient, since public/external functions always do a deep copy unlike internal/private that pas by reference, but this shares the context
    function applyFraudProofs(
        FraudProof[] memory fraudProofs,
        FraudProofVerificationContext memory fraudProofVerificationContext
    ) public {
        FraudProof[] memory proofs = fraudProofs;
        for (uint256 i = 0; i < proofs.length; i++) {
            if (proofs[i].proofType == FraudProofType.ConflictingFinalHistories) {
                // one proof slashes a set of addresses
                _applyConflictingFinalHistories(proofs[i], fraudProofVerificationContext.channelId);
            } else if (!_isParticipantSlashedOnChain(fraudProofVerificationContext.channelId, proofs[i].participant)) {
                address slashedParticipant = runFraudProof(proofs[i], fraudProofVerificationContext);
                if (slashedParticipant == address(0) || slashedParticipant != proofs[i].participant) {
                    // slash the disputer
                    slashedParticipant = msg.sender;
                }
                // if in (participants || pendingParticipants) && !slashedOnChain
                if (_canParticipateInDisputesNow(fraudProofVerificationContext.channelId, slashedParticipant)) {
                    addOnChainSlashedParticipant(fraudProofVerificationContext.channelId, slashedParticipant);
                }
            }
        }
    }

    function runFraudProof(
        FraudProof memory fraudProof,
        FraudProofVerificationContext memory fraudProofVerificationContext
    ) public returns (address) {
        return _getHandle(fraudProof.proofType)(fraudProof, fraudProofVerificationContext);
    }

    /// Whether replaying `_block` on its previous state rebuilds the snapshot the block commits to,
    /// as clients build it. Shared by the invalid-transition fraud proof and the timeout refutation.
    function isBlockReplayValid(
        Block memory _block,
        StateSnapshot memory previousStateSnapshot,
        bytes memory previousStateStateMachineState
    ) public returns (bool) {
        (bool isSuccess, bytes memory encodedModifiedState, Message[] memory outboundMessages) = StateChannelManagerInterface(
                address(this)
            )
            .executeStateTransition(
                _block.transaction.header.channelId, previousStateStateMachineState, _block.transaction
            );
        if (!isSuccess) {
            return false;
        }

        SnapshotData memory newSnapshotData = previousStateSnapshot.snapshotData;
        if (outboundMessages.length > 0) {
            for (uint256 i = 0; i < outboundMessages.length; i++) {
                newSnapshotData.totalWithdrawals = stateMachineImplementation.addBalance(
                    newSnapshotData.totalWithdrawals, outboundMessages[i].balance
                );
            }

            newSnapshotData.latestOutboundMessageBlockHeight += 1;

            MessageBlock memory outboundMessageBlock;
            outboundMessageBlock.previousBlockHash = newSnapshotData.latestOutboundMessageBlockHash;
            outboundMessageBlock.blockHeight = newSnapshotData.latestOutboundMessageBlockHeight;
            outboundMessageBlock.messages = outboundMessages;
            outboundMessageBlock.totalBalance = newSnapshotData.totalWithdrawals;
            outboundMessageBlock.timestamp = _block.transaction.header.timestamp;
            newSnapshotData.latestOutboundMessageBlockHash = keccak256(abi.encode(outboundMessageBlock));
        }

        if (_block.messageBlocks.length > 0) {
            for (uint256 i = 0; i < _block.messageBlocks.length; i++) {
                if (_block.messageBlocks[i].previousBlockHash != newSnapshotData.latestInboundMessageBlockHash) {
                    return false;
                }
                uint256 expectedInboundHeight = newSnapshotData.latestInboundMessageBlockHeight + 1;
                if (_block.messageBlocks[i].blockHeight != expectedInboundHeight) {
                    return false;
                }
                newSnapshotData.latestInboundMessageBlockHeight = expectedInboundHeight;
                newSnapshotData.latestInboundMessageBlockHash = keccak256(abi.encode(_block.messageBlocks[i]));
            }
            // executeStateTransition left the transitioned state loaded
            newSnapshotData.totalDeposits =
                _applyInboundMessages(encodedModifiedState, _block.messageBlocks, newSnapshotData.totalDeposits);
            encodedModifiedState = stateMachineImplementation.getState();
        }

        newSnapshotData.stateMachineStateHash = keccak256(encodedModifiedState);
        newSnapshotData.participants = stateMachineImplementation.getParticipants();

        StateSnapshot memory newStateSnapshot = StateSnapshot({
            snapshotData: newSnapshotData,
            forkId: previousStateSnapshot.forkId,
            // a first block's snapshot keeps the genesis height 0, as clients build it
            blockHeight: _block.transaction.header.transactionCnt == 0 ? 0 : previousStateSnapshot.blockHeight + 1,
            timestamp: _block.transaction.header.timestamp
        });
        return _block.stateSnapshotHash == keccak256(abi.encode(newStateSnapshot));
    }

    /**
     * The conflicting-final-histories proof (`StateProofFacet.isConflictingFinalHistories`) slashes its whole slash
     * set; a proof that does not hold slashes the sender, as any other fraud proof. A repeat, whose listed `slashes`
     * are all slashed on chain, is skipped before it is judged, as a proof of a slashed participant is; a proof that
     * lists none is judged. The proof's `participant` is not read.
     */
    function _applyConflictingFinalHistories(FraudProof memory fraudProof, bytes32 channelId) internal {
        ConflictingFinalHistoriesProof memory proof =
            abi.decode(fraudProof.encodedProof, (ConflictingFinalHistoriesProof));
        if (proof.slashes.length != 0 && _areAllSlashedOnChain(channelId, proof.slashes)) return;
        (bool isFraud, address[] memory slashes) = abi.decode(
            _delegatecall(
                stateProofFacetAddress, abi.encodeCall(StateProofFacet.isConflictingFinalHistories, (channelId, proof))
            ),
            (bool, address[])
        );
        if (!isFraud) {
            if (_canParticipateInDisputesNow(channelId, msg.sender)) {
                addOnChainSlashedParticipant(channelId, msg.sender);
            }
            return;
        }
        // as a final-history kill slashes its set (`DisputeFraudProofFacet.applyDisputeFraudProofs`)
        for (uint256 i = 0; i < slashes.length; i++) {
            addOnChainSlashedParticipant(channelId, slashes[i]);
        }
    }

    function _areAllSlashedOnChain(bytes32 channelId, address[] memory participants) internal view returns (bool) {
        for (uint256 i = 0; i < participants.length; i++) {
            if (!_isParticipantSlashedOnChain(channelId, participants[i])) return false;
        }
        return true;
    }

    function _getHandle(FraudProofType proofType)
        internal
        pure
        returns (function(FraudProof memory, FraudProofVerificationContext memory) internal returns (address))
    {
        if (proofType == FraudProofType.BlockDoubleSign) return _handleBlockDoubleSign;
        if (proofType == FraudProofType.BlockInvalidStateTransition) return _handleBlockInvalidStateTransition;
        if (proofType == FraudProofType.WrongGenesis) return _handleWrongGenesis;
        if (proofType == FraudProofType.InvalidTimestamp) return _handleInvalidTimestamp;
        if (proofType == FraudProofType.ForgedInboundMessageBlock) return _handleForgedInboundMessageBlock;
        return _handleInvalidFraudProofType;
    }

    function _valid(address adr) internal pure returns (address) {
        return adr;
    }

    function _invalid() internal pure returns (address) {
        return address(0);
    }

    function _handleInvalidFraudProofType(FraudProof memory, FraudProofVerificationContext memory)
        internal
        pure
        returns (address)
    {
        return _invalid();
    }

    // ******************************* FRAUD PROOF IMPLEMENTATION *******************************

    // ------------------------------- Block Fraud Proofs ---------------------------------------
    function _handleBlockDoubleSign(
        FraudProof memory fraudProof,
        FraudProofVerificationContext memory fraudProofVerificationContext
    ) internal view returns (address) {
        BlockDoubleSignProof memory blockDoubleSignProof = abi.decode(fraudProof.encodedProof, (BlockDoubleSignProof));

        Block memory block1 = abi.decode(blockDoubleSignProof.block1.encodedBlock, (Block));
        Block memory block2 = abi.decode(blockDoubleSignProof.block2.encodedBlock, (Block));

        if (
            fraudProofVerificationContext.channelId != block1.transaction.header.channelId
                || fraudProofVerificationContext.channelId != block2.transaction.header.channelId
        ) {
            return _invalid();
        }

        if (!(block1.transaction.header.forkId == block2.transaction.header.forkId
                    && block1.transaction.header.transactionCnt == block2.transaction.header.transactionCnt
                    && keccak256(abi.encode(block1)) != keccak256(abi.encode(block2)))) {
            return _invalid();
        }

        (address signer1,) = UtilityFacet(utilityFacetAddress)
            .retrieveSignerAddress(blockDoubleSignProof.block1.encodedBlock, blockDoubleSignProof.block1.signature);
        (address signer2,) = UtilityFacet(utilityFacetAddress)
            .retrieveSignerAddress(blockDoubleSignProof.block2.encodedBlock, blockDoubleSignProof.block2.signature);
        if (signer1 != signer2) {
            return _invalid();
        }
        return _valid(signer1);
    }

    function _handleBlockInvalidStateTransition(
        FraudProof memory fraudProof,
        FraudProofVerificationContext memory fraudProofVerificationContext
    ) internal returns (address) {
        BlockInvalidStateTransitionProof memory
            blockInvalidSTProof = abi.decode(fraudProof.encodedProof, (BlockInvalidStateTransitionProof));
        Block memory fraudBlock = abi.decode(blockInvalidSTProof.invalidBlock.encodedBlock, (Block));
        StateSnapshot memory previousStateSnapshot = blockInvalidSTProof.previousBlockStateSnapshot;
        bytes memory previousStateStateMachineState = blockInvalidSTProof.previousStateStateMachineState;

        (address signer,) = UtilityFacet(utilityFacetAddress)
            .retrieveSignerAddress(
                blockInvalidSTProof.invalidBlock.encodedBlock, blockInvalidSTProof.invalidBlock.signature
            );

        if (fraudProofVerificationContext.channelId != fraudBlock.transaction.header.channelId) {
            return _invalid();
        }

        if (fraudBlock.transaction.header.transactionCnt == 0) {
            if (fraudBlock.previousBlockHash != keccak256(abi.encode(previousStateSnapshot))) return _invalid();
            if (previousStateSnapshot.snapshotData.stateMachineStateHash != keccak256(previousStateStateMachineState)) {
                return _invalid();
            }
        } else {
            Block memory previousBlock = abi.decode(blockInvalidSTProof.previousBlock.encodedBlock, (Block));
            // Hashing canonical encoded bytes is equivalent to hashing the decoded block.
            if (fraudBlock.previousBlockHash != keccak256(blockInvalidSTProof.previousBlock.encodedBlock)) {
                return _invalid();
            }

            if (
                previousStateSnapshot.snapshotData.stateMachineStateHash != keccak256(previousStateStateMachineState)
                    || previousBlock.stateSnapshotHash != keccak256(abi.encode(previousStateSnapshot))
            ) {
                return _invalid();
            }
        }

        // fork verdict only after the snapshot is bound to the signed block -> unlinked evidence never slashes
        if (previousStateSnapshot.forkId != fraudBlock.transaction.header.forkId) return _valid(signer);

        if (isBlockReplayValid(fraudBlock, previousStateSnapshot, previousStateStateMachineState)) {
            return _invalid();
        } // valid state transition

        return _valid(signer);
    }

    function _handleInvalidTimestamp(
        FraudProof memory fraudProof,
        FraudProofVerificationContext memory fraudProofVerificationContext
    ) internal view returns (address) {
        InvalidTimestampProof memory proof = abi.decode(fraudProof.encodedProof, (InvalidTimestampProof));

        if (!_hasInvalidTimestamp(proof)) return _invalid();

        Block memory fraudBlock = abi.decode(proof.invalidBlock.encodedBlock, (Block));
        if (fraudProofVerificationContext.channelId != fraudBlock.transaction.header.channelId) {
            return _invalid();
        }
        return _valid(fraudBlock.transaction.header.participant);
    }

    function _hasInvalidTimestamp(InvalidTimestampProof memory proof) internal view returns (bool) {
        if (!_isBlockAuthentic(proof.invalidBlock)) return false;
        Block memory fraudBlock = abi.decode(proof.invalidBlock.encodedBlock, (Block));
        uint256 fraudTimestamp = fraudBlock.transaction.header.timestamp;
        uint256 p2pTime = _getP2pTime();

        if (fraudBlock.transaction.header.transactionCnt == 0) {
            if (fraudBlock.previousBlockHash != keccak256(abi.encode(proof.previousStateSnapshot))) {
                return false;
            }
            uint256 prevSnapshotTimestamp = proof.previousStateSnapshot.timestamp;
            (bool ok, uint256 maxValidTimestamp) = Math.tryAdd(prevSnapshotTimestamp, _getEvidenceTime() + p2pTime);
            return fraudTimestamp < prevSnapshotTimestamp || (ok && fraudTimestamp > maxValidTimestamp);
        }

        if (!_isBlockAuthentic(proof.previousBlock)) return false;
        Block memory previousBlock = abi.decode(proof.previousBlock.encodedBlock, (Block));
        if (fraudBlock.previousBlockHash != keccak256(abi.encode(previousBlock))) return false;

        // forfeit-of-extra-time: if author signed the previous block, they can't claim extra p2p time
        bool hasForfeited = false;
        if (proof.participantSignatureOnPreviousBlock.length > 0) {
            (address signerAddr, bool isValid) = UtilityFacet(utilityFacetAddress)
                .retrieveSignerAddress(abi.encode(previousBlock), proof.participantSignatureOnPreviousBlock);
            hasForfeited = isValid && signerAddr == fraudBlock.transaction.header.participant;
        }

        uint256 relevantTimestamp = previousBlock.transaction.header.timestamp;
        if (!hasForfeited) {
            (bool found, bytes32 commitment) = _getBlockCallDataCommitment(
                fraudBlock.transaction.header.channelId,
                fraudBlock.transaction.header.forkId,
                previousBlock.transaction.header.transactionCnt,
                previousBlock.transaction.header.participant
            );
            if (found) {
                if (proof.previousBlockOnChainTimestamp == 0) return false;
                bytes32 expectedCommitment =
                    keccak256(abi.encode(proof.previousBlock, proof.previousBlockOnChainTimestamp));
                if (commitment != expectedCommitment) return false;
                relevantTimestamp = proof.previousBlockOnChainTimestamp;
            }
        }

        (bool ok, uint256 maxValidTimestamp) = Math.tryAdd(relevantTimestamp, p2pTime);
        return fraudTimestamp < previousBlock.transaction.header.timestamp || (ok && fraudTimestamp > maxValidTimestamp);
    }

    function hasInvalidTimestamp(InvalidTimestampProof memory proof) public view returns (bool) {
        return _hasInvalidTimestamp(proof);
    }

    function _handleWrongGenesis(
        FraudProof memory fraudProof,
        FraudProofVerificationContext memory fraudProofVerificationContext
    ) internal view returns (address) {
        WrongGenesisProof memory proof = abi.decode(fraudProof.encodedProof, (WrongGenesisProof));
        SignedBlock memory signedBlock = proof.invalidBlock;
        if (!_isBlockAuthentic(signedBlock)) return _invalid();
        Block memory _block = abi.decode(signedBlock.encodedBlock, (Block));
        if (_block.transaction.header.transactionCnt != 0) return _invalid();

        bytes32 channelId = _block.transaction.header.channelId;
        // judged in one channel, slashed in the context's: another channel's block proves nothing here
        if (channelId != fraudProofVerificationContext.channelId) return _invalid();
        bytes32 forkId = _block.transaction.header.forkId;
        address blockAuthor = _block.transaction.header.participant;
        StateSnapshot memory correctGenesisSnapshot = proof.genesisSnapshot;
        bytes32 originForkId = correctGenesisSnapshot.snapshotData.originForkId;
        StateSnapshot memory onChainSnapshot = _getStateSnapshot(channelId);

        if (onChainSnapshot.forkId == forkId) {
            // past genesis on its fork the chain no longer holds the genesis to judge block 0 against -> revert,
            // never slash the prover
            require(
                UtilityFacet(utilityFacetAddress).isGenesisSnapshotWithoutTimeCheck(onChainSnapshot),
                RaceConditionBlockHeightTooOld(onChainSnapshot.blockHeight, _block.transaction.header.transactionCnt)
            );
            if (_block.previousBlockHash != keccak256(abi.encode(onChainSnapshot))) return _valid(blockAuthor);
        }

        // not onChainSnapshot -> need dispute window
        if (!_isGenesisSnapshotDataLinkedToFork(forkId, correctGenesisSnapshot.snapshotData)) return _invalid();
        DisputeData storage _disputeData = disputeData[channelId];
        DisputeWindow storage disputeWindow =
            _disputeData.disputeWindowMap[correctGenesisSnapshot.snapshotData.originForkId];
        // The submitter picks originForkId, so it may name a fork with no window at all.
        // Say that, instead of reporting the zero kill-period deadline of a window that
        // never existed as if the period were simply not over yet.
        require(_isDisputeWidnowCreated(disputeWindow), RaceConditionDisputeWindowNotOpen(channelId, originForkId));
        (bool isExpired, uint256 killPeriodEnd) = _isKillPeriodExpired(disputeWindow, _getEvidenceTime());
        require(isExpired, RaceConditionDisputeKillPeriodNotExpired(killPeriodEnd, block.timestamp));
        (bool isAvailable, uint256 timestamp) = _getGenesisTimestamp(channelId, originForkId, forkId);
        require(isAvailable, RaceConditionGenesisTimestampNotAvailable(channelId, originForkId, forkId));
        if (timestamp != correctGenesisSnapshot.timestamp) return _invalid();
        if (!UtilityFacet(utilityFacetAddress).isGenesisSnapshotWithoutTimeCheck(correctGenesisSnapshot)) {
            return _invalid();
        }
        if (_block.previousBlockHash != keccak256(abi.encode(correctGenesisSnapshot))) return _valid(blockAuthor);
        return _invalid();
    }

    function _handleForgedInboundMessageBlock(
        FraudProof memory fraudProof,
        FraudProofVerificationContext memory fraudProofVerificationContext
    ) internal view returns (address) {
        ForgedInboundMessageBlockProof memory proof =
            abi.decode(fraudProof.encodedProof, (ForgedInboundMessageBlockProof));

        if (!_isBlockAuthentic(proof.invalidBlock)) return _invalid();

        Block memory fraudBlock = abi.decode(proof.invalidBlock.encodedBlock, (Block));
        if (fraudBlock.transaction.header.channelId != fraudProofVerificationContext.channelId) {
            return _invalid();
        }

        bytes32 messageBlockHash = keccak256(abi.encode(proof.forgedInboundMessageBlock));
        bool isIncluded = false;
        for (uint256 i = 0; i < fraudBlock.messageBlocks.length; i++) {
            if (keccak256(abi.encode(fraudBlock.messageBlocks[i])) == messageBlockHash) {
                isIncluded = true;
                break;
            }
        }
        if (!isIncluded) {
            return _invalid();
        }

        // at or below the snapshot's inbound head the block may be pruned history -> revert, never slash the prover
        uint256 snapshotHeight =
            stateSnapshots[fraudProofVerificationContext.channelId].snapshotData.latestInboundMessageBlockHeight;
        uint256 forgedHeight = proof.forgedInboundMessageBlock.blockHeight;
        require(forgedHeight > snapshotHeight, RaceConditionBlockHeightTooOld(snapshotHeight, forgedHeight));
        if (!_isUncommittedInboundMessageBlock(
                fraudProofVerificationContext.channelId, proof.forgedInboundMessageBlock
            )) {
            return _invalid();
        }

        return _valid(fraudBlock.transaction.header.participant); // true, since block is authentic
    }
}
