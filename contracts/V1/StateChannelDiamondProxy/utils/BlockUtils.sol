pragma solidity ^0.8.8;

import "../../types/DisputeTypes.sol";
import "../Errors.sol";
import "./GeneralUtils.sol";
import "../UtilityFacetInterface.sol";

// decode gas budget = worst canonical shape + 25% (solc 0.8.34 via-IR); recheck on compiler change
uint256 constant DECODE_GAS_BASE = 15_000;
uint256 constant DECODE_GAS_PER_WORD = 400;
uint256 constant DECODE_GAS_QUAD_DIVISOR = 25;

/// decode within the length budget; false = not a canonical block that fits it.
/// an under-funded decode reverts `ErrorBlockDecodeOutOfGas` -> gas never picks the verdict
function _tryDecodeBlock(UtilityFacetInterface decoder, bytes memory encodedBlock)
    view
    returns (bool decoded, Block memory blockData)
{
    uint256 gasBefore = gasleft();
    try decoder.decodeBlock{gas: _decodeGasBudget(encodedBlock.length)}(encodedBlock) returns (
        Block memory decodedBlock
    ) {
        return (true, decodedBlock);
    } catch {
        if (gasleft() <= gasBefore / 64) revert ErrorBlockDecodeOutOfGas();
    }
}

function _decodeGasBudget(uint256 length) pure returns (uint256) {
    uint256 words = (length + 31) / 32;
    return DECODE_GAS_BASE + words * DECODE_GAS_PER_WORD + words * words / DECODE_GAS_QUAD_DIVISOR;
}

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

function _isGenesisSnapshotWithoutTimeCheck(StateSnapshot memory snapshot) pure returns (bool) {
    return snapshot.forkId == keccak256(abi.encode(snapshot.snapshotData)) && snapshot.blockHeight == 0;
}

function _isSnapshotNewer(StateSnapshot memory newSnapshot, StateSnapshot memory currentSnapshot) pure returns (bool) {
    // block zero commits the genesis at height 0: every produced block's snapshot is above it
    return newSnapshot.blockHeight > currentSnapshot.blockHeight;
}
