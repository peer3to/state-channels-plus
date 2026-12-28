pragma solidity ^0.8.8;

import {DisputeLifecycleStaging} from "../harness/DisputeLifecycleStaging.sol";
import {
    ErrorCantParticipateInDispute,
    ErrorDisputeThrottled,
    ErrorDisputerNotMsgSender,
    ErrorSelfRemovalNotDisputer,
    RaceConditionDisputeEvidencePeriodExpired,
    RaceConditionDisputeInboundNotLatest,
    RaceConditionDisputeTimeoutNotMinTimestamp,
    RaceConditionOnChainSlashes
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import {DisputeVerificationFacet} from "../../../contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol";
import {LocalDisputeExecutor} from "../../../contracts/V1/StateChannelDiamondProxy/LocalDisputeExecutor.sol";
import {StateProofFacet} from "../../../contracts/V1/StateChannelDiamondProxy/StateProofFacet.sol";
import {UtilityFacet} from "../../../contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol";
import {MathState} from "../../../contracts/V1/examples/MathStateMachine/MathStateMachine.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/FraudProofTypes.sol";

/// The upload of a dispute the whole threshold {A, B, C, D} signed, next to ordinary uploads of the same fork.
// test naming: test_<behavior>
contract DisputeFinalUploadTest is DisputeLifecycleStaging {
    uint256 internal constant E_KEY = 0xE121;

    PostedBlockBase internal genesisBase;
    bytes32 internal forkId;

    function setUp() public {
        genesisBase = _openMathChannel();
        vm.warp(1_000_000);
        forkId = genesisBase.latestStateSnapshot.forkId;
    }

    // ---- finality ----

    function test_aDisputeWithEveryRequiredSignatureFinalizesWithoutAWindow() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        _uploadFrom(A_KEY, A_KEY, dispute, _othersThan(A_KEY));
        assertEq(_reducedForkOf(forkId), dispute.outputSnapshotDataHash, "its output is the result");
    }

    function test_aFinalDisputeOverridesAConflictingOrdinaryDisputeInTheWindow() public {
        _uploadFrom(B_KEY, B_KEY, _leaveOf(B_KEY, "another outcome"), new uint256[](0));
        assertEq(_reducedForkOf(forkId), bytes32(0), "premise: the window is open");
        vm.warp(block.timestamp + 1);
        Dispute memory last = _leaveOf(A_KEY, "the outcome");
        _uploadFrom(A_KEY, A_KEY, last, _othersThan(A_KEY));
        assertEq(_reducedForkOf(forkId), last.outputSnapshotDataHash, "the final output wins");
    }

    function test_aDisputeWithOneSignatureMissingIsOrdinary() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        _uploadFrom(A_KEY, A_KEY, dispute, _keys(B_KEY, C_KEY));
        assertEq(_reducedForkOf(forkId), bytes32(0), "no result");
        assertTrue(_isDisputeSurviving(diamond, dispute), "it is evidence in the window");
    }

    function test_aSecondFinalDisputeWithTheSameOutputIsRefused() public {
        Dispute memory first = _leaveOf(A_KEY, "the outcome");
        Dispute memory second = _leaveOf(B_KEY, "the outcome");
        _uploadFrom(A_KEY, A_KEY, first, _othersThan(A_KEY));
        _expectClosed();
        _uploadFrom(B_KEY, B_KEY, second, _othersThan(B_KEY));
        assertEq(_reducedForkOf(forkId), first.outputSnapshotDataHash, "the first one settles the fork");
    }

    function test_aSecondCopyOfAFinalDisputeIsRefused() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        _uploadFrom(A_KEY, A_KEY, dispute, _othersThan(A_KEY));
        _expectClosed();
        _uploadFrom(B_KEY, A_KEY, dispute, _othersThan(A_KEY));
    }

    function test_aFraudProofAndAFinalDisputeWithoutTheSlashedSignatureFinalizeInOneTransaction() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        dispute.input.onChainSlashes = _toSet(vm.addr(D_KEY));
        bytes[] memory calls = new bytes[](2);
        FraudProof[] memory proofs = new FraudProof[](1);
        proofs[0] = _doubleSignOf(D_KEY);
        FraudProofVerificationContext memory context;
        context.channelId = MATH_CHANNEL;
        calls[0] = abi.encodeCall(diamond.applyFraudProofs, (proofs, context));
        calls[1] = abi.encodeCall(diamond.uploadDispute, (_confirmed(A_KEY, dispute, _keys(B_KEY, C_KEY))));

        vm.prank(vm.addr(A_KEY));
        diamond.multicallIndependent(calls);

        assertTrue(_isSlashedOnMathChannel(D_KEY), "the proof slashes D");
        assertEq(_reducedForkOf(forkId), dispute.outputSnapshotDataHash, "the three signatures are the threshold");
    }

    // ---- what still refuses a final dispute ----

    function test_aMovedInboundHeadRefusesAFinalDispute() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        _joinOnChain(diamond, MATH_CHANNEL, E_KEY, _mathKeys(), 100, false);
        vm.expectPartialRevert(RaceConditionDisputeInboundNotLatest.selector);
        _uploadFrom(A_KEY, A_KEY, dispute, _othersThan(A_KEY));
    }

    function test_anEarlyTimeoutRefusesAFinalDispute() public {
        Dispute memory dispute = _leaveOf(B_KEY, "the outcome");
        dispute.input.timeout.participant = vm.addr(A_KEY);
        dispute.input.timeout.blockHeight = 1;
        dispute.input.timeout.minTimeStamp = block.timestamp + 1;
        vm.expectPartialRevert(RaceConditionDisputeTimeoutNotMinTimestamp.selector);
        _uploadFrom(B_KEY, B_KEY, dispute, _othersThan(B_KEY));
    }

    function test_aListedSlashThatIsNotOnChainRefusesAFinalDispute() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        dispute.input.onChainSlashes = _toSet(vm.addr(D_KEY));
        vm.expectPartialRevert(RaceConditionOnChainSlashes.selector);
        _uploadFrom(A_KEY, A_KEY, dispute, _othersThan(A_KEY));
    }

    // ---- who uploads ----

    function test_aMemberOtherThanTheDisputerUploadsAFinalDispute() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        _uploadFrom(C_KEY, A_KEY, dispute, _othersThan(A_KEY));
        assertEq(_reducedForkOf(forkId), dispute.outputSnapshotDataHash, "the disputer cannot withhold it");
    }

    function test_aSenderThatCannotParticipateIsRefusedWithAFinalDispute() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        vm.expectRevert(abi.encodeWithSelector(ErrorCantParticipateInDispute.selector, MATH_CHANNEL, vm.addr(E_KEY)));
        _uploadFrom(E_KEY, A_KEY, dispute, _othersThan(A_KEY));
    }

    function test_aMemberOtherThanTheDisputerCannotUploadAnOrdinaryDispute() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        vm.expectRevert(abi.encodeWithSelector(ErrorDisputerNotMsgSender.selector, vm.addr(A_KEY), vm.addr(C_KEY)));
        _uploadFrom(C_KEY, A_KEY, dispute, _keys(B_KEY, C_KEY));
    }

    function test_aMemberThatPostedInTheWindowUploadsAFinalDisputeButNoSecondOrdinaryOne() public {
        _uploadFrom(A_KEY, A_KEY, _leaveOf(A_KEY, "another outcome"), new uint256[](0));
        Dispute memory second = _leaveOf(A_KEY, "the outcome");
        vm.warp(block.timestamp + diamond.getEvidenceTime() - 1);
        vm.expectPartialRevert(ErrorDisputeThrottled.selector);
        _uploadFrom(A_KEY, A_KEY, second, new uint256[](0));

        _uploadFrom(A_KEY, A_KEY, second, _othersThan(A_KEY));
        assertEq(_reducedForkOf(forkId), second.outputSnapshotDataHash, "the final dispute is accepted");
    }

    // ---- leaves ----

    function test_anOrdinaryDisputeCannotListAnotherMembersLeave() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        dispute.input.selfRemovals = _toSet(vm.addr(B_KEY));
        vm.expectRevert(abi.encodeWithSelector(ErrorSelfRemovalNotDisputer.selector, vm.addr(A_KEY)));
        _uploadFrom(A_KEY, A_KEY, dispute, new uint256[](0));
    }

    function test_anOrdinaryDisputeCannotListItsDisputerNextToAnotherLeave() public {
        Dispute memory dispute = _leaveOf(A_KEY, "the outcome");
        dispute.input.selfRemovals = _two(A_KEY, B_KEY);
        vm.expectRevert(abi.encodeWithSelector(ErrorSelfRemovalNotDisputer.selector, vm.addr(A_KEY)));
        _uploadFrom(A_KEY, A_KEY, dispute, new uint256[](0));
    }

    function test_aFinalDisputeWithTwoLeavesRemovesAndPaysBoth() public {
        Dispute memory dispute = _leaveOf(A_KEY, "");
        dispute.input.selfRemovals = _two(A_KEY, B_KEY);
        LocalDisputeExecutor executor = new LocalDisputeExecutor(
            address(stateMachine),
            address(new DisputeVerificationFacet()),
            address(new StateProofFacet()),
            address(new UtilityFacet()),
            0
        );
        MessageBlock[] memory none = new MessageBlock[](0);
        Successor memory s;
        s.genesis.snapshotData = executor.computeDisputeOutputSnapshotData(
            dispute.input, genesisBase.latestStateSnapshot, genesisBase.encodedLatestState, none
        );
        s.outbound =
        executor.computeDisputeOutputState(
            dispute.input, genesisBase.latestStateSnapshot, genesisBase.encodedLatestState, none
        )
        .outboundMessageBlock;
        s.genesis.forkId = keccak256(abi.encode(s.genesis.snapshotData));
        s.genesis.timestamp = block.timestamp;
        dispute.outputSnapshotDataHash = s.genesis.forkId;

        _uploadFrom(A_KEY, A_KEY, dispute, _othersThan(A_KEY));
        _adopt(s);

        address[] memory participants = diamond.getStateSnapshot(MATH_CHANNEL).snapshotData.participants;
        assertEq(participants.length, 2, "two members stay");
        assertFalse(_holds(participants, A_KEY), "A left");
        assertFalse(_holds(participants, B_KEY), "B left");
        assertEq(s.outbound.messages.length, 2, "both exits are paid");
        assertEq(s.outbound.messages[0].participant, vm.addr(A_KEY), "A's exit");
        assertEq(s.outbound.messages[1].participant, vm.addr(B_KEY), "B's exit");
    }

    // ---- staging ----

    /// `pk`'s dispute at the fork genesis with its own leave, output `outcome`
    function _leaveOf(uint256 pk, string memory outcome) private view returns (Dispute memory dispute) {
        dispute.input.stateProof = _genesisProof(MATH_CHANNEL, genesisBase.latestStateSnapshot);
        dispute.input.selfRemovals = _toSet(vm.addr(pk));
        dispute.outputSnapshotDataHash = keccak256(bytes(outcome));
        return _filledMathDispute(pk, dispute);
    }

    function _uploadFrom(uint256 senderPk, uint256 disputerPk, Dispute memory dispute, uint256[] memory coSignerKeys)
        private
    {
        DisputeConfirmation memory confirmation = _confirmed(disputerPk, dispute, coSignerKeys);
        vm.prank(vm.addr(senderPk));
        diamond.uploadDispute(confirmation);
    }

    /// the next call is refused: a final dispute closed the window in this second
    function _expectClosed() private {
        vm.expectRevert(
            abi.encodeWithSelector(RaceConditionDisputeEvidencePeriodExpired.selector, block.timestamp, block.timestamp)
        );
    }

    function _othersThan(uint256 pk) private pure returns (uint256[] memory others) {
        uint256[] memory all = _mathKeys();
        others = new uint256[](all.length - 1);
        uint256 count;
        for (uint256 i = 0; i < all.length; i++) {
            if (all[i] != pk) others[count++] = all[i];
        }
    }

    function _two(uint256 first, uint256 second) private pure returns (address[] memory set) {
        set = new address[](2);
        set[0] = vm.addr(first);
        set[1] = vm.addr(second);
    }

    function _doubleSignOf(uint256 pk) private view returns (FraudProof memory) {
        BlockDoubleSignProof memory proof;
        proof.block1 = _makeSignedBlock(pk, MATH_CHANNEL, forkId, 99, 1, keccak256("block 98"));
        proof.block2 = _makeSignedBlock(pk, MATH_CHANNEL, forkId, 99, 2, keccak256("block 98"));
        return FraudProof({
            proofType: FraudProofType.BlockDoubleSign, slashes: _toSet(vm.addr(pk)), encodedProof: abi.encode(proof)
        });
    }
}
