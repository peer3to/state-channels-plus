pragma solidity ^0.8.8;

import {DiamondHarness} from "../harness/DiamondHarness.sol";
import {StateChannelManagerInterface} from "../../../contracts/V1/StateChannelManagerInterface.sol";
import {
    RaceConditionBlockHeightTooOld,
    RaceConditionDisputeWindowNotOpen
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/FraudProofTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";
import {_getGenesisBlock} from "../../../contracts/V1/StateChannelDiamondProxy/utils/BlockUtils.sol";

/// WrongGenesis on the routed diamond, judged against the fork's on-chain snapshot. Block one must link to the
/// fork's block zero derived from the genesis. While the on-chain snapshot is the fork's genesis the proof is judged;
/// once a same-fork adoption moved it past genesis the chain no longer holds the genesis, so the proof reverts and
/// slashes nobody.
// test naming: test_<targetFunction>_<property>
contract FraudProofFacetWrongGenesisPastGenesisTest is DiamondHarness {
    StateChannelManagerInterface internal diamond;

    uint256 internal constant ALICE_PK = 0xA11CE;
    uint256 internal constant BOB_PK = 0xB0B;
    uint256 internal constant OUTSIDER_PK = 0xBAD;
    bytes32 internal constant CHANNEL = keccak256("wrong-genesis-past-genesis");

    address internal alice;
    address internal bob;
    address internal outsider;
    StateSnapshot internal genesis;

    function setUp() public {
        diamond = deployDiamond();
        alice = vm.addr(ALICE_PK);
        bob = vm.addr(BOB_PK);
        outsider = vm.addr(OUTSIDER_PK);
        _openChannel(CHANNEL, _pks());
        genesis = diamond.getStateSnapshot(CHANNEL);
    }

    function test_applyFraudProofs_unlinkedBlockOneAtGenesis_slashesAuthor() public {
        _applyWrongGenesis(bob, _blockOne(bytes32(uint256(1))));

        assertTrue(diamond.isParticipantSlashedOnChain(CHANNEL, alice), "unlinked block 1 author slashed");
        assertFalse(diamond.isParticipantSlashedOnChain(CHANNEL, bob), "prover kept");
    }

    // a block 1 linked to block zero is not this branch's fraud: the handler goes on to the origin window, which an
    // opened channel's genesis has none of
    function test_applyFraudProofs_linkedBlockOneAtGenesis_revertsAndSlashesNobody() public {
        vm.expectRevert(abi.encodeWithSelector(RaceConditionDisputeWindowNotOpen.selector, CHANNEL, bytes32(0)));
        _applyWrongGenesis(bob, _blockOne(_blockZeroHash()));

        _assertNobodySlashed();
    }

    function test_applyFraudProofs_unlinkedBlockOnePastGenesis_revertsAndSlashesNobody() public {
        uint256 snapshotHeight = _adoptPastGenesis();

        vm.expectRevert(abi.encodeWithSelector(RaceConditionBlockHeightTooOld.selector, snapshotHeight, 1));
        _applyWrongGenesis(bob, _blockOne(bytes32(uint256(1))));

        _assertNobodySlashed();
    }

    function test_applyFraudProofs_linkedBlockOnePastGenesisFromOutsider_revertsAndSlashesNobody() public {
        uint256 snapshotHeight = _adoptPastGenesis();

        vm.expectRevert(abi.encodeWithSelector(RaceConditionBlockHeightTooOld.selector, snapshotHeight, 1));
        _applyWrongGenesis(outsider, _blockOne(_blockZeroHash()));

        _assertNobodySlashed();
    }

    // any block-1 link, any submitter -> past genesis nobody is ever slashed
    function testFuzz_applyFraudProofs_blockOnePastGenesisNeverSlashes(bytes32 previousBlockHash, bool eligible)
        public
    {
        uint256 snapshotHeight = _adoptPastGenesis();

        vm.expectRevert(abi.encodeWithSelector(RaceConditionBlockHeightTooOld.selector, snapshotHeight, 1));
        _applyWrongGenesis(eligible ? bob : outsider, _blockOne(previousBlockHash));

        _assertNobodySlashed();
    }

    // block zero commits the genesis at height 0, so a snapshot at height 0 is never newer than the genesis: the
    // chain refuses it and keeps judging the fork at genesis, where the honest linked block 1 slashes nobody
    function test_updateStateSnapshotSameFork_snapshotAtHeightZero_refusedAndHonestBlockOneKept() public {
        vm.expectRevert(abi.encodeWithSelector(RaceConditionBlockHeightTooOld.selector, 0, 0));
        _postHeightZeroSnapshot(keccak256("a height 0 state"));
        assertEq(
            keccak256(abi.encode(diamond.getStateSnapshot(CHANNEL))), keccak256(abi.encode(genesis)), "genesis kept"
        );

        vm.expectRevert(abi.encodeWithSelector(RaceConditionDisputeWindowNotOpen.selector, CHANNEL, bytes32(0)));
        _applyWrongGenesis(bob, _blockOne(_blockZeroHash()));

        _assertNobodySlashed();
    }

    // judged in one channel, slashed in the context's -> another channel's block 1 is an invalid proof here
    function test_applyFraudProofs_blockOneOfAnotherChannel_neverSlashesItsAuthorInThisChannel() public {
        bytes32 otherChannel = keccak256("wrong-genesis-other-channel");
        _openChannel(otherChannel, _pks());
        StateSnapshot memory otherGenesis = diamond.getStateSnapshot(otherChannel);
        SignedBlock memory otherBlockOne =
            _makeSignedFirstBlock(ALICE_PK, otherChannel, otherGenesis.forkId, block.timestamp, bytes32(uint256(1)));

        _applyWrongGenesis(bob, otherBlockOne);

        assertFalse(diamond.isParticipantSlashedOnChain(CHANNEL, alice), "author slashed for another channel's block");
        assertTrue(diamond.isParticipantSlashedOnChain(CHANNEL, bob), "invalid prover slashed");
    }

    /// same-fork adoption at height 1 -> the chain snapshot is past the fork's genesis
    function _adoptPastGenesis() internal returns (uint256 snapshotHeight) {
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL, _participants(), _pks());
        diamond.updateStateSnapshotSameFork(CHANNEL, proofs, snapshots, new MessageBlock[](0));
        StateSnapshot memory snapshot = diamond.getStateSnapshot(CHANNEL);
        assertEq(snapshot.forkId, genesis.forkId, "still on the genesis fork");
        assertTrue(keccak256(abi.encode(snapshot)) != keccak256(abi.encode(genesis)), "snapshot moved past genesis");
        snapshotHeight = snapshot.blockHeight;
    }

    /// posts a snapshot at height 0 with `stateMachineStateHash`, committed by a signed block at height 0, as a
    /// same-fork update
    function _postHeightZeroSnapshot(bytes32 stateMachineStateHash) internal {
        StateSnapshot memory blockZeroSnapshot = genesis;
        blockZeroSnapshot.snapshotData.stateMachineStateHash = stateMachineStateHash;
        blockZeroSnapshot.timestamp = genesis.timestamp + 1;

        Block memory blockZero;
        blockZero.transaction.header.channelId = CHANNEL;
        blockZero.transaction.header.participant = alice;
        blockZero.transaction.header.forkId = genesis.forkId;
        blockZero.transaction.header.timestamp = blockZeroSnapshot.timestamp;
        blockZero.previousBlockHash = keccak256(abi.encode(genesis));
        blockZero.stateSnapshotHash = keccak256(abi.encode(blockZeroSnapshot));

        MilestoneProof[] memory proofs = new MilestoneProof[](1);
        proofs[0].blockConfirmations = new BlockConfirmation[](1);
        proofs[0].blockConfirmations[0] = _blockConfirmation(abi.encode(blockZero), _pks());
        StateSnapshot[] memory snapshots = new StateSnapshot[](1);
        snapshots[0] = blockZeroSnapshot;
        diamond.updateStateSnapshotSameFork(CHANNEL, proofs, snapshots, new MessageBlock[](0));
    }

    /// alice's signed block 1 on the genesis fork with `previousBlockHash`
    function _blockOne(bytes32 previousBlockHash) internal view returns (SignedBlock memory) {
        return _makeSignedFirstBlock(ALICE_PK, CHANNEL, genesis.forkId, block.timestamp, previousBlockHash);
    }

    /// the hash of the genesis fork's block zero, which an honest block 1 links to
    function _blockZeroHash() internal view returns (bytes32) {
        return keccak256(abi.encode(_getGenesisBlock(CHANNEL, genesis)));
    }

    function _applyWrongGenesis(address submitter, SignedBlock memory blockOne) internal {
        FraudProof[] memory proofs = new FraudProof[](1);
        proofs[0] = FraudProof({
            proofType: FraudProofType.WrongGenesis,
            slashes: _participantSet(alice),
            encodedProof: abi.encode(WrongGenesisProof({invalidBlock: blockOne, genesisSnapshot: genesis}))
        });
        vm.prank(submitter);
        diamond.applyFraudProofs(proofs, FraudProofVerificationContext({channelId: CHANNEL}));
    }

    function _assertNobodySlashed() internal view {
        assertFalse(diamond.isParticipantSlashedOnChain(CHANNEL, alice), "author slashed");
        assertFalse(diamond.isParticipantSlashedOnChain(CHANNEL, bob), "eligible prover slashed");
        assertFalse(diamond.isParticipantSlashedOnChain(CHANNEL, outsider), "outsider slashed");
    }

    function _pks() internal pure returns (uint256[] memory pks) {
        pks = new uint256[](2);
        pks[0] = ALICE_PK;
        pks[1] = BOB_PK;
    }

    function _participantSet(address participant) internal pure returns (address[] memory set) {
        set = new address[](1);
        set[0] = participant;
    }

    function _participants() internal view returns (address[] memory participants) {
        participants = new address[](2);
        participants[0] = alice;
        participants[1] = bob;
    }
}
