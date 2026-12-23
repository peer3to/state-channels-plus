pragma solidity ^0.8.8;

import "../../types/DisputeTypes.sol";
import "../Errors.sol";
import "./GeneralUtils.sol";

function _getBlockHeight(Block memory _block) pure returns (uint256) {
    return _block.transaction.header.transactionCnt;
}

function _getBlockInboundHeight(Block memory _block) pure returns (uint256) {
    return _block.inboundHeight;
}

/// Progress pair A `(inboundA, heightA)` is above pair B: inbound height first, then block height.
function _isPairAbove(uint256 inboundA, uint256 heightA, uint256 inboundB, uint256 heightB) pure returns (bool) {
    return inboundA > inboundB || (inboundA == inboundB && heightA > heightB);
}

/// Block A's progress pair is above block B's.
function _isBlockAbove(Block memory a, Block memory b) pure returns (bool) {
    return _isPairAbove(_getBlockInboundHeight(a), _getBlockHeight(a), _getBlockInboundHeight(b), _getBlockHeight(b));
}

/// Block zero of the fork whose genesis snapshot is `genesis`: the one deterministic, implicitly final block every fork
/// starts with. It commits to the genesis and carries its timestamp and inbound height; it has no author, body or
/// message blocks, and no previous block. In a proof its confirmation carries no signature at all. The first produced
/// block is block one and links to it by hash.
function _getGenesisBlock(bytes32 channelId, StateSnapshot memory genesis) pure returns (Block memory genesisBlock) {
    genesisBlock.transaction.header = TransactionHeader(channelId, address(0), genesis.forkId, 0, genesis.timestamp);
    genesisBlock.stateSnapshotHash = keccak256(abi.encode(genesis));
    genesisBlock.inboundHeight = genesis.snapshotData.latestInboundMessageBlockHeight;
}

/// `confirmation` is block zero of the fork whose genesis snapshot is `genesis`, without any signature.
function _isGenesisBlockConfirmation(
    bytes32 channelId,
    BlockConfirmation memory confirmation,
    StateSnapshot memory genesis
) pure returns (bool) {
    return confirmation.signedBlock.signature.length == 0 && confirmation.signatures.length == 0
        && keccak256(confirmation.signedBlock.encodedBlock)
            == keccak256(abi.encode(_getGenesisBlock(channelId, genesis)));
}

function _getBlockChannel(Block memory _block) pure returns (bytes32) {
    return _block.transaction.header.channelId;
}

function _getBlockFork(Block memory _block) pure returns (bytes32) {
    return _block.transaction.header.forkId;
}

function _getBlockAuthor(Block memory _block) pure returns (address) {
    return _block.transaction.header.participant;
}

function _getBlockHash(Block memory blockData) pure returns (bytes32) {
    return keccak256(abi.encode(blockData));
}

function _areBlocksSameFork(Block memory _block1, Block memory _block2) pure returns (bool) {
    return _getBlockFork(_block1) == _getBlockFork(_block2);
}

function _areBlocksSameChannel(Block memory _block1, Block memory _block2) pure returns (bool) {
    return _getBlockChannel(_block1) == _getBlockChannel(_block2);
}

function _doesBlockCommitToSnapshot(Block memory _block, StateSnapshot memory snapshot) pure returns (bool) {
    return _block.stateSnapshotHash == keccak256(abi.encode(snapshot));
}

function _isBlockAuthorParticipant(
    Block memory _block,
    StateSnapshot memory previousSnapshot,
    StateSnapshot memory resultingSnapshot
) pure returns (bool) {
    address author = _getBlockAuthor(_block);
    if (_isAddressInArray(previousSnapshot.snapshotData.participants, author)) {
        return true;
    }

    if (
        resultingSnapshot.blockHeight == _getBlockHeight(_block) && resultingSnapshot.forkId == _getBlockFork(_block)
            && _isAddressInArray(resultingSnapshot.snapshotData.participants, author)
    ) {
        return true;
    }
    return false;
}
