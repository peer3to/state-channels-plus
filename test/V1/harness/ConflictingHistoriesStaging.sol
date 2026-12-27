// @spec-test-coverage-ignore: shared Foundry staging for the conflicting-histories fraud proof on a deployed diamond, exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {DiamondHarness} from "./DiamondHarness.sol";
import {StateChannelManagerInterface} from "../../../contracts/V1/StateChannelManagerInterface.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/FraudProofTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// A deployed diamond with an open channel of A, B, C and D and two histories on its genesis fork that diverge after a
/// common block P at height 10, which all four signed:
/// - history 1: 11 by A co-signed by C, 12 by C, 13 by B
/// - history 2: 11' by A, 12' by B
/// A signs both blocks at height 11; B signs no block at that height but supports both histories through the linked
/// later blocks 13 and 12'. C supports history 1 only, D signed only the common block P. No dispute exists.
abstract contract ConflictingHistoriesStaging is DiamondHarness {
    uint256 internal constant A_KEY = 0xA11CE;
    uint256 internal constant B_KEY = 0xB0B;
    uint256 internal constant C_KEY = 0xC0FFEE;
    uint256 internal constant D_KEY = 0xDA7E;
    bytes32 internal constant HISTORY_CHANNEL = keccak256("conflicting-histories-channel");
    bytes32 internal constant OTHER_CHANNEL = keccak256("conflicting-histories-other-channel");

    StateChannelManagerInterface internal diamond;
    address internal a = vm.addr(A_KEY);
    address internal b = vm.addr(B_KEY);
    address internal c = vm.addr(C_KEY);
    address internal d = vm.addr(D_KEY);

    function _stageChannels() internal {
        vm.warp(1_000_000);
        diamond = deployDiamond();
        _openChannel(HISTORY_CHANNEL, _allKeys());
        _openChannel(OTHER_CHANNEL, _allKeys());
    }

    /// the two conflicting histories on `channelId`'s genesis fork
    function _conflictingHistories(bytes32 channelId) internal view returns (ConflictingHistoriesProof memory proof) {
        bytes32 forkId = diamond.getStateSnapshot(channelId).forkId;
        bytes32 commonHash = _hashOf(_commonBlock(channelId));

        proof.historyA = new BlockConfirmation[](3);
        proof.historyA[0] = _confirmed(channelId, forkId, 11, commonHash, "history 1", _keys(A_KEY, C_KEY));
        proof.historyA[1] = _confirmed(channelId, forkId, 12, _hashOf(proof.historyA[0]), "history 1", _keys(C_KEY));
        proof.historyA[2] = _confirmed(channelId, forkId, 13, _hashOf(proof.historyA[1]), "history 1", _keys(B_KEY));

        proof.historyB = new BlockConfirmation[](2);
        proof.historyB[0] = _confirmed(channelId, forkId, 11, commonHash, "history 2", _keys(A_KEY));
        proof.historyB[1] = _confirmed(channelId, forkId, 12, _hashOf(proof.historyB[0]), "history 2", _keys(B_KEY));
    }

    /// the common block P at height 10 that A, B, C and D signed
    function _commonBlock(bytes32 channelId) internal view returns (BlockConfirmation memory) {
        bytes32 forkId = diamond.getStateSnapshot(channelId).forkId;
        return _confirmed(channelId, forkId, 10, keccak256("block 9"), "common", _allKeys());
    }

    /// both histories of `proof` with the common block P in front of them
    function _fromTheCommonBlock(ConflictingHistoriesProof memory proof, bytes32 channelId)
        internal
        view
        returns (ConflictingHistoriesProof memory extended)
    {
        extended.historyA = _prepended(_commonBlock(channelId), proof.historyA);
        extended.historyB = _prepended(_commonBlock(channelId), proof.historyB);
    }

    function _conflictingHistoriesProof(ConflictingHistoriesProof memory proof, address[] memory slashes)
        internal
        pure
        returns (FraudProof memory)
    {
        return FraudProof({
            proofType: FraudProofType.ConflictingHistories, slashes: slashes, encodedProof: abi.encode(proof)
        });
    }

    /// `submitter` applies `fraudProof` in `channelId`'s context
    function _applyIn(bytes32 channelId, address submitter, FraudProof memory fraudProof) internal {
        FraudProof[] memory proofs = new FraudProof[](1);
        proofs[0] = fraudProof;
        vm.prank(submitter);
        diamond.applyFraudProofs(proofs, FraudProofVerificationContext({channelId: channelId}));
    }

    function _isSlashedIn(bytes32 channelId, address participant) internal view returns (bool) {
        return diamond.isParticipantSlashedOnChain(channelId, participant);
    }

    /// `actual` holds exactly the addresses of `expected`, in any order
    function _assertSameSet(address[] memory actual, address[] memory expected, string memory message) internal pure {
        assertEq(actual.length, expected.length, message);
        for (uint256 i = 0; i < expected.length; i++) {
            bool isFound;
            for (uint256 j = 0; j < actual.length; j++) {
                if (actual[j] == expected[i]) isFound = true;
            }
            assertTrue(isFound, message);
        }
    }

    /// the refused proof slashed its sender D and nobody else
    function _assertOnlyTheSenderSlashed() internal view {
        assertTrue(_isSlashedIn(HISTORY_CHANNEL, d), "the sender is slashed");
        assertFalse(_isSlashedIn(HISTORY_CHANNEL, a), "A is not slashed by the refused proof");
        assertFalse(_isSlashedIn(HISTORY_CHANNEL, b), "B is not slashed by the refused proof");
        assertFalse(_isSlashedIn(HISTORY_CHANNEL, c), "C is not slashed");
    }

    function _addresses(address first, address second) internal pure returns (address[] memory set) {
        set = new address[](2);
        set[0] = first;
        set[1] = second;
    }

    function _addresses(address first, address second, address third) internal pure returns (address[] memory set) {
        set = new address[](3);
        set[0] = first;
        set[1] = second;
        set[2] = third;
    }

    function _address(address first) internal pure returns (address[] memory set) {
        set = new address[](1);
        set[0] = first;
    }

    // ---- private ----

    /// the block at `height` of branch `branch` authored by `keys[0]` and co-signed by the rest
    function _confirmed(
        bytes32 channelId,
        bytes32 forkId,
        uint256 height,
        bytes32 previousHash,
        bytes memory branch,
        uint256[] memory keys
    ) private view returns (BlockConfirmation memory) {
        Block memory historyBlock;
        historyBlock.transaction.header.channelId = channelId;
        historyBlock.transaction.header.participant = vm.addr(keys[0]);
        historyBlock.transaction.header.forkId = forkId;
        historyBlock.transaction.header.transactionCnt = height;
        historyBlock.transaction.header.timestamp = block.timestamp + height;
        historyBlock.transaction.body.data = branch;
        historyBlock.previousBlockHash = previousHash;
        historyBlock.stateSnapshotHash = keccak256(abi.encode(branch, height));
        return _blockConfirmation(abi.encode(historyBlock), keys);
    }

    function _prepended(BlockConfirmation memory first, BlockConfirmation[] memory rest)
        private
        pure
        returns (BlockConfirmation[] memory run)
    {
        run = new BlockConfirmation[](rest.length + 1);
        run[0] = first;
        for (uint256 i = 0; i < rest.length; i++) {
            run[i + 1] = rest[i];
        }
    }

    function _hashOf(BlockConfirmation memory confirmation) private pure returns (bytes32) {
        return keccak256(confirmation.signedBlock.encodedBlock);
    }

    function _allKeys() private pure returns (uint256[] memory keys) {
        keys = new uint256[](4);
        keys[0] = A_KEY;
        keys[1] = B_KEY;
        keys[2] = C_KEY;
        keys[3] = D_KEY;
    }

    function _keys(uint256 first) private pure returns (uint256[] memory keys) {
        keys = new uint256[](1);
        keys[0] = first;
    }

    function _keys(uint256 first, uint256 second) private pure returns (uint256[] memory keys) {
        keys = new uint256[](2);
        keys[0] = first;
        keys[1] = second;
    }
}
