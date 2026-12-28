pragma solidity ^0.8.8;

import {DisputeLifecycleStaging} from "../harness/DisputeLifecycleStaging.sol";
import {
    ErrorCantParticipateInDispute,
    ErrorDisputeChallengePeriodExpired,
    ErrorDisputeCommitmentNotAvailable,
    RaceConditionDisputeKillPeriodNotExpired,
    RaceConditionReductionExpectationDoesntMatch
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/FraudProofTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// One dispute window from kill to cleanup (plan "Conflict proofs, slashing and reduction"):
/// a killed commitment keeps its marker until the successor fork's first same-fork snapshot post;
/// the reduction takes exactly the surviving disputes; the kill period is expired at its end T, so slashes recorded
/// strictly before T apply to the reduction, which the chain permits from T, and records at or after T apply to a
/// future dispute; the cleanup keeps the slash records of seated participants in time order and deletes those of
/// departed ones. The staged window is described in `DisputeLifecycleStaging`.
// test naming: test_<behavior>
contract DisputeLifecycleTest is DisputeLifecycleStaging {
    uint256 internal constant E_KEY = 0xE121;

    // ---- killed commitments ----

    // the killed commitment and its marker survive the reduction and the adoption, and are deleted by
    // the successor's first same-fork snapshot post
    function test_aKilledCommitmentAndItsMarkerStayUntilTheSuccessorsFirstSnapshotPost() public {
        Window memory w = _stageWindow(false, false);
        _assertKilledMarkerKept(w.forkId, "after the kill");

        vm.warp(w.killPeriodEnd);
        Successor memory s = _finalize(w, _disputes(w.first, w.second), w.genesisBase);
        _assertKilledMarkerKept(w.forkId, "after the reduction");
        _adopt(s);
        _assertKilledMarkerKept(w.forkId, "after the adoption");
        assertEq(diamond.getStateSnapshot(MATH_CHANNEL).forkId, s.genesis.forkId, "premise: the successor is adopted");

        _postSameFork(_keys(A_KEY, B_KEY, C_KEY), _keys(A_KEY, B_KEY, C_KEY));

        DisputeWindowEvidence memory evidence = _evidenceOf(w.forkId);
        assertEq(evidence.disputeCommitments.length, 0, "the commitments are deleted at the cleanup");
        assertEq(evidence.isKilled.length, 0, "the killed marker is deleted at the cleanup");
    }

    // a proof against the killed commitment, whose disputer is already slashed, adds nothing and costs
    // its sender nothing
    function test_aProofAgainstTheKilledCommitmentIsAlreadySatisfied() public {
        Window memory w = _stageWindow(false, false);
        uint256 recordCount = diamond.getOnChainSlashedParticipants(MATH_CHANNEL).length;

        _killByStructure(B_KEY, w.killed);

        _assertKilledMarkerKept(w.forkId, "the commitment stays killed");
        assertEq(diamond.getOnChainSlashedParticipants(MATH_CHANNEL).length, recordCount, "no new slash record");
        assertFalse(_isSlashedOnMathChannel(B_KEY), "the sender keeps its seat");
    }

    // every dispute of the window is killed, so it is open again after its evidence period: not for the killed
    // disputer, whose slash excludes it, but for A
    function test_aKilledDisputersSlashRefusesItsSecondUploadInTheReopenedWindow() public {
        PostedBlockBase memory genesisBase = _openMathChannel();
        bytes32 forkId = genesisBase.latestStateSnapshot.forkId;
        (Block memory one,) = _replayedBlock(A_KEY, genesisBase, 1);
        Dispute memory killed = _uploadMathDispute(D_KEY, _genesisRunTo(genesisBase, _signedBy(B_KEY, one)));
        _killByStructure(C_KEY, killed);
        DisputeWindowEvidence memory evidence = _evidenceOf(forkId);
        uint256 reopenedAt = evidence.creationTimestamp + diamond.getEvidenceTime();
        vm.warp(reopenedAt);

        Dispute memory second;
        second.input.stateProof = _genesisProof(MATH_CHANNEL, genesisBase.latestStateSnapshot);
        second.input.selfRemovals = _toSet(vm.addr(D_KEY));
        _expectUploadRefusal(
            D_KEY, second, abi.encodeWithSelector(ErrorCantParticipateInDispute.selector, MATH_CHANNEL, vm.addr(D_KEY))
        );
        assertEq(keccak256(abi.encode(_evidenceOf(forkId))), keccak256(abi.encode(evidence)), "the window is unchanged");

        Dispute memory honest;
        honest.input.stateProof = _genesisProof(MATH_CHANNEL, genesisBase.latestStateSnapshot);
        honest.input.onChainSlashes = _toSet(vm.addr(D_KEY));
        honest = _uploadAs(A_KEY, honest);
        assertTrue(_isDisputeSurviving(diamond, honest), "the window is open for A");
        assertFalse(_isDisputeSurviving(diamond, killed), "D's dispute stays killed");
        assertEq(_evidenceOf(forkId).lastEvidenceSubmissionTimestamp, reopenedAt, "A's upload restarts the kill period");
    }

    // the reduction needs every surviving dispute and no killed one
    function test_theReductionTakesExactlyTheSurvivingDisputesWithoutTheKilledData() public {
        Window memory w = _stageWindow(false, false);
        vm.warp(w.killPeriodEnd);
        StateSnapshot memory latest = w.genesisBase.latestStateSnapshot;
        bytes memory state = w.genesisBase.encodedLatestState;

        vm.expectPartialRevert(ErrorDisputeCommitmentNotAvailable.selector);
        diamond.reduceAndFinalize(_disputes(w.killed, w.first, w.second), latest, state, new MessageBlock[](0), 0);
        vm.expectPartialRevert(ErrorDisputeCommitmentNotAvailable.selector);
        diamond.reduceAndFinalize(_disputes(w.first), latest, state, new MessageBlock[](0), 0);

        Successor memory s = _finalize(w, _disputes(w.first, w.second), w.genesisBase);

        assertEq(_reducedForkOf(w.forkId), s.genesis.forkId, "the survivors alone are reduced");
        assertFalse(_holds(s.genesis.snapshotData.participants, D_KEY), "the killed disputer's slash applies");
    }

    // ---- a threshold-final upload ----

    // a threshold-final upload leaves every earlier commitment and its marker unchanged; the
    // successor's first same-fork snapshot post deletes them
    function test_aThresholdFinalUploadKeepsEarlierCommitmentsUntilTheCleanup() public {
        ThresholdFinalWindow memory w = _stageThresholdFinalWindow();

        DisputeWindowEvidence memory evidence = _evidenceOf(w.forkId);
        assertEq(evidence.disputeCommitments.length, 3, "every commitment is kept");
        assertEq(evidence.disputeCommitments[0], keccak256(abi.encode(w.killed)), "the killed commitment");
        assertEq(evidence.disputeCommitments[1], keccak256(abi.encode(w.earlier)), "the earlier commitment");
        assertTrue(evidence.isKilled[0], "the killed commitment stays marked");
        assertFalse(evidence.isKilled[1], "the earlier commitment stays unmarked");
        assertFalse(evidence.isKilled[2], "the final dispute is unmarked");

        _adopt(w.successor);
        assertEq(diamond.getStateSnapshot(MATH_CHANNEL).forkId, w.successor.genesis.forkId, "premise: adopted");
        _postSameFork(_keys(A_KEY, B_KEY, C_KEY), _keys(A_KEY, B_KEY, C_KEY));

        evidence = _evidenceOf(w.forkId);
        assertEq(evidence.disputeCommitments.length, 0, "the commitments are deleted at the cleanup");
        assertEq(evidence.isKilled.length, 0, "the markers are deleted at the cleanup");
    }

    // the reduced result of a threshold-final window is the final dispute's output, although reducing the
    // surviving disputes gives another fork; a later reduction or challenge cannot change it
    function test_aThresholdFinalWindowsReducedResultIsTheFinalOutputDespiteSurvivingEarlierDisputes() public {
        ThresholdFinalWindow memory w = _stageThresholdFinalWindow();
        Dispute[] memory surviving = _disputes(w.earlier, w.last);
        assertEq(diamond.reduce(surviving).latestBlock.transaction.header.transactionCnt, 1, "premise: survivors' tip");
        assertEq(w.successor.reduced.latestBlock.transaction.header.transactionCnt, 0, "premise: the final tip");
        bytes32 otherForkId = keccak256("another reduced fork");
        assertEq(_reducedForkOf(w.forkId), w.successor.genesis.forkId, "the final output is the reduced result");

        StateSnapshot memory latest = w.genesisBase.latestStateSnapshot;
        bytes memory state = w.genesisBase.encodedLatestState;
        vm.startPrank(vm.addr(A_KEY));
        vm.expectRevert(
            abi.encodeWithSelector(
                RaceConditionReductionExpectationDoesntMatch.selector, otherForkId, w.successor.genesis.forkId
            )
        );
        diamond.reduceAndFinalize(surviving, latest, state, new MessageBlock[](0), otherForkId);
        vm.expectRevert(
            abi.encodeWithSelector(ErrorDisputeChallengePeriodExpired.selector, block.timestamp, block.timestamp)
        );
        diamond.challengeDisputeReduction(surviving, latest, state, new MessageBlock[](0));
        vm.stopPrank();

        assertEq(_reducedForkOf(w.forkId), w.successor.genesis.forkId, "the reduced result is unchanged");
    }

    // a threshold-final upload expires its window at once: no dispute proof kills or slashes any more, in the
    // same second or later
    function test_everyDisputeProofIsInertAfterAThresholdFinalUpload() public {
        ThresholdFinalWindow memory w = _stageThresholdFinalWindow();
        assertFalse(_isSlashedOnMathChannel(C_KEY), "premise: C is not slashed");

        _assertDisputeProofsInert(B_KEY, w.earlier);
        vm.warp(block.timestamp + 1);
        _assertDisputeProofsInert(B_KEY, w.earlier);

        assertEq(_reducedForkOf(w.forkId), w.successor.genesis.forkId, "the reduced result is unchanged");
    }

    // ---- the slash cutoff at the kill-period end T ----

    // a standalone proof at T - 1 records a slash the reduction applies
    function test_aStandaloneProofJustBeforeTheKillPeriodEndChangesTheReduction() public {
        Window memory w = _stageWindow(false, false);
        vm.warp(w.killPeriodEnd - 1);
        _slashByDoubleSign(C_KEY, B_KEY);

        vm.warp(w.killPeriodEnd);
        Successor memory s = _finalize(w, _disputes(w.first, w.second), w.genesisBase);

        assertFalse(_holds(s.genesis.snapshotData.participants, C_KEY), "C's slash at T - 1 removes C");
        assertTrue(_holds(s.genesis.snapshotData.participants, A_KEY), "A stays");
    }

    // the chain refuses the finalization strictly before T
    function test_aFinalizationJustBeforeTheKillPeriodEndIsRefused() public {
        Window memory w = _stageWindow(false, false);
        vm.warp(w.killPeriodEnd - 1);
        Successor memory successor = _successorOf(w, _disputes(w.first, w.second), w.genesisBase);

        vm.expectRevert(
            abi.encodeWithSelector(
                RaceConditionDisputeKillPeriodNotExpired.selector, w.killPeriodEnd, w.killPeriodEnd - 1
            )
        );
        vm.prank(vm.addr(A_KEY));
        diamond.reduceAndFinalize(
            _disputes(w.first, w.second),
            w.genesisBase.latestStateSnapshot,
            w.genesisBase.encodedLatestState,
            new MessageBlock[](0),
            successor.genesis.forkId
        );
    }

    // same-second ordering at T: a standalone proof records a slash for a future dispute, and the
    // reduction computed before it still finalizes at T (proof, then finalization)
    function test_aStandaloneProofAtTheKillPeriodEndLeavesTheReductionUnchanged() public {
        Window memory w = _stageWindow(false, false);
        vm.warp(w.killPeriodEnd);
        Successor memory before = _successorOf(w, _disputes(w.first, w.second), w.genesisBase);

        _slashByDoubleSign(C_KEY, B_KEY);
        Successor memory s = _finalize(w, _disputes(w.first, w.second), w.genesisBase);

        assertEq(s.genesis.forkId, before.genesis.forkId, "the same successor before and after the proof");
        assertTrue(_holds(s.genesis.snapshotData.participants, C_KEY), "C stays in the reduced state");
        assertTrue(_isSlashedOnMathChannel(C_KEY), "C's slash is recorded");
    }

    // a standalone proof after the finalization at T leaves the committed result unchanged
    // (finalization, then proof)
    function test_aStandaloneProofAfterTheFinalizationLeavesTheReducedResultUnchanged() public {
        Window memory w = _stageWindow(false, false);
        vm.warp(w.killPeriodEnd);
        Successor memory s = _finalize(w, _disputes(w.first, w.second), w.genesisBase);

        _slashByDoubleSign(C_KEY, B_KEY);

        assertEq(_reducedForkOf(w.forkId), s.genesis.forkId, "the reduced result is unchanged");
        assertTrue(_isSlashedOnMathChannel(C_KEY), "C's slash is recorded");
    }

    // a valid proof against a surviving dispute at T - 1 kills it; its slash applies and the killed
    // dispute needs no reduction data
    function test_aDisputeProofJustBeforeTheKillPeriodEndKillsAndItsSlashApplies() public {
        Window memory w = _stageWindow(true, false);
        vm.warp(w.killPeriodEnd - 1);
        _killByStructure(B_KEY, w.invalid);

        vm.warp(w.killPeriodEnd);
        Successor memory s = _finalize(w, _disputes(w.first, w.second), w.genesisBase);

        assertFalse(_isDisputeSurviving(diamond, w.invalid), "C's dispute is killed");
        assertFalse(_holds(s.genesis.snapshotData.participants, C_KEY), "C's slash removes C");
    }

    // at T the kill period is expired and no dispute proof does anything any more: C's dispute stays in the
    // reduction and C stays in the reduced state
    function test_everyDisputeProofIsInertAtTheKillPeriodEnd() public {
        Window memory w = _stageWindow(true, false);
        vm.warp(w.killPeriodEnd);

        _assertDisputeProofsInert(B_KEY, w.invalid);

        // C's dispute carries block one: the highest tip, so the reduction starts from block one's state
        Successor memory s = _finalize(w, _disputes(w.first, w.second, w.invalid), w.oneBase);
        assertTrue(_holds(s.genesis.snapshotData.participants, C_KEY), "C stays in the reduced state");
        assertFalse(_holds(s.genesis.snapshotData.participants, D_KEY), "D's earlier slash applies");
    }

    // the adopted successor moved the chain snapshot while the expired window still holds the commitment
    function test_everyDisputeProofIsInertAfterTheSnapshotMoved() public {
        Window memory w = _stageWindow(true, false);
        vm.warp(w.killPeriodEnd);
        Successor memory s = _finalize(w, _disputes(w.first, w.second, w.invalid), w.oneBase);
        _adopt(s);
        assertEq(diamond.getStateSnapshot(MATH_CHANNEL).forkId, s.genesis.forkId, "premise: the snapshot moved");
        assertTrue(_isDisputeSurviving(diamond, w.invalid), "premise: the commitment is still stored");

        _assertDisputeProofsInert(B_KEY, w.invalid);
    }

    // the window's expiry does not touch a block fraud proof: C's own double sign still slashes C
    function test_aBlockFraudProofStillSlashesTheDisputerOfAnExpiredWindow() public {
        Window memory w = _stageWindow(true, false);
        vm.warp(w.killPeriodEnd + 1);
        _assertDisputeProofsInert(B_KEY, w.invalid);

        _slashByDoubleSign(C_KEY, B_KEY);

        assertTrue(_isSlashedOnMathChannel(C_KEY), "C is slashed for its blocks");
        assertTrue(_isDisputeSurviving(diamond, w.invalid), "its dispute stays");
    }

    // ---- slash-record cleanup by membership ----

    // the post deletes the oldest record (departed D) and keeps C and B in time order, so a cutoff between
    // them still finds C
    function test_theSuccessorsPostDeletesTheDepartedRecordAndKeepsTheSeatedInTimeOrder() public {
        (Window memory w,,,) = _stageCleanedSuccessor();

        address[] memory kept = diamond.getOnChainSlashedParticipants(MATH_CHANNEL);
        assertEq(kept.length, 2, "D's record is deleted");
        assertEq(kept[0], vm.addr(C_KEY), "C's record first");
        assertEq(kept[1], vm.addr(B_KEY), "then B's record");
        address[] memory upToT = diamond.getOnChainSlashedParticipantsUpToTimestamp(MATH_CHANNEL, w.killPeriodEnd + 1);
        assertEq(upToT.length, 1, "a cutoff between the kept records");
        assertEq(upToT[0], vm.addr(C_KEY), "finds the earlier record");
    }

    // retained late slashes remove their participants in the next dispute's reduction
    function test_retainedLateSlashesRemoveTheirParticipantsInTheNextReduction() public {
        (, Successor memory s, MilestoneProof[] memory postProof, StateSnapshot memory posted) =
            _stageCleanedSuccessor();
        // B and C are slashed, so A alone is the threshold and its dispute closes its window at once: upload after
        // B's record so both records are before the cutoff
        vm.warp(block.timestamp + 1);
        Dispute memory next;
        next.input.stateProof.milestones = postProof;
        next.input.onChainSlashes = _toSet(vm.addr(C_KEY));
        next = _uploadAs(A_KEY, next);

        ReduceOutput memory reduced = diamond.reduce(_disputes(next));
        (SnapshotData memory data,,) =
            diamond.reduceOutputToSnapshotData(posted.forkId, reduced, posted, s.encodedState, new MessageBlock[](0));

        assertEq(data.participants.length, 1, "C and B are removed by their retained slashes");
        assertEq(data.participants[0], vm.addr(A_KEY), "A stays");
    }

    // a pending joiner's record is kept by the post that seats it; a leaving participant's record is deleted
    function test_aJoinersRecordIsKeptByThePostThatSeatsItAndALeaversIsDeleted() public {
        _openMathChannel();
        _joinOnChain(diamond, MATH_CHANNEL, E_KEY, _mathKeys(), 0, false);
        _slashByDoubleSign(E_KEY, A_KEY);
        _slashByDoubleSign(D_KEY, A_KEY);
        uint256[] memory seated = new uint256[](4);
        (seated[0], seated[1], seated[2], seated[3]) = (A_KEY, B_KEY, C_KEY, E_KEY);
        uint256[] memory signers = new uint256[](5);
        (signers[0], signers[1], signers[2], signers[3], signers[4]) = (A_KEY, B_KEY, C_KEY, D_KEY, E_KEY);

        _postSameFork(seated, signers);

        address[] memory kept = diamond.getOnChainSlashedParticipants(MATH_CHANNEL);
        assertEq(kept.length, 1, "D left: its record is deleted");
        assertEq(kept[0], vm.addr(E_KEY), "the seated joiner's record is kept");
    }

    // closing the channel deletes every record
    function test_closingTheChannelDeletesEverySlashRecord() public {
        _openMathChannel();
        _slashByDoubleSign(C_KEY, A_KEY);

        _postSameFork(new uint256[](0), _mathKeys());

        assertEq(diamond.getOnChainSlashedParticipants(MATH_CHANNEL).length, 0, "no record survives the close");
    }

    // B removes itself in the reduction while its late slash is retained (adoption cleans nothing); B rejoins
    // the successor and the next reduction removes it again by that record
    function test_aRetainedRecordRemovesItsAddressAgainAfterItRejoins() public {
        Window memory w = _stageWindow(false, true);
        vm.warp(w.killPeriodEnd + 1);
        _slashByDoubleSign(B_KEY, A_KEY);
        Successor memory s = _finalize(w, _disputes(w.first, w.second), w.genesisBase);
        _adopt(s);
        assertFalse(_holds(s.genesis.snapshotData.participants, B_KEY), "premise: B left by self-removal");
        assertTrue(_isSlashedOnMathChannel(B_KEY), "premise: B's record is retained");
        MessageBlock memory rejoin = _joinOnChain(diamond, MATH_CHANNEL, B_KEY, _keys(A_KEY, C_KEY), 0, false);

        // after B's record, so the next window's cutoff is above it
        vm.warp(w.killPeriodEnd + 2);
        Dispute memory next;
        next.input.stateProof = _genesisProof(MATH_CHANNEL, s.genesis);
        next.input.onChainSlashes = _toSet(vm.addr(B_KEY));
        next = _uploadAs(A_KEY, next);
        ReduceOutput memory reduced = diamond.reduce(_disputes(next));
        MessageBlock[] memory inbound = new MessageBlock[](1);
        inbound[0] = rejoin;
        (SnapshotData memory data,,) =
            diamond.reduceOutputToSnapshotData(s.genesis.forkId, reduced, s.genesis, s.encodedState, inbound);

        assertFalse(_holds(data.participants, B_KEY), "the retained record removes the rejoined B");
        assertTrue(_holds(data.participants, A_KEY), "A stays");
        assertTrue(_holds(data.participants, C_KEY), "C stays");
    }

    // ---- timeouts and the winning final block ----

    // A signed two blocks one. B finalized through block two and pruned block one; C times B out on A's other block
    // one. C's history does not hold the winning final block: B stays with everybody, although no fraud is submitted
    function test_aTimeoutOnAPrunedBranchUploadedFirstRemovesNobody() public {
        _assertPrunedBranchTimeoutIgnored(true);
    }

    function test_aTimeoutOnAPrunedBranchUploadedLastRemovesNobody() public {
        _assertPrunedBranchTimeoutIgnored(false);
    }

    // both histories share final block zero: C's timeout of B counts while nobody proves A's double-sign
    function test_aTimeoutAboveTheSharedFinalBlockUploadedFirstRemovesItsTarget() public {
        _assertSharedFinalTimeoutApplies(true);
    }

    function test_aTimeoutAboveTheSharedFinalBlockUploadedLastRemovesItsTarget() public {
        _assertSharedFinalTimeoutApplies(false);
    }

    // the two blocks one prove A's double-sign: the slash takes precedence over C's timeout, and B stays
    function test_aDoubleSignSlashesItsSignerInsteadOfTheTimeoutUploadedFirst() public {
        _assertDoubleSignPrecedesTimeout(true);
    }

    function test_aDoubleSignSlashesItsSignerInsteadOfTheTimeoutUploadedLast() public {
        _assertDoubleSignPrecedesTimeout(false);
    }

    function _assertSharedFinalTimeoutApplies(bool isTimeoutFirst) private {
        SplitWindow memory w = _stageSplitWindow(false, isTimeoutFirst);

        address[] memory seated = _reduceSplitWindow(w, isTimeoutFirst).genesis.snapshotData.participants;

        assertEq(seated.length, 3, "only B leaves");
        assertFalse(_holds(seated, B_KEY), "the eligible timeout applies");
    }

    function _assertDoubleSignPrecedesTimeout(bool isTimeoutFirst) private {
        SplitWindow memory w = _stageSplitWindow(false, isTimeoutFirst);
        _applyFraudProofAs(
            vm.addr(B_KEY),
            FraudProof({
                proofType: FraudProofType.BlockDoubleSign,
                slashes: _toSet(vm.addr(A_KEY)),
                encodedProof: abi.encode(BlockDoubleSignProof({block1: w.x, block2: w.y}))
            })
        );

        address[] memory seated = _reduceSplitWindow(w, isTimeoutFirst).genesis.snapshotData.participants;

        assertEq(seated.length, 3, "only A leaves");
        assertFalse(_holds(seated, A_KEY), "A signed both blocks");
        assertTrue(_holds(seated, B_KEY), "the slash takes precedence over the timeout");
    }

    function _assertPrunedBranchTimeoutIgnored(bool isTimeoutFirst) private {
        SplitWindow memory w = _stageSplitWindow(true, isTimeoutFirst);

        Successor memory s = _reduceSplitWindow(w, isTimeoutFirst);

        assertEq(s.reduced.latestBlock.transaction.header.transactionCnt, 2, "B's final history wins");
        assertEq(s.genesis.snapshotData.participants.length, 4, "everybody stays");
        assertTrue(_holds(s.genesis.snapshotData.participants, B_KEY), "B stays");
        assertEq(diamond.getOnChainSlashedParticipants(MATH_CHANNEL).length, 0, "nobody is slashed");
        assertTrue(_isDisputeSurviving(diamond, w.held), "B's dispute is not killed");
        assertTrue(_isDisputeSurviving(diamond, w.timedOut), "C's dispute is not killed");
        assertEq(diamond.getStateSnapshot(MATH_CHANNEL).forkId, s.genesis.forkId, "the successor is adopted");
    }
}
